// "Play from this position": asks which side the person takes.

import { useEffect, useRef } from 'react';
import type { Color } from '../types';
import { Icon } from './Icon';

export function PlayAsDialog({ turn, onPick, onClose }: { turn: Color; onPick: (c: Color) => void; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const downOnBackdrop = useRef(false);
  useEffect(() => {
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div
      className="modal-backdrop"
      onPointerDown={(e) => {
        downOnBackdrop.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        if (downOnBackdrop.current && e.target === e.currentTarget) onClose();
        downOnBackdrop.current = false;
      }}
    >
      <div className="modal play-as" role="dialog" aria-modal="true" aria-label="Play against the engine" tabIndex={-1} ref={ref}>
        <div className="modal-head">
          <strong>Play against the engine from here</strong>
          <button className="icon-button" onClick={onClose} aria-label="Close">
            <Icon name="x" />
          </button>
        </div>
        <p className="muted small">{turn === 'w' ? 'White' : 'Black'} is to move. Which side do you want to play?</p>
        <div className="play-as-choices">
          <button className="button primary" onClick={() => onPick('w')}>
            Play as White
          </button>
          <button className="button primary" onClick={() => onPick('b')}>
            Play as Black
          </button>
        </div>
      </div>
    </div>
  );
}
