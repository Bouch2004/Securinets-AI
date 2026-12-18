import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { SwarmStage } from '../gl/SwarmStage.js';

const StageCtx = createContext(null);
export const useStage = () => useContext(StageCtx);

// One canvas for the whole app: the swarm never gets unmounted, it just flies
// to whichever element is marked with data-badge-anchor.
export function StageProvider({ children }) {
  const canvasRef = useRef(null);
  const [stage, setStage] = useState(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let s;
    try {
      s = new SwarmStage(canvasRef.current);
    } catch (err) {
      console.warn('WebGL unavailable, falling back to the static emblem.', err);
      setFailed(true);
      return;
    }
    let alive = true;
    s.ready().then(() => alive && setStage(s));
    if (import.meta.env.DEV) window.__stage = s;
    return () => { alive = false; s.destroy(); };
  }, []);

  return (
    <StageCtx.Provider value={stage}>
      <canvas ref={canvasRef} className="stage" aria-hidden="true" />
      {failed && <img className="stage-fallback" src="/securinets-emblem.svg" alt="" />}
      {children}
    </StageCtx.Provider>
  );
}
