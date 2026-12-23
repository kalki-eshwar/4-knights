// A game with variations: a tree of moves. Node 0 is the starting position;
// the first child of a node is the main continuation, the others are
// variations. Nothing here knows chess: moves arrive with their SAN and the
// position after them.

import type { MoveJson } from '../types';

/** What a PGN says about a move that the board has no place for, kept so that saving the game does not lose it. */
export interface Extra {
  /** Symbols besides the one shown. */
  nags?: number[];
  /** Clock times and engine scores: `[%clk 0:03:00][%eval 0.2]`. */
  commands?: string;
}

export interface TNode {
  id: number;
  move: MoveJson | null;
  parent: number;
  children: number[];
  extra?: Extra;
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

/** `t` with what `from` keeps besides each move, where `t` has nothing of its own. */
export function withExtras(t: GTree, from: GTree): GTree {
  if (t === from || !from.nodes.some((n) => n.extra)) return t;
  const nodes = t.nodes.slice();
  const walk: [number, number][] = [[0, 0]];
  while (walk.length) {
    const [mine, theirs] = walk.pop()!;
    const extra = from.nodes[theirs].extra;
    if (extra && !nodes[mine].extra) nodes[mine] = { ...nodes[mine], extra };
    for (const c of from.nodes[theirs].children) {
      const same = nodes[mine].children.find((x) => nodes[x].move?.uci === from.nodes[c].move?.uci);
      if (same !== undefined) walk.push([same, c]);
    }
  }
  return { nodes };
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

/** The tree with only the nodes that can be reached from its start, numbered in order; `at` gives the new number of an old one. */
export function compact(t: GTree): { tree: GTree; at: (id: number) => number } {
  const kept = new Set<number>([0]);
  const walk = [0];
  while (walk.length) {
    for (const c of t.nodes[walk.pop()!].children) {
      if (kept.has(c)) continue;
      kept.add(c);
      walk.push(c);
    }
  }
  if (kept.size === t.nodes.length) return { tree: t, at: (id) => id };
  const now = new Map([...kept].sort((a, b) => a - b).map((id, i) => [id, i]));
  const nodes = [...now].map(([id, i]) => {
    const n = t.nodes[id];
    return { ...n, id: i, parent: id === 0 ? -1 : now.get(n.parent)!, children: n.children.map((c) => now.get(c)!) };
  });
  return { tree: { nodes }, at: (id) => now.get(id) ?? 0 };
}

/** Takes `id` and everything after it out of the tree; returns the node to stand on. The nodes left are numbered anew. */
export function remove(t: GTree, id: number): { tree: GTree; at: number } {
  if (id === 0) return { tree: t, at: 0 };
  const parent = t.nodes[id].parent;
  const nodes = t.nodes.slice();
  nodes[parent] = { ...nodes[parent], children: nodes[parent].children.filter((c) => c !== id) };
  const left = compact({ nodes });
  return { tree: left.tree, at: left.at(parent) };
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

/**
 * `t` with the moves of a game that is still being played brought up to date
 * from `fresh`, which has the moves played so far. The moves played are the
 * main line; what the user tried stays, as variations. `before` has the moves
 * as they were known until now: whoever stood on the last one goes along to
 * the new last one, also when the broadcast has put a wrong move right.
 */
export function followGame(t: GTree, cur: number, fresh: GTree, before: GTree): { tree: GTree; cur: number } {
  let tip: number | undefined = 0;
  for (const n of mainline(before)) {
    tip = tip === undefined ? undefined : t.nodes[tip].children.find((c) => t.nodes[c].move?.uci === before.nodes[n].move?.uci);
  }
  let tree = t;
  let at = 0;
  for (const n of mainline(fresh)) {
    const played = fresh.nodes[n];
    const parent = at;
    const r = addMove(tree, parent, played.move!);
    tree = r.tree;
    at = r.id;
    const kids = tree.nodes[parent].children;
    if (kids[0] !== at || (played.extra && !tree.nodes[at].extra)) {
      const nodes = tree.nodes.slice();
      nodes[parent] = { ...nodes[parent], children: [at, ...kids.filter((c) => c !== at)] };
      if (played.extra && !nodes[at].extra) nodes[at] = { ...nodes[at], extra: played.extra };
      tree = { nodes };
    }
  }
  return { tree, cur: cur === tip ? at : cur };
}

/** The moves along `ids`. */
export const movesOf = (t: GTree, ids: number[]): MoveJson[] => ids.map((n) => t.nodes[n].move!);

/** A name for a position in the game: the moves that lead to it. */
export const keyOf = (t: GTree, id: number): string => pathTo(t, id).map((n) => t.nodes[n].move!.uci).join(' ');

/**
 * The notes by the number of the move they belong to. Each note finds its move:
 * naming every move instead, to see whether it has a note, takes seconds in a
 * game of thousands of moves.
 */
export function notesByMove<N>(t: GTree, notes: Record<string, N>): Map<number, N> {
  const out = new Map<number, N>();
  for (const [key, note] of Object.entries(notes)) {
    let at: number | undefined = 0;
    if (key) {
      for (const uci of key.split(' ')) {
        at = t.nodes[at].children.find((c) => t.nodes[c].move!.uci === uci);
        if (at === undefined) break;
      }
    }
    if (at !== undefined) out.set(at, note);
  }
  return out;
}

/** Whether `a` and `b` have the same main line (variations ignored). */
export function sameMain(a: GTree, b: GTree): boolean {
  const x = mainline(a), y = mainline(b);
  return x.length === y.length && x.every((n, i) => a.nodes[n].move!.uci === b.nodes[y[i]].move!.uci);
}
