// Following a broadcast round that is being played. Lichess sends a game again
// the moment a move is made in it; every 15 seconds the whole round is read as
// well, which puts the clocks right, notices what the stream missed, and does
// all the work where there is no stream.

import { every, type Clock } from './every';
import { fetchGames, fetchStream, splitGames, type RoundGame } from './broadcasts';
import { readPasted } from './paste';

export interface Following {
  games: RoundGame[];
  /** When the games were last heard of (ms since 1970). */
  at: number;
  /** Moves come in as they are made; else the round is read every 15 seconds. */
  streaming: boolean;
  /** The latest try to reach Lichess failed. */
  stale: boolean;
}

export const READ_MS = 15_000;
/** A connection that lasted this long was a good one: the next is tried without a long pause. */
const GOOD_MS = 60_000;
/** The round as it is read can be 15 seconds old: what was streamed since then is newer. */
const FRESH_MS = 30_000;

export interface Sources {
  read: (id: string) => Promise<RoundGame[]>;
  /** Calls `onGame` with the PGN of every game, and again with each change; ends when the connection does. */
  stream: (id: string, onOpen: () => void, onGame: (pgn: string) => void, signal: AbortSignal) => Promise<void>;
  /** The position a game's moves lead to. */
  position: (pgn: string) => Promise<{ fen: string; lastMove: string | null }>;
  now: () => number;
  wait: (ms: number, signal: AbortSignal) => Promise<void>;
  clock?: Clock;
}

const lichess: Sources = {
  read: async (id) => (await fetchGames(id)).games,
  stream: fetchStream,
  position: async (pgn) => {
    const { line } = await readPasted(pgn);
    const last = line.moves[line.moves.length - 1];
    return { fen: last?.fen ?? line.startFen, lastMove: last?.uci ?? null };
  },
  now: () => Date.now(),
  wait: (ms, signal) =>
    new Promise((done) => {
      const timer = window.setTimeout(done, ms);
      signal.addEventListener('abort', () => {
        window.clearTimeout(timer);
        done();
      });
    }),
};

/** What was read of a game (`read`) and what is known of it (`known`, streamed lately or not), put together. */
export function newer(known: RoundGame, read: RoundGame, streamed: boolean): RoundGame {
  const same = known.plies === read.plies;
  // Moves can also be taken back in a broadcast, so fewer moves only count as older right after a streamed one.
  if (streamed && (same || read.plies < known.plies)) return same && known.live && read.movedAt !== null ? { ...known, movedAt: read.movedAt } : known;
  return same && read.live && read.movedAt === null && known.movedAt !== null ? { ...read, movedAt: known.movedAt } : read;
}

/** Keeps the games of round `id` up to date, from `start` on, and shows every change. Returns how to stop. */
export function followRound(id: string, start: { games: RoundGame[]; at: number }, show: (f: Following) => void, from: Sources = lichess): () => void {
  let on = true;
  let state: Following = { games: start.games, at: start.at, streaming: false, stale: false };
  const heard = new Map<string, number>();
  const tell = (change: Partial<Following>) => {
    if (!on) return;
    state = { ...state, ...change };
    show(state);
  };

  const onGame = async (pgn: string) => {
    const [g] = splitGames(pgn);
    // Without its address a game cannot be told from the others: reading the round has to do.
    if (!g || !g.key.includes('/')) return;
    const known = state.games.find((x) => x.key === g.key);
    heard.set(g.key, from.now());
    if (known && known.pgn === g.pgn) return;
    const arrived = from.now();
    const at = await from.position(g.pgn).catch(() => ({ fen: null, lastMove: null }));
    if (!on) return;
    const old = state.games.find((x) => x.key === g.key);
    const next: RoundGame = {
      ...g,
      ...at,
      board: old?.board ?? g.board,
      delay: old?.delay ?? state.games[0]?.delay,
      clock: { w: g.clock.w ?? old?.clock.w ?? null, b: g.clock.b ?? old?.clock.b ?? null },
      movedAt: !g.live || g.plies === 0 ? null : old && old.plies === g.plies ? (old.movedAt ?? arrived) : arrived,
    };
    tell({ games: old ? state.games.map((x) => (x.key === g.key ? next : x)) : [...state.games, next], at: from.now(), stale: false });
  };

  let connection: AbortController | null = null;
  const stream = async () => {
    let failed = 0;
    while (on) {
      const mine = new AbortController();
      connection = mine;
      // One game at a time, in the order they came.
      let turn = Promise.resolve();
      const opened = from.now();
      await from
        .stream(
          id,
          () => tell({ streaming: true }),
          (pgn) => {
            turn = turn.then(() => onGame(pgn));
          },
          mine.signal,
        )
        .catch(() => undefined);
      if (!on) return;
      if (state.streaming) tell({ streaming: false });
      failed = from.now() - opened > GOOD_MS ? 0 : failed + 1;
      const pause = new AbortController();
      connection = pause;
      await from.wait(Math.min(60_000, 3000 * 2 ** Math.min(failed, 5)), pause.signal);
    }
  };

  /** Moves the reading had and the stream had not, by game. */
  let missed = new Map<string, number>();
  const read = async () => {
    let got: RoundGame[];
    try {
      got = await from.read(id);
    } catch {
      return tell({ stale: !state.streaming });
    }
    // The stream may be about to bring a move just made; one it still has not brought by the next reading is lost.
    let behind = false;
    const missing = new Map<string, number>();
    const known = new Map(state.games.map((g) => [g.key, g]));
    const lately = (key: string) => from.now() - (heard.get(key) ?? -Infinity) < FRESH_MS;
    const games = got.map((g) => {
      const had = known.get(g.key);
      if (!had) return g;
      const seen = missed.get(g.key);
      if (state.streaming && !lately(g.key)) {
        if (seen !== undefined && (heard.get(g.key) ?? 0) < seen) behind = true;
        else if (g.plies > had.plies) missing.set(g.key, from.now());
      }
      return newer(had, g, lately(g.key));
    });
    missed = missing;
    const listed = new Set(got.map((g) => g.key));
    games.push(...state.games.filter((g) => !listed.has(g.key) && lately(g.key)));
    tell({ games, at: from.now(), stale: false });
    // A connection that went quiet without ending (the computer slept, say).
    if (behind) connection?.abort();
  };

  void stream();
  const stop = every(READ_MS, read, start.at, from.clock);
  return () => {
    on = false;
    connection?.abort();
    stop();
  };
}

/** How long a round is still followed once no screen shows it. */
const LINGER_MS = 10_000;

interface Shared {
  last: Following | null;
  screens: Set<(f: Following) => void>;
  stop: () => void;
  timer: ReturnType<typeof setTimeout> | null;
}

/**
 * `followRound` for several screens: going from the list to a board and back
 * keeps the one stream. Lichess allows two at a time and takes a few seconds
 * to notice that one was closed.
 */
export function sharedRounds(from: Sources = lichess, linger = LINGER_MS) {
  const rounds = new Map<string, Shared>();
  const end = (id: string, s: Shared) => {
    if (s.timer) clearTimeout(s.timer);
    s.stop();
    if (rounds.get(id) === s) rounds.delete(id);
  };
  return (id: string, start: { games: RoundGame[]; at: number }, show: (f: Following) => void): (() => void) => {
    // What no screen shows makes room, unless it is this round and still running.
    for (const [other, s] of [...rounds]) if (!s.screens.size && (other !== id || !s.last?.streaming)) end(other, s);
    let s = rounds.get(id);
    if (s) {
      if (s.timer) clearTimeout(s.timer);
      s.timer = null;
      s.screens.add(show);
      if (s.last) show(s.last);
    } else {
      const made: Shared = { last: null, screens: new Set([show]), stop: () => {}, timer: null };
      rounds.set(id, made);
      made.stop = followRound(
        id,
        start,
        (f) => {
          made.last = f;
          for (const tell of [...made.screens]) tell(f);
        },
        from,
      );
      s = made;
    }
    const mine = s;
    return () => {
      if (!mine.screens.delete(show) || mine.screens.size) return;
      mine.timer = setTimeout(() => end(id, mine), linger);
    };
  };
}

/** The one way screens follow a round. */
export const watchRound = sharedRounds();
