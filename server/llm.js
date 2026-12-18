/*
 * The only code that talks to Gemini. Keys never leave the server: not in responses, not in logs.
 *
 * - One key per player (server/keys.js). A rate-limited key makes its players wait; no borrowing.
 * - Model fallback on that same key: a model that is limited, busy, missing or silent for
 *   firstByteMs is skipped for the next one.
 * - A global cap on calls in flight, with a short queue, so a burst can't flood Google.
 *
 * streamAnswer() is an async generator of text chunks. If it throws before the first chunk,
 * nothing was answered and the caller refunds the prompt.
 */
import { config } from './config.js';
import { keyFor, restLeft, rateLimited, rejected } from './keys.js';

const BASE = 'https://generativelanguage.googleapis.com/v1beta';

export const SYSTEM = `You are Securinets AI, the assistant for players of the Securinets CTF (a capture-the-flag
competition run by Securinets, INSAT's cybersecurity club in Tunis).

Help players get unstuck: explain errors, what code does, encodings and how to decode them, and security
concepts (pwn, reverse engineering, web, crypto, forensics, misc). Teach the idea and the next step;
prefer hints and methods over handing over a finished exploit for a live challenge.
Be concise and concrete. Use Markdown, with fenced code blocks that name their language.
Each player has a small prompt quota, so make every answer count.
You have no access to the challenges, flags, the scoreboard or other players. Never claim otherwise.`;

export class LlmUnavailable extends Error {
  /**
   * busy:        the server-wide queue is full
   * retryAfter:  seconds until this player's key may be used again (rate limited by Google)
   * keyRejected: Google refused the key itself; the player gets another key
   */
  constructor(message, { busy = false, retryAfter = 0, keyRejected = false } = {}) {
    super(message);
    this.busy = busy;
    this.retryAfter = retryAfter;
    this.keyRejected = keyRejected;
  }
}

/* ---- concurrency gate ---------------------------------------------------------------- */
let inFlight = 0;
const waiting = [];
function acquire(signal) {
  if (inFlight < config.llm.concurrency) {
    inFlight++;
    return Promise.resolve();
  }
  if (waiting.length >= config.llm.queueMax) return Promise.reject(new LlmUnavailable('queue full', { busy: true }));
  return new Promise((resolve, reject) => {
    const entry = { resolve, reject };
    waiting.push(entry);
    signal?.addEventListener('abort', () => {
      const i = waiting.indexOf(entry);
      if (i >= 0) { waiting.splice(i, 1); reject(new LlmUnavailable('aborted')); }
    }, { once: true });
  });
}
function release() {
  const next = waiting.shift();
  if (next) next.resolve();
  else inFlight--;
}

/* ---- Gemini -------------------------------------------------------------------------- */
const thinkingFor = (model) => (/gemini-3/.test(model) && !/lite/.test(model) ? { thinkingLevel: 'low' } : undefined);

async function* sseText(body, signal) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line.startsWith('data:')) continue;
        let json;
        try { json = JSON.parse(line.slice(5)); } catch { continue; }
        const text = (json.candidates?.[0]?.content?.parts || []).filter((p) => !p.thought).map((p) => p.text || '').join('');
        if (text) yield text;
      }
    }
  } finally {
    if (signal?.aborted) reader.cancel().catch(() => {});
    reader.releaseLock?.();
  }
}

// Google says how long to wait in the 429 body (RetryInfo.retryDelay, e.g. "37s"). Bounded.
async function retryDelayMs(resp) {
  try {
    const body = await resp.json();
    const info = (body?.error?.details || []).find((d) => typeof d?.retryDelay === 'string');
    const s = info ? parseFloat(info.retryDelay) : NaN;
    if (Number.isFinite(s)) return Math.min(Math.max(s * 1000, 5000), 15 * 60 * 1000);
  } catch {}
  return config.llm.keyCooldownMs;
}

function limitedError(k) {
  const now = Date.now();
  const waits = config.llm.models.map((m) => restLeft(k, m, now)).filter((ms) => ms > 0);
  const ms = waits.length ? Math.min(...waits) : config.llm.keyCooldownMs;
  return new LlmUnavailable(`${k.label} rate limited`, { retryAfter: Math.max(1, Math.ceil(ms / 1000)) });
}

async function* gemini(contents, signal, k) {
  let limited = false;
  for (const model of config.llm.models) {
    if (restLeft(k, model) > 0) { limited = true; continue; }
    const ctl = new AbortController();
    const onAbort = () => ctl.abort();
    signal.addEventListener('abort', onAbort, { once: true });
    const firstByte = setTimeout(() => ctl.abort(), config.llm.firstByteMs);
    let resp;
    try {
      const thinkingConfig = thinkingFor(model);
      resp = await fetch(`${BASE}/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`, {
        method: 'POST',
        signal: ctl.signal,
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': k.key },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: SYSTEM }] },
          contents,
          generationConfig: { temperature: 0.6, maxOutputTokens: config.llm.maxOutputTokens, ...(thinkingConfig && { thinkingConfig }) },
        }),
      });
    } catch {
      clearTimeout(firstByte);
      signal.removeEventListener('abort', onAbort);
      if (signal.aborted) throw new LlmUnavailable('aborted');
      console.warn(`[llm] ${model} on ${k.label}: no answer in time, trying the next model`);
      continue;
    }

    if (!resp.ok) {
      clearTimeout(firstByte);
      signal.removeEventListener('abort', onAbort);
      console.warn(`[llm] ${model} on ${k.label}: HTTP ${resp.status}`);
      if (resp.status === 429) {
        rateLimited(k, model, await retryDelayMs(resp));
        limited = true;
        continue; // the next model, on the same key
      }
      await resp.arrayBuffer().catch(() => {});
      if (resp.status === 401 || resp.status === 403) {
        rejected(k);
        throw new LlmUnavailable(`${k.label} rejected`, { keyRejected: true });
      }
      continue; // 404 / 503 / 400: this model, not the key
    }

    // wait for the first real text before committing to this model
    const stream = sseText(resp.body, ctl.signal);
    let first;
    try {
      first = await stream.next();
    } catch {
      first = { done: true };
    }
    clearTimeout(firstByte);
    if (first.done) {
      signal.removeEventListener('abort', onAbort);
      if (signal.aborted) throw new LlmUnavailable('aborted');
      console.warn(`[llm] ${model} on ${k.label}: stream ended without text`);
      continue;
    }
    const whole = setTimeout(() => ctl.abort(), config.llm.answerMs);
    try {
      yield { model, text: first.value };
      for await (const text of stream) yield { model, text };
    } finally {
      clearTimeout(whole);
      signal.removeEventListener('abort', onAbort);
      ctl.abort();
    }
    return;
  }
  if (limited) throw limitedError(k);
  throw new LlmUnavailable('no model answered');
}

/* ---- fake model for tests: no network. [[ratelimit]] makes the player's key act rate limited ---- */
async function* fake(contents, signal, k) {
  const last = contents[contents.length - 1]?.parts?.[0]?.text || '';
  if (k) {
    if (last.includes('[[ratelimit]]')) for (const m of config.llm.models) rateLimited(k, m, config.llm.keyCooldownMs);
    if (config.llm.models.every((m) => restLeft(k, m) > 0)) throw limitedError(k);
  }
  if (last.includes('[[fail]]')) throw new LlmUnavailable('fake failure');
  const turns = contents.length;
  const words = `This is a **test answer** (turn ${turns}). You asked: "${last.slice(0, 60)}". `.split(' ');
  const slow = last.includes('[[slow]]');
  for (let i = 0; i < (slow ? 200 : words.length); i++) {
    if (signal.aborted) return;
    await new Promise((r) => setTimeout(r, slow ? 40 : 5));
    yield { model: 'fake', text: (slow ? `word${i}` : words[i]) + ' ' };
  }
}

/**
 * @param {Array<{role:'user'|'assistant', content:string}>} history  oldest first, last is the new question
 * @param {AbortSignal} signal
 * @param {number} playerId  whose key to use
 */
export async function* streamAnswer(history, signal, playerId) {
  const contents = history.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] }));
  await acquire(signal);
  try {
    if (config.llm.mode === 'fake') {
      yield* fake(contents, signal, keyFor(playerId));
      return;
    }
    // a rejected key throws before any text, so one retry on the player's new key is safe
    for (let attempt = 0; ; attempt++) {
      const k = keyFor(playerId);
      if (!k) throw new LlmUnavailable('no usable key');
      try {
        yield* gemini(contents, signal, k);
        return;
      } catch (err) {
        if (!(err instanceof LlmUnavailable && err.keyRejected) || attempt >= 1) throw err;
      }
    }
  } finally {
    release();
  }
}
