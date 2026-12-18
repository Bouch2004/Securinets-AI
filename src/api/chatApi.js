/**
 * ─────────────────────────────────────────────────────────────────────────
 *  Securinets AI — client API
 * ─────────────────────────────────────────────────────────────────────────
 *  The only place the UI talks to the server (server/app.js). The server owns everything that
 *  matters: who you are (an HttpOnly session cookie), your quota and your chats.
 *
 *    getSession()                 -> { player, usage } | null
 *    login(username, password)    -> { player, usage }      (the CTF platform account)
 *    logout()
 *    listConversations()          -> Conversation[]
 *    sendMessage({ conversationId, message, onStart, onToken, signal })
 *
 *  Any 401 fires the 'sai:signed-out' window event, and the app goes back to the login screen.
 */

export const ERROR_CODES = {
  QUOTA_EXHAUSTED: 'QUOTA_EXHAUSTED',
  COOLDOWN: 'COOLDOWN',
  BUSY: 'BUSY',
  RATE_LIMITED: 'RATE_LIMITED',
  AI_UNAVAILABLE: 'AI_UNAVAILABLE',
  ABORTED: 'ABORTED',
  SIGNED_OUT: 'SIGNED_OUT',
};

export class ChatError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.code = code;
    Object.assign(this, extra);
  }
}

const HEADERS = { 'X-Requested-With': 'securinets-ai' };

function signedOut() {
  window.dispatchEvent(new Event('sai:signed-out'));
  return new ChatError(ERROR_CODES.SIGNED_OUT, 'Your session ended. Sign in again.');
}

async function call(path, { method = 'GET', body, signal } = {}) {
  let res;
  try {
    res = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers: body ? { ...HEADERS, 'Content-Type': 'application/json' } : HEADERS,
      body: body ? JSON.stringify(body) : undefined,
      signal,
    });
  } catch {
    if (signal?.aborted) throw new ChatError(ERROR_CODES.ABORTED, 'Aborted');
    throw new ChatError(ERROR_CODES.AI_UNAVAILABLE, 'Could not reach the server. Check your connection.');
  }
  return res;
}

const json = (res) => res.json().catch(() => ({}));

/* ───────────────────────────── Preview presets (development only) ───────────────────────────── */
// `?state=low` etc. in `npm run dev` previews UI states in memory. Production builds ignore them.
export const PRESETS = {
  normal: { used: null, cooldown: 0, down: false },
  low: { used: 17, cooldown: 0, down: false },
  exhausted: { used: 20, cooldown: 0, down: false },
  cooldown: { used: null, cooldown: 45, down: false },
  unavailable: { used: null, cooldown: 0, down: true },
};
export function presetFromUrl() {
  if (!import.meta.env.DEV) return null;
  const name = new URLSearchParams(location.search).get('state');
  return PRESETS[name] ? name : null;
}

/* ───────────────────────────── Auth ───────────────────────────── */

export async function getSession() {
  const res = await call('/api/me');
  if (res.status === 401) return null;
  if (!res.ok) throw new ChatError(ERROR_CODES.AI_UNAVAILABLE, 'The server is not answering. Try again in a moment.');
  return json(res);
}

const LOGIN_ERRORS = {
  BAD_CREDENTIALS: 'Wrong username or password. Use your CTF platform account.',
  MISSING_FIELDS: 'Enter your username and password.',
  DISABLED: 'This account can’t use the assistant. Talk to an organizer.',
  PLATFORM_DOWN: 'The CTF platform isn’t answering, so we can’t check your password. Try again in a minute.',
  CSRF: 'This page is out of date. Reload it and try again.',
};

export async function login(username, password) {
  const res = await call('/api/auth/login', { method: 'POST', body: { username, password } });
  if (res.ok) return json(res);
  const body = await json(res);
  if (body.code === 'LOGIN_LOCKED') {
    const sec = body.retryAfter || 30;
    const wait = sec < 90 ? `${sec} seconds` : `${Math.ceil(sec / 60)} minutes`;
    throw new Error(`Too many wrong tries. Wait ${wait} and try again.`);
  }
  if (body.code === 'LOGIN_BUSY') throw new Error('Lots of people are signing in right now. Try again in a few seconds.');
  throw new Error(LOGIN_ERRORS[body.code] || 'Sign-in failed. Try again in a moment.');
}

export async function logout() {
  await call('/api/auth/logout', { method: 'POST', body: {} }).catch(() => {});
}

/* ───────────────────────────── Conversations ──────────────────────────── */

export async function listConversations() {
  const res = await call('/api/conversations');
  if (res.status === 401) throw signedOut();
  if (!res.ok) throw new ChatError(ERROR_CODES.AI_UNAVAILABLE, 'Could not load your chats.');
  return (await json(res)).conversations || [];
}

/* ───────────────────────────── Chat ───────────────────────────── */

/**
 * Ask a question and stream the answer. Only the new message is sent: the server rebuilds the
 * conversation from its own copy.
 * @param {object} opts
 * @param {string|null} opts.conversationId  null starts a new conversation
 * @param {string} opts.message
 * @param {(meta:{conversationId:string, used:number, limit:number, cooldownSeconds:number})=>void} opts.onStart
 *        called once the first words arrive (the prompt is counted from then on)
 * @param {(chunk:string)=>void} opts.onToken
 * @param {AbortSignal} [opts.signal]  the Stop button
 */
export async function sendMessage({ conversationId, message, onStart, onToken, signal }) {
  const res = await call('/api/chat', { method: 'POST', body: { conversationId, message }, signal });

  if (!res.ok) {
    const body = await json(res);
    if (res.status === 401) throw signedOut();
    if (body.code === 'QUOTA_EXHAUSTED') throw new ChatError(ERROR_CODES.QUOTA_EXHAUSTED, 'No prompts left.', { usage: body.usage });
    if (body.code === 'COOLDOWN') throw new ChatError(ERROR_CODES.COOLDOWN, 'Wait a moment.', { retryAfter: body.retryAfter ?? 10 });
    if (body.code === 'RATE_LIMITED') throw new ChatError(ERROR_CODES.RATE_LIMITED, 'Your AI key is at its limit.', { retryAfter: body.retryAfter ?? 60 });
    if (body.code === 'BUSY') throw new ChatError(ERROR_CODES.BUSY, 'An answer is already on its way in another tab.');
    if (body.code === 'TOO_LONG') throw new ChatError(ERROR_CODES.AI_UNAVAILABLE, `That’s too long. Keep it under ${body.max ?? 4000} characters.`);
    if (body.code === 'NOT_FOUND') throw new ChatError(ERROR_CODES.AI_UNAVAILABLE, 'That chat no longer exists. Start a new one.');
    if (body.code === 'CSRF') throw new ChatError(ERROR_CODES.AI_UNAVAILABLE, 'This page is out of date. Reload it.');
    throw new ChatError(ERROR_CODES.AI_UNAVAILABLE, 'The model did not respond.');
  }

  onStart?.({
    conversationId: res.headers.get('X-Conversation-Id'),
    used: Number(res.headers.get('X-Quota-Used')),
    limit: Number(res.headers.get('X-Quota-Limit')),
    cooldownSeconds: Number(res.headers.get('X-Cooldown-Seconds')) || 0,
  });

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let content = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      const chunk = decoder.decode(value, { stream: true });
      if (chunk) {
        content += chunk;
        onToken(chunk);
      }
    }
  } catch {
    if (signal?.aborted) throw new ChatError(ERROR_CODES.ABORTED, 'Aborted');
    throw new ChatError(ERROR_CODES.AI_UNAVAILABLE, 'The answer was cut off.', { partial: true });
  }
  return { content };
}
