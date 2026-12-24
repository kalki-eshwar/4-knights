// The user's own mistakes as exercises: the position before each, to find a
// better move in. An exercise comes back after longer and longer times, as
// the lines of the repertoire do (see schedule.ts).

import { storageGet, storageSet } from '../chess';
import type { Color, GameHeader, MoveJson } from '../types';
import { stillDecided } from './autoAnnotate';
import { winPercent, type Review, type ReviewedMove } from './review';
import type { Learned } from './schedule';

export interface Lesson extends Learned {
  /** The position and the move that was wrong: the same mistake twice is one exercise. */
  id: string;
  fen: string;
  color: Color;
  /** What was played. */
  uci: string;
  san: string;
  /** The engine's move, and how it goes on (SAN). */
  bestUci: string;
  line: string[];
  /** Scores in centipawns from White's side: with the best move, and with the one played. */
  before: number;
  after: number;
  /** The move number, and the game it is from. */
  number: number;
  white: string;
  black: string;
  date: string;
  added: number;
  /** Why it was a mistake, in words. Lessons from before this was known have none. */
  why?: string;
}

/** The most that are kept: the oldest that are well known go first. */
export const MAX_LESSONS = 1500;
/** A chance of winning (0 to 100) that a found move may be short of the best one. */
const CLOSE = 5;

const lessonId = (fen: string, uci: string): string => `${fen.split(' ').slice(0, 4).join(' ')} ${uci}`;

/** Whether a reviewed move is worth an exercise: it cost something, and the game was not over before it. */
export const teaches = (m: ReviewedMove): boolean =>
  (m.cls === 'mistake' || m.cls === 'blunder') && !stillDecided(m) && Math.abs(winPercent(m.before) - winPercent(m.after)) >= 10;

/** The exercises in a reviewed game for one side. `lines[i]` is the engine's line from before move i. */
export function lessonsOf(
  game: { startFen: string; moves: MoveJson[]; header?: Pick<GameHeader, 'white' | 'black' | 'date'> },
  rev: Pick<Review, 'moves'>,
  lines: MoveJson[][],
  side: Color,
  now = Date.now(),
  why: Record<number, string> = {},
): Lesson[] {
  return rev.moves
    .filter((m) => m.color === side && teaches(m))
    .flatMap((m) => {
      const best = lines[m.index]?.[0];
      const played = game.moves[m.index];
      if (!best || best.uci === played.uci) return [];
      const fen = m.index === 0 ? game.startFen : game.moves[m.index - 1].fen;
      return [
        {
          id: lessonId(fen, played.uci),
          fen,
          color: side,
          uci: played.uci,
          san: played.san,
          bestUci: best.uci,
          line: lines[m.index].map((x) => x.san),
          before: m.before,
          after: m.after,
          number: m.number,
          white: game.header?.white ?? '',
          black: game.header?.black ?? '',
          date: game.header?.date ?? '',
          added: now,
          ...(why[m.index] ? { why: why[m.index] } : {}),
          tries: 0,
          correct: 0,
        },
      ];
    });
}

export type Found = 'best' | 'good' | 'same' | 'poor';

/** What an answer is worth; `score` is the engine's for the position after it, from White's side. */
export function judgeAnswer(l: Pick<Lesson, 'uci' | 'bestUci' | 'before' | 'color'>, uci: string, score: number | null): Found {
  if (uci === l.bestUci) return 'best';
  if (uci === l.uci) return 'same';
  if (score === null) return 'poor';
  const sign = l.color === 'w' ? 1 : -1;
  return winPercent(sign * l.before) - winPercent(sign * score) <= CLOSE ? 'good' : 'poor';
}

/** `have` with `more` added; one that is there keeps its progress. */
export function merged(have: Lesson[], more: Lesson[]): Lesson[] {
  const ids = new Set(have.map((l) => l.id));
  const all = [...have];
  for (const l of more) {
    if (ids.has(l.id)) continue;
    ids.add(l.id);
    all.push(l);
  }
  if (all.length <= MAX_LESSONS) return all;
  const spare = [...all].sort((a, b) => (b.level ?? 0) - (a.level ?? 0) || a.added - b.added).slice(0, all.length - MAX_LESSONS);
  const drop = new Set(spare.map((l) => l.id));
  return all.filter((l) => !drop.has(l.id));
}

/** The name that most of the games have: whose collection it is. Null when no name stands out. */
export function ownerOf(games: Pick<GameHeader, 'white' | 'black'>[]): string | null {
  const n = new Map<string, number>();
  for (const g of games) for (const p of new Set([g.white, g.black])) if (p && p !== '?') n.set(p, (n.get(p) ?? 0) + 1);
  const [first, second] = [...n].sort((a, b) => b[1] - a[1]);
  if (!first) return null;
  return games.length === 1 || first[1] > (second?.[1] ?? 0) ? first[0] : null;
}

const isLesson = (x: unknown): x is Lesson => {
  const l = x as Lesson | null;
  return !!l && typeof l === 'object' && typeof l.id === 'string' && typeof l.fen === 'string' && typeof l.bestUci === 'string' && Array.isArray(l.line) && Number.isFinite(l.tries);
};

const KEY = 'sq.mistakes';
const DONE = 'sq.mistakes.checked';
const MAX_CHECKED = 5000;

let lessons: Lesson[] | null = null;
const listeners = new Set<() => void>();

const readLessons = (): Lesson[] => {
  const raw = storageGet<unknown>(KEY, []);
  return Array.isArray(raw) ? raw.filter(isLesson) : [];
};
export const allLessons = (): Lesson[] => (lessons ??= readLessons());
export function subscribeLessons(l: () => void): () => void {
  listeners.add(l);
  return () => void listeners.delete(l);
}
function keep(next: Lesson[]) {
  lessons = next;
  storageSet(KEY, next);
  listeners.forEach((l) => l());
}
/** Adds exercises; how many of them were new. */
export function addLessons(more: Lesson[]): number {
  const had = new Set(allLessons().map((l) => l.id));
  keep(merged(allLessons(), more));
  return allLessons().filter((l) => !had.has(l.id)).length;
}
export const updateLesson = (l: Lesson) => keep(allLessons().map((x) => (x.id === l.id ? l : x)));
export const removeLesson = (id: string) => keep(allLessons().filter((l) => l.id !== id));

/** The games checked before, by database and number, so that none is checked twice. */
export const checkedGames = (): Set<string> => {
  const raw = storageGet<unknown>(DONE, []);
  return new Set(Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : []);
};
export function gameChecked(key: string) {
  const next = [...checkedGames(), key];
  storageSet(DONE, [...new Set(next)].slice(-MAX_CHECKED));
}

/** One engine job at a time: a search that begins ends the one before it. */
let last: Promise<unknown> = Promise.resolve();
export function inTurn<T>(job: () => Promise<T>): Promise<T> {
  const next = last.then(job, job);
  last = next.catch(() => undefined);
  return next;
}
