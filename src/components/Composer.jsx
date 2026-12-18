import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { useStage } from './Stage.jsx';

const MAX = 4000;

export const Composer = forwardRef(function Composer({ onSend, onStop, status, cooldownUntil, exhausted, left }, ref) {
  const stage = useStage();
  const [text, setText] = useState('');
  const [now, setNow] = useState(Date.now());
  const ta = useRef(null);

  useImperativeHandle(ref, () => ({
    focus: () => ta.current?.focus(),
    fill: (v) => { setText(v); requestAnimationFrame(() => { ta.current?.focus(); grow(); }); },
  }));

  const wait = Math.max(0, Math.ceil((cooldownUntil - now) / 1000));
  useEffect(() => {
    if (cooldownUntil <= Date.now()) return;
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, [cooldownUntil]);

  const grow = () => {
    const el = ta.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, 260) + 'px';
    el.style.overflowY = el.scrollHeight > 260 ? 'auto' : 'hidden';
  };
  useEffect(grow, [text]);

  const busy = status !== 'idle';
  const canSend = text.trim() && !busy && !exhausted && wait === 0 && text.length <= MAX;

  const submit = () => {
    if (!canSend) return;
    onSend(text);
    setText('');
  };

  return (
    <div className="composer" data-busy={busy || undefined} data-disabled={exhausted || undefined}>
      <label className="sr-only" htmlFor="prompt">Ask Securinets AI</label>
      <textarea
        id="prompt"
        ref={ta}
        rows={1}
        value={text}
        placeholder={exhausted ? 'You have no prompts left' : 'Paste the error, the snippet or the string'}
        onChange={(e) => { setText(e.target.value); stage?.nudge(); }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); }
        }}
      />
      <div className="composer-row">
        <span className="composer-count" data-over={text.length > MAX || undefined}>
          {text.length.toLocaleString()} / {MAX.toLocaleString()}
        </span>
        <span className="composer-cost">
          {exhausted ? 'Quota used up' : text.trim() ? `Uses 1 of ${left}` : ''}
        </span>
        {busy ? (
          <button type="button" className="send send-stop" onClick={onStop} aria-label="Stop the answer">
            <svg viewBox="0 0 16 16" aria-hidden="true"><rect x="4" y="4" width="8" height="8" rx="1.5" /></svg>
          </button>
        ) : wait > 0 ? (
          <button type="button" className="send send-wait" disabled aria-label={`Wait ${wait} seconds`}>
            <span>{wait}s</span>
          </button>
        ) : (
          <button type="button" className="send" onClick={submit} disabled={!canSend} aria-label="Send">
            <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 13V3M3.5 7.5 8 3l4.5 4.5" /></svg>
          </button>
        )}
      </div>
    </div>
  );
});
