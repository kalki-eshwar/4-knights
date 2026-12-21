// A window for setting up a position to search for: place the pieces (or
// paste a FEN), say who is to move, which sides may still castle and whether
// an en passant capture is on, then search the database for it.

import { useEffect, useRef, useState } from 'react';
import { call } from '../api';
import { GLYPH, squareName } from '../chess';
import {
  type EditorState,
  colorOf,
  editorFen,
  emptyState,
  epFiles,
  castlingPossible,
  parseEditorFen,
  startState,
  tidy,
} from '../positionEditor';
import { Icon } from './Icon';

type Tool = 'move' | 'erase' | string;

const WHITE = 'KQRBNP';
const BLACK = 'kqrbnp';
const NAMES: Record<string, string> = { k: 'king', q: 'queen', r: 'rook', b: 'bishop', n: 'knight', p: 'pawn' };

const pieceName = (cell: string) => `${colorOf(cell) === 'w' ? 'white' : 'black'} ${NAMES[cell.toLowerCase()]}`;

function Piece({ cell }: { cell: string }) {
  const role = cell.toLowerCase();
  const color = colorOf(cell);
  return (
    <span className={`piece ${color === 'w' ? 'white' : 'black'}`} data-piece={`${color}${role}`}>
      {GLYPH[role]}
      {'\uFE0E'}
    </span>
  );
}

export function PositionEditor({
  initialFen,
  onSearch,
  onClose,
}: {
  /** The position to start from; empty starts from the standard one. */
  initialFen: string;
  onSearch: (fen: string) => void;
  onClose: () => void;
}) {
  const [ed, setEd] = useState<EditorState>(() => (initialFen ? parseEditorFen(initialFen) : null) ?? startState());
  const [text, setText] = useState(() => editorFen((initialFen ? parseEditorFen(initialFen) : null) ?? startState()));
  const [tool, setTool] = useState<Tool>('move');
  const [picked, setPicked] = useState<number | null>(null);
  const [flipped, setFlipped] = useState(false);
  // Why the rules refuse the position, if they do.
  const [problem, setProblem] = useState<string | null>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const downOnBackdrop = useRef(false);

  const fen = editorFen(ed);
  // A FEN typed or pasted that is not one yet.
  const textBad = text.trim() !== '' && parseEditorFen(text) === null;

  useEffect(() => {
    dialog.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  // Ask the rules whether this is a position that can exist, a moment after
  // the last change.
  useEffect(() => {
    let stale = false;
    const timer = setTimeout(() => {
      call('position', { fen })
        .then(() => !stale && setProblem(null))
        .catch((e) => !stale && setProblem((e as Error).message.replace(/^bad FEN:\s*/i, '')));
    }, 150);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [fen]);

  /** Applies a change made on the board or in the options. */
  function change(next: EditorState) {
    const tidied = tidy(next);
    setEd(tidied);
    setText(editorFen(tidied));
  }

  function typeFen(value: string) {
    setText(value);
    const parsed = parseEditorFen(value);
    if (parsed) {
      setEd(parsed);
      setPicked(null);
    }
  }

  function press(index: number) {
    const board = [...ed.board];
    if (tool === 'move') {
      if (picked === null) {
        if (board[index]) setPicked(index);
        return;
      }
      if (picked !== index) {
        board[index] = board[picked];
        board[picked] = '';
      }
      setPicked(null);
    } else if (tool === 'erase') {
      board[index] = '';
    } else if (board[index] === tool) {
      board[index] = '';
    } else {
      // There is one king of each colour: putting one down moves it.
      if (tool === 'K' || tool === 'k') {
        const old = board.indexOf(tool);
        if (old >= 0) board[old] = '';
      }
      board[index] = tool;
    }
    change({ ...ed, board });
  }

  const possible = castlingPossible(ed.board);
  const passable = epFiles(ed.board, ed.turn);
  const order = flipped ? [...Array(64).keys()].reverse() : [...Array(64).keys()];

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
      <div className="modal pos-editor" role="dialog" aria-modal="true" aria-label="Set up a position" tabIndex={-1} ref={dialog}>
        <div className="modal-head">
          <strong>Set up a position</strong>
          <button className="icon-button" onClick={onClose} aria-label="Close">
            <Icon name="x" />
          </button>
        </div>

        <div className="pe-body">
          <div className="pe-left">
            <div className="board pe-board" onContextMenu={(e) => e.preventDefault()}>
              {order.map((index, i) => {
                const name = squareName(index);
                const cell = ed.board[index];
                const light = (Math.floor(index / 8) + (index % 8)) % 2 === 0;
                return (
                  <div
                    key={name}
                    className={`square ${light ? 'light' : 'dark'}${picked === index ? ' selected' : ''}`}
                    data-square={name}
                    role="button"
                    aria-label={cell ? `${name}, ${pieceName(cell)}` : `${name}, empty`}
                    onClick={() => press(index)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      if (!ed.board[index]) return;
                      const board = [...ed.board];
                      board[index] = '';
                      setPicked(null);
                      change({ ...ed, board });
                    }}
                  >
                    {i % 8 === 0 && <span className="coord rank">{name[1]}</span>}
                    {Math.floor(i / 8) === 7 && <span className="coord file">{name[0]}</span>}
                    {cell && <Piece cell={cell} />}
                  </div>
                );
              })}
            </div>

            <div className="pe-palette" role="radiogroup" aria-label="What a click on the board does">
              {[WHITE, BLACK].map((set) => (
                <div className="pe-palette-row" key={set}>
                  {[...set].map((c) => (
                    <button
                      key={c}
                      type="button"
                      role="radio"
                      aria-checked={tool === c}
                      aria-label={pieceName(c)}
                      title={`Place a ${pieceName(c)}`}
                      className={`pe-tool${tool === c ? ' active' : ''}`}
                      onClick={() => (setTool(c), setPicked(null))}
                    >
                      <Piece cell={c} />
                    </button>
                  ))}
                </div>
              ))}
              <div className="pe-palette-row pe-modes">
                <button type="button" role="radio" aria-checked={tool === 'move'} className={`button small${tool === 'move' ? ' primary' : ''}`} onClick={() => (setTool('move'), setPicked(null))} title="Pick a piece up and put it down on another square">
                  Move
                </button>
                <button type="button" role="radio" aria-checked={tool === 'erase'} className={`button small${tool === 'erase' ? ' primary' : ''}`} onClick={() => (setTool('erase'), setPicked(null))} title="Click a piece to take it off (right-click does this with any tool)">
                  Erase
                </button>
              </div>
            </div>
            <p className="muted small pe-help">Pick a piece, then click squares to place it; click it again to take it off. Right-click clears a square.</p>
          </div>

          <div className="pe-right">
            <div className="pe-group">
              <span className="pe-label">To move</span>
              <div className="segmented small" role="radiogroup" aria-label="Side to move">
                {(['w', 'b'] as const).map((c) => (
                  <button key={c} type="button" role="radio" aria-checked={ed.turn === c} className={ed.turn === c ? 'active' : ''} onClick={() => change({ ...ed, turn: c })}>
                    {c === 'w' ? 'White' : 'Black'}
                  </button>
                ))}
              </div>
            </div>

            <div className="pe-group">
              <span className="pe-label">Castling still allowed</span>
              <div className="pe-checks">
                {(
                  [
                    ['K', 'White, short (O-O)'],
                    ['Q', 'White, long (O-O-O)'],
                    ['k', 'Black, short (O-O)'],
                    ['q', 'Black, long (O-O-O)'],
                  ] as const
                ).map(([key, label]) => (
                  <label key={key} className={possible[key] ? '' : 'disabled'} title={possible[key] ? undefined : 'Needs the king and that rook on their starting squares'}>
                    <input type="checkbox" checked={ed.castling[key]} disabled={!possible[key]} onChange={(e) => change({ ...ed, castling: { ...ed.castling, [key]: e.target.checked } })} />
                    {label}
                  </label>
                ))}
              </div>
            </div>

            <div className="pe-group">
              <label className="pe-label" htmlFor="pe-ep">
                En passant
              </label>
              <select id="pe-ep" value={ed.ep} onChange={(e) => change({ ...ed, ep: e.target.value })} disabled={passable.length === 0}>
                <option value="">Not possible</option>
                {passable.map((f) => (
                  <option key={f} value={f}>
                    Capture on {f}
                    {ed.turn === 'w' ? '6' : '3'}
                  </option>
                ))}
              </select>
              <span className="muted small">Only when the last move was a pawn moving two squares, next to a pawn that can take it.</span>
            </div>

            <div className="pe-group">
              <label className="pe-label" htmlFor="pe-fen">
                FEN
              </label>
              <input id="pe-fen" className="pe-fen" value={text} spellCheck={false} autoCapitalize="off" autoCorrect="off" placeholder="Paste a FEN here" onChange={(e) => typeFen(e.target.value)} onFocus={(e) => e.target.select()} aria-invalid={textBad} />
              {textBad && <span className="pe-problem">That is not a FEN yet.</span>}
            </div>

            <div className="pe-quick">
              <button type="button" className="button small" onClick={() => (setPicked(null), change(startState()))}>
                Start position
              </button>
              <button type="button" className="button small" onClick={() => (setPicked(null), change(emptyState()))}>
                Clear board
              </button>
              <button type="button" className="button small" onClick={() => setFlipped(!flipped)}>
                <Icon name="flip" size={15} /> Flip
              </button>
            </div>
          </div>
        </div>

        {problem && !textBad && <p className="pe-problem" role="alert">Not a position that can occur: {problem}</p>}
        <p className="muted small">Finds the games that reach exactly this position: the same pieces, side to move, castling rights and en passant.</p>

        <div className="pe-actions">
          <button type="button" className="button ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="button primary" disabled={!!problem} onClick={() => onSearch(fen)}>
            <Icon name="search" /> Search for this position
          </button>
        </div>
      </div>
    </div>
  );
}
