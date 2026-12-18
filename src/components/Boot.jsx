import { useEffect, useRef, useState } from 'react';
import { useStage } from './Stage.jsx';

// A cloud of embers condenses into the emblem, then the title prints.
export function Boot({ onDone }) {
  const stage = useStage();
  const [phase, setPhase] = useState('ignite'); // ignite | title | out
  const done = useRef(false);

  const finish = () => {
    if (done.current) return;
    done.current = true;
    setPhase('out');
    setTimeout(onDone, 500);
  };

  useEffect(() => {
    if (!stage) return;
    stage.setDim(1);
    let cancelled = false;
    const t = setTimeout(() => {
      stage.intro().then(() => {
        if (cancelled) return;
        setPhase('title');
        setTimeout(() => !cancelled && finish(), 1700);
      });
    }, 150);
    const skip = (e) => { if (e.type === 'pointerdown' && stage.hover) return; finish(); };
    window.addEventListener('keydown', skip);
    window.addEventListener('pointerdown', skip);
    return () => {
      cancelled = true;
      clearTimeout(t);
      window.removeEventListener('keydown', skip);
      window.removeEventListener('pointerdown', skip);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage]);

  return (
    <div className="boot" data-phase={phase}>
      <div className="boot-anchor" data-badge-anchor data-badge-fill="0.6" />
      <h1 className="boot-title" aria-label="Securinets AI">
        {'Securinets AI'.split('').map((c, i) => (
          <span key={i} style={{ animationDelay: `${i * 45}ms` }}>{c === ' ' ? ' ' : c}</span>
        ))}
      </h1>
      <p className="boot-skip">Press any key to skip</p>
    </div>
  );
}
