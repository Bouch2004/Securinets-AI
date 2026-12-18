// All settings come from environment variables (see .env.example and deploy/.env.example). Nothing secret has a default.
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

const env = process.env;
const num = (v, d) => (v === undefined || v === '' ? d : Number(v));
const bool = (v, d) => (v === undefined || v === '' ? d : /^(1|true|yes|on)$/i.test(v));
const list = (v) => (v || '').split(',').map((s) => s.trim()).filter(Boolean);

const production = env.NODE_ENV === 'production';

function loadKeys() {
  const keys = [...list(env.GEMINI_API_KEYS), ...list(env.GEMINI_API_KEY)];
  // one key per line, for Docker secrets: the file never ends up in an image or a log
  // default: the repo's deploy/secrets/gemini_keys.txt (set GEMINI_API_KEYS_FILE= to turn it off)
  const file = env.GEMINI_API_KEYS_FILE ?? './deploy/secrets/gemini_keys.txt';
  if (file && existsSync(file)) {
    for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
      const k = line.trim();
      if (k && !k.startsWith('#')) keys.push(k);
    }
  }
  return [...new Set(keys)];
}

export const config = {
  production,
  host: env.HOST || '127.0.0.1',
  port: num(env.PORT, 8787),
  // origins allowed to POST (CSRF check). In dev the Vite server on 5173.
  origins: list(env.PUBLIC_ORIGIN).length ? list(env.PUBLIC_ORIGIN) : ['http://localhost:5173', 'http://127.0.0.1:5173', 'http://localhost:4173'],
  cookieSecure: bool(env.COOKIE_SECURE, production),
  trustProxy: bool(env.TRUST_PROXY, false),
  dbPath: resolve(env.DB_PATH || './data/securinets-ai.db'),
  staticDir: env.STATIC_DIR ? resolve(env.STATIC_DIR) : null,

  // 'ctfd': check usernames and passwords with the CTF platform. 'local': test accounts in ACCOUNTS_FILE.
  authMode: env.AUTH_MODE === 'local' ? 'local' : 'ctfd',
  accountsFile: resolve(env.ACCOUNTS_FILE || './data/accounts.json'),

  sessionHours: num(env.SESSION_HOURS, 24),
  maxSessionsPerPlayer: num(env.MAX_SESSIONS_PER_PLAYER, 3),

  ctfd: {
    url: (env.CTFD_URL || '').replace(/\/+$/, ''),
    timeoutMs: num(env.CTFD_TIMEOUT_MS, 10000),
    // CTFd rate-limits POST /login per IP, and every login comes from this server's IP
    minGapMs: num(env.CTFD_LOGIN_GAP_MS, 600),
    requireTeam: bool(env.CTFD_REQUIRE_TEAM, false),
  },

  login: {
    perUserFails: num(env.LOGIN_FAILS_PER_USER, 5), // then a short wait that doubles each time
    backoffSeconds: num(env.LOGIN_BACKOFF_SECONDS, 30),
    maxBackoffSeconds: num(env.LOGIN_MAX_BACKOFF_SECONDS, 300),
    lockMinutes: num(env.LOGIN_FORGET_MINUTES, 15), // failures older than this are forgotten
    perIpPerMinute: num(env.LOGIN_FAILS_PER_IP_MINUTE, 60), // a rate, not a lockout: the venue shares one IP
    queueMax: num(env.LOGIN_QUEUE_MAX, 20), // sign-ins waiting on the CTF platform, in total
    queuePerIp: num(env.LOGIN_QUEUE_PER_IP, 8),
  },

  quota: num(env.QUOTA, 20),
  cooldownSeconds: num(env.COOLDOWN_SECONDS, 10),
  maxInputChars: num(env.MAX_INPUT_CHARS, 4000),
  historyMessages: num(env.HISTORY_MESSAGES, 12),

  llm: {
    mode: env.LLM_MODE || 'gemini', // 'gemini' | 'fake' (tests: canned answers, no key used)
    keys: loadKeys(),
    models: list(env.GEMINI_MODELS).length ? list(env.GEMINI_MODELS) : ['gemini-3-flash-preview', 'gemini-3.1-flash-lite'],
    firstByteMs: num(env.LLM_FIRST_BYTE_MS, 15000),
    answerMs: num(env.LLM_ANSWER_MS, 90000),
    maxOutputTokens: num(env.LLM_MAX_OUTPUT_TOKENS, 2048),
    concurrency: num(env.LLM_CONCURRENCY, 20),
    queueMax: num(env.LLM_QUEUE_MAX, 60),
    keyCooldownMs: num(env.LLM_KEY_COOLDOWN_MS, 60000),
  },
};

export function checkConfig() {
  const problems = [];
  if (config.authMode === 'ctfd' && !config.ctfd.url) problems.push('CTFD_URL is not set: nobody can sign in.');
  else if (config.authMode === 'ctfd' && config.production && !config.ctfd.url.startsWith('https://')) problems.push('CTFD_URL must be https:// in production (passwords travel over it).');
  if (config.llm.mode === 'gemini' && !config.llm.keys.length) problems.push('No Gemini key: set GEMINI_API_KEYS or GEMINI_API_KEYS_FILE.');
  if (config.production && !config.cookieSecure) problems.push('COOKIE_SECURE is off in production.');
  if (config.production && !list(env.PUBLIC_ORIGIN).length) problems.push('PUBLIC_ORIGIN is not set in production.');
  return problems;
}
