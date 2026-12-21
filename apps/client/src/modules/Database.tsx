// Database: open or create a database, import PGN, search games and open
// them on the analysis board.

import { useEffect, useRef, useState } from 'react';
import type { FormEvent, KeyboardEvent } from 'react';
import type { Shell } from '../App';
import { call, inDesktopApp, inMobileApp, isMobile, pickFile, readPgnFile } from '../api';
import { BundledDatabases, useCatalog } from '../components/BundledDatabases';
import { Diagram } from '../components/Diagram';
import { Icon } from '../components/Icon';
import { PositionEditor } from '../components/PositionEditor';
import { describeProgress } from '../importProgress';
import type { GameHeader, GameJson, ImportProgress, ImportReport, SearchReport } from '../types';

interface Filters {
  player: string;
  white: string;
  black: string;
  event: string;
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

/** How the list can be ordered: the value the app understands, its name, and which way is the first click. */
const SORTS: { key: string; label: string; first: 'asc' | 'desc' }[] = [
  { key: '', label: 'Order added', first: 'asc' },
  { key: 'elo', label: 'Rating (both players)', first: 'desc' },
  { key: 'white_elo', label: 'White rating', first: 'desc' },
  { key: 'black_elo', label: 'Black rating', first: 'desc' },
  { key: 'date', label: 'Date', first: 'desc' },
  { key: 'moves', label: 'Length', first: 'desc' },
  { key: 'white', label: 'White', first: 'asc' },
  { key: 'black', label: 'Black', first: 'asc' },
  { key: 'event', label: 'Event', first: 'asc' },
  { key: 'result', label: 'Result', first: 'asc' },
  { key: 'eco', label: 'ECO', first: 'asc' },
];

const EMPTY: Filters = {
  player: '',
  white: '',
  black: '',
  event: '',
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

function args(f: Filters, offset: number) {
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
    limit: PAGE,
  };
}

export function DatabaseView({ shell }: { shell: Shell }) {
  const { db } = shell;
  const masters = useCatalog().list.find((e) => e.id === 'mcd' && e.installed && e.path) ?? null;
  const [filters, setFilters] = useState<Filters>(EMPTY);
  const [report, setReport] = useState<SearchReport | null>(null);
  const [searching, setSearching] = useState(false);
  const [importing, setImporting] = useState<string | null>(null);
  const [editingPosition, setEditingPosition] = useState(false);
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
  // Only the game clicked last may open, however the loads finish.
  const openSeq = useRef(0);

  // Show the first games whenever a database is opened, with the form
  // cleared so it matches the list.
  useEffect(() => {
    setFilters(EMPTY);
    searched.current = EMPTY;
    setReport(null);
    setSearchError(null);
    if (db) {
      search(EMPTY, 0);
    } else {
      requestSeq.current++;
      setSearching(false);
    }
  }, [db?.path]); // eslint-disable-line react-hooks/exhaustive-deps

  async function search(f: Filters, offset: number) {
    let query: ReturnType<typeof args>;
    try {
      query = args(f, offset);
    } catch (e) {
      shell.notify((e as Error).message, 'error');
      return;
    }
    const id = ++requestSeq.current;
    setSearching(true);
    try {
      const r = await call<SearchReport>('search_games', query);
      if (id !== requestSeq.current) return;
      if (offset === 0) searched.current = f;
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
    try {
      let request: Promise<ImportReport>;
      // Choosing or reading the file can fail too (a dialog error, a file
      // that cannot be read): that is reported like a failed import.
      if (inDesktopApp) {
        const path = await pickFile('Import games from a PGN file', 'PGN (also .zst and .gz)', ['pgn', 'zst', 'gz']);
        if (!path) return;
        setImporting(path);
        request = call<ImportReport>('import_pgn', { path });
      } else {
        const file = await readPgnFile();
        if (!file) return;
        setImporting(file.name);
        request = call<ImportReport>('import_pgn_text', file);
      }
      const r = await request;
      shell.setDb(r.database);
      shell.notify(
        `Imported ${r.games.toLocaleString()} games in ${r.seconds.toFixed(1)} s` +
          (r.duplicates ? `, skipped ${r.duplicates.toLocaleString()} duplicates` : '') +
          (r.errors ? `, ${r.errors} with errors` : ''),
        'success',
      );
      search(searched.current, 0);
    } catch (e) {
      shell.notify((e as Error).message, 'error');
    } finally {
      setImporting(null);
    }
  }

  async function openGame(id: number) {
    const seq = ++openSeq.current;
    try {
      const g = await call<GameJson>('load_game', { id });
      // Another game was clicked while this one loaded.
      if (seq !== openSeq.current) return;
      shell.openInAnalysis({ startFen: g.start_fen, moves: g.moves, header: g.header });
      if (g.truncated) {
        shell.notify(
          `Game ${id} has an unreadable or illegal move after move ${Math.floor(g.moves.length / 2) + 1}; ` +
            'it opens up to there.',
          'info',
        );
      }
    } catch (e) {
      if (seq === openSeq.current) shell.notify((e as Error).message, 'error');
    }
  }

  function rowKey(e: KeyboardEvent<HTMLTableRowElement>, id: number) {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      openGame(id);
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

  if (!db) {
    return (
      <div className="page narrow">
        <h1>Database</h1>
        <p className="lead">
          A database is a folder that holds your games, their headers and a position index for fast searching and
          opening trees.
        </p>
        <div className="card-row">
          <button className="card action" onClick={shell.openDatabase}>
            <Icon name="folder" size={22} />
            <strong>Open a database</strong>
            <span className="muted small">Choose an existing database folder.</span>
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
  const filtersShown = !narrow || moreFilters;
  // Filters set while folded away still apply, so say how many there are.
  const hiddenSet = (Object.keys(filters) as (keyof Filters)[]).filter(
    (k) => k !== 'player' && k !== 'sort' && k !== 'order' && filters[k].trim(),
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
  const resultText = (g: GameHeader) => (g.result === '1/2-1/2' ? '½-½' : g.result);

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>
            {db.name}
            {db.read_only && <span className="badge"> Read-only</span>}
          </h1>
          <p className="muted small" title={db.path}>
            {db.games.toLocaleString()} games · {db.players.toLocaleString()} players · {db.events.toLocaleString()}{' '}
            events
            {db.first_year && db.last_year ? ` · ${db.first_year}–${db.last_year}` : ''} · White{' '}
            {Math.round((db.white_wins / decided) * 100)}% / draw {Math.round((db.draws / decided) * 100)}% / Black{' '}
            {Math.round((db.black_wins / decided) * 100)}%
          </p>
        </div>
        <div className="head-actions">
          {!db.read_only && (
            <button className="button primary" onClick={importPgn} disabled={!!importing}>
              <Icon name="import" /> {importing ? 'Importing…' : 'Import PGN'}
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

      <form className="filters" onSubmit={submit}>
        {field('player', 'Player', { placeholder: 'Either colour' })}
        {filtersShown && (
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
            {field('min_elo', 'Min Elo', { inputMode: 'numeric', placeholder: 'Both' })}
            {field('year_from', 'From', { inputMode: 'numeric', placeholder: 'Year' })}
            {field('year_to', 'To', { inputMode: 'numeric', placeholder: 'Year' })}
            {field('eco', 'ECO', { placeholder: 'e.g. B90' })}
            {field('material', 'Material', { placeholder: 'e.g. KRPkr' })}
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
        {narrow && (
          <button
            className="button ghost"
            type="button"
            aria-expanded={moreFilters}
            onClick={() => setMoreFilters(!moreFilters)}
          >
            {moreFilters ? 'Fewer filters' : hiddenSet ? `More filters (${hiddenSet} set)` : 'More filters'}
          </button>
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
          <span className="muted small">
            {report.total.toLocaleString()} {report.total === 1 ? 'game' : 'games'} · {report.method} ·{' '}
            {report.ms < 10 ? report.ms.toFixed(1) : Math.round(report.ms)} ms
          </span>
        ) : (
          searching && <span className="muted small">Searching…</span>
        )}
      </div>

      <div className="table-wrap">
        <table className="games">
          <thead>
            {narrow ? (
              <tr>
                <th>White</th>
                <th>Black</th>
                <th>Result</th>
                <th className="num">Year</th>
              </tr>
            ) : (
              <tr>
                {head('', '#', 'num')}
                {head('white', 'White')}
                {head('white_elo', 'Elo', 'num')}
                {head('black', 'Black')}
                {head('black_elo', 'Elo', 'num')}
                {head('result', 'Result')}
                {head('date', 'Date')}
                {head('event', 'Event')}
                {head('eco', 'ECO')}
                {head('moves', 'Moves', 'num')}
              </tr>
            )}
          </thead>
          <tbody>
            {report?.games.map((g) =>
              narrow ? (
                <tr
                  key={g.id}
                  onClick={() => openGame(g.id)}
                  onKeyDown={(e) => rowKey(e, g.id)}
                  tabIndex={0}
                  title={`${g.event} · ${g.date} — open on the analysis board`}
                >
                  <td className="ellipsis">
                    {g.white}
                    {elo(g.white_elo)}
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
                  onClick={() => openGame(g.id)}
                  onKeyDown={(e) => rowKey(e, g.id)}
                  tabIndex={0}
                  title="Open on the analysis board"
                >
                  <td className="num muted">{g.id}</td>
                  <td>{g.white}</td>
                  <td className="num">{g.white_elo ?? ''}</td>
                  <td>{g.black}</td>
                  <td className="num">{g.black_elo ?? ''}</td>
                  <td className="result">{resultText(g)}</td>
                  <td>{g.date}</td>
                  <td className="ellipsis">{g.event}</td>
                  <td>{g.eco ?? ''}</td>
                  <td className="num">{Math.ceil(g.plies / 2)}</td>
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
