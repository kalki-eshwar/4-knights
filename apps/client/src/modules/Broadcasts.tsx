// Broadcasts: live and past tournaments from lichess.org (the same list as
// lichess.org/broadcast). Pick a tournament and a round, see its games and
// open any of them on the analysis board, or add the round to a database.
// Public data: nothing here needs a Lichess account.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Shell } from '../App';
import { call } from '../api';
import { RIcon } from '../components/Art';
import { ExternalLink } from '../components/ExternalLink';
import type { ImportReport } from '../types';
import {
  dateRange,
  fetchRound,
  fetchSearch,
  fetchTop,
  fetchTour,
  firstView,
  groupCurrent,
  roundStatus,
  splitGames,
  when,
  who,
  type BroadcastDetail,
  type BroadcastPreview,
  type BroadcastTop,
  type BroadcastView,
  type RoundGame,
} from '../shell/broadcasts';

const REFRESH_MS = 30_000;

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
  const [pgn, setPgn] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);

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

  const loadRound = useCallback(async (id: string, quiet = false) => {
    const token = ++roundToken.current;
    if (!quiet) {
      setBusy(true);
      setError(null);
    }
    try {
      const text = await fetchRound(id);
      if (token !== roundToken.current) return;
      setPgn(text);
      setGames(splitGames(text));
    } catch (e) {
      if (token === roundToken.current && !quiet) {
        setGames([]);
        setPgn('');
        setError((e as Error).message);
      }
    } finally {
      if (token === roundToken.current && !quiet) setBusy(false);
    }
  }, []);

  const pick = useCallback(
    async (p: BroadcastPreview) => {
      const token = ++tourToken.current;
      setTourId(p.tour.id);
      setDetail(null);
      setRoundId(p.round.id);
      setGames(null);
      setPgn('');
      setError(null);
      try {
        const d = await fetchTour(p.tour.id);
        if (token !== tourToken.current) return;
        setDetail(d);
        // The round that was in the list, unless the tournament has moved on.
        const wanted = d.rounds.some((r) => r.id === p.round.id) ? p.round.id : (d.defaultRoundId ?? d.rounds[d.rounds.length - 1]?.id ?? null);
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

  const chooseRound = (id: string) => {
    setRoundId(id);
    setGames(null);
    void loadRound(id);
  };

  const round = detail?.rounds.find((r) => r.id === roundId) ?? null;
  const status = round ? roundStatus(round) : null;

  // A round that is being played is read again every half minute while the screen is in front.
  useEffect(() => {
    if (!active || !roundId || status !== 'live') return;
    const timer = window.setInterval(() => void loadRound(roundId, true), REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [active, roundId, status, loadRound]);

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
    if (!pgn || !detail || !round) return;
    setAdding(true);
    try {
      const r = await call<ImportReport>('import_pgn_text', { name: `${detail.tour.name} ${round.name}.pgn`, text: pgn });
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

  // A game opens in its own tab that steps through the whole round, whichever game of the list it was.
  const open = (g: RoundGame) => {
    if (!detail || !round || !games) return;
    void shell.openRound(
      { tourId: detail.tour.id, tourName: detail.tour.name, roundId: round.id, roundName: round.name, rounds: detail.rounds.map((r) => ({ id: r.id, name: r.name })), games },
      games.indexOf(g),
    );
  };
  const info = detail?.tour.info;

  return (
    <div className="page bc-page">
      <div className="page-head">
        <div>
          <h1>Broadcasts</h1>
          <p className="muted">Live and past tournaments from lichess.org, move by move. Open any game on the analysis board.</p>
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
                      {status === 'live' ? ' · updates every 30 seconds' : ''}
                    </span>
                    <button className="button" onClick={() => void addRound()} disabled={adding || !pgn}>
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
                    <tbody>
                      {games.map((g) => (
                        <tr key={g.key} tabIndex={0} onClick={() => open(g)} onKeyDown={(e) => (e.key === 'Enter' ? open(g) : undefined)} title="Open on the analysis board">
                          <td className="muted">{g.board}</td>
                          <td>{who(g.white, g.whiteTitle, g.whiteElo)}</td>
                          <td className="c">{g.live ? <span className="bc-badge live">Live</span> : g.result.replace('1/2-1/2', '½-½')}</td>
                          <td>{who(g.black, g.blackTitle, g.blackElo)}</td>
                          <td className="r">{g.moves || ''}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </>
              )}
            </>
          )}
        </section>
      </div>
    </div>
  );
}
