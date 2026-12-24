// The opening tree of a repertoire: lines and games laid on top of each
// other, so that what is shared is there once and every branch shows. Games
// become lines of the repertoire by way of it: cut after so many moves,
// without the moves hardly anybody played and the branches left out.

import { moveLabel, START_FEN } from '../chess';
import type { Color, MoveJson } from '../types';

export interface RepNode {
  /** The moves from the start to here, which also names the node. */
  key: string;
  move: MoveJson | null;
  ply: number;
  /** How many games (or lines) came through here. */
  count: number;
  /** The most played first. */
  next: RepNode[];
}

const rootNode = (): RepNode => ({ key: '', move: null, ply: 0, count: 0, next: [] });
export const fenOf = (n: RepNode): string => n.move?.fen ?? START_FEN;

/** The tree of `games`, each up to `plies` half-moves. */
export function treeOf(games: { moves: MoveJson[] }[], plies = Infinity): RepNode {
  const root = rootNode();
  for (const g of games) {
    let at = root;
    at.count++;
    for (const m of g.moves.slice(0, plies)) {
      let n = at.next.find((x) => x.move!.uci === m.uci);
      if (!n) at.next.push((n = { key: at.key ? `${at.key} ${m.uci}` : m.uci, move: m, ply: at.ply + 1, count: 0, next: [] }));
      n.count++;
      at = n;
    }
  }
  const order = (n: RepNode) => {
    n.next.sort((a, b) => b.count - a.count);
    n.next.forEach(order);
  };
  order(root);
  return root;
}

/** The tree without the branches left out and those fewer than `least` games came through. */
export function pruned(n: RepNode, out: ReadonlySet<string>, least = 1): RepNode {
  return { ...n, next: n.next.filter((x) => !out.has(x.key) && x.count >= least).map((x) => pruned(x, out, least)) };
}

/** The tree with at most `most` nodes, by leaving out what was played least, and how often a move must have been played to be in it. */
export function fitting(root: RepNode, most: number): { tree: RepNode; least: number } {
  const count = (n: RepNode): number => n.next.reduce((s, x) => s + 1 + count(x), 0);
  for (let least = 1; ; least++) {
    const tree = least === 1 ? root : pruned(root, new Set(), least);
    if (count(tree) <= most || !tree.next.length) return { tree, least };
  }
}

/** The nodes from the start to `key`, the start included; as far as the tree has them. */
export function pathTo(root: RepNode, key: string): RepNode[] {
  const path = [root];
  for (const uci of key ? key.split(' ') : []) {
    const n = path[path.length - 1].next.find((x) => x.move!.uci === uci);
    if (!n) break;
    path.push(n);
  }
  return path;
}

/** The lines of the tree for `color`: each ends with a move of theirs, as that is what is practised. */
export function linesOf(root: RepNode, color: Color): MoveJson[][] {
  const found = new Map<string, MoveJson[]>();
  const walk = (n: RepNode, moves: MoveJson[]) => {
    if (n.next.length) return n.next.forEach((x) => walk(x, [...moves, x.move!]));
    const mine = moves.length % 2 === (color === 'w' ? 1 : 0) ? moves : moves.slice(0, -1);
    if (mine.length) found.set(mine.map((m) => m.uci).join(' '), mine);
  };
  walk(root, []);
  // Without the other side's last move, one line may have become the start of another.
  const keys = [...found.keys()];
  return keys.filter((k) => !keys.some((o) => o !== k && o.startsWith(`${k} `))).map((k) => found.get(k)!);
}

/** The lines that the repertoire does not have yet, also not as the start of a longer one. */
export function newLines(lines: MoveJson[][], have: { color: Color; moves: { uci: string }[] }[], color: Color): MoveJson[][] {
  const known = have.filter((l) => l.color === color).map((l) => l.moves.map((m) => m.uci).join(' '));
  return lines.filter((l) => {
    const k = l.map((m) => m.uci).join(' ');
    return !known.some((o) => o === k || o.startsWith(`${k} `));
  });
}

/** Names for lines that belong together: what they share, and the move that sets each apart. */
export function nameLines(name: string, lines: MoveJson[][]): string[] {
  if (lines.length === 1) return [name];
  return lines.map((l) => {
    let shared = 0;
    for (const o of lines) {
      if (o === l) continue;
      let i = 0;
      while (i < l.length && l[i].uci === o[i]?.uci) i++;
      shared = Math.max(shared, i);
    }
    const at = Math.min(shared, l.length - 1);
    return `${name}: ${moveLabel(START_FEN, at)} ${l[at].san}`;
  });
}

/** The positions where the user has more than one move to choose from: a repertoire is easier to learn with one. */
export function undecided(root: RepNode, color: Color): RepNode[] {
  const out: RepNode[] = [];
  const walk = (n: RepNode) => {
    if (n.next.length > 1 && n.ply % 2 === (color === 'w' ? 0 : 1)) out.push(n);
    n.next.forEach(walk);
  };
  walk(root);
  return out;
}
