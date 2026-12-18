import { useMemo, useRef, useState, useEffect } from 'react';
import { Quota } from './Quota.jsx';

const DAY = 86_400_000;
function group(convs) {
  const start = new Date(); start.setHours(0, 0, 0, 0);
  const g = { Today: [], Yesterday: [], Earlier: [] };
  for (const c of [...convs].sort((a, b) => b.updatedAt - a.updatedAt)) {
    if (c.updatedAt >= start.getTime()) g.Today.push(c);
    else if (c.updatedAt >= start.getTime() - DAY) g.Yesterday.push(c);
    else g.Earlier.push(c);
  }
  return Object.entries(g).filter(([, v]) => v.length);
}

export function Sidebar({ chat, player, onLogout, open, onClose, searchRef }) {
  const [q, setQ] = useState('');
  const local = useRef(null);
  useEffect(() => { if (searchRef) searchRef.current = local.current; }, [searchRef]);

  const list = useMemo(() => {
    const f = q.trim().toLowerCase();
    const cs = f ? chat.conversations.filter((c) => c.title.toLowerCase().includes(f) || c.messages.some((m) => m.content.toLowerCase().includes(f))) : chat.conversations;
    return group(cs);
  }, [chat.conversations, q]);

  return (
    <aside className="side" data-open={open || undefined}>
      <div className="side-top">
        <div className="brand">
          <img src="/securinets-emblem.svg" alt="" className="brand-mark" />
          <span>Securinets AI</span>
        </div>
        <button className="side-close" onClick={onClose} aria-label="Close menu">×</button>
      </div>

      <button className="side-new" onClick={() => { chat.newChat(); onClose(); }}>
        <span>New chat</span><kbd>N</kbd>
      </button>

      <div className="side-search">
        <input ref={local} type="search" placeholder="Search chats" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search chats" />
        <kbd>/</kbd>
      </div>

      <nav className="side-list" aria-label="Chats">
        {list.length === 0 && q && <p className="side-empty">No chats match “{q}”.</p>}
        {list.map(([label, items]) => (
          <section key={label}>
            <h2>{label}</h2>
            <ul>
              {items.map((c) => (
                <li key={c.id}>
                  <button
                    className="side-item"
                    aria-current={c.id === chat.activeId || undefined}
                    onClick={() => { chat.setActiveId(c.id); chat.setError(null); onClose(); }}
                  >
                    {c.title}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </nav>

      <div className="side-foot">
        <Quota used={chat.usage.used} limit={chat.usage.limit} loading={chat.usage.loading} />
        <div className="team">
          <div>
            <strong>{player.name}</strong>
            <span>{player.teamName || 'Signed in'}</span>
          </div>
          <button className="team-out" onClick={onLogout}>Log out</button>
        </div>
      </div>
    </aside>
  );
}
