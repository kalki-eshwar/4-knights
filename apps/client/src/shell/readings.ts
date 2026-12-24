// What the engines said about positions, kept while the app runs. The engines
// themselves keep what they searched from one move to the next; this is the
// same for the screen: a position seen before shows its reading at once, and
// after a move the engine had thought of, the rest of that line is where the
// next reading starts.

import { turnOf } from '../chess';
import type { Analysis as AnalysisJson, AnalysisLine } from '../types';

export interface Reading {
  fen: string;
  result: AnalysisJson;
  /** How many lines were asked for. */
  lines: number;
  /** The search was over, with the limit it had. */
  final: boolean;
  /** Taken from the reading of the position before, not from a search of this one. */
  carried?: boolean;
}

/** The most readings kept; the oldest go first. */
const MOST = 3000;
const kept = new Map<string, Reading>();

const name = (engine: string, settings: string, fen: string) => `${engine}\n${settings}\n${fen}`;

/** Which of two readings of one position is on show: the one there stays until it is passed. */
export function better(had: Reading | null | undefined, now: Reading): Reading {
  if (!had || had.fen !== now.fen) return now;
  // A carried line is one line, and a guess at this position: a search of it takes over a little sooner.
  const enough = had.carried ? Math.ceil(had.result.depth * 0.75) : had.lines === now.lines ? had.result.depth : 0;
  if (now.final && had.carried) return now;
  return now.result.depth >= enough ? now : { ...had, result: { ...had.result, ms: now.result.ms }, final: now.final };
}

/** `settings` is whatever changes what the engine says: its options. */
export function keepReading(engine: string, settings: string, r: Reading): void {
  if (r.carried || r.result.depth === 0) return;
  const id = name(engine, settings, r.fen);
  const had = kept.get(id);
  // More lines, or deeper: that is worth more.
  if (had && had.lines === r.lines && had.result.depth > r.result.depth) return;
  kept.delete(id);
  kept.set(id, r);
  if (kept.size > MOST) kept.delete(kept.keys().next().value!);
}

export function readingOf(engine: string, settings: string, fen: string): Reading | null {
  return kept.get(name(engine, settings, fen)) ?? null;
}

export function forgetReadings(): void {
  kept.clear();
}

/** What a reading of the position before says about the one after the move `uci`; null when the engine had no line with it. */
export function carry(before: Reading, uci: string, fen: string): Reading | null {
  const line = before.result.lines?.find((l) => l.pv_uci[0] === uci);
  if (!line || line.pv_uci.length < 2 || line.depth < 2) return null;
  let { mate, text } = line;
  if (mate != null) {
    // Mates are counted in moves of the side that mates: one fewer once it has moved.
    const mover = turnOf(before.fen) === 'w' ? 1 : -1;
    if (Math.sign(mate) === mover) mate -= mover;
    if (mate === 0) return null;
    text = mate > 0 ? `#${mate}` : `-#${-mate}`;
  }
  const rest: AnalysisLine = { ...line, mate, text, depth: line.depth - 1, pv_uci: line.pv_uci.slice(1), pv_san: line.pv_san.slice(1) };
  return {
    fen,
    lines: before.lines,
    final: false,
    carried: true,
    result: { ...before.result, cp: rest.cp, mate, text, depth: rest.depth, nodes: rest.nodes, best_uci: rest.pv_uci[0], best_san: rest.pv_san[0], pv_uci: rest.pv_uci, pv_san: rest.pv_san, lines: [rest] },
  };
}

/** What is known of a position before the engine has looked at it again. */
export function startingPoint(engine: string, settings: string, fen: string, before: string | null, uci: string | null): Reading | null {
  const own = readingOf(engine, settings, fen);
  if (own) return own;
  const parent = before && readingOf(engine, settings, before);
  return parent && uci ? carry(parent, uci, fen) : null;
}
