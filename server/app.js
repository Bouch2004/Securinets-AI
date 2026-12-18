/*
 * Routes
 *   POST /api/auth/login            { username, password }  → { player, usage }
 *   POST /api/auth/logout
 *   GET  /api/me                    → { player, usage }
 *   GET  /api/conversations         → [{ id, title, updatedAt, messages }]
 *   POST /api/chat                  { conversationId | null, message } → streamed text/plain
 *   GET  /api/health
 *
 * The browser is never trusted: identity comes from the session cookie, the quota lives here,
 * and the model only ever sees history rebuilt from this database.
 */
import { createHash, randomUUID } from 'node:crypto';
import { config } from './config.js';
import { db, audit, tx } from './db.js';
import { HttpError, sendJson, readJson, clientIp, checkWriteOrigin, serveStatic, SECURITY_HEADERS } from './http.js';
import {
  currentPlayer, createSession, sessionCookie, clearCookie, endSession,
  loginBlockedFor, enterLoginQueue, recordLoginFailure, recordLoginSuccess,
} from './auth.js';
import { verifyCtfdLogin, CtfdUnavailable } from './ctfd.js';
import { verifyLocalLogin } from './localAccounts.js';

const verifyLogin = config.authMode === 'local' ? verifyLocalLogin : verifyCtfdLogin;
import { streamAnswer, LlmUnavailable } from './llm.js';
import { keyHealth } from './keys.js';

/* ---- statements ------------------------------------------------------------------------ */
const upsertPlayer = db.prepare(`INSERT INTO players (id, name, team_id, team_name, created_at, last_login_at)
  VALUES (?, ?, ?, ?, ?, ?)
  ON CONFLICT(id) DO UPDATE SET name = excluded.name, team_id = excluded.team_id, team_name = excluded.team_name, last_login_at = excluded.last_login_at`);
const getPlayer = db.prepare('SELECT * FROM players WHERE id = ?');
const reserve = db.prepare(`UPDATE players SET used = used + 1
  WHERE id = ? AND disabled = 0 AND used < COALESCE(quota, ?) AND cooldown_until <= ? RETURNING used`);
const refund = db.prepare('UPDATE players SET used = MAX(0, used - 1) WHERE id = ?');
const setCooldown = db.prepare('UPDATE players SET cooldown_until = ? WHERE id = ?');
const listConvs = db.prepare('SELECT id, title, updated_at FROM conversations WHERE player_id = ? ORDER BY updated_at DESC LIMIT 200');
const listMsgs = db.prepare(`SELECT m.id, m.conversation_id, m.role, m.content, m.status FROM messages m
  JOIN conversations c ON c.id = m.conversation_id WHERE c.player_id = ? ORDER BY m.created_at, m.rowid`);
const getConv = db.prepare('SELECT id FROM conversations WHERE id = ? AND player_id = ?');
const insertConv = db.prepare('INSERT INTO conversations (id, player_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)');
const touchConv = db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ? AND player_id = ?');
const deleteConv = db.prepare('DELETE FROM conversations WHERE id = ? AND player_id = ?');
const history = db.prepare(`SELECT role, content FROM (
  SELECT role, content, created_at, rowid FROM messages WHERE conversation_id = ? AND player_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?
) ORDER BY created_at, rowid`);
const insertMsg = db.prepare('INSERT INTO messages (id, conversation_id, player_id, role, content, status, model, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
const deleteMsg = db.prepare('DELETE FROM messages WHERE id = ? AND player_id = ?');

/* ---- shapes sent to the browser --------------------------------------------------------- */
const limitOf = (p) => p.quota ?? config.quota;
function usageOf(p) {
  return {
    used: Math.min(p.used, limitOf(p)),
    limit: limitOf(p),
    cooldownSeconds: Math.max(0, Math.ceil((p.cooldown_until - Date.now()) / 1000)),
  };
}
const playerOf = (p) => ({ id: p.id, name: p.name, teamName: p.team_name || null });

const busy = new Set(); // players with an answer in flight (one at a time each)

/* ---- handlers ---------------------------------------------------------------------------- */
async function login(req, res) {
  checkWriteOrigin(req);
  const body = await readJson(req, 4096);
  const username = typeof body.username === 'string' ? body.username.trim() : '';
  const password = typeof body.password === 'string' ? body.password : '';
  if (!username || !password || username.length > 128 || password.length > 256) throw new HttpError(400, 'MISSING_FIELDS');

  const ip = clientIp(req);
  const key = username.toLowerCase();
  const wait = loginBlockedFor(key, ip);
  if (wait) throw new HttpError(429, 'LOGIN_LOCKED', { retryAfter: wait });

  const release = enterLoginQueue(ip);
  if (!release) throw new HttpError(429, 'LOGIN_BUSY', { retryAfter: 3 });
  let who;
  try {
    who = await verifyLogin(username, password);
  } catch (err) {
    if (err instanceof CtfdUnavailable) {
      console.warn('[auth] CTFd unavailable:', err.message);
      throw new HttpError(503, 'PLATFORM_DOWN');
    }
    throw err;
  } finally {
    release();
  }
  if (!who) {
    recordLoginFailure(key, ip);
    // players sometimes type their password into the username box: log only a short hash
    audit(null, 'login_fail', { user: createHash('sha256').update(key).digest('hex').slice(0, 12), ip });
    throw new HttpError(401, 'BAD_CREDENTIALS');
  }
  recordLoginSuccess(key);

  const now = Date.now();
  upsertPlayer.run(who.id, who.name, who.teamId, who.teamName, now, now);
  const p = getPlayer.get(who.id);
  if (p.disabled) {
    audit(p.id, 'login_disabled', { ip });
    throw new HttpError(403, 'DISABLED');
  }
  const token = createSession(p.id);
  audit(p.id, 'login', { ip });
  sendJson(res, 200, { player: playerOf(p), usage: usageOf(p) }, { 'Set-Cookie': sessionCookie(token) });
}

function logout(req, res) {
  checkWriteOrigin(req);
  const p = currentPlayer(req);
  if (p) {
    endSession(p.sessionHash);
    audit(p.id, 'logout');
  }
  sendJson(res, 200, { ok: true }, { 'Set-Cookie': clearCookie() });
}

function requirePlayer(req) {
  const p = currentPlayer(req);
  if (!p) throw new HttpError(401, 'SIGNED_OUT');
  return p;
}

function me(req, res) {
  const p = requirePlayer(req);
  sendJson(res, 200, { player: playerOf(p), usage: usageOf(p) });
}

function conversations(req, res) {
  const p = requirePlayer(req);
  const byConv = new Map(listConvs.all(p.id).map((c) => [c.id, { id: c.id, title: c.title, updatedAt: c.updated_at, messages: [] }]));
  for (const m of listMsgs.all(p.id)) {
    byConv.get(m.conversation_id)?.messages.push({ id: m.id, role: m.role, content: m.content, ...(m.status === 'stopped' && { stopped: true }) });
  }
  sendJson(res, 200, { conversations: [...byConv.values()] });
}

function removeConversation(req, res, id) {
  checkWriteOrigin(req);
  const p = requirePlayer(req);
  if (busy.has(p.id)) throw new HttpError(409, 'BUSY');
  const r = deleteConv.run(id, p.id);
  if (!r.changes) throw new HttpError(404, 'NOT_FOUND');
  audit(p.id, 'delete_conversation', { id });
  sendJson(res, 200, { ok: true });
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

async function chat(req, res) {
  checkWriteOrigin(req);
  const p = requirePlayer(req);
  const body = await readJson(req, 32 * 1024);
  const message = typeof body.message === 'string' ? body.message.trim() : '';
  if (!message) throw new HttpError(400, 'EMPTY');
  if (message.length > config.maxInputChars) throw new HttpError(400, 'TOO_LONG', { max: config.maxInputChars });
  let convId = body.conversationId ?? null;
  if (convId !== null && (typeof convId !== 'string' || !UUID.test(convId))) throw new HttpError(400, 'BAD_CONVERSATION');
  if (convId && !getConv.get(convId, p.id)) throw new HttpError(404, 'NOT_FOUND'); // someone else's, or gone

  if (busy.has(p.id)) throw new HttpError(429, 'BUSY', { retryAfter: 5 });
  busy.add(p.id);
  let reserved = false;
  let created = false;
  const userMsgId = randomUUID();
  try {
    // reserve one prompt atomically before calling the model
    const now = Date.now();
    const row = reserve.get(p.id, config.quota, now);
    if (!row) {
      const fresh = getPlayer.get(p.id);
      if (fresh.used >= limitOf(fresh)) throw new HttpError(403, 'QUOTA_EXHAUSTED', { usage: usageOf(fresh) });
      throw new HttpError(429, 'COOLDOWN', { retryAfter: Math.max(1, Math.ceil((fresh.cooldown_until - now) / 1000)) });
    }
    reserved = true;

    tx(() => {
      if (!convId) {
        convId = randomUUID();
        created = true;
        const title = message.replace(/\s+/g, ' ').slice(0, 42) + (message.length > 42 ? '…' : '');
        insertConv.run(convId, p.id, title, now, now);
      }
      insertMsg.run(userMsgId, convId, p.id, 'user', message, 'done', null, now);
    });

    const turns = history.all(convId, p.id, config.historyMessages).filter((m) => m.content);
    const upstream = new AbortController();
    res.on('close', () => { if (!res.writableFinished) upstream.abort(); }); // Stop button or tab closed

    const stream = streamAnswer(turns, upstream.signal, p.id);
    let first;
    try {
      first = await stream.next();
    } catch (err) {
      if (err instanceof LlmUnavailable && err.busy) throw new HttpError(503, 'AI_BUSY', { retryAfter: 10 });
      // this player's own key hit Google's limit: they wait it out (the prompt is refunded)
      if (err instanceof LlmUnavailable && err.retryAfter) throw new HttpError(429, 'RATE_LIMITED', { retryAfter: err.retryAfter });
      throw new HttpError(502, 'AI_UNAVAILABLE');
    }
    if (first.done) throw new HttpError(upstream.signal.aborted ? 499 : 502, 'AI_UNAVAILABLE');

    // text arrived: from here on the prompt counts, even if the player presses Stop
    const cooldownUntil = config.cooldownSeconds ? Date.now() + config.cooldownSeconds * 1000 : 0;
    if (cooldownUntil) setCooldown.run(cooldownUntil, p.id);
    res.writeHead(200, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Accel-Buffering': 'no',
      'X-Conversation-Id': convId,
      'X-Quota-Used': String(row.used),
      'X-Quota-Limit': String(limitOf(p)),
      'X-Cooldown-Seconds': String(config.cooldownSeconds),
    });
    let answer = first.value.text;
    const model = first.value.model;
    res.write(first.value.text);
    let stopped = false;
    try {
      for await (const chunk of stream) {
        if (upstream.signal.aborted) { stopped = true; break; }
        answer += chunk.text;
        res.write(chunk.text);
      }
      if (upstream.signal.aborted) stopped = true;
    } catch {
      stopped = true; // cut off upstream; keep what arrived
    }
    const done = Date.now();
    insertMsg.run(randomUUID(), convId, p.id, 'assistant', answer, stopped ? 'stopped' : 'done', model, done);
    touchConv.run(done, convId, p.id);
    audit(p.id, 'prompt', { conversation: convId, model, chars_in: message.length, chars_out: answer.length, stopped });
    res.end();
  } catch (err) {
    // nothing was answered: give the prompt back and forget the question
    if (reserved && !res.headersSent) {
      refund.run(p.id);
      deleteMsg.run(userMsgId, p.id);
      if (created) deleteConv.run(convId, p.id);
      audit(p.id, 'refund', { reason: err.code || 'error' });
    }
    throw err;
  } finally {
    busy.delete(p.id);
  }
}

function health(req, res) {
  sendJson(res, 200, { ok: true, llm: config.llm.mode, keys: keyHealth() });
}

/* ---- router --------------------------------------------------------------------------------- */
export async function handle(req, res) {
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
  const url = new URL(req.url, 'http://local');
  const path = url.pathname;
  try {
    if (path.startsWith('/api/')) {
      const route = `${req.method} ${path}`;
      if (route === 'POST /api/auth/login') return await login(req, res);
      if (route === 'POST /api/auth/logout') return logout(req, res);
      if (route === 'GET /api/me') return me(req, res);
      if (route === 'GET /api/conversations') return conversations(req, res);
      if (route === 'POST /api/chat') return await chat(req, res);
      if (route === 'GET /api/health') return health(req, res);
      const del = req.method === 'DELETE' && path.match(/^\/api\/conversations\/([0-9a-f-]{36})$/);
      if (del) return removeConversation(req, res, del[1]);
      throw new HttpError(404, 'NOT_FOUND');
    }
    if (serveStatic(req, res, path)) return;
    throw new HttpError(404, 'NOT_FOUND');
  } catch (err) {
    if (res.headersSent) return res.end();
    if (err instanceof HttpError) {
      const headers = err.extra.retryAfter ? { 'Retry-After': String(err.extra.retryAfter) } : {};
      if (err.status === 401) headers['Set-Cookie'] = clearCookie();
      if (err.status === 499) return res.destroy();
      return sendJson(res, err.status, { code: err.code, ...err.extra }, headers);
    }
    console.error('[api] unexpected error:', err?.stack || err);
    sendJson(res, 500, { code: 'SERVER_ERROR' });
  }
}
