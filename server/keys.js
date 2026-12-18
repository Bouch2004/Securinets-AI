/*
 * One Gemini key per player.
 *
 * Every player is tied to one key from the pool (players.key_id) the first time they ask something,
 * picking the key with the fewest players on it. With more players than keys, a key is shared by
 * a few players, but always the same few: one player's heavy use can only slow down their key-mates.
 *
 * A key that Google rate-limits (HTTP 429) rests, per model, until Google says it may be used again.
 * Its players wait out that time (RATE_LIMITED, with the seconds to wait); they do not borrow
 * another player's key. A key Google rejects (401/403: revoked or wrong) is taken out of use
 * and its players are moved to another key on their next prompt.
 *
 * The stored key_id is a short sha256 of the key, so the database never holds the key itself.
 */
import { createHash } from 'node:crypto';
import { config } from './config.js';
import { db } from './db.js';

export const pool = config.llm.keys.map((key, i) => ({
  key,
  id: createHash('sha256').update(key).digest('hex').slice(0, 12),
  label: `key#${i + 1}`,
  rest: new Map(), // model -> time it may be used again
  deadUntil: 0,
}));
const byId = new Map(pool.map((k) => [k.id, k]));

const getKeyId = db.prepare('SELECT key_id FROM players WHERE id = ?');
const setKeyId = db.prepare('UPDATE players SET key_id = ? WHERE id = ?');
const loadByKey = db.prepare('SELECT key_id, COUNT(*) AS n FROM players WHERE key_id IS NOT NULL GROUP BY key_id');

const alive = (k, now = Date.now()) => k.deadUntil <= now;

/** The player's own key, assigning one (the least shared live key) if they have none yet. */
export function keyFor(playerId) {
  if (!pool.length) return null;
  const mine = byId.get(getKeyId.get(playerId)?.key_id);
  if (mine && alive(mine)) return mine;
  const load = new Map(loadByKey.all().map((r) => [r.key_id, r.n]));
  let best = null;
  for (const k of pool) {
    if (!alive(k)) continue;
    if (!best || (load.get(k.id) || 0) < (load.get(best.id) || 0)) best = k;
  }
  if (best) setKeyId.run(best.id, playerId);
  return best;
}

/** Milliseconds until this key may be used with this model again (0: now). */
export function restLeft(k, model, now = Date.now()) {
  return Math.max(0, (k.rest.get(model) || 0) - now);
}

export function rateLimited(k, model, ms) {
  k.rest.set(model, Date.now() + ms);
}

export function rejected(k) {
  k.deadUntil = Date.now() + config.llm.keyCooldownMs * 10;
}

/** Counts only: never the keys. */
export function keyHealth() {
  const now = Date.now();
  return {
    total: pool.length,
    resting: pool.filter((k) => [...k.rest.values()].some((t) => t > now)).length,
    rejected: pool.filter((k) => !alive(k, now)).length,
  };
}

/** For the admin tool: label, short id, players on it. */
export function keyTable() {
  const load = new Map(loadByKey.all().map((r) => [r.key_id, r.n]));
  return pool.map((k) => ({ key: k.label, id: k.id, players: load.get(k.id) || 0 }));
}
