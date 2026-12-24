// Pasted or loaded PGN as a game on the analysis board: the backend reads
// the text (`parse_pgn`) and this turns its answer into a tree with
// symbols, comments and drawn shapes.

import { START_FEN } from '../chess';
import { SYMBOLS, type Note, type Notes, type Shape, type ShapeColor } from '../annotations';
import type { GameHeader, Line, MoveJson } from '../types';
import { addMove, keyOf, mainline, movesOf, newTree, type Extra, type GTree } from './gametree';

export interface ParsedNode {
  id: number;
  parent: number;
  uci: string;
  san: string;
  fen: string;
  nags: number[];
  comment: string;
}

export interface ParsedGame {
  tags: [string, string][];
  start_fen: string;
  /** What is said before the first move. */
  intro?: string;
  nodes: ParsedNode[];
  errors: string[];
}

/** What a game of the text looks like on the board. */
export interface Imported {
  line: Line;
  tree: GTree;
  notes: Notes;
}

const SHAPE_COLOR: Record<string, ShapeColor> = { G: 'G', R: 'R', B: 'B', Y: 'Y' };

/** Reads `[%csl Gd4,Re5]` and `[%cal Ge2e4]` out of a comment. */
export function readShapes(comment: string): { text: string; shapes: Shape[]; commands: string } {
  const shapes: Shape[] = [];
  let commands = '';
  const text = comment
    .replace(/\[%(csl|cal)\s+([^\]]*)\]/g, (_, kind: string, list: string) => {
      for (const item of list.split(',')) {
        const m = (kind === 'csl' ? /^([GRBY])([a-h][1-8])$/ : /^([GRBY])([a-h][1-8])([a-h][1-8])$/).exec(item.trim());
        if (m) shapes.push({ color: SHAPE_COLOR[m[1]], from: m[2], to: kind === 'cal' ? m[3] : undefined });
      }
      return '';
    })
    // Clock and engine commands are the writer's bookkeeping: not shown, but kept.
    .replace(/\[%(clk|eval|emt)\s+[^\]]*\]/g, (c) => ((commands += c), ''))
    .replace(/\s+/g, ' ')
    .trim();
  return { text, shapes, commands };
}

function extraOf(nags: number[], shown: number | undefined, commands: string): Extra | undefined {
  const rest = nags.filter((n) => n !== shown);
  if (!rest.length && !commands) return undefined;
  return { ...(rest.length ? { nags: rest } : {}), ...(commands ? { commands } : {}) };
}

const SYMBOL_BY_NAG = new Map(SYMBOLS.map((s) => [s.nag, s.id]));

export function headerOf(tags: [string, string][]): GameHeader {
  const tag = (n: string) => tags.find(([k]) => k.toLowerCase() === n.toLowerCase())?.[1] ?? '';
  const elo = (n: string) => {
    const v = Number.parseInt(tag(n), 10);
    return Number.isFinite(v) && v > 0 ? v : null;
  };
  const result = tag('Result');
  return {
    // Not a database game: its notes are not kept under an id.
    id: 0,
    white: tag('White') || '?',
    black: tag('Black') || '?',
    white_elo: elo('WhiteElo'),
    black_elo: elo('BlackElo'),
    event: tag('Event') || '?',
    site: tag('Site') || '?',
    date: tag('Date') || '????.??.??',
    round: tag('Round') || null,
    result: result || '*',
    eco: tag('ECO') || null,
    plies: 0,
  };
}

/**
 * The last move of the game, when it is also given as a variation with moves
 * after it: that is how a game says that they were tried after it had ended
 * (see `buildTreePgn`), as a variation must stand beside a move.
 */
function triedAfter(nodes: ParsedNode[]): number | undefined {
  const kids = new Map<number, ParsedNode[]>();
  for (const n of nodes) kids.set(n.parent, [...(kids.get(n.parent) ?? []), n]);
  let last: ParsedNode | undefined;
  for (let n = kids.get(0)?.[0]; n; n = kids.get(n.id)?.[0]) last = n;
  const again = last && kids.get(last.parent)!.some((n) => n !== last && n.uci === last!.uci && kids.has(n.id));
  return again ? last!.id : undefined;
}

export function importGame(g: ParsedGame): Imported {
  let tree = newTree();
  const extras = new Map<number, Extra>();
  const at = new Map<number, number>([[0, 0]]);
  const notes: Notes = {};
  const intro = readShapes(g.intro ?? '');
  if (intro.text || intro.shapes.length) notes[''] = { symbol: '', comment: intro.text, shapes: intro.shapes };
  const introExtra = extraOf([], undefined, intro.commands);
  if (introExtra) extras.set(0, introExtra);
  for (const n of g.nodes) {
    const parent = at.get(n.parent);
    if (parent === undefined) continue;
    const move: MoveJson = { uci: n.uci, san: n.san, fen: n.fen };
    const added = addMove(tree, parent, move);
    tree = added.tree;
    at.set(n.id, added.id);
    const { text, shapes, commands } = readShapes(n.comment ?? '');
    const nag = n.nags.find((x) => SYMBOL_BY_NAG.has(x));
    const symbol = nag === undefined ? '' : SYMBOL_BY_NAG.get(nag)!;
    const extra = extraOf(n.nags, nag, commands);
    if (extra) extras.set(added.id, extra);
    if (symbol || text || shapes.length) {
      const note: Note = { symbol, comment: text, shapes };
      notes[keyOf(tree, added.id)] = note;
    }
  }
  const last = triedAfter(g.nodes);
  if (last !== undefined) tree = { nodes: tree.nodes.map((n) => (n.id === at.get(last) ? { ...n, over: true } : n)) };
  if (extras.size) tree = { nodes: tree.nodes.map((n) => (extras.has(n.id) ? { ...n, extra: extras.get(n.id) } : n)) };
  const main = movesOf(tree, mainline(tree));
  const header = headerOf(g.tags);
  header.plies = main.length;
  const startFen = g.start_fen || START_FEN;
  return {
    line: { startFen, moves: main, header, title: `${header.white} – ${header.black}` },
    tree,
    notes,
  };
}
