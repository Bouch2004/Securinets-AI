import { useEffect, useRef, useState } from 'react';
import { StageProvider, useStage } from './components/Stage.jsx';
import { Boot } from './components/Boot.jsx';
import { Login } from './components/Login.jsx';
import { ChatApp } from './components/ChatApp.jsx';
import * as api from './api/chatApi.js';

function Shell() {
  const stage = useStage();
  const params = new URLSearchParams(location.search);
  // undefined: still asking the server; null: signed out; object: { player, usage }
  const [session, setSession] = useState(undefined);
  const [booted, setBooted] = useState(() => !params.has('intro') && !!sessionStorage.getItem('sai.booted'));
  const [offline, setOffline] = useState('');
  const chatRef = useRef(null);

  useEffect(() => {
    let alive = true;
    api.getSession()
      .then((s) => { if (alive) setSession(s); })
      .catch((err) => { if (alive) { setOffline(err.message); setSession(null); } });
    // any 401 from the server sends the player back to sign in
    const out = () => setSession(null);
    window.addEventListener('sai:signed-out', out);
    return () => { alive = false; window.removeEventListener('sai:signed-out', out); };
  }, []);

  // the player's name rides on the swarm badge
  useEffect(() => {
    if (!stage) return;
    if (session?.player) stage.setTeam(session.player.name);
    else if (session === null) stage.clearTeam();
  }, [stage, session]);

  const enter = (s) => {
    setOffline('');
    setSession(s);
    stage?.setActivity(0);
  };

  const logout = async () => {
    await api.logout();
    setSession(null);
  };

  return (
    <div className="shell">
      {!booted && (
        <Boot onDone={() => { sessionStorage.setItem('sai.booted', '1'); setBooted(true); }} />
      )}
      {booted && session === null && <Login onEnter={enter} notice={offline} />}
      {booted && session && (
        <ChatApp key={session.player.id} session={session} onLogout={logout} chatRef={chatRef} />
      )}
    </div>
  );
}

export default function App() {
  return (
    <StageProvider>
      <Shell />
    </StageProvider>
  );
}
