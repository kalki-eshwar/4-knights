// A thin moving bar at the top of the window, with words, whenever a command
// is taking a while.

import { useEffect, useState } from 'react';
import { watchWork } from '../api';

export function WorkBar() {
  const [labels, setLabels] = useState<string[]>([]);
  useEffect(() => watchWork(setLabels), []);
  if (labels.length === 0) return null;
  return (
    <div className="workbar" role="status" aria-live="polite">
      <div className="workbar-line" aria-hidden />
      <span className="workbar-text">{labels.join(' · ')}…</span>
    </div>
  );
}
