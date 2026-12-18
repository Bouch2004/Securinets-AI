/*
 * Checks a player's CTF platform (CTFd) username and password, without any CTFd plugin.
 *
 * The server does what a browser does, then forgets everything:
 *   1. GET  /login                  → session cookie + the form's CSRF nonce
 *   2. POST /login (name, password, nonce)  → a redirect means the password was right
 *   3. GET  /api/v1/users/me        → the player's CTFd id and name (403 if banned)
 *      GET  /api/v1/teams/me        → their team, if they have one
 *   4. GET  /logout                 → ends that CTFd session
 *
 * The password is only ever in memory for this one call. It is never stored, logged or echoed.
 * This is the one file to swap if the platform changes (another CTFd version, or a plugin).
 */
import { config } from './config.js';

export class CtfdUnavailable extends Error {}

let nextSlot = 0;
// CTFd limits POST /login per IP and every login comes from this server, so space them out
async function takeSlot() {
  const now = Date.now();
  const at = Math.max(now, nextSlot);
  nextSlot = at + config.ctfd.minGapMs;
  if (at > now) await new Promise((r) => setTimeout(r, at - now));
}

function makeClient() {
  const jar = new Map();
  const base = config.ctfd.url;
  const store = (res) => {
    for (const c of res.headers.getSetCookie?.() || []) {
      const [pair] = c.split(';');
      const eq = pair.indexOf('=');
      if (eq > 0) jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
    }
  };
  return async function request(path, opts = {}) {
    const headers = {
      'User-Agent': 'securinets-ai-login/1.0',
      Accept: opts.accept || 'text/html,application/json',
      ...(jar.size && { Cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') }),
      ...opts.headers,
    };
    let res;
    try {
      res = await fetch(base + path, {
        method: opts.method || 'GET',
        headers,
        body: opts.body,
        redirect: 'manual',
        signal: AbortSignal.timeout(config.ctfd.timeoutMs),
      });
    } catch {
      throw new CtfdUnavailable('CTFd did not answer');
    }
    store(res);
    return res;
  };
}

const NONCE_PATTERNS = [
  /<input[^>]*name=["']nonce["'][^>]*value=["']([^"']+)["']/i,
  /<input[^>]*value=["']([^"']+)["'][^>]*name=["']nonce["']/i,
  /csrfNonce['"]?\s*[:=]\s*["']([^"']+)["']/,
];

/** @returns {Promise<null | {id:number, name:string, teamId:number|null, teamName:string|null}>} */
export async function verifyCtfdLogin(username, password) {
  if (!config.ctfd.url) throw new CtfdUnavailable('CTFD_URL is not set');
  const request = makeClient();

  const page = await request('/login');
  if (page.status >= 500) throw new CtfdUnavailable(`CTFd /login answered ${page.status}`);
  const html = await page.text();
  const nonce = NONCE_PATTERNS.map((re) => html.match(re)?.[1]).find(Boolean);
  if (!nonce) throw new CtfdUnavailable('No login form nonce on CTFd /login');

  await takeSlot();
  const form = new URLSearchParams({ name: username, password, nonce, _submit: 'Submit' });
  const post = await request('/login', {
    method: 'POST',
    body: form.toString(),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  });
  await post.arrayBuffer().catch(() => {});
  if (post.status === 429) throw new CtfdUnavailable('CTFd rate-limited the login');
  if (post.status >= 500) throw new CtfdUnavailable(`CTFd login answered ${post.status}`);
  // CTFd re-renders the form (200) on a wrong password and redirects on success
  if (post.status < 300 || post.status >= 400) return null;

  try {
    const me = await request('/api/v1/users/me', { accept: 'application/json' });
    if (me.status === 401 || me.status === 403) return null; // banned, hidden or not really signed in
    if (!me.ok) throw new CtfdUnavailable(`CTFd users/me answered ${me.status}`);
    const user = (await me.json())?.data;
    if (!user || !Number.isInteger(user.id)) return null;

    let teamId = Number.isInteger(user.team_id) ? user.team_id : null;
    let teamName = null;
    if (teamId) {
      const t = await request('/api/v1/teams/me', { accept: 'application/json' });
      if (t.ok) teamName = (await t.json().catch(() => null))?.data?.name ?? null;
      else await t.arrayBuffer().catch(() => {});
    }
    if (config.ctfd.requireTeam && !teamId) return null;
    return { id: user.id, name: String(user.name || `player ${user.id}`).slice(0, 128), teamId, teamName: teamName && String(teamName).slice(0, 128) };
  } finally {
    request('/logout').then((r) => r.arrayBuffer()).catch(() => {});
  }
}
