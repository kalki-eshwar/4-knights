// Browse: every player, tournament, place and tag in the open database as a
// list, with their games one click away, and names put right for all the
// games at once. Every change can be undone.

import { useEffect, useRef, useState } from 'react';
import type { RenamedGames, Shell } from '../App';
import { call } from '../api';
import type { GameMarks, LabelUse } from '../shell/marks';
import type { DbInfo, NameUse, PlayersChanged } from '../types';

type Kind = 'player' | 'event' | 'site';
type Tab = Kind | 'label';
type Sort = 'games' | 'name' | 'last' | 'elo';

const TABS: { id: Tab; label: string; one: string; many: string }[] = [
  { id: 'player', label: 'Players', one: 'player', many: 'players' },
  { id: 'event', label: 'Tournaments', one: 'tournament', many: 'tournaments' },
  { id: 'site', label: 'Places', one: 'place', many: 'places' },
  { id: 'label', label: 'Tags', one: 'tag', many: 'tags' },
];
const PAGE = 100;
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
/** The whole name, for a search. */
export const exact = (name: string): string => `"${name}"`;

export function Browse({ shell }: { shell: Shell }) {
  const [tab, setTab] = useState<Tab>('player');
  const db = shell.db;
  if (!db) {
    return (
      <div className="page narrow">
        <h1>Browse</h1>
        <p className="lead">Open a database to see its players, tournaments and places.</p>
        <button className="button primary" onClick={shell.openDatabase}>
          Open a database
        </button>
      </div>
    );
  }
  return (
    <div className="page">
      <h1>Browse</h1>
      <p className="lead">
        Everyone and everything in <strong>{db.name}</strong>. Click a name to see its games.
      </p>
      <div className="segmented review-tabs" role="tablist">
        {TABS.map((t) => (
          <button key={t.id} role="tab" aria-selected={tab === t.id} className={tab === t.id ? 'active' : ''} onClick={() => setTab(t.id)}>
            {t.label}
          </button>
        ))}
      </div>
      {tab === 'label' ? <Tags key={db.path} shell={shell} path={db.path} /> : <Names key={`${db.path}|${tab}`} shell={shell} path={db.path} kind={tab} />}
    </div>
  );
}

/** Undoes the last change; its message goes away by itself, this stays. */
interface Undo {
  what: string;
  run: () => void;
}

function Names({ shell, path, kind }: { shell: Shell; path: string; kind: Kind }) {
  const info = TABS.find((t) => t.id === kind)!;
  const [text, setText] = useState('');
  const [sort, setSort] = useState<{ by: Sort; descending: boolean }>({ by: 'games', descending: true });
  const [found, setFound] = useState<{ total: number; names: NameUse[] } | null>(null);
  const [picked, setPicked] = useState<Map<string, NameUse>>(new Map());
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [undo, setUndo] = useState<Undo | null>(null);
  const seq = useRef(0);
  const version = shell.gamesVersion;
  const games = shell.db?.games;

  async function load(offset: number, limit = PAGE) {
    const n = ++seq.current;
    try {
      const r = await call<{ total: number; names: NameUse[] }>('browse_names', { path, kind, text, sort: sort.by, descending: sort.descending, offset, limit });
      if (n !== seq.current) return;
      setFound((f) => (offset && f ? { total: r.total, names: [...f.names, ...r.names] } : r));
    } catch (e) {
      if (n === seq.current) shell.notify((e as Error).message, 'error');
    }
  }
  useEffect(() => {
    const timer = setTimeout(() => void load(0), text ? 150 : 0);
    return () => clearTimeout(timer);
  }, [text, sort, version, games]); // eslint-disable-line react-hooks/exhaustive-deps

  function sortBy(by: Sort) {
    setSort((s) => (s.by === by ? { by, descending: !s.descending } : { by, descending: by !== 'name' }));
  }
  const head = (by: Sort, label: string, num = false) => (
    <th className={`sortable ${num ? 'num' : ''}`} onClick={() => sortBy(by)} aria-sort={sort.by === by ? (sort.descending ? 'descending' : 'ascending') : undefined}>
      {label}
      <span className="sort-mark">{sort.by === by ? (sort.descending ? ' ▼' : ' ▲') : ''}</span>
    </th>
  );

  function pick(n: NameUse) {
    const next = new Map(picked);
    if (!next.delete(n.name)) next.set(n.name, n);
    setPicked(next);
    // The name on the most games is most often the right one.
    setName([...next.values()].sort((a, b) => b.games - a.games)[0]?.name ?? '');
  }

  /** Tells the rest of the app; boards showing one of the games take its new names. */
  function changed(d: DbInfo, ids: number[]) {
    shell.databaseChanged(d);
    window.dispatchEvent(new CustomEvent<RenamedGames>('sq-players-renamed', { detail: { path, ids: new Set(ids) } }));
  }
  async function rename() {
    const to = name.trim();
    const names = [...picked.keys()].filter((n) => n !== to).map((n) => [n, to]);
    if (!to || !names.length || busy) return;
    setBusy(true);
    try {
      let count: number;
      let back: () => Promise<DbInfo>;
      let ids: number[];
      if (kind === 'player') {
        const r = await call<PlayersChanged>('rename_players', { path, names });
        count = r.games;
        ids = r.undo.flatMap((p) => [...p.white, ...p.black]);
        back = async () => (await call<PlayersChanged>('set_players', { path, players: r.undo })).database;
        changed(r.database, ids);
      } else {
        const r = await call<{ games: number; undo: { name: string; ids: number[] }[]; database: DbInfo }>('rename_named', { path, kind, names });
        count = r.games;
        ids = r.undo.flatMap((u) => u.ids);
        back = async () => (await call<{ database: DbInfo }>('set_named', { path, kind, named: r.undo })).database;
        changed(r.database, ids);
      }
      setPicked(new Map());
      setName('');
      const run = () => {
        setUndo(null);
        back().then(
          (d) => {
            changed(d, ids);
            shell.notify('The names are as they were', 'success');
          },
          (e: Error) => shell.notify(`Could not put the names back: ${e.message}`, 'error'),
        );
      };
      setUndo({ what: plural(count, 'game'), run });
      shell.notify(`${plural(count, 'game')} changed`, 'success', { label: 'Undo', run });
    } catch (e) {
      shell.notify((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }

  const show = (n: string) => shell.showGames(kind === 'player' ? { player: exact(n) } : kind === 'event' ? { event: exact(n) } : { site: exact(n) });

  return (
    <>
      <div className="browse-bar">
        <input type="search" value={text} onChange={(e) => setText(e.target.value)} placeholder={`Find a ${info.one}`} aria-label={`Find a ${info.one}`} autoCorrect="off" spellCheck={false} />
        <span className="muted small" role="status">
          {found ? plural(found.total, info.one, info.many) : 'Counting…'}
        </span>
        {undo && (
          <button className="button small" onClick={undo.run} disabled={busy}>
            Undo the last change ({undo.what})
          </button>
        )}
      </div>
      {picked.size > 0 && (
        <form
          className="browse-rename"
          onSubmit={(e) => {
            e.preventDefault();
            void rename();
          }}
        >
          <label>
            {picked.size === 1 ? 'New name' : `One name for all ${picked.size}`}
            <input value={name} maxLength={200} onChange={(e) => setName(e.target.value)} list="browse-picked" />
          </label>
          <datalist id="browse-picked">
            {[...picked.keys()].map((n) => (
              <option key={n} value={n} />
            ))}
          </datalist>
          <button className="button primary" disabled={busy || !name.trim() || (picked.size === 1 && picked.has(name.trim()))}>
            {busy ? 'Working…' : picked.size === 1 ? 'Rename' : 'Merge'}
          </button>
          <button type="button" className="button ghost" onClick={() => setPicked(new Map())}>
            Cancel
          </button>
          <span className="muted small">This changes the {info.one} on the games themselves. It can be undone.</span>
        </form>
      )}
      {found && found.names.length === 0 ? (
        <p className="empty muted">{text.trim() ? `No ${info.one} matches “${text.trim()}”.` : `This database names no ${info.many}.`}</p>
      ) : (
        <div className="table-wrap">
          <table className="games browse">
            <thead>
              <tr>
                <th className="pick" aria-label="Chosen" />
                {head('name', info.label.replace(/s$/, ''))}
                {head('games', 'Games', true)}
                {head('last', 'Years')}
                {head('elo', kind === 'player' ? 'Average rating' : 'Players’ rating', true)}
                {kind !== 'site' && <th aria-label="More" />}
              </tr>
            </thead>
            <tbody>
              {found?.names.map((n) => (
                <tr key={n.name} className={picked.has(n.name) ? 'picked' : undefined}>
                  <td className="pick">
                    <input type="checkbox" checked={picked.has(n.name)} onChange={() => pick(n)} aria-label={`Choose ${n.name}`} title="Choose names to rename or merge" />
                  </td>
                  <td>
                    <button className="link" onClick={() => show(n.name)} title="Show the games">
                      {n.name}
                    </button>
                  </td>
                  <td className="num">{n.games.toLocaleString()}</td>
                  <td>{n.years ? (n.years[0] === n.years[1] ? n.years[0] : `${n.years[0]}–${n.years[1]}`) : ''}</td>
                  <td className="num">{n.avg_elo ?? ''}</td>
                  {kind !== 'site' && (
                    <td className="num">
                      <button className="link" onClick={() => shell.showName(kind, n.name)}>
                        {kind === 'player' ? 'Record' : 'Table'}
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
          {found && found.names.length < found.total && (
            <div className="load-more">
              <button className="button" onClick={() => void load(found.names.length)}>
                Show more ({(found.total - found.names.length).toLocaleString()} left)
              </button>
            </div>
          )}
        </div>
      )}
    </>
  );
}

function Tags({ shell, path }: { shell: Shell; path: string }) {
  const [tags, setTags] = useState<LabelUse[] | null>(null);
  const [editing, setEditing] = useState<{ label: string; to: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const version = shell.gamesVersion;

  useEffect(() => {
    let stopped = false;
    call<LabelUse[]>('list_labels', { path }).then(
      (l) => !stopped && setTags(l),
      (e: Error) => !stopped && shell.notify(e.message, 'error'),
    );
    return () => {
      stopped = true;
    };
  }, [path, version]); // eslint-disable-line react-hooks/exhaustive-deps

  async function change(from: string, to?: string) {
    if (busy) return;
    setBusy(true);
    try {
      const r = await call<{ undo: GameMarks[] }>('rename_label', { path, from, to });
      setEditing(null);
      shell.marksChanged(path, r.undo, to === undefined ? `Tag taken off ${plural(r.undo.length, 'game')}` : 'Tag renamed');
    } catch (e) {
      shell.notify((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }

  if (!tags) return <p className="muted">Reading the tags…</p>;
  if (tags.length === 0) {
    return (
      <div className="empty">
        <p>No game has a tag yet.</p>
        <p className="muted">Tags are your own words for games, such as “To study” or “Model game”. In the game list, press Select games, tick some, and choose Stars and tags.</p>
        <button className="button" onClick={() => shell.showGames({})}>
          Go to the games
        </button>
      </div>
    );
  }
  return (
    <ul className="tag-list">
      {tags.map((t) => (
        <li key={t.label}>
          {editing?.label === t.label ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (editing.to.trim() && editing.to.trim() !== t.label) void change(t.label, editing.to.trim());
                else setEditing(null);
              }}
            >
              <input value={editing.to} maxLength={40} autoFocus onChange={(e) => setEditing({ ...editing, to: e.target.value })} aria-label="New name of the tag" />
              <button className="button small primary" disabled={busy || !editing.to.trim()}>
                Save
              </button>
              <button type="button" className="button small ghost" onClick={() => setEditing(null)}>
                Cancel
              </button>
            </form>
          ) : (
            <>
              <button className="link" onClick={() => shell.showGames({ label: t.label })}>
                {t.label}
              </button>
              <span className="muted">{plural(t.games, 'game')}</span>
              <span className="spacer" />
              <button className="button small ghost" onClick={() => setEditing({ label: t.label, to: t.label })} aria-label={`Rename the tag ${t.label}`}>
                Rename
              </button>
              <button className="button small ghost" disabled={busy} onClick={() => void change(t.label)} aria-label={`Remove the tag ${t.label} from every game`} title="The games stay">
                Remove
              </button>
            </>
          )}
        </li>
      ))}
    </ul>
  );
}
