// What the board sounds like when one position follows another.

import { parseBoard, type Piece } from '../chess';
import type { Color } from '../types';
import type { SoundName } from './knocks';

const plyOf = (fen: string): number => {
  const f = fen.split(' ');
  return (Number(f[5]) || 1) * 2 + (f[1] === 'b' ? 1 : 0);
};

/** The sound of going from `before` to `after`; null if nothing was moved, or a whole new position came. */
export function soundOfStep(before: string, after: string): SoundName | null {
  const step = plyOf(after) - plyOf(before);
  // Some screens show a move and its answer in one go.
  if (Math.abs(step) === 2) return soundOfTwo(before, after, step > 0);
  if (Math.abs(step) !== 1) return null;
  // Taking a move back is setting a piece down too, whatever it was.
  const [a, b] = step > 0 ? [parseBoard(before), parseBoard(after)] : [parseBoard(after), parseBoard(before)];
  const changed = a.flatMap((p, i) => (p?.role === b[i]?.role && p?.color === b[i]?.color ? [] : [i]));
  if (changed.length < 2 || changed.length > 4) return null;
  if (step < 0) return 'move';
  const mover: Color = before.split(' ')[1] === 'b' ? 'b' : 'w';
  const count = (men: (Piece | null)[], color: Color, role?: string) => men.filter((p) => p && p.color === color && (!role || p.role === role)).length;
  const other: Color = mover === 'w' ? 'b' : 'w';
  const gone = count(a, other) - count(b, other);
  if (count(a, mover) !== count(b, mover) || gone < 0 || gone > 1) return null;
  const moved = (role: string) => changed.some((i) => b[i]?.color === mover && b[i]?.role === role);
  return count(b, mover, 'p') < count(a, mover, 'p') ? 'promote' : gone ? 'capture' : moved('k') && moved('r') ? 'castle' : 'move';
}

function soundOfTwo(before: string, after: string, onward: boolean): SoundName | null {
  const [a, b] = [parseBoard(before), parseBoard(after)];
  const changed = a.filter((p, i) => p?.role !== b[i]?.role || p?.color !== b[i]?.color).length;
  const gone = a.filter(Boolean).length - b.filter(Boolean).length;
  if (changed < 2 || changed > 8 || Math.abs(gone) > 2 || (onward && gone < 0)) return null;
  return onward && gone ? 'capture' : 'move';
}
