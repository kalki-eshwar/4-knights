// Writing what a review found into the game: symbols on the mistakes, the
// better line beside each as a variation, and where the game left known play.
// Nothing the user wrote is changed: a move that has a symbol keeps it, and
// text is added after the user's own.

import type { Note, Notes } from '../annotations';
import type { MoveJson } from '../types';
import { addMove, keyOf, mainline, type GTree } from './gametree';
import type { ReviewedMove } from './review';

const SYMBOL = { inaccuracy: '?!', mistake: '?', blunder: '??' } as const;

/** "+0.3" from White's side; a clamped score is a win. */
export function evalText(cp: number): string {
  if (cp >= 1000) return 'White is winning';
  if (cp <= -1000) return 'Black is winning';
  const p = (cp / 100).toFixed(1);
  return cp > 0 && p !== '0.0' ? `+${p}` : p.replace('-0.0', '0.0').replace('-', '−');
}

export interface Better {
  move: ReviewedMove;
  /** The line the engine preferred, from the position before the move. */
  line: MoveJson[];
  /** Why it was a mistake, and what was better, in words. */
  text?: string;
}

/** The first move not known to the database, and in how many games the position before it was reached. */
export interface Novelty {
  index: number;
  before: number;
  database: string;
}

const same = (a: Note | undefined, text: string) => (a?.comment.includes(text) ? a.comment : [a?.comment.trim(), text].filter(Boolean).join(' '));

/** Whether the move changed nothing that matters: won (or lost) by a lot before it and after. */
export const stillDecided = (m: { before: number; after: number }): boolean =>
  Math.min(Math.abs(m.before), Math.abs(m.after)) >= 500 && m.before > 0 === m.after > 0;

export function annotate(tree: GTree, notes: Notes, mistakes: Better[], novelty: Novelty | null): { tree: GTree; notes: Notes } {
  const main = mainline(tree);
  const next: Notes = { ...notes };
  const add = (key: string, symbol: string, text: string) => {
    const old = next[key];
    next[key] = { symbol: old?.symbol || symbol, comment: text ? same(old, text) : (old?.comment ?? ''), shapes: old?.shapes ?? [] };
  };
  for (const { move, line, text } of mistakes) {
    const node = main[move.index];
    if (node === undefined || move.cls === 'ok' || stillDecided(move)) continue;
    const better = line[0] && line[0].uci !== tree.nodes[node].move!.uci ? line[0] : null;
    add(keyOf(tree, node), SYMBOL[move.cls], `${evalText(move.before)} → ${evalText(move.after)}.${text ? ` ${text}` : better ? ` Better was ${better.san}.` : ''}`);
    if (!better) continue;
    let at = tree.nodes[node].parent;
    for (const m of line) {
      const r = addMove(tree, at, m);
      tree = r.tree;
      at = r.id;
    }
    if (!main.includes(at)) add(keyOf(tree, at), '', evalText(move.before));
  }
  if (novelty && main[novelty.index] !== undefined) {
    add(keyOf(tree, main[novelty.index]), 'N', `New in ${novelty.database} (${novelty.before.toLocaleString('en')} ${novelty.before === 1 ? 'game' : 'games'} to here).`);
  }
  return { tree, notes: next };
}

/**
 * The first move no other game of the database played. `known` gives the
 * games that played each move from a position, by move; `own` is whether the
 * game itself is one of them.
 */
export async function findNovelty(
  startFen: string,
  moves: MoveJson[],
  own: boolean,
  known: (fen: string) => Promise<Map<string, number>>,
): Promise<{ index: number; before: number } | null> {
  const mine = own ? 1 : 0;
  for (let i = 0; i < moves.length; i++) {
    const from = await known(i === 0 ? startFen : moves[i - 1].fen);
    if ((from.get(moves[i].uci) ?? 0) > mine) continue;
    const before = [...from.values()].reduce((a, b) => a + b, 0) - mine;
    // A position nobody else reached has no theory to leave.
    return before > 0 ? { index: i, before } : null;
  }
  return null;
}
