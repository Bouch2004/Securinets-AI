/*
 * A tiny stand-in for CTFd, for local development and tests only. It imitates the four endpoints
 * the login check uses (GET/POST /login, /api/v1/users/me, /api/v1/teams/me, /logout).
 *
 *   node server/dev/mockCtfd.js        → http://127.0.0.1:8000
 *
 * Test accounts (username / password):
 *   alice / alice-pass    team "Null Pointers"
 *   bob   / bob-pass      team "Null Pointers"
 *   carol / carol-pass    no team
 *   mallory / mallory-pass   banned
 */
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';

const USERS = [
  { id: 101, name: 'alice', password: 'alice-pass', team_id: 7 },
  { id: 102, name: 'bob', password: 'bob-pass', team_id: 7 },
  { id: 103, name: 'carol', password: 'carol-pass', team_id: null },
  { id: 104, name: 'mallory', password: 'mallory-pass', team_id: 8, banned: true },
];
const TEAMS = { 7: 'Null Pointers', 8: 'Bad Actors' };
const sessions = new Map(); // sid -> { nonce, userId }

const port = Number(process.env.MOCK_CTFD_PORT || 8000);

function session(req, res) {
  const sid = /(?:^|;\s*)session=([^;]+)/.exec(req.headers.cookie || '')?.[1];
  if (sid && sessions.has(sid)) return [sid, sessions.get(sid)];
  const fresh = randomBytes(16).toString('hex');
  const s = { nonce: randomBytes(32).toString('hex'), userId: null };
  sessions.set(fresh, s);
  res.setHeader('Set-Cookie', `session=${fresh}; HttpOnly; Path=/; SameSite=Lax`);
  return [fresh, s];
}

const body = (req) => new Promise((r) => { let d = ''; req.on('data', (c) => (d += c)); req.on('end', () => r(d)); });

createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const [sid, s] = session(req, res);

  if (url.pathname === '/login' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    return res.end(`<html><script>window.init = {'csrfNonce': "${s.nonce}"}</script>
      <form method="post"><input id="name" name="name"><input id="password" name="password" type="password">
      <input id="nonce" name="nonce" type="hidden" value="${s.nonce}"></form></html>`);
  }
  if (url.pathname === '/login' && req.method === 'POST') {
    const f = new URLSearchParams(await body(req));
    if (f.get('nonce') !== s.nonce) { res.writeHead(403); return res.end('bad nonce'); }
    const u = USERS.find((x) => x.name.toLowerCase() === (f.get('name') || '').toLowerCase() && x.password === f.get('password'));
    if (!u) { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end('Your username or password is incorrect'); }
    // CTFd regenerates the session on login
    sessions.delete(sid);
    const nsid = randomBytes(16).toString('hex');
    sessions.set(nsid, { nonce: randomBytes(32).toString('hex'), userId: u.id });
    res.writeHead(302, { Location: '/challenges', 'Set-Cookie': `session=${nsid}; HttpOnly; Path=/; SameSite=Lax` });
    return res.end();
  }
  if (url.pathname === '/logout') {
    sessions.delete(sid);
    res.writeHead(302, { Location: '/' });
    return res.end();
  }
  if (url.pathname === '/api/v1/users/me' || url.pathname === '/api/v1/teams/me') {
    const u = USERS.find((x) => x.id === s.userId);
    if (!u) { res.writeHead(401, { 'Content-Type': 'application/json' }); return res.end('{"success":false}'); }
    if (u.banned) { res.writeHead(403, { 'Content-Type': 'text/html' }); return res.end('You have been banned'); }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (url.pathname.includes('teams')) return res.end(JSON.stringify({ success: true, data: { id: u.team_id, name: TEAMS[u.team_id] } }));
    return res.end(JSON.stringify({ success: true, data: { id: u.id, name: u.name, team_id: u.team_id } }));
  }
  res.writeHead(404);
  res.end();
}).listen(port, '127.0.0.1', () => console.log(`[mock-ctfd] http://127.0.0.1:${port}  (alice/alice-pass, bob/bob-pass, carol/carol-pass, mallory = banned)`));
