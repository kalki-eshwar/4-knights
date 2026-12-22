// The picture of a board in 3D. `Board` keeps the rules, the clicks and the
// drags; this shows the position, and hands `Board` the view to ask which
// square is where.

import { useEffect, useLayoutEffect, useRef, useState, type MutableRefObject } from 'react';
import type { BoardPrefs } from '../boardTheme';
import { BOARD_THEMES } from '../boardTheme';
import type { Piece } from '../chess';
import type { Color } from '../types';
import type { Tint } from './materials';
import type { Role } from './shapes';
import { raysFailed, stageFailed } from './stage';
import { View3D, type Arrow3D, type Rival3D } from './view';

/** The one view, and its canvas, which goes to the board that shows it. */
let view: View3D | null = null;
let canvas: HTMLCanvasElement | null = null;
let ending = 0;
let progress: ((part: number) => void) | null = null;

function drop() {
  view?.dispose();
  canvas?.remove();
  view = null;
  canvas = null;
}

function theView(): View3D {
  window.clearTimeout(ending);
  if (view) return view;
  canvas = document.createElement('canvas');
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', 'The board in 3D');
  view = new View3D(canvas, (p) => progress?.(p));
  view.onNoRays = raysFailed;
  view.onLost = () => {
    drop();
    stageFailed('The graphics chip gave up on the 3D board.');
  };
  return view;
}

interface Props {
  pieces: (Piece | null)[];
  orientation: Color;
  tints: (Tint | null)[];
  dots: number[];
  arrows: Arrow3D[];
  hidden: boolean;
  prefs: BoardPrefs;
  size: number;
  handle: MutableRefObject<View3D | null>;
  rival: Rival3D | null;
  /** Whose king is in check. */
  check: Color | null;
}

export default function Board3D({ pieces, orientation, tints, dots, arrows, hidden, prefs, size, handle, rival, check }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const [part, setPart] = useState(0);

  useLayoutEffect(() => {
    let v: View3D;
    try {
      v = theView();
    } catch {
      drop();
      stageFailed('This device cannot draw in 3D (it needs WebGL 2).');
      return;
    }
    host.current!.append(canvas!);
    handle.current = v;
    progress = setPart;
    return () => {
      handle.current = null;
      progress = null;
      // The next board may want it in a moment; if none does, the memory is given back.
      ending = window.setTimeout(drop, 20_000);
    };
  }, [handle]);

  const { place, men, rays, coords, theme } = prefs;
  useEffect(() => {
    const t = BOARD_THEMES.find((x) => x.id === theme) ?? BOARD_THEMES[0];
    handle.current?.setLook({ place, men, rays, coords, light: t.light, dark: t.dark });
  }, [handle, place, men, rays, coords, theme]);
  useEffect(() => handle.current?.resize(size), [handle, size]);
  useEffect(() => handle.current?.setSide(orientation), [handle, orientation]);
  // Before the men, as whoever sits there may have to move one of them.
  const { id = null, color = null, thinking = false, ended = null, round = 0, live = true, hurry = false } = rival ?? {};
  useEffect(() => {
    handle.current?.setRival(id && color ? { id, color, thinking, ended, round, live, hurry } : null);
  }, [handle, id, color, thinking, ended, round, live, hurry]);
  useEffect(() => {
    handle.current?.setMen(
      pieces.flatMap((p, square) => (p ? [{ square, role: p.role as Role, color: p.color }] : [])),
      hidden,
    );
  }, [handle, pieces, hidden]);
  // And after them, what it means.
  useEffect(() => {
    if (live) handle.current?.tellRival({ check, ended });
  }, [handle, check, ended, live]);
  // Compared by what is in them, so that a new array with the same marks does not start the picture over.
  const marks = JSON.stringify([tints, dots]);
  useEffect(() => handle.current?.setSquares(tints, dots), [handle, marks]); // eslint-disable-line react-hooks/exhaustive-deps
  const lines = JSON.stringify(arrows);
  useEffect(() => handle.current?.setArrows(arrows), [handle, lines]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="stage" ref={host}>
      {rays && part > 0 && part < 1 && <span className="stage-progress" style={{ width: `${part * 100}%` }} aria-hidden />}
    </div>
  );
}
