import { useEffect, useRef, useState } from 'react';
import { useStage } from './Stage.jsx';
import { useChat } from '../hooks/useChat.js';
import { Sidebar } from './Sidebar.jsx';
import { Composer } from './Composer.jsx';
import { Message } from './Message.jsx';
import { Quota } from './Quota.jsx';


export function ChatApp({ session, onLogout, chatRef }) {
  const stage = useStage();
  const composer = useRef(null);
  const searchRef = useRef(null);
  const scroller = useRef(null);
  const [menu, setMenu] = useState(false);
  const chat = useChat({
    initialUsage: session.usage,
    onHeat: (s) => stage?.setActivity(s === 'thinking' ? 0.6 : s === 'streaming' ? 1 : 0),
    onSpend: () => stage?.pulse(0.9),
    onToken: () => stage?.token(),
  });
  if (chatRef) chatRef.current = chat;

  const { active, usage, status } = chat;
  const left = Math.max(0, usage.limit - usage.used);
  const exhausted = left === 0;
  const hasMessages = !!active?.messages.length;

  // behind a thread the field quiets down so the text stays readable
  useEffect(() => { stage?.setDim(hasMessages ? 0.4 : 1); }, [stage, hasMessages]);

  // stick to bottom while streaming
  const lastLen = active?.messages[active.messages.length - 1]?.content.length;
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 160) el.scrollTop = el.scrollHeight;
  }, [lastLen, active?.messages.length]);
  useEffect(() => { if (scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight; }, [chat.activeId]);

  // shortcuts: N new chat, / search
  useEffect(() => {
    const onKey = (e) => {
      const typing = /INPUT|TEXTAREA/.test(document.activeElement?.tagName);
      if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'n' || e.key === 'N') { e.preventDefault(); chat.newChat(); composer.current?.focus(); }
      if (e.key === '/') { e.preventDefault(); setMenu(true); searchRef.current?.focus(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [chat]);

  const composerEl = (
    <Composer
      ref={composer}
      onSend={chat.send}
      onStop={chat.stop}
      status={status}
      cooldownUntil={chat.cooldownUntil}
      exhausted={exhausted && !usage.loading}
      left={left}
    />
  );

  return (
    <div className="app">
      <Sidebar chat={chat} player={session.player} onLogout={onLogout} open={menu} onClose={() => setMenu(false)} searchRef={searchRef} />
      {menu && <div className="scrim" onClick={() => setMenu(false)} />}

      <main className="main" data-empty={!hasMessages || undefined}>
        <header className="main-bar">
          <button className="menu-btn" onClick={() => setMenu(true)} aria-label="Open menu">
            <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3 6h14M3 10h14M3 14h9" /></svg>
          </button>
          <span className="main-title">{active?.title || 'New chat'}</span>
          <span className="main-status" data-status={status}>
            {status === 'thinking' ? 'Thinking' : status === 'streaming' ? 'Answering' : ''}
          </span>
          <div className="main-quota"><Quota used={usage.used} limit={usage.limit} loading={usage.loading} compact /></div>
        </header>

        {hasMessages && <div className="badge-dock" data-badge-anchor data-badge-fill="0.92" aria-hidden="true" />}

        {chat.error && (
          <div className="banner banner-error" role="alert">
            <p>{chat.error.message}</p>
            {chat.error.retry && <button onClick={chat.retry}>Try again</button>}
          </div>
        )}
        {!exhausted && left <= 3 && (
          <div className="banner banner-low" role="status">
            <p>You have {left} {left === 1 ? 'prompt' : 'prompts'} left. Make {left === 1 ? 'it' : 'them'} count.</p>
          </div>
        )}

        {!hasMessages ? (
          <section className="empty">
            <div className="empty-art" data-badge-anchor data-badge-fill="0.95" aria-hidden="true" />
            <h1 className="empty-title">What are you stuck on?</h1>
            <p className="empty-lede">
              {exhausted
                ? `You used all ${usage.limit} prompts. You can still read your past chats, and the organizers are at the help desk.`
                : `Paste the error, the snippet or the string. You have ${left} of ${usage.limit} prompts left.`}
            </p>
            {composerEl}
          </section>
        ) : (
          <>
            <div className="thread" ref={scroller}>
              <div className="thread-inner">
                {active.messages.map((m) => <Message key={m.id} msg={m} />)}
                {status === 'thinking' && (
                  <div className="thinking" aria-live="polite">
                    <span className="thinking-bars" aria-hidden="true"><i /><i /><i /><i /><i /></span>
                    Reading your prompt
                  </div>
                )}
              </div>
            </div>
            <div className="dock">
              {exhausted ? (
                <div className="exhausted">
                  <strong>You’re out of prompts.</strong>
                  <p>Past chats stay readable. For anything else, find an organizer at the help desk.</p>
                </div>
              ) : composerEl}
              <p className="dock-hint">Enter sends, Shift + Enter adds a line. Answers can be wrong, so check them before you submit a flag.</p>
            </div>
          </>
        )}
      </main>
    </div>
  );
}
