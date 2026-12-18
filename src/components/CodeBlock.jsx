import { useRef, useState } from 'react';

export function CodeBlock({ children, ...props }) {
  const ref = useRef(null);
  const [copied, setCopied] = useState(false);
  const code = Array.isArray(children) ? children[0] : children;
  const cls = code?.props?.className || '';
  const lang = (cls.match(/language-([\w+-]+)/) || [])[1] || 'text';

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(ref.current?.innerText || '');
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    } catch { /* clipboard blocked */ }
  };

  return (
    <div className="code">
      <div className="code-bar">
        <span className="code-lang">{lang}</span>
        <button type="button" className="code-copy" onClick={copy} data-copied={copied || undefined}>
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre ref={ref} {...props}>{children}</pre>
    </div>
  );
}
