// Database: open or create a database, import PGN, search games and open
// them on the analysis board.

import { Fragment, useEffect, useRef, useState } from 'react';
import type { FormEvent, KeyboardEvent } from 'react';
import type { Shell } from '../App';
import { call, onWebsite, inDesktopApp, inMobileApp, isMobile, pickFile, readPgnFile, saveText } from '../api';
import { BundledDatabases, useCatalog } from '../components/BundledDatabases';
import { Diagram } from '../components/Diagram';
import { Icon } from '../components/Icon';
import { RIcon } from '../components/Art';
import { EditDatabase } from '../components/EditDatabase';
import { Counted } from '../components/Counted';
import { usePref } from '../shell/prefs';
import { ColumnsDialog } from '../components/ColumnsDialog';
import { GameDetails } from '../components/GameDetails';
import { MarkGames } from '../components/MarkGames';
import { placeText } from '../shell/place';
import { columnInfo, loadColumns, saveColumns, shownColumns, type ColumnId } from '../shell/columns';
import { same, starText, type LabelUse } from '../shell/marks';
import { kindInfo, kindOf, nameOf } from '../shell/databases';
import { WhereOf } from '../components/Where';
import { fetchFromCloud, usePlaces } from '../shell/cloud/where';
import { PositionEditor } from '../components/PositionEditor';
import { SORTS } from '../gameFilters';
import { describeProgress } from '../importProgress';
import { MOST_GAMES, repGames } from '../shell/repGames';
import { importSummary } from '../shell/importer';
import type { GameHeader, ImportProgress, ImportReport, SearchReport } from '../types';

interface Filters {
  player: string;
  white: string;
  black: string;
  event: string;
  site: string;
  /** One of the user's tags. */
  label: string;
  /** At least so many stars. */
  min_stars: string;
  result: string;
  min_elo: string;
  year_from: string;
  year_to: string;
  eco: string;
  material: string;
  fen: string;
  /** What the list is in order by (see SORTS); empty is the order games were added in. */
  sort: string;
  order: 'asc' | 'desc';
}

const EMPTY: Filters = {
  player: '',
  white: '',
  black: '',
  event: '',
  site: '',
  label: '',
  min_stars: '',
  result: '',
  min_elo: '',
  year_from: '',
  year_to: '',
  eco: '',
  material: '',
  fen: '',
  sort: '',
  order: 'asc',
};

const PAGE = 100;
/** The most games one click selects. */
const MOST_PICKED = 100_000;
/** The last request from another screen that was answered. */
let answered = 0;

/** The width at which the app switches to its phone layout (see styles.css). */
const NARROW = '(max-width: 760px)';

function useNarrow(): boolean {
  const [narrow, setNarrow] = useState(() => typeof window !== 'undefined' && window.matchMedia(NARROW).matches);
  useEffect(() => {
    const query = window.matchMedia(NARROW);
    const update = () => setNarrow(query.matches);
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  return narrow;
}

/** A whole number for a numeric filter (they are 16-bit in the backend), or undefined when empty. */
function wholeNumber(text: string, label: string, example: string): number | undefined {
  const s = text.trim();
  if (!s) return undefined;
  const n = Number(s);
  if (!/^\d+$/.test(s) || n > 65535) throw new Error(`${label} must be a whole number, such as ${example}.`);
  return n;
}

function args(f: Filters, offset: number, limit = PAGE) {
  const from = wholeNumber(f.year_from, 'From', '1990');
  const to = wholeNumber(f.year_to, 'To', '2024');
  if (from !== undefined && to !== undefined && from > to) {
    throw new Error('The From year must not be after the To year.');
  }
  return {
    player: f.player,
    white: f.white,
    black: f.black,
    event: f.event,
    site: f.site,
    label: f.label,
    min_stars: f.min_stars ? Number(f.min_stars) : undefined,
    result: f.result,
    eco: f.eco,
    material: f.material,
    fen: f.fen,
    sort: f.sort,
    descending: f.order === 'desc',
    min_elo: wholeNumber(f.min_elo, 'Min Elo', '2200'),
    year_from: from,
    year_to: to,
    offset,
    limit,
  };
}

export function DatabaseView({ shell }: { shell: Shell }) {
  const { db } = shell;
  const masters = useCatalog().list.find((e) => e.id === 'mcd' && e.installed && e.path) ?? null;
  const [filters, setFilters] = useState<Filters>(EMPTY);
  const [report, setReport] = useState<SearchReport | null>(null);
  const [searching, setSearching] = useState(false);
  const weighty = usePref('feel') === 'weighty';
  const [importing, setImporting] = useState<string | null>(null);
  const [editingPosition, setEditingPosition] = useState(false);
  const [editingDb, setEditingDb] = useState(false);
  /** The games ticked, while choosing some to change or delete; null when not choosing. */
  const [picked, setPicked] = useState<Set<number> | null>(null);
  const [editingGame, setEditingGame] = useState<GameHeader | null>(null);
  const known = shell.known.find((d) => d.path === db?.path) ?? null;
  const [marking, setMarking] = useState(false);
  const places = usePlaces(shell.known);
  const [fetching, setFetching] = useState<string | null>(null);
  /** The filters to use in the database that is opened next, instead of none. */
  const carried = useRef<Filters | null>(null);
  const [chosen, setChosen] = useState(loadColumns);
  const [choosing, setChoosing] = useState(false);
  const [labels, setLabels] = useState<LabelUse[]>([]);
  useEffect(() => {
    if (!db) return setLabels([]);
    let stopped = false;
    call<LabelUse[]>('list_labels', { path: db.path }).then(
      (l) => !stopped && setLabels(l),
      () => !stopped && setLabels([]),
    );
    return () => {
      stopped = true;
    };
  }, [db?.path, shell.gamesVersion]); // eslint-disable-line react-hooks/exhaustive-deps
  const [progress, setProgress] = useState<ImportProgress | null>(null);

  // While an import runs, ask the app how far it has got. Asking is a
  // command of its own that does not wait for the database.
  useEffect(() => {
    if (!importing) {
      setProgress(null);
      return;
    }
    let stopped = false;
    const poll = () =>
      call<ImportProgress>('import_progress')
        .then((p) => !stopped && setProgress(p))
        .catch(() => undefined);
    poll();
    const timer = setInterval(poll, 700);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [importing]);
  const progressView = importing ? describeProgress(progress) : null;
  // Why the last search failed, shown in place of the list.
  const [searchError, setSearchError] = useState<string | null>(null);
  // On phones only the player filter shows until more are asked for.
  const [moreFilters, setMoreFilters] = useState(false);
  const narrow = useNarrow();
  // The filters behind the games shown: "Show more" pages with these, not
  // with whatever has been typed into the form since.
  const searched = useRef<Filters>(EMPTY);
  // Only the latest search may change the list.
  const requestSeq = useRef(0);

  // Show the first games whenever a database is opened, with the form
  // cleared so it matches the list.
  const listed = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    // Only for another database: running again for the same one would undo a
    // search made since (one asked for from another screen, say).
    if (listed.current === (db?.path ?? null)) return;
    listed.current = db?.path ?? null;
    const first = (db && carried.current) || EMPTY;
    carried.current = null;
    setFilters(first);
    searched.current = first;
    setReport(null);
    setSearchError(null);
    setPicked(null);
    if (db) {
      search(first, 0);
    } else {
      requestSeq.current++;
      setSearching(false);
    }
  }, [db?.path]); // eslint-disable-line react-hooks/exhaustive-deps

  // Games asked for on another screen (a player, a tournament, a tag).
  const wanted = shell.gamesRequest;
  useEffect(() => {
    if (!db || !wanted || wanted.n <= answered) return;
    answered = wanted.n;
    const next = { ...EMPTY, ...wanted.wanted };
    setFilters(next);
    if (Object.keys(wanted.wanted).some((k) => k !== 'player')) setMoreFilters(true);
    search(next, 0);
  }, [wanted?.n, db?.path]); // eslint-disable-line react-hooks/exhaustive-deps

  // Games were changed, deleted or brought back: the same list again, as far
  // as it was shown.
  const seenVersion = useRef(shell.gamesVersion);
  useEffect(() => {
    if (seenVersion.current === shell.gamesVersion) return;
    seenVersion.current = shell.gamesVersion;
    if (db) search(searched.current, 0, Math.min(1000, Math.max(PAGE, report?.games.length ?? 0)));
  }, [shell.gamesVersion]); // eslint-disable-line react-hooks/exhaustive-deps

  /** The same filters in another database, here or in the cloud. */
  async function searchIn(to: string) {
    const uid = to.startsWith('cloud:') ? to.slice(6) : null;
    try {
      if (uid) setFetching(places.only.find((c) => c.uid === uid)?.label ?? 'it');
      const path = uid ? await fetchFromCloud(uid) : to;
      carried.current = filters;
      shell.openDatabaseTab(path);
    } catch (e) {
      shell.notify((e as Error).message, 'error');
    } finally {
      setFetching(null);
    }
  }

  const pick = (id: number) =>
    setPicked((p) => {
      const next = new Set(p);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  /** Ticks every game of the search, shown or not. */
  async function pickAll() {
    try {
      const r = await call<SearchReport>('search_games', { ...args(searched.current, 0), all_ids: true });
      setPicked(new Set(r.ids.slice(0, MOST_PICKED)));
      if (r.total > MOST_PICKED) shell.notify(`The first ${MOST_PICKED.toLocaleString()} are selected`, 'info');
    } catch (e) {
      shell.notify((e as Error).message, 'error');
    }
  }

  const [adding, setAdding] = useState(false);
  /** The openings of the ticked games, for the repertoire. */
  async function pickedToRepertoire() {
    if (!picked?.size) return;
    setAdding(true);
    try {
      const from = await repGames([...picked], filters.player || filters.white || filters.black);
      if (picked.size > MOST_GAMES) shell.notify(`The first ${MOST_GAMES} of them are taken.`, 'info');
      shell.toRepertoire(filters.white && !filters.player ? { ...from, color: 'w' } : from);
    } catch (e) {
      shell.notify((e as Error).message, 'error');
    } finally {
      setAdding(false);
    }
  }

  /** The ticked games in a file of their own. */
  async function savePicked() {
    if (!db || !picked?.size) return;
    try {
      const r = await call<{ games: number; pgn: string | null }>('database_pgn', { path: db.path, ids: [...picked].sort((a, b) => a - b) });
      if (r.pgn === null) return shell.notify('These are too many games for one file. Select fewer.', 'error');
      if (await saveText(`${db.name}, ${r.games} ${r.games === 1 ? 'game' : 'games'}.pgn`, r.pgn)) shell.notify(`${r.games.toLocaleString()} ${r.games === 1 ? 'game' : 'games'} saved`, 'success');
    } catch (e) {
      shell.notify((e as Error).message, 'error');
    }
  }

  async function deletePicked() {
    if (!db || !picked?.size) return;
    if (await shell.deleteGames(db.path, [...picked])) setPicked(null);
  }

  async function search(f: Filters, offset: number, limit = PAGE) {
    let query: ReturnType<typeof args>;
    try {
      query = args(f, offset, limit);
    } catch (e) {
      shell.notify((e as Error).message, 'error');
      return;
    }
    const id = ++requestSeq.current;
    setSearching(true);
    try {
      const r = await call<SearchReport>('search_games', query);
      if (id !== requestSeq.current) return;
      if (offset === 0) {
        // Another list: what was ticked in the old one may not be in it.
        if (searched.current !== f) setPicked((p) => (p ? new Set() : p));
        searched.current = f;
      }
      setSearchError(null);
      setReport((prev) => {
        if (offset === 0) return r;
        // A page only extends the list it continues.
        return prev && prev.games.length === offset ? { ...r, games: [...prev.games, ...r.games] } : prev;
      });
    } catch (e) {
      if (id !== requestSeq.current) return;
      const message = (e as Error).message;
      if (offset === 0) {
        // The list no longer answers what was asked: say why instead.
        setReport(null);
        setSearchError(message);
      } else {
        shell.notify(message, 'error');
      }
    } finally {
      if (id === requestSeq.current) setSearching(false);
    }
  }

  async function importPgn() {
    if (importing) return;
    // The database on the screen at the click, whatever is on it when the file has been chosen.
    const into = db?.path;
    try {
      let request: Promise<ImportReport>;
      // Choosing or reading the file can fail too (a dialog error, a file
      // that cannot be read): that is reported like a failed import.
      if (inDesktopApp) {
        const path = await pickFile('Import games from a PGN file', 'PGN (also .zst and .gz)', ['pgn', 'zst', 'gz']);
        if (!path) return;
        setImporting(path);
        request = call<ImportReport>('import_pgn', { path, into });
      } else {
        const file = await readPgnFile();
        if (!file) return;
        setImporting(file.name);
        request = call<ImportReport>('import_pgn_text', { ...file, into });
      }
      const r = await request;
      shell.setDb(r.database);
      shell.notify(
        importSummary(r),
        r.games || r.duplicates ? 'success' : 'info',
      );
      search(searched.current, 0);
    } catch (e) {
      shell.notify((e as Error).message, 'error');
    } finally {
      setImporting(null);
    }
  }

  /** Opens a game of the list on the board, which steps through the games of this search. */
  function openGame(id: number) {
    const f = searched.current;
    // Paging is not part of the search: the tab reads all the games of it.
    const { offset: _offset, limit: _limit, ...query } = args(f, 0);
    void shell.openGameFrom(id, { query, fen: f.fen.trim() || undefined, label: 'Search results' });
  }

  const onRow = (id: number) => (picked ? pick(id) : openGame(id));

  function rowKey(e: KeyboardEvent<HTMLTableRowElement>, id: number) {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onRow(id);
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    search(filters, 0);
  }

  /** Puts the games shown in another order: the same search, sorted. */
  function resort(sort: string, order: 'asc' | 'desc') {
    setFilters((f) => ({ ...f, sort, order }));
    search({ ...searched.current, sort, order }, 0);
  }

  /** A click on a column heading: that order, then the other way round. */
  function sortBy(key: string) {
    if (filters.sort === key) {
      resort(key, filters.order === 'asc' ? 'desc' : 'asc');
    } else {
      resort(key, SORTS.find((o) => o.key === key)?.first ?? 'asc');
    }
  }

  if (!db && inMobileApp) {
    // Phones and tablets keep one database in the app's own storage; there
    // are no folders to choose, so only say what went wrong.
    return (
      <div className="page narrow">
        <h1>Database</h1>
        <p className="lead">Your games database could not be opened.</p>
        {shell.dbError && <p className="banner error">{shell.dbError}</p>}
        <p className="muted small">Restart the app to try again.</p>
      </div>
    );
  }

  if (shell.waitingFor) {
    return (
      <div className="page narrow">
        <h1>{shell.waitingFor}</h1>
        <p className="lead" role="status">
          {db ? <strong>{db.name}</strong> : 'Another database'} is still busy{importing ? ' importing games' : ''}. {shell.waitingFor} opens by itself when that is done.
        </p>
      </div>
    );
  }

  if (!db) {
    return (
      <div className="page narrow">
        <h1>Database</h1>
        <p className="lead">
          A database holds your games, their headers and a position index for fast searching and
          opening trees.
        </p>
        <div className="card-row">
          <button className="card action" onClick={shell.openDatabase}>
            <Icon name="folder" size={22} />
            <strong>Open a database</strong>
            <span className="muted small">{onWebsite ? 'Pick one of those in this browser.' : 'Choose an existing database folder.'}</span>
          </button>
          <button className="card action" onClick={shell.newDatabase}>
            <Icon name="plus" size={22} />
            <strong>Create a database</strong>
            <span className="muted small">Start empty, then import PGN files.</span>
          </button>
        </div>
        <BundledDatabases shell={shell} />
      </div>
    );
  }

  const field = (key: keyof Filters, label: string, props: Record<string, unknown> = {}) => (
    <label className="field">
      <span>{label}</span>
      <input value={filters[key]} onChange={(e) => setFilters({ ...filters, [key]: e.target.value })} {...props} />
    </label>
  );

  const decided = db.white_wins + db.draws + db.black_wins || 1;
  // The ones asked for most are always there; on a phone only the player.
  const always: (keyof Filters)[] = narrow ? ['player'] : ['player', 'white', 'black', 'event', 'result', 'year_from', 'year_to'];
  // Filters set while folded away still apply, so say how many there are.
  const hiddenSet = (Object.keys(filters) as (keyof Filters)[]).filter(
    (k) => !always.includes(k) && k !== 'sort' && k !== 'order' && filters[k].trim(),
  ).length;
  const elo = (n: number | null) => (n ? <span className="muted small"> {n}</span> : null);
  /** A column heading that puts the list in order by that column. */
  const head = (key: string, label: string, className = '') => {
    const on = filters.sort === key;
    return (
      <th
        className={`sortable ${className}`}
        onClick={() => sortBy(key)}
        aria-sort={on ? (filters.order === 'asc' ? 'ascending' : 'descending') : undefined}
        title={key === '' ? 'Put the games in the order they were added' : `Sort by ${SORTS.find((o) => o.key === key)?.label.toLowerCase() ?? label}`}
      >
        {label}
        <span className="sort-mark">{on ? (filters.order === 'asc' ? ' ▲' : ' ▼') : ''}</span>
      </th>
    );
  };
  const columns = shownColumns(chosen, report?.games ?? []);
  const cell = (id: ColumnId, g: GameHeader) => {
    switch (id) {
      case 'id':
        return <td className="num muted">{g.id}</td>;
      case 'white':
        return <td>{g.white}</td>;
      case 'white_elo':
        return <td className="num">{g.white_elo ?? ''}</td>;
      case 'black':
        return <td>{g.black}</td>;
      case 'black_elo':
        return <td className="num">{g.black_elo ?? ''}</td>;
      case 'result':
        return <td className="result">{resultText(g)}</td>;
      case 'date':
        return <td>{g.date}</td>;
      case 'event':
        return <td className="ellipsis">{g.event}</td>;
      case 'site':
        return <td className="ellipsis" title={g.site}>{g.site === '?' ? '' : placeText(g.site)}</td>;
      case 'round':
        return <td>{g.round ?? ''}</td>;
      case 'eco':
        return <td>{g.eco ?? ''}</td>;
      case 'moves':
        return <td className="num">{Math.ceil(g.plies / 2)}</td>;
      case 'stars':
        return (
          <td className="stars" aria-label={g.stars ? `${g.stars} of 5 stars` : undefined}>
            {starText(g.stars)}
          </td>
        );
      case 'labels':
        return (
          <td className="labels" title={g.labels?.join(', ')}>
            {/* One line a game: the first tag, how many more, and all of them on hover. */}
            {!!g.labels?.length && <span className="tag">{g.labels[0]}</span>}
            {(g.labels?.length ?? 0) > 1 && <span className="muted small">+{g.labels!.length - 1}</span>}
          </td>
        );
    }
  };
  /** The tick box of a row, while games are being chosen. */
  const tick = (g: GameHeader) =>
    picked && (
      <td className="pick">
        <input type="checkbox" checked={picked.has(g.id)} onChange={() => pick(g.id)} onClick={(e) => e.stopPropagation()} tabIndex={-1} aria-label={`Select ${g.white} – ${g.black}`} />
      </td>
    );
  const resultText = (g: GameHeader) => (g.result === '1/2-1/2' ? '½-½' : g.result);

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="db-title">
            {known && (
              <span className="db-kind-icon" title={kindInfo(kindOf(known)).label}>
                <RIcon name={kindInfo(kindOf(known)).icon} size={24} />
              </span>
            )}
            {db.name}
            <WhereOf db={known} />
          </h1>
          <p className="muted small" title={db.path}>
            {db.games.toLocaleString()} games · {db.players.toLocaleString()} players · {db.events.toLocaleString()}{' '}
            {db.events === 1 ? 'event' : 'events'}
            {db.first_year && db.last_year ? ` · ${db.first_year}–${db.last_year}` : ''} · White{' '}
            {Math.round((db.white_wins / decided) * 100)}% / draw {Math.round((db.draws / decided) * 100)}% / Black{' '}
            {Math.round((db.black_wins / decided) * 100)}%
          </p>
        </div>
        <div className="head-actions">
          <button className="button primary" onClick={importPgn} disabled={!!importing}>
            <Icon name="import" /> {importing ? 'Importing…' : 'Import PGN'}
          </button>
          {known && (
            <button className="button" onClick={() => setEditingDb(true)} title="Rename it or change its icon">
              <RIcon name="pen" size={16} /> Edit
            </button>
          )}
          {masters && masters.path !== db.path && (
            <button className="button" onClick={() => void shell.switchDatabase(masters.path as string)}>
              <Icon name="database" /> {masters.name}
            </button>
          )}
          {!isMobile && (
            <button className="button" onClick={shell.openDatabase}>
              <Icon name="folder" /> Open another
            </button>
          )}
        </div>
      </div>

      {importing && (
        <div className="import-progress" role="status" aria-live="polite">
          <span>{progressView?.text ?? `Importing ${importing}…`}</span>
          {progressView?.fraction != null ? (
            <progress value={progressView.fraction} max={1} />
          ) : (
            <progress />
          )}
        </div>
      )}

      {fetching && (
        <p className="muted small" role="status">
          Fetching {fetching} from the cloud…
        </p>
      )}
      <form className="filters" onSubmit={submit}>
        {shell.known.length + places.only.length > 1 && (
          <label className="field search-in">
            <span>Search in</span>
            <select value={db.path} onChange={(e) => void searchIn(e.target.value)} disabled={!!fetching || !!importing}>
              {!known && <option value={db.path}>{db.name}</option>}
              <optgroup label="On this device only">
                {shell.known.filter((d) => places.of(d) === 'here').map((d) => (
                  <option key={d.path} value={d.path}>
                    {nameOf(d)}
                  </option>
                ))}
              </optgroup>
              {places.cloud && (
                <optgroup label="In your cloud">
                  {shell.known.filter((d) => places.of(d) !== 'here').map((d) => (
                    <option key={d.path} value={d.path}>
                      {nameOf(d)}
                    </option>
                  ))}
                  {places.only.map((c) => (
                    <option key={c.uid} value={`cloud:${c.uid}`}>
                      {c.label} (fetched first)
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
          </label>
        )}
        {field('player', 'Player', { placeholder: 'Either colour' })}
        {(!narrow || moreFilters) && (
          <>
            {field('white', 'White')}
            {field('black', 'Black')}
            {field('event', 'Event')}
            <label className="field">
              <span>Result</span>
              <select value={filters.result} onChange={(e) => setFilters({ ...filters, result: e.target.value })}>
                <option value="">Any</option>
                <option value="1-0">1-0</option>
                <option value="1/2-1/2">½-½</option>
                <option value="0-1">0-1</option>
              </select>
            </label>
            {field('year_from', 'From', { inputMode: 'numeric', placeholder: 'Year' })}
            {field('year_to', 'To', { inputMode: 'numeric', placeholder: 'Year' })}
          </>
        )}
        {moreFilters && (
          <>
            {field('site', 'Place')}
            {field('min_elo', 'Min Elo', { inputMode: 'numeric', placeholder: 'Both' })}
            {field('eco', 'ECO', { placeholder: 'e.g. B90' })}
            {field('material', 'Material', { placeholder: 'e.g. KRPkr' })}
            <label className="field">
              <span>Tag</span>
              <select value={filters.label} onChange={(e) => setFilters({ ...filters, label: e.target.value })}>
                <option value="">{labels.length ? 'Any' : 'No tags yet'}</option>
                {/* A tag asked for that no game has any more still shows what the list is of. */}
                {filters.label && !labels.some((l) => same(l.label, filters.label)) && <option value={filters.label}>{filters.label}</option>}
                {labels.map((l) => (
                  <option key={l.label} value={l.label}>
                    {l.label} ({l.games.toLocaleString()})
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Stars</span>
              <select value={filters.min_stars} onChange={(e) => setFilters({ ...filters, min_stars: e.target.value })}>
                <option value="">Any</option>
                {[1, 2, 3, 4, 5].map((n) => (
                  <option key={n} value={n}>
                    {n === 5 ? starText(n) : `${starText(n)} or more`}
                  </option>
                ))}
              </select>
            </label>
            <div className="field">
              <span>Position</span>
              <div className="pos-filter">
                {filters.fen && <Diagram fen={filters.fen} size={56} caption={undefined} />}
                <div className="pos-filter-buttons">
                  <button className="button" type="button" onClick={() => setEditingPosition(true)}>
                    {filters.fen ? 'Edit position…' : 'Set up position…'}
                  </button>
                  {filters.fen && (
                    <button className="button ghost small" type="button" onClick={() => setFilters({ ...filters, fen: '' })}>
                      Remove
                    </button>
                  )}
                </div>
              </div>
            </div>
          </>
        )}
        <div className="filter-actions">
          <button className="button primary" type="submit" disabled={searching}>
            <Icon name="search" /> Search
          </button>
          <button
            className="button ghost"
            type="button"
            onClick={() => {
              // The order the games are in is not a filter: it stays.
              const cleared = { ...EMPTY, sort: filters.sort, order: filters.order };
              setFilters(cleared);
              search(cleared, 0);
            }}
          >
            Clear
          </button>
          <button
            className="button ghost"
            type="button"
            aria-expanded={moreFilters}
            onClick={() => setMoreFilters(!moreFilters)}
          >
            {moreFilters ? 'Fewer filters' : hiddenSet ? `More filters (${hiddenSet} set)` : 'More filters'}
          </button>
        </div>
      </form>

      <div className="results-head" aria-live="polite">
        <div className="sort-select">
          <label className="muted small" htmlFor="sort-by">
            Sort by
          </label>
          <select id="sort-by" value={filters.sort} onChange={(e) => resort(e.target.value, SORTS.find((o) => o.key === e.target.value)?.first ?? 'asc')} disabled={searching}>
            {SORTS.map((o) => (
              <option key={o.key} value={o.key}>
                {o.label}
              </option>
            ))}
          </select>
          <button
            className="button ghost small"
            type="button"
            disabled={searching}
            onClick={() => resort(filters.sort, filters.order === 'asc' ? 'desc' : 'asc')}
            title={filters.order === 'asc' ? 'Smallest or first at the top: click to reverse' : 'Largest or latest at the top: click to reverse'}
            aria-label="Reverse the order"
          >
            {filters.order === 'asc' ? '↑ Ascending' : '↓ Descending'}
          </button>
        </div>
        {searchError ? (
          <span className="small">Search failed: {searchError}</span>
        ) : report ? (
          <span className="muted small" title={`Searched ${db.games.toLocaleString()} games in ${report.ms < 10 ? report.ms.toFixed(1) : Math.round(report.ms)} ms (${report.method})`}>
            <Counted value={report.total} /> {report.total === 1 ? 'game' : 'games'}
            {weighty && <> · searched {db.games.toLocaleString()} in {report.ms < 10 ? report.ms.toFixed(1) : Math.round(report.ms)} ms</>}
          </span>
        ) : (
          searching && <span className="muted small">Searching…</span>
        )}
        <div className="pick-actions">
          {!!db.deleted && !picked && (
            <button className="button ghost small" type="button" onClick={() => void shell.restoreGames(db.path)} title="Bring back the games you deleted from this database">
              Bring back {db.deleted.toLocaleString()} deleted
            </button>
          )}
          {picked ? (
            <>
              <button
                className="button small"
                type="button"
                disabled={picked.size !== 1}
                onClick={() => setEditingGame(report?.games.find((g) => picked.has(g.id)) ?? null)}
                title={picked.size === 1 ? 'Change the players, event, date or result' : 'Choose one game to change its details'}
              >
                Edit details…
              </button>
              <button className="button small" type="button" onClick={() => void pickAll()} disabled={!report?.total} title="Select every game of this search, also those not shown yet">
                Select all{report ? ` ${report.total.toLocaleString()}` : ''}
              </button>
              <button className="button small" type="button" disabled={picked.size === 0} onClick={() => setMarking(true)} title="Give the games stars and tags of your own">
                Stars and tags…
              </button>
              <button className="button small" type="button" disabled={picked.size === 0 || adding} onClick={() => void pickedToRepertoire()} title="Build an opening tree from the chosen games and add it to your repertoire">
                {adding ? 'Reading…' : 'To repertoire…'}
              </button>
              <button className="button small" type="button" disabled={picked.size === 0} onClick={() => void savePicked()} title="Save the chosen games as a PGN file">
                Save as PGN…
              </button>
              <button className="button small danger" type="button" disabled={picked.size === 0} onClick={() => void deletePicked()}>
                Delete{picked.size ? ` ${picked.size.toLocaleString()}` : ''}
              </button>
              <button className="button ghost small" type="button" onClick={() => setPicked(null)}>
                Done
              </button>
            </>
          ) : (
            <>
              {!narrow && (
                <button className="button ghost small" type="button" onClick={() => setChoosing(true)} aria-haspopup="dialog" title="Choose what the list shows">
                  Columns…
                </button>
              )}
              {!!report?.games.length && (
                <button className="button ghost small" type="button" onClick={() => setPicked(new Set())} title="Choose games to tag, change or delete">
                  Select games
                </button>
              )}
            </>
          )}
        </div>
      </div>

      <div className="table-wrap">
        <table className="games">
          <thead>
            {narrow ? (
              <tr>
                {picked && <th className="pick" aria-label="Selected" />}
                <th>White</th>
                <th>Black</th>
                <th>Result</th>
                <th className="num">Year</th>
              </tr>
            ) : (
              <tr>
                {picked && <th className="pick" aria-label="Selected" />}
                {columns.map((id) => {
                  const c = columnInfo(id);
                  return <Fragment key={id}>{c.sort === null ? <th>{c.head}</th> : head(c.sort, c.head, c.num ? 'num' : '')}</Fragment>;
                })}
              </tr>
            )}
          </thead>
          <tbody>
            {report?.games.map((g) =>
              narrow ? (
                <tr
                  key={g.id}
                  onClick={() => onRow(g.id)}
                  onKeyDown={(e) => rowKey(e, g.id)}
                  tabIndex={0}
                  className={picked?.has(g.id) ? 'picked' : undefined}
                  title={picked ? undefined : `${g.event} · ${g.date} — open on the analysis board`}
                >
                  {tick(g)}
                  <td className="ellipsis">
                    {g.white}
                    {elo(g.white_elo)}
                    {(g.stars || g.labels?.length) ? <span className="row-marks">{[starText(g.stars), ...(g.labels ?? [])].filter(Boolean).join(' · ')}</span> : null}
                  </td>
                  <td className="ellipsis">
                    {g.black}
                    {elo(g.black_elo)}
                  </td>
                  <td className="result">{resultText(g)}</td>
                  <td className="num">{g.date.slice(0, 4).replace('????', '')}</td>
                </tr>
              ) : (
                <tr
                  key={g.id}
                  onClick={() => onRow(g.id)}
                  onKeyDown={(e) => rowKey(e, g.id)}
                  tabIndex={0}
                  className={picked?.has(g.id) ? 'picked' : undefined}
                  title={picked ? undefined : 'Open on the analysis board'}
                >
                  {tick(g)}
                  {columns.map((id) => (
                    <Fragment key={id}>{cell(id, g)}</Fragment>
                  ))}
                </tr>
              ),
            )}
          </tbody>
        </table>
        {report &&
          report.games.length === 0 &&
          (db.games === 0 ? (
            <p className="empty muted">No games yet. Import a PGN file to fill this database.</p>
          ) : (
            <p className="empty muted">No games match.</p>
          ))}
        {searchError && !report && <p className="empty muted">No results: change the filters and search again.</p>}
        {report && report.games.length < report.total && (
          <div className="load-more">
            <button className="button" onClick={() => search(searched.current, report.games.length)} disabled={searching}>
              Show more ({(report.total - report.games.length).toLocaleString()} left)
            </button>
          </div>
        )}
      </div>

      {editingDb && known && <EditDatabase shell={shell} db={known} onClose={() => setEditingDb(false)} />}
      {editingGame && (
        <GameDetails
          header={editingGame}
          note={`Saved to ${db.name}. The moves and notes stay as they are.`}
          onClose={() => setEditingGame(null)}
          onSave={(d) => shell.saveDetails(db.path, editingGame.id, d)}
        />
      )}
      {marking && picked && picked.size > 0 && (
        <MarkGames shell={shell} path={db.path} ids={[...picked]} games={report?.games.filter((g) => picked.has(g.id)) ?? []} onClose={() => setMarking(false)} />
      )}
      {choosing && (
        <ColumnsDialog
          shown={columns}
          onChange={(ids) => {
            setChosen(ids);
            saveColumns(ids);
          }}
          onClose={() => setChoosing(false)}
        />
      )}
      {editingPosition && (
        <PositionEditor
          initialFen={filters.fen}
          onClose={() => setEditingPosition(false)}
          onSearch={(fen) => {
            setEditingPosition(false);
            const next = { ...filters, fen };
            setFilters(next);
            search(next, 0);
          }}
        />
      )}
    </div>
  );
}
