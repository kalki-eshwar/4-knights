// Board picker: a grid of small boards to choose from, and the coordinates
// switch. Opened from the sidebar, the game buttons and the analysis board.

import { useEffect, useRef, useState } from 'react';
import { BOARD_THEMES, type BoardPrefs } from '../boardTheme';
import { readTextFiles } from '../api';
import { clearCustomPieces, customPieces, loadCustomPieces, PIECE_SETS } from '../pieceSets';
import { GLYPH } from '../chess';
import { Icon } from './Icon';

export function BoardSettings({
  prefs,
  onChange,
  onClose,
}: {
  prefs: BoardPrefs;
  onChange: (p: BoardPrefs) => void;
  onClose: () => void;
}) {
  const [customError, setCustomError] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  /** Whether the press began on the backdrop itself. */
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
    // Closing on pointerdown would leave the rest of the tap (its click) to
    // land on whatever is under the finger once the dialog has gone: a game
    // button, or the board. Close on the click instead.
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
      <div className="modal" role="dialog" aria-modal="true" aria-label="Board" tabIndex={-1} ref={ref}>
        <div className="modal-head">
          <strong>Board</strong>
          <button className="icon-button" onClick={onClose} aria-label="Close">
            <Icon name="x" />
          </button>
        </div>
        <div className="board-swatches" role="radiogroup" aria-label="Board colours">
          {BOARD_THEMES.map((t) => (
            <button
              key={t.id}
              role="radio"
              aria-checked={prefs.theme === t.id}
              className={`board-swatch ${prefs.theme === t.id ? 'active' : ''}`}
              onClick={() => onChange({ ...prefs, theme: t.id })}
            >
              <span className="swatch-board" aria-hidden>
                {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15].map((i) => {
                  const light = (Math.floor(i / 4) + (i % 4)) % 2 === 0;
                  return (
                    <i
                      key={i}
                      style={{
                        backgroundColor: light ? t.light : t.dark,
                        backgroundImage: (light ? t.lightImage : t.darkImage) ?? 'none',
                      }}
                    />
                  );
                })}
              </span>
              <span className="swatch-name">{t.name}</span>
            </button>
          ))}
        </div>
        <div className="piece-sets" role="radiogroup" aria-label="Piece style">
          {PIECE_SETS.filter((set) => set.id !== 'custom' || customPieces()).map((set) => (
            <button
              key={set.id}
              role="radio"
              aria-checked={prefs.pieces === set.id}
              className={`piece-set ${prefs.pieces === set.id ? 'active' : ''}`}
              onClick={() => onChange({ ...prefs, pieces: set.id })}
            >
              <span className="piece-preview" data-pieces={set.id} aria-hidden>
                {['wk', 'bn', 'wq', 'bp'].map((code) => (
                  <span key={code} className={`piece ${code[0] === 'w' ? 'white' : 'black'}`} data-piece={code}>
                    {GLYPH[code[1]]}
                    {'\ufe0e'}
                  </span>
                ))}
              </span>
              <span className="swatch-name">{set.name}</span>
            </button>
          ))}
        </div>
        <div className="custom-pieces">
          <button
            className="button ghost small"
            onClick={async () => {
              try {
                const files = await readTextFiles('.svg,image/svg+xml', true);
                if (!files.length) return;
                loadCustomPieces(files);
                setCustomError(null);
                onChange({ ...prefs, pieces: 'custom' });
              } catch (e) {
                setCustomError((e as Error).message);
              }
            }}
          >
            Load your own pieces…
          </button>
          {customPieces() && (
            <button
              className="button ghost small"
              onClick={() => {
                clearCustomPieces();
                onChange({ ...prefs, pieces: prefs.pieces === 'custom' ? 'classic' : prefs.pieces });
              }}
            >
              Remove them
            </button>
          )}
          <span className="muted small">Pick twelve SVG files named wK.svg to bP.svg, such as a set you downloaded from Lichess. They stay on this device.</span>
          {customError && <span className="muted small" role="alert">{customError}</span>}
        </div>
        <label className="toggle-row">
          <input
            type="checkbox"
            checked={prefs.coords}
            onChange={(e) => onChange({ ...prefs, coords: e.target.checked })}
          />
          Show coordinates
        </label>
        <label className="toggle-row">
          <input
            type="checkbox"
            checked={prefs.blindfold}
            onChange={(e) => onChange({ ...prefs, blindfold: e.target.checked })}
          />
          Blindfold: hide the pieces
        </label>
      </div>
    </div>
  );
}
