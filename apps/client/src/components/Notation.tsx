// The game as notation, with variations in their own indented blocks, move
// symbols and comments. Clicking a move goes to it. An editor under it
// changes the move the board is on: symbol, comment, drawn shapes,
// promoting or deleting a variation.

import { useEffect, useRef } from 'react';
import { isEmptyNote, SYMBOLS, symbolText, EMPTY_NOTE, type Note, type Notes } from '../annotations';
import { fullmoveOf, turnOf } from '../chess';
import { depthOf, isMain, keyOf, type GTree } from '../shell/gametree';

interface Props {
  tree: GTree;
  startFen: string;
  current: number;
  notes: Notes;
  onSelect: (id: number) => void;
  result?: string | null;
  empty?: string;
}

export function Notation({ tree, startFen, current, notes, onSelect, result, empty }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const startWhite = turnOf(startFen) === 'w';
  const first = fullmoveOf(startFen);

  // Keep the current move in view inside the list itself (never the page).
  useEffect(() => {
    const list = box.current;
    const el = list?.querySelector<HTMLElement>('.nmove.current');
    if (!list || !el) {
      if (list && current === 0) list.scrollTop = 0;
      return;
    }
    const b = list.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    if (r.top < b.top) list.scrollTop -= b.top - r.top + 8;
    else if (r.bottom > b.bottom) list.scrollTop += r.bottom - b.bottom + 8;
  }, [current, tree]);

  /** Moves from `parent` on: its first child (or `only`), then the way on, each move followed by its variations. */
  const line = (parent: number, only: number | undefined, ply: number, force: boolean): JSX.Element[] => {
    const out: JSX.Element[] = [];
    let from = parent;
    let firstStep = true;
    let number = force;
    while (tree.nodes[from].children.length) {
      const kids = tree.nodes[from].children;
      const id = firstStep && only !== undefined ? only : kids[0];
      const white = (ply % 2 === 0) === startWhite;
      const n = first + Math.floor((ply + (startWhite ? 0 : 1)) / 2);
      const note = notes[keyOf(tree, id)];
      const sym = note ? symbolText(note.symbol) : '';
      const comment = note?.comment.trim();
      out.push(
        <span key={id} className="nentry">
          {(white || number) && <span className="nnum">{white ? `${n}.` : `${n}…`}</span>}
          <button className={`nmove ${current === id ? 'current' : ''}`} onClick={() => onSelect(id)}>
            {tree.nodes[id].move!.san}
            {sym && <span className="nsym">{sym}</span>}
          </button>
          {comment && <span className="ncomment">{comment}</span>}
        </span>,
      );
      number = !!comment;
      if (!(firstStep && only !== undefined)) {
        for (const v of kids.slice(1)) {
          out.push(
            <div key={`v${v}`} className="nvariation">
              {line(from, v, ply, true)}
            </div>,
          );
          number = true;
        }
      }
      from = id;
      ply++;
      firstStep = false;
    }
    return out;
  };

  const empty0 = tree.nodes[0].children.length === 0;
  return (
    <div className="ntree" ref={box}>
      {empty0 ? <p className="muted small">{empty ?? 'No moves yet.'}</p> : line(0, undefined, 0, !startWhite)}
      {result && <div className="move-result">{result}</div>}
    </div>
  );
}

interface EditorProps {
  tree: GTree;
  current: number;
  notes: Notes;
  onChange: (key: string, note: Note | null) => void;
  onPromote: () => void;
  onDelete: () => void;
}

/** The symbols, comment and variation controls for the move the board is on. */
export function NoteEditor({ tree, current, notes, onChange, onPromote, onDelete }: EditorProps) {
  const key = keyOf(tree, current);
  const note = notes[key] ?? EMPTY_NOTE;
  const onMove = current !== 0;
  const set = (patch: Partial<Note>) => {
    const next = { ...note, ...patch };
    onChange(key, isEmptyNote(next) ? null : next);
  };
  return (
    <div className="note-editor">
      <div className="note-symbols" role="group" aria-label="Symbols">
        {SYMBOLS.map((s) => (
          <button
            key={s.id}
            className={`sym ${note.symbol === s.id ? 'active' : ''}`}
            title={s.label}
            aria-label={s.label}
            aria-pressed={note.symbol === s.id}
            onClick={() => set({ symbol: note.symbol === s.id ? '' : s.id })}
            disabled={!onMove && s.nag <= 6}
          >
            {s.text}
          </button>
        ))}
      </div>
      <textarea
        value={note.comment}
        onChange={(e) => set({ comment: e.target.value })}
        placeholder={onMove ? 'Comment on this move' : 'Comment on the starting position'}
        aria-label="Comment"
        rows={2}
      />
      <div className="note-actions">
        <button className="button ghost small" onClick={() => set({ shapes: [] })} disabled={note.shapes.length === 0} title="Take away the arrows and highlights on this position">
          Clear drawings
        </button>
        {onMove && !isMain(tree, current) && (
          <button className="button ghost small" onClick={onPromote} title="Make this variation the main line">
            Make main line
          </button>
        )}
        {onMove && (
          <button className="button ghost small" onClick={onDelete} title="Delete this move and the moves after it">
            {depthOf(tree, current) > 0 && isMain(tree, current) ? 'Delete from here' : 'Delete variation'}
          </button>
        )}
      </div>
      <p className="muted small">Switch on Draw under the board, then drag to draw an arrow (drag within one square to highlight it). With a mouse you can also right-drag; Shift: red, Ctrl: blue, Alt: yellow.</p>
    </div>
  );
}
