// Broadcasts: live and past tournaments from lichess.org (the same list as
// lichess.org/broadcast). Pick a tournament and a round, see its games and
// open any of them on the analysis board, or add the round to a database.
// Public data: nothing here needs a Lichess account.

import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import type { Shell } from '../App';
import { call } from '../api';
import { RIcon } from '../components/Art';
import { Diagram } from '../components/Diagram';
import { ExternalLink } from '../components/ExternalLink';
import { LiveBadge, MoveMark, RunningClock } from '../components/RunningClock';
import { every } from '../shell/every';
import { watchRound } from '../shell/liveRound';
import { readPasted } from '../shell/paste';
import type { ImportReport } from '../types';
import {
  dateRange,
  fetchGames,
  fetchSearch,
  fetchTop,
  fetchTour,
  firstView,
  groupCurrent,
  roundStatus,
  when,
  who,
  type BroadcastDetail,
  type BroadcastPreview,
  type BroadcastTop,
  type BroadcastView,
  heldBack,
  type RoundGame,
} from '../shell/broadcasts';

const clockTime = (ms: number) => new Date(ms).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
/** The lists of tournaments and rounds: which are being played changes less often. */
const LISTS_MS = 60_000;

function Badge({ status }: { status: 'live' | 'upcoming' | 'finished' }) {
  return <span className={`bc-badge ${status}`}>{status === 'live' ? 'Live' : status === 'upcoming' ? 'Soon' : 'Done'}</span>;
}

function Row({ p, selected, onPick }: { p: BroadcastPreview; selected: boolean; onPick: () => void }) {
  const status = roundStatus(p.round);
  return (
    <button className={`bc-row ${selected ? 'selected' : ''}`} onClick={onPick} aria-pressed={selected}>
      <span className="bc-row-main">
        <strong>{p.group && !p.tour.name.startsWith(p.group) ? `${p.group}: ${p.tour.name}` : p.tour.name}</strong>
        <span className="muted small">
          {[p.round.name, p.tour.info?.location, status === 'upcoming' ? when(p.round.startsAt) : dateRange(p.tour.dates)].filter(Boolean).join(' · ')}
        </span>
      </span>
      <Badge status={status} />
    </button>
  );
}

const PREVIEW = 260;

/** The board of a game as it stands: left of the games where there is room, so that it covers none of them, else beside the pointer. */
function Preview({ game, at }: { game: RoundGame; at: { x: number; y: number; edge: number } }) {
  // Lichess says the position; where it does not, the moves do.
  const [read, setRead] = useState<{ pgn: string; fen: string; lastMove: string | null } | null>(null);
  useEffect(() => {
    if (game.fen) return;
    let live = true;
    readPasted(game.pgn)
      .then((g) => {
        const last = g.line.moves[g.line.moves.length - 1];
        if (live) setRead({ pgn: game.pgn, fen: last?.fen ?? g.line.startFen, lastMove: last?.uci ?? null });
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [game.fen, game.pgn]);
  const board = game.fen ? { fen: game.fen, lastMove: game.lastMove } : read?.pgn === game.pgn ? read : null;
  const height = PREVIEW + 96;
  const left = at.edge - PREVIEW - 36 >= 8 ? at.edge - PREVIEW - 36 : at.x + 24 + PREVIEW + 24 <= window.innerWidth ? at.x + 24 : Math.max(8, at.x - PREVIEW - 48);
  const top = Math.max(8, Math.min(window.innerHeight - height - 8, at.y - height / 2));
  const player = (side: 'w' | 'b') => (
    <div className="bc-preview-player">
      <span>{side === 'w' ? who(game.white, game.whiteTitle, game.whiteElo) : who(game.black, game.blackTitle, game.blackElo)}</span>
      <MoveMark game={game} side={side} />
      <RunningClock game={game} side={side} />
    </div>
  );
  return (
    <div className="bc-preview" style={{ left, top, width: PREVIEW + 24 }} aria-hidden>
      {player('b')}
      {board ? <Diagram fen={board.fen} size={PREVIEW} lastMove={board.lastMove} /> : <div style={{ width: PREVIEW, height: PREVIEW }} />}
      {player('w')}
      <p className="muted small">{game.live ? `Live, move ${game.moves || 1}. Click to go there.` : `${game.result.replace('1/2-1/2', '½-½')}, final position. Click to open the game.`}</p>
    </div>
  );
}

export function Broadcasts({ shell, active }: { shell: Shell; active: boolean }) {
  const [top, setTop] = useState<BroadcastTop | null>(null);
  const [topError, setTopError] = useState<string | null>(null);
  const [loadingTop, setLoadingTop] = useState(false);
  const [more, setMore] = useState<BroadcastPreview[]>([]);
  const [nextPage, setNextPage] = useState<number | null>(null);
  const [view, setView] = useState<BroadcastView | null>(null);
  // Search asks Lichess, so it finds broadcasts of any age.
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<BroadcastPreview[] | null>(null);
  const [foundNext, setFoundNext] = useState<number | null>(null);
  const [searching, setSearching] = useState(false);
  const searchToken = useRef(0);

  const [tourId, setTourId] = useState<string | null>(null);
  const [detail, setDetail] = useState<BroadcastDetail | null>(null);
  const [roundId, setRoundId] = useState<string | null>(null);
  const [games, setGames] = useState<RoundGame[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);

  // The game under the pointer, after it has rested there for a moment.
  const [hover, setHover] = useState<{ key: string; x: number; y: number; edge: number } | null>(null);
  const hoverTimer = useRef(0);
  const leave = () => {
    window.clearTimeout(hoverTimer.current);
    setHover(null);
  };
  const over = (e: PointerEvent, key: string) => {
    if (e.pointerType !== 'mouse') return;
    const at = { key, x: e.clientX, y: e.clientY, edge: e.currentTarget.getBoundingClientRect().left };
    window.clearTimeout(hoverTimer.current);
    // From one game to the next at once; onto the first after a rest.
    if (hover) setHover(at);
    else hoverTimer.current = window.setTimeout(() => setHover(at), 150);
  };
  useEffect(() => () => window.clearTimeout(hoverTimer.current), []);
  useEffect(() => {
    if (!active) leave();
  }, [active]);

  // Answers from slow requests are dropped when the person has moved on.
  const tourToken = useRef(0);
  const roundToken = useRef(0);

  const loadTop = useCallback(async () => {
    setLoadingTop(true);
    setTopError(null);
    try {
      const t = await fetchTop(1);
      setTop(t);
      setMore([]);
      setNextPage(t.nextPage);
    } catch (e) {
      setTopError((e as Error).message);
    } finally {
      setLoadingTop(false);
    }
  }, []);

  useEffect(() => {
    void loadTop();
  }, [loadTop]);

  // Rounds start and end while the app is open. The finished ones that are shown stay as they are.
  const listsAt = useRef(Date.now());
  useEffect(() => {
    if (!active) return;
    return every(
      LISTS_MS,
      async () => {
        listsAt.current = Date.now();
        const token = tourToken.current;
        const [t, d] = await Promise.all([fetchTop(1), tourId ? fetchTour(tourId).catch(() => null) : null]);
        setTop((old) => (old ? { ...t, past: old.past } : t));
        if (d && token === tourToken.current) setDetail((old) => (old ? d : old));
      },
      listsAt.current,
    );
  }, [active, tourId]);

  const loadMore = async () => {
    if (!nextPage) return;
    setLoadingTop(true);
    try {
      const t = await fetchTop(nextPage);
      setMore((m) => [...m, ...t.past]);
      setNextPage(t.nextPage);
    } catch (e) {
      setTopError((e as Error).message);
    } finally {
      setLoadingTop(false);
    }
  };

  /** When the games were last heard of, whether they come in by themselves, and whether the latest try failed. */
  const [news, setNews] = useState<{ round: string; at: number; streaming: boolean; stale: boolean } | null>(null);
  const known = useRef<{ games: RoundGame[]; at: number }>({ games: [], at: 0 });
  known.current = { games: games ?? [], at: news?.at ?? 0 };

  const loadRound = useCallback(async (id: string) => {
    const token = ++roundToken.current;
    setNews(null);
    setBusy(true);
    setError(null);
    try {
      const r = await fetchGames(id);
      if (token !== roundToken.current) return;
      setGames(r.games);
      setNews({ round: id, at: Date.now(), streaming: false, stale: false });
    } catch (e) {
      if (token !== roundToken.current) return;
      setGames([]);
      setNews({ round: id, at: Date.now(), streaming: false, stale: false });
      setError((e as Error).message);
    } finally {
      if (token === roundToken.current) setBusy(false);
    }
  }, []);

  const showTour = useCallback(
    async (tour: string, first: string) => {
      const token = ++tourToken.current;
      // An answer about the round shown before is not for this one.
      ++roundToken.current;
      setTourId(tour);
      setDetail(null);
      setRoundId(first);
      setGames(null);
      setNews(null);
      setError(null);
      try {
        const d = await fetchTour(tour);
        if (token !== tourToken.current) return;
        setDetail(d);
        // The round that was in the list, unless the tournament has moved on.
        const wanted = d.rounds.some((r) => r.id === first) ? first : (d.defaultRoundId ?? d.rounds[d.rounds.length - 1]?.id ?? null);
        setRoundId(wanted);
        if (wanted) void loadRound(wanted);
        else setGames([]);
      } catch (e) {
        if (token !== tourToken.current) return;
        setError((e as Error).message);
        setGames([]);
      }
    },
    [loadRound],
  );
  const pick = (p: BroadcastPreview) => showTour(p.tour.id, p.round.id);

  // A board asks for the page of its tournament.
  const asked = shell.tourRequest;
  const answered = useRef(0);
  useEffect(() => {
    if (!asked || asked.n === answered.current) return;
    answered.current = asked.n;
    if (asked.tour !== tourId) void showTour(asked.tour, asked.round);
    else if (asked.round !== roundId) chooseRound(asked.round);
  }, [asked]); // eslint-disable-line react-hooks/exhaustive-deps

  const chooseRound = (id: string) => {
    setRoundId(id);
    setGames(null);
    void loadRound(id);
  };

  const round = detail?.rounds.find((r) => r.id === roundId) ?? null;
  const status = round ? roundStatus(round) : null;

  // A round that is being played is followed while the screen is in front, once its games are there.
  const loaded = news?.round === roundId;
  useEffect(() => {
    if (!active || !roundId || !loaded || status !== 'live') return;
    return watchRound(roundId, known.current, (f) => {
      setGames(f.games);
      setNews({ round: roundId, at: f.at, streaming: f.streaming, stale: f.stale });
      if (!f.stale) setError(null);
    });
  }, [active, roundId, loaded, status]);

  // Lichess's "active" list also holds tournaments whose next round has not started: sort them by what their round is doing.
  const current = useMemo(() => groupCurrent(top?.active ?? [], top?.upcoming ?? []), [top]);
  const finished = useMemo(() => [...(top?.past ?? []), ...more], [top, more]);
  const counts = { live: current.live.length, soon: current.soon.length };
  // The first view is the one with something in it; after that the person's choice stands.
  const shownView: BroadcastView = view ?? firstView(counts);
  const items = shownView === 'live' ? current.live : shownView === 'soon' ? current.soon : finished;
  const searchingFor = query.trim().length >= 2;

  // Typing asks Lichess after a short pause; an answer for words since changed is dropped.
  useEffect(() => {
    const text = query.trim();
    const token = ++searchToken.current;
    if (text.length < 2) {
      setFound(null);
      setFoundNext(null);
      setSearching(false);
      return;
    }
    setSearching(true);
    const timer = window.setTimeout(() => {
      fetchSearch(text)
        .then((r) => {
          if (token !== searchToken.current) return;
          setFound(r.results);
          setFoundNext(r.nextPage);
          setTopError(null);
        })
        .catch((e: Error) => token === searchToken.current && setTopError(e.message))
        .finally(() => token === searchToken.current && setSearching(false));
    }, 350);
    return () => window.clearTimeout(timer);
  }, [query]);

  const moreFound = async () => {
    if (!foundNext) return;
    const token = searchToken.current;
    setSearching(true);
    try {
      const r = await fetchSearch(query, foundNext);
      if (token !== searchToken.current) return;
      setFound((f) => [...(f ?? []), ...r.results]);
      setFoundNext(r.nextPage);
    } catch (e) {
      if (token === searchToken.current) setTopError((e as Error).message);
    } finally {
      if (token === searchToken.current) setSearching(false);
    }
  };

  const addRound = async () => {
    if (!games?.length || !detail || !round) return;
    setAdding(true);
    try {
      const r = await call<ImportReport>('import_pgn_text', { name: `${detail.tour.name} ${round.name}.pgn`, text: games.map((g) => g.pgn).join('\n'), into: shell.db?.path });
      const dup = r.duplicates ? ` (${r.duplicates} already there)` : '';
      // The name the person gave the database, not the folder's.
      const name = shell.db && shell.db.path === r.database.path ? shell.db.name : r.database.name;
      shell.setDb(r.database);
      shell.notify(`Added ${r.games} ${r.games === 1 ? 'game' : 'games'} to ${name}${dup}`, 'success');
    } catch (e) {
      shell.notify((e as Error).message, 'error');
    } finally {
      setAdding(false);
    }
  };

  // A game opens on a board that steps through the whole round, whichever game of the list it was.
  const held = heldBack(games?.[0]);

  const open = (g: RoundGame) => {
    if (!detail || !round || !games) return;
    void shell.openRound(
      { tourId: detail.tour.id, tourName: detail.tour.name, roundId: round.id, roundName: round.name, rounds: detail.rounds.map((r) => ({ id: r.id, name: r.name })), games },
      games.indexOf(g),
    );
  };
  const info = detail?.tour.info;
  const hovered = hover ? games?.find((g) => g.key === hover.key) : undefined;

  return (
    <div className="page bc-page">
      <div className="page-head">
        <div>
          <h1>Broadcasts</h1>
          <p className="muted">Live and past tournaments from lichess.org, move by move. Click a game to open it on the analysis board; a live one opens at the move just played.</p>
        </div>
        <button className="button" onClick={() => void loadTop()} disabled={loadingTop}>
          <RIcon name="sync" size={16} /> Refresh
        </button>
      </div>

      <div className="bc-layout">
        <aside className="bc-list" aria-label="Broadcasts">
          <div className="bc-search">
            <input type="search" placeholder="Search all broadcasts: name, place or player" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search broadcasts" />
          </div>
          {!searchingFor && (
            <div className="bc-views" role="tablist" aria-label="Which broadcasts">
              {(
                [
                  ['live', 'Live', counts.live],
                  ['soon', 'Soon', counts.soon],
                  ['finished', 'Finished', null],
                ] as const
              ).map(([id, label, n]) => (
                <button key={id} role="tab" aria-selected={shownView === id} className={`bc-view ${shownView === id ? 'active' : ''}`} onClick={() => setView(id)}>
                  {label}
                  {n !== null && <span className="bc-count">{n}</span>}
                </button>
              ))}
            </div>
          )}
          {topError && (
            <p className="bc-problem" role="alert">
              {topError}{' '}
              {!searchingFor && (
                <button className="link" onClick={() => void loadTop()}>
                  Try again
                </button>
              )}
            </p>
          )}
          <div className="bc-items">
            {searchingFor ? (
              <>
                <h2 className="bc-group">{searching && !found ? 'Searching…' : `Results for “${query.trim()}”`}</h2>
                {found?.length === 0 && !searching && <p className="muted">No broadcast matches.</p>}
                {found?.map((p) => (
                  <Row key={p.tour.id} p={p} selected={tourId === p.tour.id} onPick={() => void pick(p)} />
                ))}
                {foundNext && (
                  <button className="button" onClick={() => void moreFound()} disabled={searching}>
                    {searching ? 'Loading…' : 'Show more'}
                  </button>
                )}
              </>
            ) : (
              <>
                {!top && loadingTop && <p className="muted">Loading…</p>}
                {top && items.length === 0 && (
                  <p className="muted">
                    {shownView === 'live' ? 'Nothing is being played right now.' : shownView === 'soon' ? 'Nothing is coming up yet.' : 'No finished broadcasts.'}
                    {shownView !== 'finished' && ' Try Finished, or search above.'}
                  </p>
                )}
                {items.map((p) => (
                  <Row key={p.tour.id} p={p} selected={tourId === p.tour.id} onPick={() => void pick(p)} />
                ))}
                {shownView === 'finished' && nextPage && (
                  <button className="button" onClick={() => void loadMore()} disabled={loadingTop}>
                    {loadingTop ? 'Loading…' : 'Show older'}
                  </button>
                )}
              </>
            )}
          </div>
        </aside>

        <section className="bc-detail" aria-live="polite">
          {!tourId && (
            <div className="bc-empty">
              <RIcon name="trophy" size={34} />
              <p>Pick a tournament to see its rounds and games.</p>
            </div>
          )}
          {tourId && (
            <>
              <header className="bc-head">
                <div>
                  <h2>{detail?.tour.name ?? 'Loading…'}</h2>
                  <p className="muted small">{[info?.location, info?.format, info?.tc, dateRange(detail?.tour.dates)].filter(Boolean).join(' · ')}</p>
                </div>
                <div className="bc-links">
                  {round?.url && <ExternalLink href={round.url}>Watch on Lichess</ExternalLink>}
                  {info?.standings && <ExternalLink href={info.standings}>Standings</ExternalLink>}
                  {info?.website && <ExternalLink href={info.website}>Website</ExternalLink>}
                </div>
              </header>

              {detail && detail.rounds.length > 0 && (
                <div className="bc-rounds" role="tablist" aria-label="Rounds">
                  {detail.rounds.map((r) => (
                    <button key={r.id} role="tab" aria-selected={r.id === roundId} className={`bc-round ${r.id === roundId ? 'active' : ''}`} onClick={() => chooseRound(r.id)} title={when(r.startsAt)}>
                      {r.name}
                      <span className={`bc-dot ${roundStatus(r)}`} aria-hidden />
                    </button>
                  ))}
                </div>
              )}

              {error && (
                <p className="bc-problem" role="alert">
                  {error}
                </p>
              )}
              {(busy || games === null) && !error && <p className="muted">Loading games…</p>}
              {games && games.length === 0 && !busy && !error && (
                <p className="muted">{status === 'upcoming' ? `The games appear when the round starts${round?.startsAt ? ` (${when(round.startsAt)})` : ''}.` : 'This round has no games yet.'}</p>
              )}
              {games && games.length > 0 && (
                <>
                  <div className="bc-actions">
                    <span className="muted small">
                      {games.length} {games.length === 1 ? 'game' : 'games'}
                      {status === 'live' && news ? (news.stale ? ` · lichess.org does not answer, trying again. As of ${clockTime(news.at)}` : news.streaming ? ` · moves appear as they are played, last ${clockTime(news.at)}` : ` · updated ${clockTime(news.at)}, every few seconds`) : ''}
                      {status === 'live' && held && <strong className="bc-held"> · The organisers hold the moves back {held}, on every site.</strong>}
                    </span>
                    <button className="button" onClick={() => void addRound()} disabled={adding}>
                      {adding ? 'Adding…' : `Add round to ${shell.db?.name ?? 'a database'}`}
                    </button>
                  </div>
                  <table className="bc-games">
                    <thead>
                      <tr>
                        <th>Bd</th>
                        <th>White</th>
                        <th className="c">Result</th>
                        <th>Black</th>
                        <th className="r">Moves</th>
                      </tr>
                    </thead>
                    <tbody onPointerLeave={leave}>
                      {games.map((g) => (
                        <tr key={g.key} tabIndex={0} onClick={() => open(g)} onKeyDown={(e) => (e.key === 'Enter' ? open(g) : undefined)} onPointerEnter={(e) => over(e, g.key)} aria-label={`${g.white} against ${g.black}. ${g.live ? 'Open at the live position' : 'Open the game'}`}>
                          <td className="muted">{g.board}</td>
                          <td>
                            <span className="bc-player">
                              <span>{who(g.white, g.whiteTitle, g.whiteElo)}</span>
                              <span className="bc-time">
                                <MoveMark game={g} side="w" />
                                <RunningClock game={g} side="w" />
                              </span>
                            </span>
                          </td>
                          <td className="c">{g.live ? <LiveBadge /> : g.result.replace('1/2-1/2', '½-½')}</td>
                          <td>
                            <span className="bc-player">
                              <span>{who(g.black, g.blackTitle, g.blackElo)}</span>
                              <span className="bc-time">
                                <MoveMark game={g} side="b" />
                                <RunningClock game={g} side="b" />
                              </span>
                            </span>
                          </td>
                          <td className="r">{g.moves || ''}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {active && hover && hovered && <Preview game={hovered} at={hover} />}
                </>
              )}
            </>
          )}
        </section>
      </div>
    </div>
  );
}
