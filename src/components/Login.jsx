import { useEffect, useRef, useState } from 'react';
import { useStage } from './Stage.jsx';
import * as api from '../api/chatApi.js';

// Sign in with the CTF platform account. The password goes to our server once, over HTTPS,
// is checked against the platform and is never stored.
export function Login({ onEnter, notice }) {
  const stage = useStage();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [state, setState] = useState('idle'); // idle | checking | granted | error
  const [error, setError] = useState(notice || '');
  const userRef = useRef(null);
  const passRef = useRef(null);

  useEffect(() => { stage?.setDim(1); stage?.setActivity(0); }, [stage]);
  useEffect(() => { const t = setTimeout(() => userRef.current?.focus(), 400); return () => clearTimeout(t); }, []);

  const busy = state === 'checking' || state === 'granted';

  const submit = async (e) => {
    e.preventDefault();
    if (busy) return;
    if (!username.trim()) { setError('Enter your username.'); setState('error'); userRef.current?.focus(); return; }
    if (!password) { setError('Enter your password.'); setState('error'); passRef.current?.focus(); return; }
    setError('');
    setState('checking');
    stage?.lock();
    try {
      const session = await api.login(username.trim(), password);
      setPassword('');
      setState('granted');
      stage?.setActivity(0);
      await stage?.grant(session.player.name);
      onEnter(session);
    } catch (err) {
      setState('error');
      setError(err.message);
      setPassword('');
      stage?.unlockFailed();
      setTimeout(() => passRef.current?.focus(), 0);
    }
  };

  const edit = (set) => (e) => { set(e.target.value); stage?.nudge(); if (state === 'error') setState('idle'); };

  return (
    <div className="login" data-state={state === 'checking' ? 'hashing' : state}>
      <div className="login-art" data-badge-anchor data-badge-fill="0.56" />
      <header className="login-top">
        <img src="/securinets-wordmark.svg" alt="Securinets" className="wordmark" />
        <span className="login-event">CTF Finals, 19–20 December, INSAT Tunis</span>
      </header>

      <form className="login-card" onSubmit={submit} noValidate>
        <h1 className="login-title">Securinets AI</h1>
        <p className="login-lede">
          Your own assistant for the finals. Ask when you’re stuck. You get <b>your own prompts</b>, so make them count.
        </p>

        <label htmlFor="username" className="field-label">Username</label>
        <div className="token-field field-gap" data-state={state === 'checking' ? undefined : state}>
          <input
            id="username"
            ref={userRef}
            type="text"
            name="username"
            autoComplete="username"
            autoCapitalize="none"
            spellCheck="false"
            maxLength={128}
            value={username}
            onChange={edit(setUsername)}
            aria-invalid={state === 'error' || undefined}
            disabled={busy}
          />
        </div>

        <label htmlFor="password" className="field-label">Password</label>
        <div className="token-field" data-state={state === 'checking' ? undefined : state}>
          <input
            id="password"
            ref={passRef}
            type={show ? 'text' : 'password'}
            name="password"
            autoComplete="current-password"
            maxLength={256}
            value={password}
            onChange={edit(setPassword)}
            aria-invalid={state === 'error' || undefined}
            aria-describedby="login-help"
            disabled={busy}
          />
          <button type="button" className="token-eye" onClick={() => setShow((s) => !s)} aria-label={show ? 'Hide password' : 'Show password'}>
            {show ? 'Hide' : 'Show'}
          </button>
        </div>
        <p id="login-help" className={error ? 'field-help field-error' : 'field-help'} role={error ? 'alert' : undefined}>
          {error || 'The same account you use on the CTF platform.'}
        </p>

        <button className="btn-enter" type="submit" disabled={busy}>
          <span>{state === 'checking' ? 'Checking your account' : state === 'granted' ? 'Signed in' : 'Sign in'}</span>
        </button>
        <p className="login-foot">Your chats are saved and the organizers can read them.</p>
      </form>
    </div>
  );
}
