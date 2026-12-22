// Undo and redo on the analysis board: the game as it was before each
// change to its moves or notes. Plain data; Analysis.tsx keeps one for the
// game it shows.

import type { Notes } from '../annotations';
import type { GTree } from './gametree';

export interface BoardState {
  tree: GTree;
  notes: Notes;
  cur: number;
}

export interface History {
  past: BoardState[];
  future: BoardState[];
  /** The move whose note the last change was to: typing a comment is one step, not one a letter. */
  typing: string | null;
}

/** How many changes can be undone. */
export const MAX_UNDO = 200;

export const emptyHistory = (): History => ({ past: [], future: [], typing: null });

/** The one note that differs between `a` and `b`, or null when none or several do. */
function changedNote(a: Notes, b: Notes): string | null {
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => a[k] !== b[k]);
  return keys.length === 1 ? keys[0] : null;
}

/** The history after `before` was changed into `after`. */
export function record(h: History, before: BoardState, after: BoardState): History {
  const typing = before.tree === after.tree ? changedNote(before.notes, after.notes) : null;
  if (typing !== null && typing === h.typing && h.past.length) return { ...h, future: [] };
  return { past: [...h.past, before].slice(-MAX_UNDO), future: [], typing };
}

/** One change back (or `null` when there is nothing to undo); `now` is what the board shows. */
export function undo(h: History, now: BoardState): { history: History; state: BoardState } | null {
  const state = h.past[h.past.length - 1];
  if (!state) return null;
  return { state, history: { past: h.past.slice(0, -1), future: [now, ...h.future], typing: null } };
}

/** The change taken back last, made again. */
export function redo(h: History, now: BoardState): { history: History; state: BoardState } | null {
  const [state, ...future] = h.future;
  if (!state) return null;
  return { state, history: { past: [...h.past, now], future, typing: null } };
}
