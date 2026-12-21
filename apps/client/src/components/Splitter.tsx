// The bar between the board and the panes beside it: drag it to make the
// panes wider or narrower (or focus it and use the left and right arrow keys).

import { useRef } from 'react';
import { SIDE_MAX, SIDE_MIN } from '../shell/paneLayout';

interface Props {
  /** The width of the column of panes, in pixels. */
  width: number;
  onChange: (width: number) => void;
  onReset?: () => void;
}

export function Splitter({ width, onChange, onReset }: Props) {
  const bar = useRef<HTMLDivElement>(null);

  function down(e: React.PointerEvent) {
    if (e.button !== 0) return;
    e.preventDefault();
    const host = bar.current?.parentElement;
    if (!host) return;
    const rect = host.getBoundingClientRect();
    // The panes sit at the right edge, so their width is what is left of the pointer.
    const limit = Math.min(SIDE_MAX, rect.width * 0.7);
    const move = (ev: PointerEvent) => onChange(Math.max(SIDE_MIN, Math.min(limit, rect.right - ev.clientX)));
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      document.body.classList.remove('resizing');
    };
    document.body.classList.add('resizing');
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  }

  return (
    <div
      ref={bar}
      className="splitter"
      role="separator"
      aria-orientation="vertical"
      aria-label="Width of the panes (drag, or use the left and right arrow keys; double-click to reset)"
      aria-valuenow={width}
      aria-valuemin={SIDE_MIN}
      aria-valuemax={SIDE_MAX}
      tabIndex={0}
      onPointerDown={down}
      onDoubleClick={onReset}
      onKeyDown={(e) => {
        const by = e.key === 'ArrowLeft' ? 24 : e.key === 'ArrowRight' ? -24 : 0;
        if (!by) return;
        e.preventDefault();
        onChange(Math.max(SIDE_MIN, Math.min(SIDE_MAX, width + by)));
      }}
    />
  );
}
