import { memo, useMemo, useRef } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeHighlight from 'rehype-highlight';
import rehypeHeat from '../lib/rehypeHeat.js';
import { CodeBlock } from './CodeBlock.jsx';

const COOL_MS = 1100;
const components = { pre: CodeBlock };

function useHotTail(content, streaming) {
  const log = useRef([]);
  const now = performance.now();
  if (!streaming) { log.current = []; return 0; }
  const l = log.current;
  if (!l.length || l[l.length - 1].len !== content.length) l.push({ len: content.length, t: now });
  while (l.length > 1 && now - l[1].t > COOL_MS) l.shift();
  const base = now - l[0].t > COOL_MS ? l[0].len : 0;
  return Math.max(0, content.length - base);
}

function Assistant({ msg }) {
  const hotTail = useHotTail(msg.content, msg.streaming);
  const rehype = useMemo(
    () => [[rehypeHighlight, { detect: true, ignoreMissing: true }], [rehypeHeat, { hotTail, coolMs: COOL_MS }]],
    [hotTail],
  );
  return (
    <div className="msg msg-ai" data-streaming={msg.streaming || undefined}>
      <div className="md">
        <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={rehype} components={components}>
          {msg.content}
        </ReactMarkdown>
      </div>
      {msg.stopped && (
        <p className="msg-note">Stopped. The prompt still counts.</p>
      )}
    </div>
  );
}

function User({ msg }) {
  return (
    <div className="msg msg-user">
      <div className="msg-user-body">{msg.content}</div>
    </div>
  );
}

export const Message = memo(function Message({ msg }) {
  return msg.role === 'user' ? <User msg={msg} /> : <Assistant msg={msg} />;
});
