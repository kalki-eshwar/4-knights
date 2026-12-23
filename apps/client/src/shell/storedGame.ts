// Games of a database on the analysis board: opened with the comments and
// variations stored with them, and with the changes the user made to them
// here before (kept on this device, see annotations.ts).

import { loadSaved, type Notes, type SavedGame } from '../annotations';
import { samePosition } from '../chess';
import type { GameJson, Line, MoveJson } from '../types';
import { addMove, compact, fromMoves, sameMain, withExtras, type GTree } from './gametree';
import { importGame } from './pgnImport';

const ucis = (moves: { uci: string }[]): string => moves.map((m) => m.uci).join(' ');

/** What identifies a stored game besides its number: where it starts and its moves. */
export const originOf = (startFen: string, moves: { uci: string }[]): string => `${startFen}|${ucis(moves)}`;

/** The name a game's notes are kept under, or null for a game that is not from a database (or no longer known which). */
export const notesKey = (dbPath: string | undefined, id: number | undefined): string | null => (dbPath && id ? `${dbPath}#${id}` : null);

/** A database game as a line to open, at the half-move where `fen` occurs if it does. */
export function lineOfGame(g: GameJson, fen?: string): Line {
  const at = fen ? (samePosition(g.start_fen, fen) ? 0 : g.moves.findIndex((m) => samePosition(m.fen, fen)) + 1) : 0;
  const line: Line = { startFen: g.start_fen, moves: g.moves, header: g.header, dbPath: g.db_path, cur: at > 0 ? at : 0 };
  if (g.annotated) {
    const { tree, notes } = importGame(g.annotated);
    // The text and the stored moves are the same game; should they ever
    // differ, the moves are what the database searched and counted.
    if (sameMain(tree, fromMoves(g.moves))) line.stored = { tree, notes };
  }
  return line;
}

/** The node reached by playing `moves` from the start, as far as the tree has them. */
export function nodeAfter(t: GTree, moves: { uci: string }[]): number {
  let at = 0;
  for (const m of moves) {
    const next = t.nodes[at].children.find((c) => t.nodes[c].move?.uci === m.uci);
    if (next === undefined) break;
    at = next;
  }
  return at;
}

/** Whether `moves` can be played through the tree, on its main line or in its variations. */
function hasLine(t: GTree, moves: { uci: string }[]): boolean {
  let at = 0;
  for (const m of moves) {
    const next = t.nodes[at].children.find((c) => t.nodes[c].move?.uci === m.uci);
    if (next === undefined) return false;
    at = next;
  }
  return true;
}

/** Whether what was kept belongs to this game, and not to another that had its number. */
function isFor(kept: SavedGame, line: Line): boolean {
  if (kept.origin !== undefined) return kept.origin === originOf(line.startFen, line.moves);
  // Kept by a version that did not say: the game's moves must be in it, on
  // the main line or, once a variation was made the main line, beside it.
  return line.moves.length ? hasLine(kept.tree, line.moves) : sameMain(kept.tree, fromMoves([]));
}

/** `mine` with the moves and notes of `stored` that it lacks; where both have a note, `mine` stays. */
export function mergeStored(mine: { tree: GTree; notes: Notes }, stored: { tree: GTree; notes: Notes }): { tree: GTree; notes: Notes } {
  let tree = mine.tree;
  const at = new Map<number, number>([[0, 0]]);
  const walk = [0];
  while (walk.length) {
    const from = walk.pop()!;
    for (const c of stored.tree.nodes[from].children) {
      const added = addMove(tree, at.get(from)!, stored.tree.nodes[c].move as MoveJson);
      tree = added.tree;
      at.set(c, added.id);
      walk.push(c);
    }
  }
  return { tree, notes: { ...stored.notes, ...mine.notes } };
}

export interface OpenGame {
  tree: GTree;
  notes: Notes;
  /** The game as the database has it; undefined for a restored tab, which holds only what it showed. */
  base?: { tree: GTree; notes: Notes };
  origin?: string;
  /** Whether changes made here are not in the database yet. */
  changed: boolean;
}

/** What a line opens as: the changes kept for it, else what the database stores, else its moves. */
export function openLine(line: Line): OpenGame {
  if (line.imported) {
    // Changes are kept as they are made, so a restored tab has some if they are there.
    const key = notesKey(line.dbPath, line.header?.id);
    const kept = key ? loadSaved(key) : null;
    return { ...line.imported, origin: line.origin, changed: !!kept && (kept.origin === undefined || kept.origin === line.origin) };
  }
  const base = line.stored ?? { tree: fromMoves(line.moves), notes: {} };
  const key = notesKey(line.dbPath, line.header?.id);
  if (!key) return { ...base, base, changed: false };
  const origin = originOf(line.startFen, line.moves);
  const kept = loadSaved(key);
  if (!kept || !isFor(kept, line)) return { ...base, base, origin, changed: false };
  const mine = { tree: compact(kept.tree).tree, notes: kept.notes };
  // Versions that did not keep the origin opened games without the stored
  // comments, so those are not in what was kept.
  const game = kept.origin === undefined ? mergeStored(mine, base) : mine;
  // Kept before clock times and the like were, or without them.
  return { tree: withExtras(game.tree, base.tree), notes: game.notes, base, origin, changed: !sameGame(game, base) };
}

/** Whether two games have the same moves, variations (in the same order) and notes. */
export function sameGame(a: { tree: GTree; notes: Notes }, b: { tree: GTree; notes: Notes }): boolean {
  if (a.tree !== b.tree && outline(a.tree) !== outline(b.tree)) return false;
  if (a.notes === b.notes) return true;
  const keys = new Set([...Object.keys(a.notes), ...Object.keys(b.notes)]);
  return [...keys].every((k) => JSON.stringify(a.notes[k]) === JSON.stringify(b.notes[k]));
}

/** The moves of a tree in reading order, whatever its nodes are numbered. */
function outline(t: GTree): string {
  const out: string[] = [];
  const walk = [[0, 0]];
  while (walk.length) {
    const [n, depth] = walk.pop()!;
    // How deep a move is says where it belongs in reading order.
    out.push(`${depth} ${t.nodes[n].move?.uci ?? ''}`);
    for (const c of [...t.nodes[n].children].reverse()) walk.push([c, depth + 1]);
  }
  return out.join('\n');
}

