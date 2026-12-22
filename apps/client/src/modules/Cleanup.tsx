// Tidying the open database: games stored twice, and players stored under
// several spellings of their name. Every change can be undone.

import { useEffect, useState } from 'react';
import type { RenamedGames, Shell } from '../App';
import { call } from '../api';
import type { DuplicatesFound, GameHeader, NameUse, PlayersChanged, SameName } from '../types';

type Tab = 'games' | 'names';

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en')} ${n === 1 ? one : many}`;
const about = (n: NameUse) =>
  [plural(n.games, 'game'), n.years ? (n.years[0] === n.years[1] ? `${n.years[0]}` : `${n.years[0]}–${n.years[1]}`) : '', n.avg_elo ? `rated about ${n.avg_elo}` : ''].filter(Boolean).join(' · ');
const keyOf = (s: SameName) => `${s.keep.name}|${s.others.map((o) => o.name).join('|')}`;

export function Cleanup({ shell }: { shell: Shell }) {
  const [tab, setTab] = useState<Tab>('games');
  const db = shell.db;
  if (!db) {
    return (
      <div className="page narrow">
        <h1>Clean up</h1>
        <p className="lead">Open a database to look for games stored twice and names spelled in several ways.</p>
        <button className="button primary" onClick={shell.openDatabase}>
          Open a database
        </button>
      </div>
    );
  }
  return (
    <div className="page">
      <h1>Clean up</h1>
      <p className="lead">
        Tidy <strong>{db.name}</strong>: remove games stored twice and bring each player’s games together under one name.
      </p>
      <div className="segmented review-tabs" role="tablist">
        {(
          [
            ['games', 'Duplicate games'],
            ['names', 'Player names'],
          ] as const
        ).map(([id, label]) => (
          <button key={id} role="tab" aria-selected={tab === id} className={tab === id ? 'active' : ''} onClick={() => setTab(id)}>
            {label}
          </button>
        ))}
      </div>
      {/* Both stay, so going from one to the other keeps what was found. */}
      <div hidden={tab !== 'games'}>
        <Games key={db.path} shell={shell} path={db.path} />
      </div>
      <div hidden={tab !== 'names'}>
        <Names key={db.path} shell={shell} path={db.path} />
      </div>
    </div>
  );
}

function Games({ shell, path }: { shell: Shell; path: string }) {
  const [found, setFound] = useState<DuplicatesFound | null>(null);
  const [busy, setBusy] = useState(false);
  const version = shell.gamesVersion;
  // Games were deleted, brought back or changed: the list may be wrong now.
  useEffect(() => setFound(null), [version, shell.db?.games]);

  async function find() {
    setBusy(true);
    try {
      setFound(await call<DuplicatesFound>('find_duplicates', { path }));
    } catch (e) {
      shell.notify((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }
  async function remove(ids: number[]) {
    setBusy(true);
    await shell.deleteGames(path, ids);
    setBusy(false);
  }

  return (
    <>
      <p className="muted">
        Two games count as one when the players’ last names, the moves and the time agree. The version with notes, all the moves and the most details is kept. A copy with notes of its own is never removed if the one kept has notes
        too.
      </p>
      <p className="head-actions">
        <button className={found ? 'button' : 'button primary'} onClick={() => void find()} disabled={busy}>
          {busy ? 'Working…' : found ? 'Look again' : 'Find duplicate games'}
        </button>
        {found && found.extra.length > 0 && (
          <button className="button primary" onClick={() => void remove(found.extra)} disabled={busy}>
            Remove {plural(found.extra.length, 'extra copy', 'extra copies')}
          </button>
        )}
      </p>
      {found && (
        <div aria-live="polite">
          {found.group_count === 0 ? (
            <p>No duplicates: every game is stored once.</p>
          ) : (
            <>
              <h2>
                {plural(found.group_count, 'game')} stored more than once
              </h2>
              {found.group_count > found.groups.length && <p className="muted small">The first {found.groups.length} are shown.</p>}
              <div className="table-scroll">
                <table className="report clean-games">
                  <thead>
                    <tr>
                      <th>White</th>
                      <th>Black</th>
                      <th>Result</th>
                      <th>Date</th>
                      <th>Event</th>
                      <th>Moves</th>
                      <th />
                    </tr>
                  </thead>
                  {found.groups.map((g) => (
                    <tbody key={g[0].id}>
                      {g.map((h, i) => (
                        <GameRow key={h.id} h={h} kept={i === 0} disabled={busy} onRemove={() => void remove([h.id])} />
                      ))}
                    </tbody>
                  ))}
                </table>
              </div>
            </>
          )}
        </div>
      )}
    </>
  );
}

function GameRow({ h, kept, disabled, onRemove }: { h: GameHeader; kept: boolean; disabled: boolean; onRemove: () => void }) {
  return (
    <tr className={kept ? 'kept' : ''}>
      <td>
        {h.white} {h.white_elo && <span className="muted">{h.white_elo}</span>}
      </td>
      <td>
        {h.black} {h.black_elo && <span className="muted">{h.black_elo}</span>}
      </td>
      <td>{h.result}</td>
      <td>{h.date}</td>
      <td>{h.event}</td>
      <td>{Math.ceil(h.plies / 2)}</td>
      <td>
        {kept ? (
          <span className="tag">Kept</span>
        ) : (
          <button className="link" onClick={onRemove} disabled={disabled} aria-label={`Remove ${h.white} – ${h.black}, ${h.date}`}>
            Remove
          </button>
        )}
      </td>
    </tr>
  );
}

function Names({ shell, path }: { shell: Shell; path: string }) {
  const [found, setFound] = useState<SameName[] | null>(null);
  const [busy, setBusy] = useState(false);
  /** Puts back the names of the last merge; its message goes away by itself. */
  const [undo, setUndo] = useState<{ what: string; run: () => void } | null>(null);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');

  async function merge(names: [string, string][], done?: (s: SameName) => boolean) {
    setBusy(true);
    try {
      const r = await call<PlayersChanged>('rename_players', { path, names });
      if (r.games === 0) {
        shell.notify(`No game has the name “${names[0][0]}”. It must be spelled as it is in the database.`, 'info');
        return;
      }
      const changed = () => {
        const ids = new Set(r.undo.flatMap((p) => [...p.white, ...p.black]));
        window.dispatchEvent(new CustomEvent<RenamedGames>('sq-players-renamed', { detail: { path, ids } }));
      };
      shell.databaseChanged(r.database);
      changed();
      const before = found;
      if (done) setFound((f) => f && f.filter((s) => !done(s)));
      const back = () => {
        setUndo(null);
        void call<PlayersChanged>('set_players', { path, players: r.undo }).then(
            (u) => {
              shell.databaseChanged(u.database);
              changed();
              setFound(before);
              shell.notify('The names are as they were', 'success');
            },
            (e: Error) => shell.notify(`Could not put the names back: ${e.message}`, 'error'),
          );
      };
      setUndo({ what: plural(r.games, 'game'), run: back });
      shell.notify(`${plural(r.games, 'game')} changed`, 'success', { label: 'Undo', run: back });
      setFrom('');
      setTo('');
    } catch (e) {
      shell.notify((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }
  async function find() {
    setBusy(true);
    try {
      setFound(await call<SameName[]>('similar_names', { path }));
    } catch (e) {
      shell.notify((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }
  /** The spellings the user chose to keep instead of the one proposed. */
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const target = (s: SameName) => chosen[keyOf(s)] ?? s.keep.name;
  const pairs = (s: SameName): [string, string][] => [s.keep, ...s.others].filter((n) => n.name !== target(s)).map((n) => [n.name, target(s)]);
  const certain = found?.filter((s) => s.certain) ?? [];
  const likely = found?.filter((s) => !s.certain) ?? [];
  const list = (title: string, note: string, items: SameName[]) =>
    items.length > 0 && (
      <section>
        <h2>
          {title} ({items.length.toLocaleString('en')})
        </h2>
        <p className="muted small">
          {note}
          {items.length > SHOWN ? ` The first ${SHOWN} are shown.` : ''}
        </p>
        <ul className="same-names">
          {items.slice(0, SHOWN).map((s) => (
            <li key={keyOf(s)}>
              <span>
                {[s.keep, ...s.others].map((n) => (
                  <label key={n.name}>
                    <input
                      type="radio"
                      name={keyOf(s)}
                      checked={target(s) === n.name}
                      onChange={() => setChosen((c) => ({ ...c, [keyOf(s)]: n.name }))}
                      aria-label={`Keep the spelling ${n.name}`}
                    />
                    <span className={target(s) === n.name ? 'keep' : ''}>{n.name}</span> <span className="muted small">{about(n)}</span>
                  </label>
                ))}
              </span>
              <span className="same-actions">
              <button className="button" disabled={busy} onClick={() => void merge(pairs(s), (x) => x === s)}>
                Merge
              </button>
              <button className="button ghost" disabled={busy} onClick={() => setFound((f) => f && f.filter((x) => x !== s))}>
                Not the same
              </button>
              </span>
            </li>
          ))}
        </ul>
      </section>
    );

  return (
    <>
      <p className="muted">Merging changes the name on the games themselves, so searches, statistics and the player’s record all count them together.</p>
      <p className="head-actions">
        <button className={found ? 'button' : 'button primary'} onClick={() => void find()} disabled={busy}>
          {busy ? 'Working…' : found ? 'Look again' : 'Find names to merge'}
        </button>
        {certain.length > 1 && (
          <button className="button primary" disabled={busy} onClick={() => void merge(certain.flatMap(pairs), (s) => s.certain)}>
            Merge all {certain.length.toLocaleString('en')} different spellings
          </button>
        )}
        {undo && (
          <button className="button" disabled={busy} onClick={undo.run}>
            Undo the last merge ({undo.what})
          </button>
        )}
      </p>
      <div aria-live="polite">{found && found.length === 0 && <p>Nothing left to merge.</p>}</div>
      {list('Different spellings', 'Only capitals, accents, punctuation or a comma differ. The marked spelling is the one kept.', certain)}
      {list('Probably the same', 'A shorter form that fits one longer name, or first and last name the other way round. Check these: a relative can share an initial, and “Li, Wei” is not always “Wei, Li”.', likely)}
      <section>
        <h2>Correct a name yourself</h2>
        <form
          className="rename-player"
          onSubmit={(e) => {
            e.preventDefault();
            void merge([[from.trim(), to.trim()]]);
          }}
        >
          <label className="trainer-field">
            Name in the database
            <input value={from} onChange={(e) => setFrom(e.target.value)} placeholder="Carlsen, M" />
          </label>
          <label className="trainer-field">
            Correct name
            <input value={to} onChange={(e) => setTo(e.target.value)} placeholder="Carlsen, Magnus" />
          </label>
          <button className="button" disabled={busy || !from.trim() || !to.trim() || from.trim() === to.trim()}>
            Change
          </button>
        </form>
      </section>
    </>
  );
}

const SHOWN = 200;
