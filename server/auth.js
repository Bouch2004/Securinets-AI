// Sessions (random id in an HttpOnly cookie, only its hash stored) and login brute-force limits.
import { createHash, randomBytes } from 'node:crypto';
import { config } from './config.js';
import { db } from './db.js';
import { parseCookies } from './http.js';

export const COOKIE = config.cookieSecure ? '__Host-sai_session' : 'sai_session';
const hash = (v) => createHash('sha256').update(v).digest('hex');

const insertSession = db.prepare('INSERT INTO sessions (token_hash, player_id, created_at, expires_at, last_seen_at) VALUES (?, ?, ?, ?, ?)');
const trimSessions = db.prepare(`DELETE FROM sessions WHERE player_id = ? AND token_hash NOT IN (
  SELECT token_hash FROM sessions WHERE player_id = ? ORDER BY created_at DESC LIMIT ?)`);
const findSession = db.prepare(`SELECT s.token_hash, s.last_seen_at, p.* FROM sessions s JOIN players p ON p.id = s.player_id
  WHERE s.token_hash = ? AND s.expires_at > ? AND p.disabled = 0`);
const touchSession = db.prepare('UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?');
const deleteSession = db.prepare('DELETE FROM sessions WHERE token_hash = ?');
const purge = db.prepare('DELETE FROM sessions WHERE expires_at <= ?');

export function createSession(playerId) {
  const token = randomBytes(32).toString('base64url');
  const now = Date.now();
  insertSession.run(hash(token), playerId, now, now + config.sessionHours * 3600_000, now);
  trimSessions.run(playerId, playerId, config.maxSessionsPerPlayer);
  return token;
}

export function sessionCookie(token) {
  const parts = [`${COOKIE}=${token}`, 'Path=/', 'HttpOnly', 'SameSite=Strict', `Max-Age=${config.sessionHours * 3600}`];
  if (config.cookieSecure) parts.push('Secure');
  return parts.join('; ');
}
export function clearCookie() {
  return `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${config.cookieSecure ? '; Secure' : ''}`;
}

/** The signed-in player for this request, or null. */
export function currentPlayer(req) {
  const token = parseCookies(req)[COOKIE];
  if (!token || token.length > 100) return null;
  const h = hash(token);
  const now = Date.now();
  const row = findSession.get(h, now);
  if (!row) return null;
  if (now - row.last_seen_at > 60_000) touchSession.run(now, h);
  return { ...row, sessionHash: h };
}

export function endSession(sessionHash) {
  deleteSession.run(sessionHash);
}

setInterval(() => purge.run(Date.now()), 10 * 60_000).unref();

/* ---- sign-in limits (in memory: one process) ------------------------------------------- */
// Built so that nobody can lock other people out: the whole venue shares one IP, and usernames are
// public on the scoreboard. So: short, growing backoffs instead of long locks, a per-IP rate rather
// than a per-IP lockout, and a bounded queue in front of the CTF platform.
const users = new Map(); // username -> { fails, last, until }
const ipFails = new Map(); // ip -> [timestamps of failures in the last minute]
const inFlightByIp = new Map();
let inFlight = 0;

/** Seconds until this username / IP may try again, or 0. */
export function loginBlockedFor(username, ip) {
  const now = Date.now();
  const u = users.get(username);
  if (u && u.until > now) return Math.ceil((u.until - now) / 1000);
  const recent = (ipFails.get(ip) || []).filter((t) => now - t < 60_000);
  if (recent.length >= config.login.perIpPerMinute) return Math.ceil((recent[0] + 60_000 - now) / 1000);
  return 0;
}

/** Reserve a place in the queue to the CTF platform; returns a release function, or null if full. */
export function enterLoginQueue(ip) {
  const mine = inFlightByIp.get(ip) || 0;
  if (inFlight >= config.login.queueMax || mine >= config.login.queuePerIp) return null;
  inFlight++;
  inFlightByIp.set(ip, mine + 1);
  let done = false;
  return () => {
    if (done) return;
    done = true;
    inFlight--;
    const n = (inFlightByIp.get(ip) || 1) - 1;
    if (n > 0) inFlightByIp.set(ip, n); else inFlightByIp.delete(ip);
  };
}

export function recordLoginFailure(username, ip) {
  const now = Date.now();
  let u = users.get(username);
  if (!u || now - u.last > config.login.lockMinutes * 60_000) u = { fails: 0, last: now, until: 0 };
  u.fails++;
  u.last = now;
  const over = u.fails - config.login.perUserFails;
  // 5 wrong tries: 30 s, then 60 s, 120 s ... up to 5 minutes
  if (over >= 0) u.until = now + Math.min(config.login.maxBackoffSeconds, config.login.backoffSeconds * 2 ** over) * 1000;
  users.set(username, u);
  const list = (ipFails.get(ip) || []).filter((t) => now - t < 60_000);
  list.push(now);
  ipFails.set(ip, list);
}

export function recordLoginSuccess(username) {
  users.delete(username);
}

setInterval(() => {
  const now = Date.now();
  for (const [k, u] of users) if (u.until <= now && now - u.last > config.login.lockMinutes * 60_000) users.delete(k);
  for (const [k, list] of ipFails) if (!list.some((t) => now - t < 60_000)) ipFails.delete(k);
}, 60_000).unref();
