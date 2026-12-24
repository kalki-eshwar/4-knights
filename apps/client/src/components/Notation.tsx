// The game as notation, with variations in their own indented blocks, move
// symbols and comments. Clicking a move goes to it. An editor under it
// changes the move the board is on: symbol, comment, drawn shapes,
// promoting or deleting a variation.

import { useEffect, useMemo, useRef, useState } from 'react';
import type { ShapeColor } from '../annotations';
import { isEmptyNote, SYMBOLS, symbolText, EMPTY_NOTE, type Note, type Notes } from '../annotations';
import { fullmoveOf, turnOf } from '../chess';
import { depthOf, isMain, keyOf, notesByMove, type GTree } from '../shell/gametree';

interface Props {
  tree: GTree;
  startFen: string;
  current: number;
  notes: Notes;
  onSelect: (id: number) => void;
  result?: string | null;
  empty?: string;
  /** Flowing text with variations in blocks, or a scoresheet with a row for each move number. */
  view?: 'moves' | 'sheet';
}

export function Notation({ tree, startFen, current, notes, onSelect, result, empty, view = 'moves' }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const startWhite = turnOf(startFen) === 'w';
  const first = fullmoveOf(startFen);
  const noteOf = useMemo(() => notesByMove(tree, notes), [tree, notes]);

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
    // In a low pane the end of the list itself is out of sight: bring that part up too.
    const body = list.closest('.pane-body');
    if (body) {
      const at = el.getBoundingClientRect();
      const view = body.getBoundingClientRect();
      if (at.top < view.top) body.scrollTop -= view.top - at.top + 8;
      else if (at.bottom > view.bottom) body.scrollTop += at.bottom - view.bottom + 8;
    }
  }, [current, tree]);

  /** Moves from `parent` on: its first child (or `only`), then the way on, each move followed by its variations. */
  const line = (parent: number, only: number | undefined, ply: number, force: boolean): JSX.Element[] => {
    const out: JSX.Element[] = [];
    let from = parent;
    let firstStep = true;
    let number = force;
    while (tree.nodes[from].children.length) {
      const kids = tree.nodes[from].children;
      // After the game's own last move there are only variations.
      if (tree.nodes[from].over && !(firstStep && only !== undefined)) {
        for (const v of kids) {
          out.push(
            <div key={`v${v}`} className="nvariation">
              {line(from, v, ply, true)}
            </div>,
          );
        }
        break;
      }
      const id = firstStep && only !== undefined ? only : kids[0];
      const white = (ply % 2 === 0) === startWhite;
      const n = first + Math.floor((ply + (startWhite ? 0 : 1)) / 2);
      const note = noteOf.get(id);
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

  /** The main line as a scoresheet: move number, White, Black; variations and comments in rows of their own. */
  const sheet = (): JSX.Element[] => {
    const rows: JSX.Element[] = [];
    let from = 0;
    let ply = 0;
    let cells: (JSX.Element | null)[] = startWhite ? [] : [<td key="gap" className="score-gap" />];
    let rowNumber = first;
    const extra: JSX.Element[] = [];
    const flush = () => {
      rows.push(
        <tr key={`r${rows.length}`} className="score-row">
          <th scope="row" className="score-no">{rowNumber}</th>
          {cells}
          {cells.length < 2 && <td />}
        </tr>,
      );
      rows.push(...extra.splice(0));
      cells = [];
    };
    while (tree.nodes[from].children.length) {
      const kids = tree.nodes[from].children;
      if (tree.nodes[from].over) {
        if (cells.length) flush();
        for (const v of kids) {
          rows.push(
            <tr key={`v${v}`} className="score-extra">
              <td colSpan={3}>
                <div className="nvariation">{line(from, v, ply, true)}</div>
              </td>
            </tr>,
          );
        }
        break;
      }
      const id = kids[0];
      const white = (ply % 2 === 0) === startWhite;
      if (white && cells.length) flush();
      if (white) rowNumber = first + Math.floor((ply + (startWhite ? 0 : 1)) / 2);
      const note = noteOf.get(id);
      const sym = note ? symbolText(note.symbol) : '';
      cells.push(
        <td key={id} className="score-cell">
          <button className={`nmove ${current === id ? 'current' : ''}`} onClick={() => onSelect(id)}>
            {tree.nodes[id].move!.san}
            {sym && <span className="nsym">{sym}</span>}
          </button>
        </td>,
      );
      const comment = note?.comment.trim();
      if (comment) {
        extra.push(
          <tr key={`c${id}`} className="score-extra">
            <td colSpan={3} className="ncomment">{comment}</td>
          </tr>,
        );
      }
      for (const v of kids.slice(1)) {
        extra.push(
          <tr key={`v${v}`} className="score-extra">
            <td colSpan={3}>
              <div className="nvariation">{line(from, v, ply, true)}</div>
            </td>
          </tr>,
        );
      }
      if (!white || cells.length === 2) flush();
      from = id;
      ply++;
    }
    if (cells.length) flush();
    return rows;
  };

  const empty0 = tree.nodes[0].children.length === 0;
  // The comment on the starting position.
  const intro = notes['']?.comment.trim();
  return (
    <div className="ntree" ref={box}>
      {intro && <p className="nintro ncomment">{intro}</p>}
      {empty0 ? (
        <p className="muted small">{empty ?? 'No moves yet.'}</p>
      ) : view === 'sheet' ? (
        <table className="scoresheet">
          <thead>
            <tr>
              <th className="score-no">No.</th>
              <th>White</th>
              <th>Black</th>
            </tr>
          </thead>
          <tbody>{sheet()}</tbody>
        </table>
      ) : (
        line(0, undefined, 0, !startWhite)
      )}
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
  /** Takes back the last change to the moves or notes; absent when there is none. */
  onUndo?: () => void;
  pen: boolean;
  setPen: (on: boolean) => void;
  penColor: ShapeColor;
  setPenColor: (c: ShapeColor) => void;
  /** Annotation mode: symbols, drawing and comments are shown only then. */
  annotate: boolean;
  /** The game's own moves are not the user's to change (a broadcast game). */
  fixed?: boolean;
}

const MOVE_SYMBOLS = SYMBOLS.filter((s) => s.nag <= 6);
const POSITION_SYMBOLS = SYMBOLS.filter((s) => s.nag > 6);
const COLOR_NAME = { G: 'Green', R: 'Red', B: 'Blue', Y: 'Yellow' } as const;

/** The symbols, comment, drawing tools and variation controls for the move the board is on. */
export function NoteEditor({ tree, current, notes, onChange, onPromote, onDelete, onUndo, pen, setPen, penColor, setPenColor, annotate, fixed = false }: EditorProps) {
  const key = keyOf(tree, current);
  const note = notes[key] ?? EMPTY_NOTE;
  const onMove = current !== 0;
  const more = useRef<HTMLDetailsElement>(null);
  const set = (patch: Partial<Note>) => {
    const next = { ...note, ...patch };
    onChange(key, isEmptyNote(next) ? null : next);
  };
  // "Clear all" takes every annotation (symbols, comments and drawings) from
  // the whole game. It asks once more, as it is a lot to lose by a slip.
  const annotated = Object.keys(notes);
  const [confirmAll, setConfirmAll] = useState(false);
  useEffect(() => {
    if (!confirmAll) return;
    const t = window.setTimeout(() => setConfirmAll(false), 4000);
    return () => window.clearTimeout(t);
  }, [confirmAll]);
  const clearAll = () => {
    if (!confirmAll) return setConfirmAll(true);
    setConfirmAll(false);
    for (const k of annotated) onChange(k, null);
  };
  const symbol = (id: string) => {
    set({ symbol: note.symbol === id ? '' : id });
    more.current?.removeAttribute('open');
  };
  const button = (s: (typeof SYMBOLS)[number], disabled = false) => (
    <button
      key={s.id}
      className={`sym ${note.symbol === s.id ? 'active' : ''}`}
      title={s.label}
      aria-label={s.label}
      aria-pressed={note.symbol === s.id}
      onClick={() => symbol(s.id)}
      disabled={disabled}
    >
      {s.text}
    </button>
  );
  const chosen = POSITION_SYMBOLS.find((s) => s.id === note.symbol);
  return (
    <div className="note-editor">
      {annotate && (
      <>
      <div className="note-line">
        <div className="note-symbols" role="group" aria-label="Move symbols">
          {MOVE_SYMBOLS.map((s) => button(s, !onMove))}
        </div>
        <details className="sym-more" ref={more}>
          <summary className={chosen ? 'chosen' : ''} title="Symbols for the position: evaluation, novelty, counterplay…">
            {chosen ? chosen.text : '±'}
            <span aria-hidden> ▾</span>
          </summary>
          <div className="sym-menu" role="group" aria-label="Position symbols">
            {POSITION_SYMBOLS.map((s) => (
              <button key={s.id} className={`sym-item ${note.symbol === s.id ? 'active' : ''}`} onClick={() => symbol(s.id)} aria-pressed={note.symbol === s.id}>
                <span className="sym-glyph">{s.text}</span> {s.label}
              </button>
            ))}
          </div>
        </details>
        <span className="note-gap" />
        <button
          className={`button ghost small ${pen ? 'active' : ''}`}
          aria-pressed={pen}
          onClick={() => setPen(!pen)}
          title="Draw arrows and highlights by dragging on the board"
        >
          Draw
        </button>
        {pen && (
          <span className="pen-colors" role="radiogroup" aria-label="Drawing colour">
            {(['G', 'R', 'B', 'Y'] as const).map((c) => (
              <button
                key={c}
                role="radio"
                aria-checked={penColor === c}
                aria-label={COLOR_NAME[c]}
                title={COLOR_NAME[c]}
                className={`pen-color pen-${c} ${penColor === c ? 'on' : ''}`}
                onClick={() => setPenColor(c)}
              />
            ))}
          </span>
        )}
        {note.shapes.length > 0 && (
          <button className="button ghost small" onClick={() => set({ shapes: [] })} title="Take away the arrows and highlights on this position">
            Clear drawings
          </button>
        )}
        {annotated.length > 0 && (
          <button
            className={`button ghost small ${confirmAll ? 'danger' : ''}`}
            onClick={clearAll}
            title="Take away every symbol, comment and drawing from the whole game"
          >
            {confirmAll ? 'Sure? Click again' : 'Clear all'}
          </button>
        )}
      </div>
      <textarea
        value={note.comment}
        onChange={(e) => set({ comment: e.target.value })}
        placeholder={onMove ? 'Comment on this move' : 'Comment on the starting position'}
        aria-label="Comment"
        rows={1}
      />
      </>
      )}
      <div className="note-actions">
        {onMove && !fixed && !isMain(tree, current) && (
          <button className="button ghost small" onClick={onPromote} title="Make this variation the main line">
            Make main line
          </button>
        )}
        {onMove && !(fixed && isMain(tree, current)) && (
          <button className="button ghost small" onClick={onDelete} title="Delete this move and the moves after it">
            {depthOf(tree, current) > 0 && isMain(tree, current) ? 'Delete from here' : 'Delete variation'}
          </button>
        )}
        {onUndo && (
          <button className="button ghost small" onClick={onUndo} title="Take back the last change to the moves or notes">
            Undo
          </button>
        )}
      </div>
    </div>
  );
}
