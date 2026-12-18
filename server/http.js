// Small HTTP helpers: JSON bodies with a size cap, cookies, security headers, static files.
import { createReadStream, statSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';
import { config } from './config.js';

export class HttpError extends Error {
  constructor(status, code, extra = {}) {
    super(code);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

export const SECURITY_HEADERS = {
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; connect-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
};

export function sendJson(res, status, body, headers = {}) {
  const data = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(data);
}

export function readJson(req, limit = 32 * 1024) {
  return new Promise((resolveBody, reject) => {
    const type = req.headers['content-type'] || '';
    if (!type.startsWith('application/json')) return reject(new HttpError(415, 'BAD_CONTENT_TYPE'));
    if (Number(req.headers['content-length']) > limit) {
      req.resume(); // drain it, then answer 413 instead of resetting the connection
      return reject(new HttpError(413, 'TOO_LARGE'));
    }
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new HttpError(413, 'TOO_LARGE'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => {
      try {
        const v = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error();
        resolveBody(v);
      } catch {
        reject(new HttpError(400, 'BAD_JSON'));
      }
    });
    req.on('error', () => reject(new HttpError(400, 'BAD_BODY')));
  });
}

export function parseCookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0) out[part.slice(0, eq).trim()] = part.slice(eq + 1).trim();
  }
  return out;
}

export function clientIp(req) {
  if (config.trustProxy) {
    // the proxy in front (Caddy) appends the address it saw; take the last one
    const xff = String(req.headers['x-forwarded-for'] || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (xff.length) return xff[xff.length - 1];
  }
  return req.socket.remoteAddress || 'unknown';
}

/** CSRF: every write must come from our own page. */
export function checkWriteOrigin(req) {
  if (req.headers['x-requested-with'] !== 'securinets-ai') throw new HttpError(403, 'CSRF');
  const origin = req.headers.origin;
  if (!origin || !config.origins.includes(origin)) throw new HttpError(403, 'CSRF');
}

/* ---- static files (the React build), only when STATIC_DIR is set ---------------------- */
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.txt': 'text/plain; charset=utf-8', '.webmanifest': 'application/manifest+json',
};

export function serveStatic(req, res, pathname) {
  const root = config.staticDir;
  if (!root || (req.method !== 'GET' && req.method !== 'HEAD')) return false;
  let rel;
  try { rel = decodeURIComponent(pathname); } catch { return false; }
  let file = resolve(join(root, rel));
  if (file !== root && !file.startsWith(root + sep)) return false;
  let st;
  try { st = statSync(file); if (st.isDirectory()) throw new Error(); } catch {
    if (extname(rel)) return false; // a missing asset is a 404, not the app
    file = join(root, 'index.html'); // client-side route
    try { st = statSync(file); } catch { return false; }
  }
  const immutable = rel.startsWith('/assets/');
  res.writeHead(200, {
    'Content-Type': TYPES[extname(file)] || 'application/octet-stream',
    'Content-Length': st.size,
    'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
  });
  if (req.method === 'HEAD') return res.end(), true;
  createReadStream(file).pipe(res);
  return true;
}
