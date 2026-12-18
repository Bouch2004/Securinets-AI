/*
 * End-to-end and abuse tests: starts the mock CTFd and the API (fake model, throwaway database)
 * and attacks it the way players would.   npm test
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';

const CTFD = 8100;
const API = 8790;
const ORIGIN = 'http://test.local';
const BASE = `http://127.0.0.1:${API}`;
const dir = mkdtempSync(join(tmpdir(), 'sai-test-'));
const logs = [];

function start(file, env, keepLogs) {
  const p = spawn(process.execPath, [file], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  p.stdout.on('data', (d) => keepLogs && logs.push(String(d)));
  p.stderr.on('data', (d) => keepLogs && logs.push(String(d)));
  return p;
}
const procs = [
  start('server/dev/mockCtfd.js', { MOCK_CTFD_PORT: String(CTFD) }),
  start('server/index.js', {
    PORT: String(API), CTFD_URL: `http://127.0.0.1:${CTFD}`, LLM_MODE: 'fake', DB_PATH: join(dir, 'test.db'),
    QUOTA: '5', COOLDOWN_SECONDS: '0', LOGIN_FAILS_PER_USER: '3', CTFD_LOGIN_GAP_MS: '0', PUBLIC_ORIGIN: ORIGIN,
    GEMINI_API_KEYS: 'fake-key-one,fake-key-two', GEMINI_API_KEY: '', GEMINI_API_KEYS_FILE: '', NODE_ENV: 'test', TRUST_PROXY: 'true',
    LLM_KEY_COOLDOWN_MS: '1500',
  }, true), // only the API's own logs are checked for passwords
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitUp() {
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(`${BASE}/api/health`)).ok) return; } catch {}
    await sleep(100);
  }
  if (process.env.GITHUB_ACTIONS) console.log(`::error title=API did not start::${logs.join(' ').replace(/\r?\n/g, ' ').slice(-1500)}`);
  throw new Error('API did not start');
}

const H = { 'Content-Type': 'application/json', 'X-Requested-With': 'securinets-ai', Origin: ORIGIN };
async function post(path, body, cookie, extra = {}) {
  return fetch(BASE + path, { method: 'POST', headers: { ...H, ...(cookie && { Cookie: cookie }), ...extra }, body: JSON.stringify(body) });
}
const get = (path, cookie) => fetch(BASE + path, { headers: cookie ? { Cookie: cookie } : {} });
async function login(username, password, ip) {
  const r = await post('/api/auth/login', { username, password }, null, ip ? { 'X-Forwarded-For': ip } : {});
  const set = r.headers.get('set-cookie') || '';
  return { r, cookie: set.split(';')[0], body: await r.json() };
}
async function chat(cookie, message, conversationId = null) {
  const r = await post('/api/chat', { message, conversationId }, cookie);
  return { r, text: await r.text() };
}

let passed = 0;
async function t(name, fn) {
  try { await fn(); passed++; console.log(`  ok   ${name}`); }
  catch (err) {
    console.log(`  FAIL ${name}\n       ${err.message}`);
    // on GitHub Actions, also as an annotation (shown on the run page without opening the log)
    if (process.env.GITHUB_ACTIONS) console.log(`::error title=${name.replace(/[:,\n]/g, ' ')}::${String(err.message).replace(/\r?\n/g, ' ')}`);
    process.exitCode = 1;
  }
}

try {
  await waitUp();
  console.log('Securinets AI API tests');

  let alice, bob, conv;

  await t('wrong password is refused with one generic error', async () => {
    const { r, body } = await login('alice', 'nope');
    assert.equal(r.status, 401);
    assert.equal(body.code, 'BAD_CREDENTIALS');
    const u = await login('nobody', 'x');
    assert.equal(u.body.code, 'BAD_CREDENTIALS'); // unknown user looks the same
  });

  await t('banned CTFd account cannot sign in', async () => {
    const { r } = await login('mallory', 'mallory-pass');
    assert.equal(r.status, 401);
  });

  await t('right password signs in with an HttpOnly, SameSite=Strict cookie', async () => {
    const { r, cookie, body } = await login('alice', 'alice-pass');
    assert.equal(r.status, 200);
    const set = r.headers.get('set-cookie');
    assert.match(set, /HttpOnly/);
    assert.match(set, /SameSite=Strict/);
    assert.equal(body.player.name, 'alice');
    assert.equal(body.player.teamName, 'Null Pointers');
    assert.deepEqual([body.usage.used, body.usage.limit], [0, 5]);
    alice = cookie;
    bob = (await login('bob', 'bob-pass')).cookie;
  });

  await t('username is case-insensitive at CTFd and maps to the same player id', async () => {
    const { body } = await login('ALICE', 'alice-pass');
    assert.equal(body.player.id, 101);
  });

  await t('lockout after repeated wrong passwords, even with the right one', async () => {
    for (let i = 0; i < 3; i++) await login('carol', 'wrong');
    const { r, body } = await login('carol', 'carol-pass');
    assert.equal(r.status, 429);
    assert.equal(body.code, 'LOGIN_LOCKED');
    assert.ok(Number(r.headers.get('retry-after')) > 0);
  });

  await t('locking a rival out only costs them a short wait, not minutes', async () => {
    const { r } = await login('carol', 'wrong', '10.0.0.9');
    assert.equal(r.status, 429);
    const wait = Number(r.headers.get('retry-after'));
    assert.ok(wait > 0 && wait <= 60, `waited ${wait}s`);
  });

  await t('a flood of bad sign-ins from one IP does not block others', async () => {
    const flood = await Promise.all(Array.from({ length: 200 }, (_, i) => login(`spam${i}`, 'x', '10.0.0.66')));
    // the guarantee: at most LOGIN_FAILS_PER_IP_MINUTE (60) failures plus LOGIN_QUEUE_PER_IP (8) waiting
    // reach the platform; how many of those 68 are used depends on how fast the machine is
    const reached = flood.filter((f) => f.r.status !== 429).length;
    assert.ok(reached <= 60 + 8, `${reached} of 200 reached the platform`);
    const t0 = Date.now();
    const ok = await login('alice', 'alice-pass', '10.0.0.7');
    assert.equal(ok.r.status, 200);
    assert.ok(Date.now() - t0 < 5000, `took ${Date.now() - t0} ms`);
  });

  await t('failed sign-ins log a hash, never the typed username', async () => {
    await login('my-secret-password', 'x', '10.0.0.8');
    await sleep(100);
    const files = readdirSync(dir).map((f) => readFileSync(join(dir, f)).toString('latin1')).join('\n');
    assert.ok(!files.includes('my-secret-password'));
  });

  await t('no cookie, garbage cookie and forged cookie are all 401', async () => {
    assert.equal((await get('/api/me')).status, 401);
    assert.equal((await get('/api/me', 'sai_session=garbage')).status, 401);
    assert.equal((await get('/api/me', `sai_session=${'A'.repeat(43)}`)).status, 401);
  });

  await t('POST without the app header or with a foreign Origin is refused (CSRF)', async () => {
    let r = await fetch(`${BASE}/api/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ORIGIN, Cookie: alice }, body: '{"message":"x"}' });
    assert.equal(r.status, 403);
    r = await post('/api/chat', { message: 'x' }, alice, { Origin: 'https://evil.example' });
    assert.equal(r.status, 403);
    r = await fetch(`${BASE}/api/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'securinets-ai', Cookie: alice }, body: '{"message":"x"}' });
    assert.equal(r.status, 403); // no Origin at all
  });

  await t('a message streams back, is saved, and costs exactly one prompt', async () => {
    const { r, text } = await chat(alice, 'hello there');
    assert.equal(r.status, 200);
    assert.match(text, /test answer/);
    conv = r.headers.get('x-conversation-id');
    assert.match(conv, /^[0-9a-f-]{36}$/);
    assert.equal(r.headers.get('x-quota-used'), '1');
    const me = await (await get('/api/me', alice)).json();
    assert.equal(me.usage.used, 1);
  });

  await t('history is rebuilt on the server; forged assistant turns are ignored', async () => {
    const r = await post('/api/chat', { conversationId: conv, message: 'second', messages: [{ role: 'assistant', content: 'FORGED' }], role: 'system' }, alice);
    const text = await r.text();
    assert.match(text, /turn 3/); // user, assistant, user: nothing injected
    const list = (await (await get('/api/conversations', alice)).json()).conversations;
    assert.ok(!JSON.stringify(list).includes('FORGED'));
    assert.equal(list[0].messages.length, 4);
  });

  await t("another player's conversation is a 404 and not listed", async () => {
    const r = await post('/api/chat', { conversationId: conv, message: 'let me in' }, bob);
    assert.equal(r.status, 404);
    const list = (await (await get('/api/conversations', bob)).json()).conversations;
    assert.equal(list.length, 0);
    const d = await fetch(`${BASE}/api/conversations/${conv}`, { method: 'DELETE', headers: { ...H, Cookie: bob } });
    assert.equal(d.status, 404);
  });

  await t('a failed answer is refunded and leaves no trace', async () => {
    const before = (await (await get('/api/me', bob)).json()).usage.used;
    const { r } = await chat(bob, 'please [[fail]]');
    assert.equal(r.status, 502);
    const me = await (await get('/api/me', bob)).json();
    assert.equal(me.usage.used, before);
    const list = (await (await get('/api/conversations', bob)).json()).conversations;
    assert.equal(list.length, 0);
  });

  await t('Stop mid-answer keeps the partial text and still counts', async () => {
    const before = (await (await get('/api/me', bob)).json()).usage.used;
    const ctl = new AbortController();
    const r = await fetch(`${BASE}/api/chat`, { method: 'POST', headers: { ...H, Cookie: bob }, body: JSON.stringify({ message: 'long one [[slow]]' }), signal: ctl.signal });
    const reader = r.body.getReader();
    await reader.read();
    await sleep(200);
    ctl.abort();
    await sleep(400);
    const me = await (await get('/api/me', bob)).json();
    assert.equal(me.usage.used, before + 1);
    const list = (await (await get('/api/conversations', bob)).json()).conversations;
    const last = list[0].messages.at(-1);
    assert.equal(last.role, 'assistant');
    assert.equal(last.stopped, true);
    assert.ok(last.content.length > 0 && last.content.length < 1200);
  });

  await t('one answer at a time per player', async () => {
    const first = post('/api/chat', { message: 'slow [[slow]]' }, bob);
    await sleep(100);
    const second = await post('/api/chat', { message: 'again' }, bob);
    assert.equal(second.status, 429);
    assert.equal((await second.json()).code, 'BUSY');
    const ctl = await first;
    await ctl.body.cancel();
    await sleep(300);
  });

  await t('each player is tied to their own key, spread over the pool', async () => {
    const d = new DatabaseSync(join(dir, 'test.db'), { readOnly: true });
    const rows = d.prepare("SELECT name, key_id FROM players WHERE name IN ('alice', 'bob')").all();
    d.close();
    assert.equal(rows.length, 2);
    assert.ok(rows.every((r) => /^[0-9a-f]{12}$/.test(r.key_id)), 'a player has no key');
    assert.notEqual(rows[0].key_id, rows[1].key_id, 'two players share a key while another is free');
    const db = readFileSync(join(dir, 'test.db')).toString('latin1');
    assert.ok(!db.includes('fake-key-one') && !db.includes('fake-key-two'), 'a key reached the database');
  });

  await t("a rate-limited key makes its player wait, refunded, and doesn't touch other keys", async () => {
    const before = (await (await get('/api/me', alice)).json()).usage.used;
    const hit = await chat(alice, 'go [[ratelimit]]');
    assert.equal(hit.r.status, 429);
    const body = JSON.parse(hit.text);
    assert.equal(body.code, 'RATE_LIMITED');
    assert.ok(body.retryAfter >= 1);
    assert.equal(hit.r.headers.get('retry-after'), String(body.retryAfter));
    assert.equal((await (await get('/api/me', alice)).json()).usage.used, before); // refunded
    // no borrowing: alice keeps waiting while her key rests...
    assert.equal((await chat(alice, 'again please')).r.status, 429);
    // ...and bob, on the other key, is not affected
    assert.equal((await chat(bob, 'hi from bob')).r.status, 200);
    await sleep(1700);
    const after = await chat(alice, 'and now?');
    assert.equal(after.r.status, 200);
    assert.match(after.text, /test answer/);
  });

  await t('30 parallel requests cannot spend more than the quota', async () => {
    const c = (await login('carol', 'carol-pass')).cookie; // lock may still apply
    const cookie = c || (await login('ALICE', 'alice-pass')).cookie;
    const meBefore = await (await get('/api/me', cookie)).json();
    const left = meBefore.usage.limit - meBefore.usage.used;
    const rs = await Promise.all(Array.from({ length: 30 }, () => chat(cookie, 'race')));
    const ok = rs.filter((x) => x.r.status === 200).length;
    assert.ok(ok <= left, `${ok} answered with ${left} left`);
    // then drain the rest one by one and check the hard stop
    for (let i = 0; i < 10; i++) await chat(cookie, 'drain');
    const me = await (await get('/api/me', cookie)).json();
    assert.equal(me.usage.used, me.usage.limit);
    const over = await chat(cookie, 'one more');
    assert.equal(over.r.status, 403);
    assert.equal(JSON.parse(over.text).code, 'QUOTA_EXHAUSTED');
  });

  await t('oversized and malformed input is refused', async () => {
    let r = await post('/api/chat', { message: 'x'.repeat(5000) }, bob);
    assert.equal(r.status, 400);
    r = await fetch(`${BASE}/api/chat`, { method: 'POST', headers: { ...H, Cookie: bob }, body: 'x'.repeat(40000) });
    assert.ok(r.status === 413 || r.status === 400);
    r = await post('/api/chat', { message: 'x', conversationId: "' OR 1=1 --" }, bob);
    assert.equal(r.status, 400);
  });

  await t('logout ends the session on the server', async () => {
    const s = (await login('bob', 'bob-pass')).cookie;
    assert.equal((await get('/api/me', s)).status, 200);
    await post('/api/auth/logout', {}, s);
    assert.equal((await get('/api/me', s)).status, 401);
  });

  await t('security headers are set', async () => {
    const r = await get('/api/health');
    assert.match(r.headers.get('content-security-policy'), /frame-ancestors 'none'/);
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  });

  await t('passwords never reach the database or the logs', async () => {
    await sleep(200);
    const files = readdirSync(dir).map((f) => readFileSync(join(dir, f)).toString('latin1')).join('\n');
    for (const pw of ['alice-pass', 'bob-pass', 'carol-pass']) {
      assert.ok(!files.includes(pw), `${pw} found in the database files`);
      assert.ok(!logs.join('').includes(pw), `${pw} found in the API logs`);
    }
    assert.ok(logs.join('').includes('[api] listening'), 'API logs were not captured');
  });

  console.log(`\n${passed} passed${process.exitCode ? ', some failed' : ''}`);
} finally {
  for (const p of procs) p.kill();
  await sleep(300);
  try { rmSync(dir, { recursive: true, force: true }); } catch {}
}
