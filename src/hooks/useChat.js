import { useCallback, useEffect, useRef, useState } from 'react';
import * as api from '../api/chatApi.js';

let uid = 0;
const id = (p = 'm') => `${p}${Date.now().toString(36)}${(uid++).toString(36)}`;

/**
 * Chat state for the signed-in player. The server is the source of truth for chats and quota;
 * this keeps a local copy for the screen and updates it as answers stream in.
 * A conversation the server hasn't confirmed yet has `local: true` and a temporary id.
 */
export function useChat({ initialUsage, onHeat, onSpend, onToken } = {}) {
  const [conversations, setConversations] = useState([]);
  const [activeId, setActiveId] = useState(null);
  const [usage, setUsage] = useState(() => ({ used: 0, limit: 20, ...initialUsage, loading: true }));
  const [status, setStatus] = useState('idle'); // idle | thinking | streaming
  const [error, setError] = useState(null); // { code, message, retry? }
  const [cooldownUntil, setCooldownUntil] = useState(() => (initialUsage?.cooldownSeconds ? Date.now() + initialUsage.cooldownSeconds * 1000 : 0));
  const [aiDown, setAiDown] = useState(false);
  const abortRef = useRef(null);
  const cbs = useRef({ onHeat, onSpend, onToken });
  cbs.current = { onHeat, onSpend, onToken };

  useEffect(() => {
    let alive = true;
    api.listConversations()
      .then((list) => { if (alive) setConversations(list); })
      .catch((err) => { if (alive && err.code !== 'SIGNED_OUT') setError({ code: 'LOAD', message: err.message }); })
      .finally(() => { if (alive) setUsage((u) => ({ ...u, loading: false })); });

    const preset = api.presetFromUrl();
    if (preset) {
      const p = api.PRESETS[preset];
      if (p.used !== null) setUsage((u) => ({ ...u, used: p.used, preview: true }));
      if (p.cooldown) setCooldownUntil(Date.now() + p.cooldown * 1000);
      if (p.down) {
        setAiDown(true);
        setError({ code: 'AI_UNAVAILABLE', message: "The AI isn't answering right now. Your prompt is refunded when that happens." });
      }
    }
    return () => { alive = false; };
  }, []);

  const active = conversations.find((c) => c.id === activeId) || null;

  const patchConv = (cid, fn) => setConversations((cs) => cs.map((c) => (c.id === cid ? fn(c) : c)));

  const newChat = useCallback(() => { setActiveId(null); setError(null); }, []);

  const stop = useCallback(() => abortRef.current?.abort(), []);

  const send = useCallback(async (text) => {
    const content = text.trim();
    if (!content || status !== 'idle') return;
    if (usage.used >= usage.limit && !usage.preview) return;
    if (Date.now() < cooldownUntil) return;

    let cid = activeId;
    const existing = conversations.find((c) => c.id === cid);
    const userMsg = { id: id(), role: 'user', content };
    if (!existing) {
      cid = id('local-');
      const title = content.replace(/\s+/g, ' ').slice(0, 42) + (content.length > 42 ? '…' : '');
      setConversations((cs) => [{ id: cid, local: true, title, updatedAt: Date.now(), messages: [userMsg] }, ...cs]);
      setActiveId(cid);
    } else {
      patchConv(cid, (c) => ({ ...c, updatedAt: Date.now(), messages: [...c.messages, userMsg] }));
    }
    const serverId = existing && !existing.local ? existing.id : null;

    // nothing reached the model: take the question back out
    const dropUnsent = () => {
      setConversations((cs) => cs
        .map((c) => (c.id === cid ? { ...c, messages: c.messages.filter((m) => m.id !== userMsg.id) } : c))
        .filter((c) => !(c.id === cid && c.local && c.messages.length === 0)));
      if (!existing) setActiveId(null);
    };

    setError(null);
    setStatus('thinking');
    cbs.current.onHeat?.('thinking');
    const aid = id();
    const controller = new AbortController();
    abortRef.current = controller;
    let started = false;

    try {
      if (aiDown) throw new api.ChatError(api.ERROR_CODES.AI_UNAVAILABLE, 'preview');
      let acc = '';
      await api.sendMessage({
        conversationId: serverId,
        message: content,
        signal: controller.signal,
        onStart: (meta) => {
          started = true;
          setStatus('streaming');
          cbs.current.onHeat?.('streaming');
          cbs.current.onSpend?.();
          setUsage((u) => ({ ...u, used: meta.used, limit: meta.limit || u.limit, preview: false }));
          if (meta.cooldownSeconds) setCooldownUntil(Date.now() + meta.cooldownSeconds * 1000);
          // the server's id replaces the temporary one
          const sid = meta.conversationId;
          if (sid && sid !== cid) {
            const old = cid;
            setConversations((cs) => cs.map((c) => (c.id === old ? { ...c, id: sid, local: false } : c)));
            setActiveId((a) => (a === old ? sid : a));
            cid = sid;
          }
          patchConv(cid, (c) => ({ ...c, messages: [...c.messages, { id: aid, role: 'assistant', content: '', streaming: true }] }));
        },
        onToken: (tok) => {
          acc += tok;
          cbs.current.onToken?.();
          const snapshot = acc;
          patchConv(cid, (c) => ({ ...c, messages: c.messages.map((m) => (m.id === aid ? { ...m, content: snapshot } : m)) }));
        },
      });
      patchConv(cid, (c) => ({ ...c, updatedAt: Date.now(), messages: c.messages.map((m) => (m.id === aid ? { ...m, streaming: false } : m)) }));
    } catch (err) {
      if (started) {
        // the prompt was counted; keep what arrived and mark it
        patchConv(cid, (c) => ({ ...c, messages: c.messages.map((m) => (m.id === aid ? { ...m, streaming: false, stopped: true } : m)) }));
        if (err.code !== 'ABORTED' && err.code !== 'SIGNED_OUT') setError({ code: 'CUT', message: 'The answer was cut off. What arrived is saved, and the prompt counted.' });
      } else if (err.code === 'ABORTED' || err.code === 'SIGNED_OUT') {
        dropUnsent();
      } else if (err.code === 'QUOTA_EXHAUSTED') {
        dropUnsent();
        setUsage((u) => ({ ...u, used: err.usage?.used ?? u.limit, limit: err.usage?.limit ?? u.limit }));
      } else if (err.code === 'COOLDOWN') {
        dropUnsent();
        setCooldownUntil(Date.now() + (err.retryAfter || 10) * 1000);
      } else if (err.code === 'RATE_LIMITED') {
        dropUnsent();
        const sec = err.retryAfter || 60;
        setCooldownUntil(Date.now() + sec * 1000);
        setError({ code: 'RATE_LIMITED', message: `Your AI key has hit Google's limit. You can ask again in ${sec < 90 ? `${sec} seconds` : `${Math.ceil(sec / 60)} minutes`}. This prompt wasn't counted.` });
      } else if (err.code === 'BUSY') {
        dropUnsent();
        setError({ code: 'BUSY', message: 'An answer is already on its way in another tab. Wait for it, then ask again.' });
      } else {
        setError({
          code: 'AI_UNAVAILABLE',
          message: err.message && err.message !== 'The model did not respond.' && err.message !== 'preview'
            ? `${err.message} This prompt wasn't counted.`
            : "The AI didn't answer, so this prompt wasn't counted. Try again in a moment.",
          retry: content,
          cid,
          msgId: userMsg.id,
        });
      }
    } finally {
      abortRef.current = null;
      setStatus('idle');
      cbs.current.onHeat?.('idle');
    }
  }, [activeId, conversations, cooldownUntil, status, usage, aiDown]);

  const retry = useCallback(() => {
    if (!error?.retry) return;
    // take the failed question out, then send it again
    patchConv(error.cid, (c) => ({ ...c, messages: c.messages.filter((m) => m.id !== error.msgId) }));
    const text = error.retry;
    setError(null);
    setTimeout(() => send(text), 0);
  }, [error, send]);

  return {
    conversations, active, activeId, setActiveId, usage, status, error, setError,
    cooldownUntil, aiDown, send, stop, retry, newChat,
  };
}
