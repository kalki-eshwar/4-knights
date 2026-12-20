// A game with variations: a tree of moves. Node 0 is the starting position;
// the first child of a node is the main continuation, the others are
// variations. Nothing here knows chess: moves arrive with their SAN and the
// position after them.

import type { MoveJson } from '../types';

export interface TNode {
  id: number;
  move: MoveJson | null;
  parent: number;
  children: number[];
}

export interface GTree {
  nodes: TNode[];
}

export const newTree = (): GTree => ({ nodes: [{ id: 0, move: null, parent: -1, children: [] }] });

/** A tree that is one line. */
export function fromMoves(moves: MoveJson[]): GTree {
  const nodes: TNode[] = [{ id: 0, move: null, parent: -1, children: moves.length ? [1] : [] }];
  moves.forEach((m, i) => nodes.push({ id: i + 1, move: m, parent: i, children: i + 1 < moves.length ? [i + 2] : [] }));
  return { nodes };
}

/** The move made from `at`, as a child: an existing one if the move is already there. */
export function addMove(t: GTree, at: number, m: MoveJson): { tree: GTree; id: number } {
  const known = t.nodes[at].children.find((c) => t.nodes[c].move?.uci === m.uci);
  if (known !== undefined) return { tree: t, id: known };
  const id = t.nodes.length;
  const nodes = t.nodes.slice();
  nodes[at] = { ...nodes[at], children: [...nodes[at].children, id] };
  nodes.push({ id, move: m, parent: at, children: [] });
  return { tree: { nodes }, id };
}

/** Node ids from the first move down to `id` (the root is not included). */
export function pathTo(t: GTree, id: number): number[] {
  const out: number[] = [];
  for (let n = id; n > 0; n = t.nodes[n].parent) out.push(n);
  return out.reverse();
}

export const depthOf = (t: GTree, id: number): number => pathTo(t, id).length;

/** The main line from the start. */
export function mainline(t: GTree): number[] {
  const out: number[] = [];
  for (let n = t.nodes[0].children[0]; n !== undefined; n = t.nodes[n].children[0]) out.push(n);
  return out;
}

/** The way to `id`, then on along first children: what the board can step through. */
export function lineThrough(t: GTree, id: number): number[] {
  const out = pathTo(t, id);
  for (let n = t.nodes[id].children[0]; n !== undefined; n = t.nodes[n].children[0]) out.push(n);
  return out;
}

export const isMain = (t: GTree, id: number): boolean => pathTo(t, id).every((n) => t.nodes[t.nodes[n].parent].children[0] === n);

/** Takes `id` and everything after it out of the tree; returns the node to stand on. */
export function remove(t: GTree, id: number): { tree: GTree; at: number } {
  if (id === 0) return { tree: t, at: 0 };
  const parent = t.nodes[id].parent;
  const nodes = t.nodes.slice();
  nodes[parent] = { ...nodes[parent], children: nodes[parent].children.filter((c) => c !== id) };
  return { tree: { nodes }, at: parent };
}

/** Makes the variation holding `id` the main line at the place it branches. Returns null if there is nothing to promote. */
export function promote(t: GTree, id: number): GTree | null {
  // Climb to the first node on the way that is not its parent's first child.
  for (let n = id; n > 0; n = t.nodes[n].parent) {
    const p = t.nodes[n].parent;
    const kids = t.nodes[p].children;
    if (kids[0] !== n) {
      const nodes = t.nodes.slice();
      nodes[p] = { ...nodes[p], children: [n, ...kids.filter((c) => c !== n)] };
      return { nodes };
    }
  }
  return null;
}

/** The moves along `ids`. */
export const movesOf = (t: GTree, ids: number[]): MoveJson[] => ids.map((n) => t.nodes[n].move!);

/** A name for a position in the game: the moves that lead to it. */
export const keyOf = (t: GTree, id: number): string => pathTo(t, id).map((n) => t.nodes[n].move!.uci).join(' ');

/** Whether `a` and `b` have the same main line (variations ignored). */
export function sameMain(a: GTree, b: GTree): boolean {
  const x = mainline(a), y = mainline(b);
  return x.length === y.length && x.every((n, i) => a.nodes[n].move!.uci === b.nodes[y[i]].move!.uci);
}
