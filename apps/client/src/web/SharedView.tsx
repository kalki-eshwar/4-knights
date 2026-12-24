// What a link to a game, a position or a broadcast shows to somebody without
// an account: the board and the moves. The page has no chess rules in it
// (they come with signing in), so the server plays the moves through.

import { useCallback, useEffect, useRef, useState } from 'react';
import { Board } from '../components/Board';
import { GameLayout, type PlayerSide } from '../components/GameLayout';
import { Logo } from '../components/Logo';
import { MoveList } from '../components/MoveList';
import { endingFromServer, endingText } from '../game/ending';
import { START_FEN } from '../chess';
import { CATEGORY_NAME, timeLabel, type ClockState } from '../online';
import { fetchGames, heldBack, timeLeft, type RoundGame } from '../shell/broadcasts';
import { CloudError, type CloudServer } from '../shell/cloud/server';
import { every } from '../shell/every';
import { mainLine, unpack, type Linked } from '../shell/links';
import { watchRound } from '../shell/liveRound';
import { fetchOnlineGame } from '../shell/onlineGame';
import type { Color, MoveJson } from '../types';

interface Shown {
  white: string;
  black: string;
  whiteElo?: string;
  blackElo?: string;
  /** Tournament, time control… */
  about: string;
  startFen: string;
  moves: MoveJson[];
  live: boolean;
  /** "1-0" and so on; null while it is played or for a position. */
  result: string | null;
  ending?: string;
  clock?: { ms: Record<Color, number | null>; running: Color | null; at: number } | null;
  /** The link's own move to begin at; else a game being played is shown as it stands, others from the start. */
  at?: number | null;
  more?: boolean;
  /** "15 minutes": how late the organisers let the moves out. */
  late?: string | null;
}

type Server = Pick<CloudServer, 'request'>;

const line = async (server: Server, fen: string | undefined, moves: string[]): Promise<{ fen: string; moves: MoveJson[] }> =>
  (await server.request('POST', '/api/line', JSON.stringify({ fen, moves }))).json();

async function fromPgn(server: Server, pgn: string): Promise<Omit<Shown, 'live' | 'about'> & { tags: Record<string, string> }> {
  const { tags, sans, more } = mainLine(pgn);
  const got = await line(server, tags.FEN, sans);
  const result = tags.Result && tags.Result !== '*' ? tags.Result : null;
  return { white: tags.White || '?', black: tags.Black || '?', whiteElo: tags.WhiteElo, blackElo: tags.BlackElo, startFen: got.fen, moves: got.moves, result, more, tags };
}

const clockOf = (c: ClockState): Shown['clock'] => ({ ms: { w: c.white, b: c.black }, running: c.running === 'white' ? 'w' : c.running === 'black' ? 'b' : null, at: Date.now() });

/** Calls `show` with what the link is about, and again whenever that changes. */
function follow(server: Server, link: Linked, show: (s: Shown) => void, fail: (e: Error) => void): () => void {
  let on = true;
  const say = (s: Shown) => on && show(s);
  const no = (e: unknown) => on && fail(e as Error);
  const known = (tag: string | undefined) => (tag && !/^[?.*]+$/.test(tag) ? tag : '');

  if (link.kind === 'position') {
    line(server, link.fen, []).then((p) => say({ white: '', black: '', about: 'A position', startFen: p.fen, moves: [], live: false, result: null }), no);
  } else if (link.kind === 'game') {
    unpack(link.packed)
      .then((pgn) => fromPgn(server, pgn))
      .then((g) => say({ ...g, about: [known(g.tags.Event), known(g.tags.Date)?.replace(/\.\?\?/g, '')].filter(Boolean).join(' · '), live: false, at: link.at }))
      .catch(no);
  } else if (link.kind === 'online') {
    let had: Shown | null = null;
    const stop = every(3000, async () => {
      try {
        const g = await fetchOnlineGame(server, link.id);
        const end = g.result ? endingFromServer(g.result, g.reason, g.moves[g.moves.length - 1]?.fen ?? START_FEN) : null;
        had = {
          white: g.white.name,
          black: g.black.name,
          whiteElo: g.white.rating ? String(g.white.rating) : undefined,
          blackElo: g.black.rating ? String(g.black.rating) : undefined,
          about: `${timeLabel(g.time)} · ${CATEGORY_NAME[g.category]} · ${g.rated ? 'Rated' : 'Casual'}`,
          startFen: START_FEN,
          moves: g.moves,
          live: !g.result,
          result: g.result,
          ending: end ? endingText(end, { w: g.white.name, b: g.black.name }) : undefined,
          clock: g.clock && clockOf(g.clock),
        };
        say(had);
        if (g.result) stop();
      } catch (e) {
        // A game that was there comes back with the connection; the server keeps none that ended without a result.
        const gone = e instanceof CloudError && e.status === 404;
        if (had && !gone) return;
        stop();
        if (had) say({ ...had, live: false, result: '*', ending: 'The game ended without a result.', clock: null });
        else no(e);
      }
    }, 0);
    return () => {
      on = false;
      stop();
    };
  } else {
    let end: (() => void) | undefined;
    let last = '';
    const take = async (games: RoundGame[]) => {
      const g = games.find((x) => x.key.endsWith(`/${link.game}`));
      if (!g) throw new Error('That game is not in the broadcast any more.');
      const sign = `${g.pgn}|${g.movedAt}|${g.clock.w}|${g.clock.b}|${g.live}`;
      if (sign === last) return;
      last = sign;
      const p = await fromPgn(server, g.pgn);
      const now = Date.now();
      const running = g.live && g.movedAt !== null ? ((p.moves.length + (p.startFen.split(' ')[1] === 'b' ? 1 : 0)) % 2 ? 'b' : 'w') : null;
      say({ ...p, about: known(p.tags.Event), live: g.live, late: heldBack(g), clock: g.clock.w === null && g.clock.b === null ? null : { ms: { w: timeLeft(g, 'w', now), b: timeLeft(g, 'b', now) }, running, at: now } });
    };
    fetchGames(link.round)
      .then(async ({ games }) => {
        await take(games);
        if (on && games.some((g) => g.live)) end = watchRound(link.round, { games, at: Date.now() }, (f) => void take(f.games).catch(() => undefined));
      })
      .catch(no);
    return () => {
      on = false;
      end?.();
    };
  }
  return () => void (on = false);
}

export function SharedView({ link, server, onSignIn }: { link: Linked; server: Server; onSignIn: () => void }) {
  const [g, setG] = useState<Shown | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The half-move on the board; null: the last one, also when more come. */
  const [ply, setPly] = useState<number | null>(null);
  const [turned, setTurned] = useState(false);
  const first = useRef(true);
  const show = useCallback((s: Shown) => {
    if (first.current) setPly(s.live || (s.result && s.at === undefined && s.ending) ? null : Math.min(s.at ?? 0, s.moves.length));
    first.current = false;
    setG(s);
  }, []);
  useEffect(() => follow(server, link, show, (e) => setError(e.message)), [server, link, show]);

  const [, tick] = useState(0);
  const running = !!g?.live && !!g.clock?.running;
  useEffect(() => {
    if (!running) return;
    const t = window.setInterval(() => tick((n) => n + 1), 250);
    return () => window.clearInterval(t);
  }, [running]);

  const total = g?.moves.length ?? 0;
  const at = Math.min(ply ?? total, total);
  const go = useCallback((to: number) => setPly(to >= total && g?.live ? null : Math.max(0, Math.min(total, to))), [total, g?.live]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const to = { ArrowLeft: at - 1, ArrowRight: at + 1, ArrowUp: 0, Home: 0, ArrowDown: total, End: total }[e.key];
      if (to === undefined) return;
      e.preventDefault();
      go(to);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [at, total, go]);

  const bar = (
    <header className="shared-bar">
      <Logo size={32} />
      <strong>4Knights</strong>
      <span className="muted">Free and open source</span>
      <button className="button primary" onClick={onSignIn}>
        Analyse it
      </button>
    </header>
  );
  if (error || !g) {
    return (
      <div className="shared-page">
        {bar}
        <p className="shared-wait" role={error ? 'alert' : 'status'}>
          {error ?? 'Opening the link…'}
        </p>
      </div>
    );
  }
  const move = at ? g.moves[at - 1] : null;
  const fen = move?.fen ?? g.startFen;
  const side = (c: Color): PlayerSide | undefined => {
    if (link.kind === 'position') return undefined;
    const ms = g.clock?.ms[c];
    const runs = g.live && g.clock?.running === c;
    return {
      color: c,
      name: c === 'w' ? g.white : g.black,
      rating: (c === 'w' ? g.whiteElo : g.blackElo) || undefined,
      clock: typeof ms === 'number' ? { ms: runs ? Math.max(0, ms - (Date.now() - g.clock!.at)) : ms, running: runs } : null,
    };
  };
  const down: Color = (link.kind === 'position' && g.startFen.split(' ')[1] === 'b') !== turned ? 'b' : 'w';
  return (
    <div className="shared-page">
      {bar}
      <GameLayout
        fen={fen}
        board={<Board fen={fen} orientation={down} legal={[]} onMove={() => undefined} lastMove={move ? { from: move.uci.slice(0, 2), to: move.uci.slice(2, 4) } : null} checkSquare={null} />}
        top={side(down === 'w' ? 'b' : 'w')}
        bottom={side(down)}
        moves={link.kind === 'position' ? undefined : <MoveList startFen={g.startFen} moves={g.moves} current={at} onSelect={go} result={g.result} empty="No moves yet." />}
        nav={link.kind === 'position' ? undefined : { ply: at, total, go }}
        actions={[{ id: 'flip', label: 'Turn the board', icon: 'flip', onClick: () => setTurned((t) => !t) }]}
        status={
          <>
            {g.live && <span className="tag good">Live</span>}
            {g.live && g.late && <span className="muted small">The organisers show the moves {g.late} late, on every site.</span>}
            {g.result ? (
              <div className="game-result">
                <strong>{g.result}</strong>
                {g.ending && <span>{g.ending}</span>}
              </div>
            ) : link.kind === 'position' ? (
              <span>{g.startFen.split(' ')[1] === 'b' ? 'Black' : 'White'} to move</span>
            ) : null}
            <span className="muted small">{g.about}</span>
            {g.more && <span className="muted small">There are comments or variations with this game: sign in to see them.</span>}
          </>
        }
      />
    </div>
  );
}
