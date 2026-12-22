// A number that runs up to its value. Only with the weighty feel (Settings >
// General), and never when the system asks for less movement: then, and for
// screen readers always, it is just the number. Nothing waits for it.

import { useEffect, useRef, useState } from 'react';
import { usePref } from '../shell/prefs';

const MS = 420;
const stillWanted = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export function Counted({ value }: { value: number }) {
  const weighty = usePref('feel') === 'weighty';
  const [shown, setShown] = useState(value);
  const at = useRef(weighty ? 0 : value);
  useEffect(() => {
    const from = at.current;
    if (!weighty || from === value || stillWanted()) {
      at.current = value;
      setShown(value);
      return;
    }
    const began = performance.now();
    let frame = 0;
    const step = (now: number) => {
      const t = Math.min(1, Math.max(0, (now - began) / MS));
      at.current = Math.round(from + (value - from) * (1 - (1 - t) ** 3));
      setShown(at.current);
      if (t < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    // A window that is not being drawn gets no frames: the number is right anyway.
    const end = setTimeout(() => {
      at.current = value;
      setShown(value);
    }, MS + 80);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(end);
    };
  }, [value, weighty]);
  if (!weighty) return <>{value.toLocaleString()}</>;
  return (
    <span className="counted">
      <span aria-hidden>{shown.toLocaleString()}</span>
      <span className="sr-only">{value.toLocaleString()}</span>
    </span>
  );
}
