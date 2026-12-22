// Tournaments: pick an event in the open database and see its standings and,
// for a small field, the crosstable.

import { useEffect, useMemo, useState } from 'react';
import type { Shell } from '../App';
import { Starters } from '../components/Starters';
import { fetchHeaders } from '../shell/headers';
import type { GameHeader } from '../types';

interface Row {
  name: string;
  points: number;
  games: number;
  vs: Map<string, string>;
}

function standings(games: GameHeader[]): Row[] {
  const rows = new Map<string, Row>();
  const row = (n: string) => {
    let r = rows.get(n);
    if (!r) rows.set(n, (r = { name: n, points: 0, games: 0, vs: new Map() }));
    return r;
  };
  for (const g of games) {
    const w = row(g.white);
    const b = row(g.black);
    const [pw, pb] = g.result === '1-0' ? [1, 0] : g.result === '0-1' ? [0, 1] : g.result === '1/2-1/2' ? [0.5, 0.5] : [null, null];
    if (pw === null || pb === null) continue;
    w.points += pw;
    b.points += pb;
    w.games++;
    b.games++;
    const sym = (p: number) => (p === 1 ? '1' : p === 0 ? '0' : '½');
    w.vs.set(g.black, `${w.vs.get(g.black) ?? ''}${sym(pw)}`);
    b.vs.set(g.white, `${b.vs.get(g.white) ?? ''}${sym(pb)}`);
  }
  return [...rows.values()].sort((a, b) => b.points - a.points || a.name.localeCompare(b.name));
}

export function Tournaments({ shell }: { shell: Shell }) {
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [games, setGames] = useState<GameHeader[] | null>(null);
  const [event, setEvent] = useState<string | null>(null);

  // The events among the games found, biggest first.
  const events = useMemo(() => {
    const m = new Map<string, number>();
    for (const g of games ?? []) m.set(g.event, (m.get(g.event) ?? 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 40);
  }, [games]);
  const table = useMemo(() => standings((games ?? []).filter((g) => g.event === event)), [games, event]);

  // A tournament chosen on the Browse screen.
  const asked = shell.nameRequest;
  useEffect(() => {
    if (asked?.kind !== 'event') return;
    setQuery(asked.name);
    void find(asked.name);
  }, [asked?.n]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Finds events by part of the name, or the one called `name`. */
  async function find(name?: string) {
    if (!name && !query.trim()) return;
    setBusy(true);
    try {
      const r = await fetchHeaders({ event: name ? `"${name}"` : query.trim() }, 3000);
      setGames(r.games);
      setEvent(name ?? null);
    } catch (e) {
      shell.notify((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="page">
      <h1>Tournaments</h1>
      {!shell.db ? (
        <p className="lead">
          Open a database to browse its events.{' '}
          <button className="button" onClick={shell.openDatabase}>
            Open a database
          </button>
        </p>
      ) : (
        <form
          className="player-search"
          onSubmit={(e) => {
            e.preventDefault();
            void find();
          }}
        >
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Part of a name" aria-label="Event" />
          <button className="button primary" disabled={busy}>
            {busy ? 'Searching…' : 'Find events'}
          </button>
          <button type="button" className="button" onClick={() => shell.go('browse', 'database')}>
            All tournaments
          </button>
        </form>
      )}

      {!games && !busy && (
        <Starters
          shell={shell}
          kind="event"
          title="Biggest in this database"
          onPick={(name) => {
            setQuery(name);
            void find(name);
          }}
        />
      )}
      {games && events.length === 0 && <p className="muted">No event matches.</p>}
      {events.length > 0 && (
        <ul className="event-list">
          {events.map(([name, n]) => (
            <li key={name}>
              <button className={`chip ${event === name ? 'active' : ''}`} onClick={() => setEvent(name)}>
                {name} <span className="muted">· {n}</span>
              </button>
            </li>
          ))}
        </ul>
      )}

      {event && (
        <>
          <h2>{event}</h2>
          <div className="table-scroll">
            <table className="report cross">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Player</th>
                  {table.length <= 12 && table.map((_, i) => <th key={i}>{i + 1}</th>)}
                  <th>Pts</th>
                </tr>
              </thead>
              <tbody>
                {table.map((r, i) => (
                  <tr key={r.name}>
                    <td>{i + 1}</td>
                    <td>{r.name}</td>
                    {table.length <= 12 && table.map((o, j) => <td key={j}>{i === j ? '·' : (r.vs.get(o.name) ?? '')}</td>)}
                    <td>
                      <strong>{r.points}</strong>
                      <span className="muted"> / {r.games}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
