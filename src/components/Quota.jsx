import { useEffect, useRef, useState } from 'react';

// 20 cells, one per prompt. Remaining cells are hot; a spent cell flashes white and goes cold.
export function Quota({ used, limit, compact = false, loading = false }) {
  const left = Math.max(0, limit - used);
  const prev = useRef(used);
  const wasLoading = useRef(loading);
  const [burning, setBurning] = useState(-1);

  useEffect(() => {
    if (wasLoading.current) { wasLoading.current = loading; prev.current = used; return; }
    if (used > prev.current) {
      setBurning(limit - used); // index of the cell that just went cold
      const t = setTimeout(() => setBurning(-1), 1200);
      prev.current = used;
      return () => clearTimeout(t);
    }
    prev.current = used;
  }, [used, limit, loading]);

  const state = left === 0 ? 'empty' : left <= 3 ? 'low' : 'ok';
  return (
    <div className="quota" data-loading={loading || undefined} data-state={state} data-compact={compact || undefined}>
      <div className="quota-head">
        <span>Your prompts</span>
        <strong>{left === 0 ? 'None left' : `${left} of ${limit} left`}</strong>
      </div>
      <div className="quota-cells" role="meter" aria-valuemin={0} aria-valuemax={limit} aria-valuenow={left} aria-label="Prompts left">
        {Array.from({ length: limit }, (_, i) => (
          <i key={i} data-on={i < left || undefined} data-burn={i === burning || undefined} />
        ))}
      </div>
    </div>
  );
}
