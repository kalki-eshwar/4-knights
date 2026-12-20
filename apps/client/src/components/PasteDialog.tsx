// A box to paste a FEN or a PGN into, for when the system will not let the
// app read the clipboard by itself.

import { useEffect, useRef, useState } from 'react';

export function PasteDialog({ onClose, onOpen }: { onClose: () => void; onOpen: (text: string) => void }) {
  const [text, setText] = useState('');
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" aria-label="Paste a position or a game">
        <div className="modal-head">
          <h2>Paste a position or a game</h2>
          <button className="button ghost small" onClick={onClose}>Close</button>
        </div>
        <p className="muted small">A FEN opens that position; a PGN opens its first game with the variations and comments.</p>
        <textarea
          ref={ref}
          className="pgn-preview"
          rows={9}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Paste here (Cmd/Ctrl+V)"
          aria-label="FEN or PGN"
        />
        <p>
          <button className="button primary" disabled={!text.trim()} onClick={() => onOpen(text)}>
            Open on the analysis board
          </button>
        </p>
      </div>
    </div>
  );
}
