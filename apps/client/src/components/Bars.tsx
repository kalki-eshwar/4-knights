// The bars above a screen that say something: an update, a restart of the
// server. Boards are as high as what they leave of the window (--bars).

import { useEffect, useRef } from 'react';

export function Bars({ children }: { children: React.ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const root = document.documentElement.style;
    const seen = new ResizeObserver(() => root.setProperty('--bars', `${Math.ceil(el.getBoundingClientRect().height)}px`));
    seen.observe(el);
    return () => {
      seen.disconnect();
      root.removeProperty('--bars');
    };
  }, []);
  return <div ref={box}>{children}</div>;
}
