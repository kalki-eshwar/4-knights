// The bar that says that the server is about to restart, with a countdown.

import { useEffect, useState, useSyncExternalStore } from 'react';
import { restart, restartText, stage, subscribeRestart } from '../shell/restart';

/** It should be back long before; then nothing is said any more. */
const FORGET = 5 * 60_000;

export function RestartNotice() {
  const known = useSyncExternalStore(subscribeRestart, restart);
  const [, tick] = useState(0);
  const [away, setAway] = useState<{ at: number; stage: number } | null>(null);
  const left = known ? known.at - Date.now() : null;
  const soon = left !== null && left < 90_000;
  useEffect(() => {
    if (!known) return;
    const t = window.setInterval(() => tick((n) => n + 1), soon ? 1000 : 10_000);
    return () => window.clearInterval(t);
  }, [known, soon]);
  if (!known || left === null || left < -FORGET) return null;
  const now = stage(left);
  if (away?.at === known.at && away.stage >= now) return null;
  return (
    <div className="banner info restart-notice" role={now >= 3 ? 'alert' : 'status'}>
      {restartText(left)}{' '}
      {left > 0 && <span className="muted">Online games still going then end without a result, and no rating changes. Everything else stays as it is.</span>}{' '}
      <button className="link" onClick={() => setAway({ at: known.at, stage: now })}>
        OK
      </button>
    </div>
  );
}
