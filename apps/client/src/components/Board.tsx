// The chessboard: drawing, click-to-move, drag-and-drop, promotion choice,
// highlights and arrows. It knows nothing about the rules: the caller
// passes the legal moves (from Rust) and receives a UCI move.

import { useEffect, useMemo, useRef, useState } from 'react';
import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from 'react';
import { FILES, GLYPH, parseBoard, squareName } from '../chess';
import { toggleShape, type Shape, type ShapeColor } from '../annotations';
import type { Color, Legal } from '../types';
import { useBoardPrefs } from '../boardTheme';
import { useStage } from '../board3d/stage';
import { useHas3D } from '../shell/solid';
import type { Rival3D, View3D } from '../board3d/view';
import { soundOfStep } from '../sound/moves';
import { playSound, readySounds, wakeSounds } from '../sound/play';
import type { Tint } from '../board3d/materials';

/** The colours of the marks on the 3D board: red, green, blue and how strong. */
const TINT: Record<string, Tint> = {
  last: [226, 190, 60, 0.5],
  selected: [70, 150, 95, 0.6],
  check: [214, 42, 42, 0.7],
  good: [60, 170, 90, 0.7],
  bad: [214, 42, 42, 0.7],
  G: [21, 140, 40, 0.6],
  R: [210, 40, 40, 0.6],
  B: [20, 80, 190, 0.6],
  Y: [235, 175, 0, 0.6],
};
const ARROW: Record<string, string> = { engine: '#7a8290', hint: '#2e7d4f', good: '#2e7d4f', bad: '#c0392b', G: '#158c28', R: '#d22828', B: '#1450be', Y: '#ebaf00' };

export interface Arrow {
  from: string;
  to: string;
  kind?: 'engine' | 'hint' | 'good' | 'bad' | 'G' | 'R' | 'B' | 'Y';
}

interface Props {
  fen: string;
  orientation: Color;
  /** Legal moves; empty or missing makes the board read-only. */
  legal?: Legal[];
  onMove?: (uci: string) => void;
  lastMove?: { from: string; to: string } | null;
  checkSquare?: string | null;
  arrows?: Arrow[];
  /** Square to flash, e.g. a wrong puzzle move. */
  flash?: { square: string; kind: 'good' | 'bad' } | null;
  /** Arrows and highlights the user drew; right-drag (Shift red, Ctrl blue, Alt yellow) draws more. */
  shapes?: Shape[];
  onShapes?: (shapes: Shape[]) => void;
  /** Drawing mode: a plain drag draws in this colour instead of moving a piece (for trackpads and touch, which have no right button). */
  draw?: ShapeColor | null;
  /** Hide the pieces (blindfold play and training). */
  blindfold?: boolean;
  /** The engine is the opponent here: on the 3D board somebody sits there and plays its moves. */
  rival?: Omit<Rival3D, 'id'> | null;
}

/** When a pointer last went down anywhere in the app (see `onClick`). */
let lastPointerDownAnywhere = 0;
let watchingPointers = false;
function watchPointers() {
  if (watchingPointers || typeof window === 'undefined') return;
  watchingPointers = true;
  window.addEventListener(
    'pointerdown',
    () => {
      lastPointerDownAnywhere = performance.now();
    },
    { capture: true, passive: true },
  );
}

interface Drag {
  /** The pointer doing the drag; other fingers are ignored. */
  pointerId: number;
  from: string;
  x: number;
  y: number;
  moved: boolean;
  startX: number;
  startY: number;
  /** The piece was already selected when this press began: lifting
   *  without dragging puts it down again. */
  wasSelected: boolean;
}

export function Board({ fen, orientation, legal = [], onMove, lastMove, checkSquare, arrows: given = [], flash, shapes = [], onShapes, draw = null, blindfold = false, rival = null }: Props) {
  const boardRef = useRef<HTMLDivElement>(null);
  /** The 3D picture, while there is one. */
  const view = useRef<View3D | null>(null);
  const [size, setSize] = useState(480);
  const [selected, setSelected] = useState<string | null>(null);
  const [drag, setDragState] = useState<Drag | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const setDrag = (d: Drag | null) => {
    dragRef.current = d;
    setDragState(d);
  };
  const [promotion, setPromotionState] = useState<{ from: string; to: string } | null>(null);
  // On touch screens the tap that opens the picker is followed by a click
  // on whatever is now under the finger, which is the queen. Clicks on the
  // picker in its first moments are ignored.
  const promotionOpenedAt = useRef(0);
  const setPromotion = (p: { from: string; to: string } | null) => {
    if (p) promotionOpenedAt.current = performance.now();
    setPromotionState(p);
  };
  const promotionReady = () => performance.now() - promotionOpenedAt.current > 400;

  // A shape being drawn with the right button.
  const [drawing, setDrawingState] = useState<{ from: string; to: string; color: ShapeColor } | null>(null);
  const drawingRef = useRef<typeof drawing>(null);
  const setDrawing = (d: typeof drawing) => {
    drawingRef.current = d;
    setDrawingState(d);
  };
  const arrows: Arrow[] = [
    ...given,
    ...shapes.filter((x) => x.to && x.to !== x.from).map((x) => ({ from: x.from, to: x.to!, kind: x.color })),
    ...(drawing && drawing.to !== drawing.from ? [{ from: drawing.from, to: drawing.to, kind: drawing.color }] : []),
  ];
  const lit = new Map<string, ShapeColor>();
  for (const x of shapes) if (!x.to || x.to === x.from) lit.set(x.from, x.color);
  if (drawing && drawing.to === drawing.from) lit.set(drawing.from, drawing.color);

  const pieces = useMemo(() => parseBoard(fen), [fen]);

  // A piece is heard when it stands: at once here, on the 3D board when it gets there.
  const heard = useRef(fen);
  useEffect(() => {
    const before = heard.current;
    heard.current = fen;
    const s = before === fen ? null : soundOfStep(before, fen);
    // Boards behind another screen are silent.
    if (!s || !boardRef.current?.getClientRects().length) return;
    if (view.current) view.current.whenDown(() => void playSound(s));
    else void playSound(s);
  }, [fen]);
  useEffect(readySounds, []);
  const turn: Color = fen.split(' ')[1] === 'b' ? 'b' : 'w';

  useEffect(() => {
    const el = boardRef.current;
    if (!el) return;
    const observer = new ResizeObserver(() => setSize(el.clientWidth));
    observer.observe(el);
    setSize(el.clientWidth);
    return () => observer.disconnect();
  }, []);

  // A new position clears any half-made move, and so does the board
  // becoming read-only (the game ended, say, by a flag or a resignation,
  // with a piece picked up or the promotion choice open).
  const playable = legal.length > 0;
  useEffect(() => {
    setSelected(null);
    setDrag(null);
    setPromotion(null);
    setDrawing(null);
  }, [fen, playable]);

  // Taking the shapes away (Clear) also drops one still being drawn.
  useEffect(() => {
    if (shapes.length === 0) setDrawing(null);
  }, [shapes.length]);

  // On touch screens a tap ends with a click that the browser sends to
  // whatever is under the finger when it lifts. The board acts on
  // pointerdown, so by then the move may have changed the layout (the game
  // ended, a notice appeared) and the click would land on a button that
  // moved there. Taps the board has handled never need that click, so it
  // is cancelled. Taps on the promotion choice keep theirs.
  const touchOnBoard = useRef(false);
  useEffect(() => {
    watchPointers();
    const el = boardRef.current;
    if (!el) return;
    const onTouchEnd = (e: TouchEvent) => {
      const claimed = touchOnBoard.current;
      if (e.touches.length === 0) touchOnBoard.current = false;
      const inPicker = e.target instanceof Element && e.target.closest('.promotion') !== null;
      if (claimed && !inPicker && e.cancelable) e.preventDefault();
    };
    el.addEventListener('touchend', onTouchEnd, { passive: false });
    return () => el.removeEventListener('touchend', onTouchEnd);
  }, []);

  const movesFrom = useMemo(() => {
    const map = new Map<string, Legal[]>();
    for (const m of legal) {
      const list = map.get(m.from) ?? [];
      list.push(m);
      map.set(m.from, list);
    }
    return map;
  }, [legal]);

  const targets = useMemo(() => {
    const from = drag?.from ?? selected;
    return new Set((from && movesFrom.get(from)?.map((m) => m.to)) || []);
  }, [drag, selected, movesFrom]);

  // In 3D the view says which square is under the pointer.
  const prefs = useBoardPrefs();
  const added3D = useHas3D();
  const Board3D = useStage(boardRef, prefs.view === '3d' && added3D);
  const solid = Board3D !== null;
  const turning = useRef<{ id: number; x: number; y: number } | null>(null);
  useEffect(() => {
    if (!solid) return;
    const rect = boardRef.current?.getBoundingClientRect();
    if (drag?.moved && rect) view.current?.drag(drag.from, rect.left + drag.x, rect.top + drag.y);
    else view.current?.drag(null);
  }, [solid, drag]);
  // Pinching (which arrives as a wheel with Ctrl) comes nearer or steps back.
  useEffect(() => {
    const el = boardRef.current;
    if (!solid || !el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      view.current?.zoom(Math.exp(-e.deltaY * 0.008));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [solid]);

  const display = orientation === 'w' ? [...Array(64).keys()] : [...Array(64).keys()].reverse();
  const sq = size / 8;

  function squareAt(clientX: number, clientY: number): string | null {
    const el = boardRef.current;
    if (!el) return null;
    if (solid) return view.current?.squareAt(clientX, clientY, false) ?? null;
    const rect = el.getBoundingClientRect();
    const col = Math.floor(((clientX - rect.left) / rect.width) * 8);
    const row = Math.floor(((clientY - rect.top) / rect.height) * 8);
    if (col < 0 || col > 7 || row < 0 || row > 7) return null;
    const index = orientation === 'w' ? row * 8 + col : 63 - (row * 8 + col);
    return squareName(index);
  }

  /** The square meant by a press: in 3D a piece stands up over the squares behind it. */
  function pressedAt(clientX: number, clientY: number): string | null {
    const flat = squareAt(clientX, clientY);
    if (!solid || (flat && selected && targets.has(flat))) return flat;
    const man = view.current?.squareAt(clientX, clientY, true) ?? null;
    // One that cannot move does not stand in the way of one that can.
    return man && flat && !movesFrom.has(man) && movesFrom.has(flat) ? flat : man;
  }

  /** King onto its own rook means castling on that side. */
  function castlingTarget(from: string, to: string): string {
    const king = pieces[parseIndex(from)];
    const rook = pieces[parseIndex(to)];
    if (king?.role !== 'k' || rook?.role !== 'r' || rook.color !== king.color || from[1] !== to[1]) return to;
    const file = to > from ? 'g' : 'c';
    const square = `${file}${from[1]}`;
    return (movesFrom.get(from) ?? []).some((m) => m.to === square) ? square : to;
  }

  function tryMove(from: string, rawTo: string): boolean {
    const to = castlingTarget(from, rawTo);
    const candidates = (movesFrom.get(from) ?? []).filter((m) => m.to === to);
    if (candidates.length === 0) return false;
    if (candidates.length > 1 || candidates[0].promotion) {
      setPromotion({ from, to });
    } else {
      onMove?.(candidates[0].uci);
    }
    setSelected(null);
    return true;
  }

  const lastPointerDown = useRef(0);

  // Escape puts a picked-up piece down, or closes the promotion choice.
  const holding = selected !== null || promotion !== null;
  useEffect(() => {
    if (!holding) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setSelected(null);
      setDrag(null);
      setPromotion(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [holding]);

  /** Click-to-move: select a piece, or move the selected piece here. */
  function tapSquare(square: string): boolean {
    if (selected && selected !== square && tryMove(selected, square)) return true;
    // Tapping the king, then its rook, castles (handled above); tapping
    // another piece of yours selects it instead.
    if (movesFrom.has(square)) {
      setSelected(square);
      return false;
    }
    setSelected(null);
    return true;
  }

  /** A game button keeps focus after it is clicked (Chromium) or tabbed
   *  to, and would then answer Enter or Space. Playing on the board gives
   *  that up, so no key press after a move can resign or take back. */
  function releaseButtonFocus() {
    const active = document.activeElement;
    if (active instanceof HTMLElement && !boardRef.current?.contains(active) && active.matches('button, [role="button"]')) {
      active.blur();
    }
  }

  function onPointerDown(e: ReactPointerEvent<HTMLDivElement>) {
    // A second finger, or a palm, on the board is not a move.
    if (!e.isPrimary) return;
    lastPointerDown.current = performance.now();
    wakeSounds();
    if (e.pointerType !== 'mouse') touchOnBoard.current = true;
    releaseButtonFocus();
    if (onShapes && (e.button === 2 || (draw && e.button === 0))) {
      const from = squareAt(e.clientX, e.clientY);
      if (!from) return;
      const color: ShapeColor = draw && e.button === 0 ? draw : e.shiftKey ? 'R' : e.ctrlKey || e.metaKey ? 'B' : e.altKey ? 'Y' : 'G';
      setDrawing({ from, to: from, color });
      try {
        boardRef.current!.setPointerCapture(e.pointerId);
      } catch {
        // Capture is a nicety for drawing outside the board.
      }
      return;
    }
    // Beside the 3D board, or anywhere on one that is only to look at, a drag walks around it.
    if (solid && e.button === 0 && !promotion && (legal.length === 0 || !pressedAt(e.clientX, e.clientY))) {
      turning.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
      try {
        boardRef.current!.setPointerCapture(e.pointerId);
      } catch {
        // Capture is a nicety for dragging outside the board.
      }
      return;
    }
    if (e.button !== 0 || promotion || legal.length === 0) return;
    const square = pressedAt(e.clientX, e.clientY);
    if (!square) return;
    const wasSelected = selected === square;
    if (tapSquare(square)) return;
    const rect = boardRef.current!.getBoundingClientRect();
    setDrag({
      pointerId: e.pointerId,
      from: square,
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
      startX: e.clientX,
      startY: e.clientY,
      moved: false,
      wasSelected,
    });
    try {
      boardRef.current!.setPointerCapture(e.pointerId);
    } catch {
      // Capture is a nicety for dragging outside the board.
    }
  }

  // Some touch web views deliver only a click for very short taps, with no
  // pointerdown. A click soon after a pointerdown anywhere is not one of
  // those: it is the end of a tap the board already handled, or a click
  // left over from a tap elsewhere (a dialog closing under the finger), and
  // must not move a piece.
  function onClick(e: ReactMouseEvent<HTMLDivElement>) {
    const since = performance.now() - Math.max(lastPointerDown.current, lastPointerDownAnywhere);
    if (since < 800 || promotion || legal.length === 0) return;
    const square = pressedAt(e.clientX, e.clientY);
    if (!square) return;
    // A second tap on the selected piece puts it down.
    if (square === selected) setSelected(null);
    else tapSquare(square);
  }

  function onPointerMove(e: ReactPointerEvent<HTMLDivElement>) {
    const walk = turning.current;
    if (walk && walk.id === e.pointerId) {
      if (e.pointerType === 'mouse' && e.buttons === 0) turning.current = null;
      else {
        view.current?.orbit(e.clientX - walk.x, e.clientY - walk.y);
        turning.current = { id: walk.id, x: e.clientX, y: e.clientY };
      }
      return;
    }
    const d = drawingRef.current;
    if (d) {
      // No button held: the release went somewhere the board never heard of
      // (outside the window, a context menu). Drop the half-made shape
      // rather than leave a ghost arrow that follows the pointer.
      if (e.pointerType === 'mouse' && e.buttons === 0) {
        setDrawing(null);
        return;
      }
      const to = squareAt(e.clientX, e.clientY);
      if (to && to !== d.to) setDrawing({ ...d, to });
      return;
    }
    const drag = dragRef.current;
    if (!drag || e.pointerId !== drag.pointerId) return;
    const rect = boardRef.current!.getBoundingClientRect();
    const moved = drag.moved || Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) > 4;
    setDrag({ ...drag, x: e.clientX - rect.left, y: e.clientY - rect.top, moved });
  }

  function onPointerUp(e: ReactPointerEvent<HTMLDivElement>) {
    if (turning.current?.id === e.pointerId) {
      turning.current = null;
      return;
    }
    const d = drawingRef.current;
    if (d) {
      setDrawing(null);
      onShapes?.(toggleShape(shapes, { from: d.from, to: d.to === d.from ? undefined : d.to, color: d.color }));
      return;
    }
    const drag = dragRef.current;
    if (!drag || e.pointerId !== drag.pointerId) return;
    const target = squareAt(e.clientX, e.clientY);
    setDrag(null);
    // Pressing and lifting without really moving is a tap, even when the
    // finger wobbled over the edge into the next square: the piece stays
    // selected rather than stepping there. A second tap on a selected
    // piece puts it down (as a second click does on most boards).
    if (!drag.moved) {
      if (drag.wasSelected) setSelected(null);
      return;
    }
    if (target && target !== drag.from) {
      if (!tryMove(drag.from, target)) setSelected(null);
    }
  }

  function centre(square: string): [number, number] {
    let col = FILES.indexOf(square[0]);
    let row = 8 - Number(square[1]);
    if (orientation === 'b') {
      col = 7 - col;
      row = 7 - row;
    }
    return [col + 0.5, row + 0.5];
  }

  const promotionColor: Color = turn;

  const tints: (Tint | null)[] = [];
  const dots: number[] = [];
  if (solid) {
    for (let i = 0; i < 64; i++) {
      const name = squareName(i);
      const mark =
        flash?.square === name ? flash.kind : checkSquare === name ? 'check' : selected === name ? 'selected' : lit.get(name) ?? (lastMove && (lastMove.from === name || lastMove.to === name) ? 'last' : null);
      tints.push(mark ? TINT[mark] : null);
      dots.push(targets.has(name) ? (pieces[i] ? 2 : 1) : 0);
    }
  }

  return (
    <div
      className={`board ${blindfold ? 'blindfold' : ''} ${solid ? 'solid' : ''}`}
      ref={boardRef}
      style={{ ['--sq' as string]: `${sq}px` }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={(e) => {
        setDrawing(null);
        if (dragRef.current?.pointerId === e.pointerId) setDrag(null);
      }}
      // Capture can also end without a pointerup reaching the board (the
      // browser taking the pointer back); the piece must not stay stuck to
      // a finger that has gone. After a pointerup the drag is already over.
      onLostPointerCapture={(e) => {
        setDrawing(null);
        if (dragRef.current?.pointerId === e.pointerId) setDrag(null);
      }}
      onClick={onClick}
      onDoubleClick={(e) => {
        if (solid && !pressedAt(e.clientX, e.clientY)) view.current?.resetCamera();
      }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {Board3D && (
          <Board3D
            pieces={pieces}
            orientation={orientation}
            tints={tints}
            dots={dots}
            arrows={arrows.map((a) => ({ from: a.from, to: a.to, color: ARROW[a.kind ?? 'engine'] }))}
            hidden={blindfold || prefs.blindfold}
            prefs={prefs}
            size={size}
            handle={view}
            rival={rival && prefs.rival !== 'none' ? { ...rival, id: prefs.rival } : null}
            check={checkSquare ? (pieces[parseIndex(checkSquare)]?.color ?? null) : null}
          />
      )}
      {!solid && display.map((index, i) => {
        const name = squareName(index);
        const piece = pieces[index];
        const light = (Math.floor(index / 8) + (index % 8)) % 2 === 0;
        const classes = ['square', light ? 'light' : 'dark'];
        if (lastMove && (lastMove.from === name || lastMove.to === name)) classes.push('last');
        if (selected === name) classes.push('selected');
        if (checkSquare === name) classes.push('check');
        if (flash?.square === name) classes.push(`flash-${flash.kind}`);
        if (lit.has(name)) classes.push(`lit-${lit.get(name)}`);
        const isTarget = targets.has(name);
        const row = Math.floor(i / 8);
        const col = i % 8;
        return (
          <div key={name} className={classes.join(' ')} data-square={name}>
            {col === 0 && <span className="coord rank">{name[1]}</span>}
            {row === 7 && <span className="coord file">{name[0]}</span>}
            {isTarget && <span className={piece ? 'target capture' : 'target'} />}
            {piece && (
              <span
                className={`piece ${piece.color === 'w' ? 'white' : 'black'}`}
                data-piece={`${piece.color}${piece.role}`}
                style={drag?.moved && drag.from === name ? { opacity: 0.25 } : undefined}
              >
                {GLYPH[piece.role]}
                {'︎'}
              </span>
            )}
          </div>
        );
      })}

      {!solid && arrows.length > 0 && (
        <svg className="arrows" viewBox="0 0 8 8" aria-hidden>
          <defs>
            {(['engine', 'hint', 'good', 'bad', 'G', 'R', 'B', 'Y'] as const).map((k) => (
              <marker key={k} id={`head-${k}`} viewBox="0 0 10 10" refX="5" refY="5" markerWidth="3.2" markerHeight="3.2" orient="auto">
                <path d="M0,0 L10,5 L0,10 z" className={`arrow-${k}`} />
              </marker>
            ))}
          </defs>
          {arrows.map((a) => {
            const [x1, y1] = centre(a.from);
            const [x2, y2] = centre(a.to);
            const len = Math.hypot(x2 - x1, y2 - y1) || 1;
            const ex = x2 - ((x2 - x1) / len) * 0.38;
            const ey = y2 - ((y2 - y1) / len) * 0.38;
            const kind = a.kind ?? 'engine';
            return (
              <line
                key={`${a.from}${a.to}${kind}`}
                x1={x1}
                y1={y1}
                x2={ex}
                y2={ey}
                className={`arrow-${kind}`}
                strokeWidth={0.17}
                strokeLinecap="round"
                markerEnd={`url(#head-${kind})`}
              />
            );
          })}
        </svg>
      )}

      {!solid && drag?.moved && pieces[parseIndex(drag.from)] && (
        <span
          className={`piece dragging ${pieces[parseIndex(drag.from)]!.color === 'w' ? 'white' : 'black'}`}
          data-piece={`${pieces[parseIndex(drag.from)]!.color}${pieces[parseIndex(drag.from)]!.role}`}
          style={{ left: drag.x - sq / 2, top: drag.y - sq / 2 }}
        >
          {GLYPH[pieces[parseIndex(drag.from)]!.role]}
          {'︎'}
        </span>
      )}

      {promotion && (
        <div className="promotion" onPointerDown={(e) => e.stopPropagation()}>
          <div
            className="promotion-choices"
            style={solid ? { left: 2 * sq, top: 3.5 * sq, flexDirection: 'row' } : {
              left: (centre(promotion.to)[0] - 0.5) * sq,
              top: centre(promotion.to)[1] < 4 ? 0 : 4 * sq,
              flexDirection: centre(promotion.to)[1] < 4 ? 'column' : 'column-reverse',
            }}
          >
            {['q', 'n', 'r', 'b'].map((role) => (
              <button
                key={role}
                className={`promotion-choice piece ${promotionColor === 'w' ? 'white' : 'black'}`}
                data-piece={`${promotionColor}${role}`}
                onClick={() => {
                  if (!promotionReady()) return;
                  const m = (movesFrom.get(promotion.from) ?? []).find(
                    (x) => x.to === promotion.to && x.promotion === role,
                  );
                  setPromotion(null);
                  if (m) onMove?.(m.uci);
                }}
                title={{ q: 'Queen', n: 'Knight', r: 'Rook', b: 'Bishop' }[role]}
              >
                {GLYPH[role]}
                {'︎'}
              </button>
            ))}
          </div>
          <button
            className="promotion-cancel"
            onClick={() => promotionReady() && setPromotion(null)}
            aria-label="Cancel promotion"
          />
        </div>
      )}
    </div>
  );
}

function parseIndex(square: string): number {
  return (8 - Number(square[1])) * 8 + FILES.indexOf(square[0]);
}

/** Vertical evaluation bar beside the board. */
export function EvalBar({ share, text, orientation }: { share: number; text: string; orientation: Color }) {
  const white = Math.max(2, Math.min(98, share));
  return (
    <div className={`evalbar ${orientation === 'b' ? 'flipped' : ''}`} title={`Evaluation ${text}`}>
      <div className="evalbar-white" style={{ height: `${white}%` }} />
      <span className={`evalbar-text ${share >= 50 ? 'on-white' : 'on-black'}`}>{text.replace(/^\+/, '')}</span>
    </div>
  );
}
