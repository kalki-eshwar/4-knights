// Advanced search: games by the kind of position they reach (pieces on
// squares, pawn structure, material) or by what happens in them (sacrifices,
// mates), alone or together with text in comments, players, ratings and years.

import { useRef, useState, type FormEvent } from 'react';
import type { Shell } from '../App';
import { call } from '../api';
import { GLYPH, parseBoard, squareName } from '../chess';
import {
  dropSearch,
  ENDINGS,
  EVENTS,
  FEATURES,
  HAPPENINGS,
  isEmpty,
  keepSearch,
  loadSearches,
  materialOf,
  NOTHING,
  readRange,
  showRange,
  STRUCTURES,
  structureOf,
  withPreset,
  type PatternSpec,
  type Preset,
} from '../shell/pattern';
import type { SearchReport } from '../types';

const PAGE = 100;
const TOOLS: [string, string][] = [
  ['+', 'Any White piece'],
  ['-', 'Any Black piece'],
  ['.', 'Must be empty'],
  ['', 'Clear the square'],
];
const PIECE_ROWS = ['KQRBNP', 'kqrbnp'];
const NAMES: Record<string, string> = { k: 'king', q: 'queen', r: 'rook', b: 'bishop', n: 'knight', p: 'pawn' };

function Mark({ of }: { of: string }) {
  if (of === '+' || of === '-') return <span className={`any-piece ${of === '+' ? 'w' : 'b'}`} aria-hidden />;
  if (of === '.') return <span className="any-empty" aria-hidden>×</span>;
  const white = of === of.toUpperCase();
  return (
    <span className={`piece ${white ? 'white' : 'black'}`} data-piece={`${white ? 'w' : 'b'}${of.toLowerCase()}`} aria-hidden>
      {GLYPH[of.toLowerCase()]}
      {'\uFE0E'}
    </span>
  );
}

const describe = (spec: string) =>
  [...spec].map((c) => (c === '.' ? 'empty' : c === '+' ? 'any White piece' : c === '-' ? 'any Black piece' : `${c === c.toUpperCase() ? 'White' : 'Black'} ${NAMES[c.toLowerCase()]}`)).join(' or ');

interface Extra {
  comment: string;
  annotated: boolean;
  player: string;
  min_elo: string;
  year_from: string;
  year_to: string;
}
const NO_EXTRA: Extra = { comment: '', annotated: false, player: '', min_elo: '', year_from: '', year_to: '' };

export function Motifs({ shell }: { shell: Shell }) {
  const [spec, setSpec] = useState<PatternSpec>(NOTHING);
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [extra, setExtra] = useState<Extra>(NO_EXTRA);
  const [chosen, setChosen] = useState<Preset | null>(null);
  const [tool, setTool] = useState('P');
  const [report, setReport] = useState<SearchReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(loadSearches);
  const [naming, setNaming] = useState<string | null>(null);
  const asked = useRef<Record<string, unknown>>({});
  const seq = useRef(0);
  const results = useRef<HTMLElement>(null);

  const put = (s: PatternSpec) => {
    setSpec(s);
    setCounts(Object.fromEntries(Object.entries(s.material).map(([k, r]) => [k, showRange(r)])));
  };
  const change = (part: Partial<PatternSpec>) => {
    setChosen(null);
    setSpec((s) => ({ ...s, ...part }));
  };

  function place(square: string) {
    const squares = { ...spec.squares };
    // A second click with the same tool takes it away again.
    if (!tool || squares[square] === tool) delete squares[square];
    else squares[square] = tool;
    change({ squares });
  }

  function toggle(key: 'features' | 'events', id: string) {
    change({ [key]: spec[key].includes(id) ? spec[key].filter((x) => x !== id) : [...spec[key], id] });
  }

  /** The search as asked for, or null when something in the form is wrong (which has been said). */
  function query(s: PatternSpec, e: Extra, typed: Record<string, string>): Record<string, unknown> | null {
    const bad = (text: string) => (shell.notify(text, 'error'), null);
    const material: PatternSpec['material'] = {};
    for (const [k, text] of Object.entries(typed)) {
      const r = readRange(text);
      if (r === null) return bad('A number of pieces is written as 2, 1-3 or 2+.');
      if (r) material[k] = r;
    }
    const whole = (text: string) => (text.trim() ? (/^\d{1,4}$/.test(text.trim()) ? Number(text) : NaN) : undefined);
    const numbers = { min_elo: whole(e.min_elo), year_from: whole(e.year_from), year_to: whole(e.year_to) };
    if (Object.values(numbers).some((n) => Number.isNaN(n))) return bad('Ratings and years must be whole numbers.');
    const pattern = { ...s, material };
    if (isEmpty(pattern) && !e.comment.trim() && !e.annotated) return bad('Choose something to look for: a theme, a piece on the board, or text in comments.');
    return { pattern: isEmpty(pattern) ? undefined : pattern, comment: e.comment.trim(), annotated: e.annotated || undefined, player: e.player, ...numbers };
  }

  async function run(q: Record<string, unknown> | null, offset = 0) {
    if (!q) return;
    const id = ++seq.current;
    asked.current = q;
    setBusy(true);
    try {
      const r = await call<SearchReport>('search_games', { ...q, limit: PAGE, offset });
      if (id !== seq.current) return;
      setReport((prev) => (offset && prev ? { ...r, games: [...prev.games, ...r.games] } : r));
      // The form is long: the games would be out of sight below it.
      if (!offset) requestAnimationFrame(() => results.current?.scrollIntoView({ block: 'nearest' }));
    } catch (e) {
      if (id === seq.current) shell.notify((e as Error).message, 'error');
    } finally {
      if (id === seq.current) setBusy(false);
    }
  }

  function start(e?: FormEvent) {
    e?.preventDefault();
    void run(query(spec, extra, counts));
  }

  function usePreset(p: Preset) {
    const s = withPreset(p);
    put(s);
    setChosen(p);
    void run(query(s, extra, Object.fromEntries(Object.entries(s.material).map(([k, r]) => [k, showRange(r)]))));
  }

  /** The position now on the analysis board. */
  function boardFen(): string {
    const l = shell.boardLine;
    const cur = l.cur ?? 0;
    if (l.imported) return cur > 0 ? (l.imported.tree.nodes[cur]?.move?.fen ?? l.startFen) : l.startFen;
    return cur > 0 ? l.moves[cur - 1]?.fen ?? l.startFen : l.startFen;
  }
  function useBoard(kind: 'structure' | 'material') {
    const fen = boardFen();
    const s = kind === 'structure' ? structureOf(fen) : materialOf(fen);
    if (kind === 'structure' && !Object.keys(s.squares).length) return shell.notify('There are no pawns on the board.', 'info');
    put(s);
    setChosen(null);
    void run(query(s, extra, Object.fromEntries(Object.entries(s.material).map(([k, r]) => [k, showRange(r)]))));
  }

  if (!shell.db) {
    return (
      <div className="page narrow">
        <h1>Advanced search</h1>
        <p className="lead">Open a database to search it by theme.</p>
        <button className="button primary" onClick={shell.openDatabase}>
          Open a database
        </button>
      </div>
    );
  }

  const presets = (label: string, list: Preset[]) => (
    <div className="preset-row">
      <span className="preset-label">{label}</span>
      <div className="chips">
        {list.map((p) => (
          <button key={p.name} className={`chip ${chosen?.name === p.name ? 'active' : ''}`} onClick={() => usePreset(p)} title={p.note}>
            {p.name}
          </button>
        ))}
      </div>
    </div>
  );

  return (
    <div className="page">
      <h1>Advanced search</h1>
      <p className="lead">Find games by the kind of position they reach or by what happens in them. Pick a theme, or describe your own.</p>
      {presets('Pawn structures', STRUCTURES)}
      {presets('Endings', ENDINGS)}
      {presets('Tactics and finishes', HAPPENINGS)}
      <div className="preset-row">
        <span className="preset-label">Like my game</span>
        <div className="chips">
          <button className="chip" onClick={() => useBoard('structure')} title="Games with the pawns of the position on the analysis board">
            Same pawn structure
          </button>
          <button className="chip" onClick={() => useBoard('material')} title="Games that reach the material of the position on the analysis board">
            Same material
          </button>
        </div>
      </div>
      {saved.length > 0 && (
        <div className="preset-row">
          <span className="preset-label">Saved searches</span>
          <div className="chips">
            {saved.map((s) => (
              <span key={s.name} className="chip saved">
                <button
                  onClick={() => {
                    const e = { ...extra, comment: s.comment ?? '', annotated: !!s.annotated };
                    put(s.spec);
                    setExtra(e);
                    setChosen(null);
                    void run(query(s.spec, e, Object.fromEntries(Object.entries(s.spec.material).map(([k, r]) => [k, showRange(r)]))));
                  }}
                >
                  {s.name}
                </button>
                <button aria-label={`Forget the search ${s.name}`} title="Forget this search" onClick={() => setSaved(dropSearch(saved, s.name))}>
                  ×
                </button>
              </span>
            ))}
          </div>
        </div>
      )}

      <form className="pattern-form" onSubmit={start}>
        <div className="pattern-board">
          <div className="board pe-board" role="group" aria-label="Pieces to look for">
            {parseBoard('8/8/8/8/8/8/8/8 w - - 0 1').map((_, i) => {
              const name = squareName(i);
              const light = (Math.floor(i / 8) + (i % 8)) % 2 === 0;
              const is = spec.squares[name];
              return (
                <button type="button" key={name} className={`square ${light ? 'light' : 'dark'}`} onClick={() => place(name)} aria-label={`${name}: ${is ? describe(is) : 'anything'}`}>
                  {is && (is.length === 1 ? <Mark of={is} /> : <span className="many-pieces">{is}</span>)}
                  {i % 8 === 0 && <span className="coord rank">{name[1]}</span>}
                  {i >= 56 && <span className="coord file">{name[0]}</span>}
                </button>
              );
            })}
          </div>
          <div className="pe-palette" role="radiogroup" aria-label="What a click on the board puts there">
            {PIECE_ROWS.map((row) => (
              <div className="pe-palette-row" key={row}>
                {[...row].map((c) => (
                  <button type="button" key={c} role="radio" aria-checked={tool === c} className={`pe-tool${tool === c ? ' active' : ''}`} onClick={() => setTool(c)} title={describe(c)} aria-label={describe(c)}>
                    <Mark of={c} />
                  </button>
                ))}
              </div>
            ))}
            <div className="pe-palette-row pe-extra">
              {TOOLS.map(([c, label]) => (
                <button type="button" key={label} role="radio" aria-checked={tool === c} className={`pe-tool wide${tool === c ? ' active' : ''}`} onClick={() => setTool(c)}>
                  {c ? <Mark of={c} /> : null} {label}
                </button>
              ))}
            </div>
          </div>
          <p className="muted small">Squares you leave alone can hold anything.</p>
        </div>

        <div className="pattern-fields">
          <fieldset>
            <legend>Number of pieces</legend>
            <div className="count-grid">
              {['QRBNP', 'qrbnp'].map((row) => (
                <div key={row}>
                  <span className="small muted">{row === 'QRBNP' ? 'White' : 'Black'}</span>
                  {[...row].map((c) => (
                    <label key={c} title={`${describe(c)}: 2, 1-3 or 2+`}>
                      <Mark of={c} />
                      <input
                        value={counts[c] ?? ''}
                        aria-label={`Number of ${describe(c)}s`}
                        placeholder="any"
                        maxLength={5}
                        onChange={(e) => {
                          setChosen(null);
                          setCounts({ ...counts, [c]: e.target.value });
                        }}
                      />
                    </label>
                  ))}
                </div>
              ))}
            </div>
          </fieldset>
          {(
            [
              ['Position', 'features', FEATURES],
              ['Happens in the game', 'events', EVENTS],
            ] as const
          ).map(([label, key, list]) => (
            <fieldset key={key}>
              <legend>{label}</legend>
              <div className="chips">
                {list.map(([id, name]) => (
                  <button type="button" key={id} className={`chip ${spec[key].includes(id) ? 'active' : ''}`} aria-pressed={spec[key].includes(id)} onClick={() => toggle(key, id)}>
                    {name}
                  </button>
                ))}
              </div>
            </fieldset>
          ))}
          <fieldset>
            <legend>How it is reached</legend>
            <div className="check-row">
              <label>
                <input type="checkbox" checked={spec.either_color} onChange={(e) => change({ either_color: e.target.checked })} /> For either colour
              </label>
              <label>
                <input type="checkbox" checked={spec.mirrored} onChange={(e) => change({ mirrored: e.target.checked })} /> Also mirrored (a-file for h-file)
              </label>
              <label>
                Lasts at least{' '}
                <select value={spec.lasting} onChange={(e) => change({ lasting: Number(e.target.value) })}>
                  {[1, 3, 6, 8, 10, 20, 40].map((n) => (
                    <option key={n} value={n}>
                      {n === 1 ? 'a moment' : `${n} half-moves`}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </fieldset>
          <fieldset>
            <legend>Also</legend>
            <div className="form-grid">
              <label>
                Text in comments
                <input value={extra.comment} onChange={(e) => setExtra({ ...extra, comment: e.target.value })} placeholder="e.g. novelty" />
              </label>
              <label>
                Player
                <input value={extra.player} onChange={(e) => setExtra({ ...extra, player: e.target.value })} placeholder="Either colour" />
              </label>
              <label>
                Min Elo
                <input inputMode="numeric" value={extra.min_elo} onChange={(e) => setExtra({ ...extra, min_elo: e.target.value })} placeholder="Both" />
              </label>
              <label>
                From
                <input inputMode="numeric" value={extra.year_from} onChange={(e) => setExtra({ ...extra, year_from: e.target.value })} placeholder="Year" />
              </label>
              <label>
                To
                <input inputMode="numeric" value={extra.year_to} onChange={(e) => setExtra({ ...extra, year_to: e.target.value })} placeholder="Year" />
              </label>
              <label className="check">
                <input type="checkbox" checked={extra.annotated} onChange={(e) => setExtra({ ...extra, annotated: e.target.checked })} /> Annotated games only
              </label>
            </div>
          </fieldset>
          <div className="pattern-actions">
            <button className="button primary" type="submit" disabled={busy}>
              {busy ? 'Searching…' : 'Search'}
            </button>
            <button
              className="button ghost"
              type="button"
              onClick={() => {
                put(NOTHING);
                setExtra(NO_EXTRA);
                setChosen(null);
                setReport(null);
                seq.current++;
                setBusy(false);
              }}
            >
              Clear
            </button>
            {naming === null ? (
              <button className="button ghost" type="button" onClick={() => setNaming(chosen?.name ?? '')}>
                Save this search…
              </button>
            ) : (
              <span className="name-search">
                <input autoFocus value={naming} maxLength={60} placeholder="Name of the search" aria-label="Name of the search" onChange={(e) => setNaming(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && setNaming(null)} />
                <button
                  className="button"
                  type="button"
                  disabled={!naming.trim()}
                  onClick={() => {
                    const q = query(spec, extra, counts);
                    if (!q) return;
                    setSaved(keepSearch(saved, { name: naming.trim(), spec: { ...NOTHING, ...(q.pattern as PatternSpec | undefined) }, comment: extra.comment.trim() || undefined, annotated: extra.annotated || undefined }));
                    setNaming(null);
                  }}
                >
                  Save
                </button>
              </span>
            )}
          </div>
        </div>
      </form>

      {report && (
        <section ref={results} className="pattern-results" aria-live="polite">
          <h2>
            {report.total.toLocaleString()} {report.total === 1 ? 'game' : 'games'}
          </h2>
          {report.total === 0 && <p className="muted">No game in {shell.db.name} fits. Try fewer pieces on the board, “for either colour”, or a shorter time.</p>}
          {report.games.length > 0 && (
            <div className="table-wrap">
              <table className="games">
                <thead>
                  <tr>
                    <th>White</th>
                    <th>Black</th>
                    <th>Result</th>
                    <th>Date</th>
                    <th>Event</th>
                  </tr>
                </thead>
                <tbody>
                  {report.games.map((g) => (
                    <tr
                      key={g.id}
                      tabIndex={0}
                      title="Open at the position that fits"
                      onClick={() => void shell.openGameFrom(g.id, { query: asked.current, label: 'Advanced search' })}
                      onKeyDown={(e) => {
                        if (e.key !== 'Enter' && e.key !== ' ') return;
                        e.preventDefault();
                        void shell.openGameFrom(g.id, { query: asked.current, label: 'Advanced search' });
                      }}
                    >
                      <td className="ellipsis">
                        {g.white} {g.white_elo ? <span className="muted">{g.white_elo}</span> : null}
                      </td>
                      <td className="ellipsis">
                        {g.black} {g.black_elo ? <span className="muted">{g.black_elo}</span> : null}
                      </td>
                      <td className="result">{g.result === '1/2-1/2' ? '½-½' : g.result}</td>
                      <td>{g.date}</td>
                      <td className="ellipsis">{g.event}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {report.games.length < report.total && (
            <button className="button" disabled={busy} onClick={() => void run(asked.current, report.games.length)}>
              Show more
            </button>
          )}
        </section>
      )}
    </div>
  );
}
