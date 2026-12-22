// Players: pick a player in the open database and see their record, the
// openings they play with each colour and their rating over the years.

import { useEffect, useState } from 'react';
import type { Shell } from '../App';
import { call } from '../api';
import { addResult, emptyScore, fetchHeaders, scorePct, yearOf, type Score } from '../shell/headers';
import { Starters } from '../components/Starters';
import { lineOfGame } from '../shell/storedGame';
import type { GameHeader, GameJson } from '../types';

interface Dossier {
  name: string;
  total: number;
  games: GameHeader[];
  overall: Score;
  white: Score;
  black: Score;
  openings: Record<'w' | 'b', { eco: string; score: Score }[]>;
  ratings: { year: number; elo: number }[];
  years: [number, number] | null;
}

function build(query: string, found: GameHeader[], total: number): Dossier | null {
  const q = query.trim().replace(/^"(.+)"$/, '$1').toLowerCase();
  // The most common name containing the query: "carlsen" should mean one person.
  const count = new Map<string, number>();
  for (const g of found)
    for (const n of [g.white, g.black]) if (n.toLowerCase().includes(q)) count.set(n, (count.get(n) ?? 0) + 1);
  const name = [...count.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  if (!name) return null;
  const mine = found.filter((g) => g.white === name || g.black === name);
  const overall = emptyScore();
  const white = emptyScore();
  const black = emptyScore();
  const byEco: Record<'w' | 'b', Map<string, Score>> = { w: new Map(), b: new Map() };
  const byYear = new Map<number, number[]>();
  let lo = 9999;
  let hi = 0;
  for (const g of mine) {
    const asWhite = g.white === name;
    addResult(overall, g.result, asWhite);
    addResult(asWhite ? white : black, g.result, asWhite);
    if (g.eco) {
      const m = byEco[asWhite ? 'w' : 'b'];
      const s = m.get(g.eco) ?? emptyScore();
      addResult(s, g.result, asWhite);
      m.set(g.eco, s);
    }
    const y = yearOf(g.date);
    const elo = asWhite ? g.white_elo : g.black_elo;
    if (y) {
      lo = Math.min(lo, y);
      hi = Math.max(hi, y);
      if (elo) byYear.set(y, [...(byYear.get(y) ?? []), elo]);
    }
  }
  const top = (m: Map<string, Score>) =>
    [...m.entries()]
      .map(([eco, score]) => ({ eco, score }))
      .sort((a, b) => b.score.games - a.score.games)
      .slice(0, 10);
  return {
    name,
    total,
    games: mine,
    overall,
    white,
    black,
    openings: { w: top(byEco.w), b: top(byEco.b) },
    ratings: [...byYear.entries()].sort((a, b) => a[0] - b[0]).map(([year, e]) => ({ year, elo: Math.round(e.reduce((s, v) => s + v, 0) / e.length) })),
    years: hi ? [lo, hi] : null,
  };
}

export function Players({ shell }: { shell: Shell }) {
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [d, setD] = useState<Dossier | null>(null);
  const [none, setNone] = useState(false);

  // A player chosen on the Browse screen.
  const asked = shell.nameRequest;
  useEffect(() => {
    if (asked?.kind !== 'player') return;
    setQuery(asked.name);
    void look(`"${asked.name}"`);
  }, [asked?.n]); // eslint-disable-line react-hooks/exhaustive-deps

  async function look(text = query) {
    if (!text.trim()) return;
    setBusy('Searching…');
    setNone(false);
    try {
      const { games, total } = await fetchHeaders({ player: text.trim() }, 3000, (h, t) => setBusy(`Reading games… ${h} of ${t}`));
      const result = build(text, games, total);
      setD(result);
      setNone(!result);
    } catch (e) {
      shell.notify((e as Error).message, 'error');
    } finally {
      setBusy(null);
    }
  }

  async function open(id: number) {
    try {
      const g = await call<GameJson>('load_game', { id });
      shell.openInAnalysis(lineOfGame(g));
    } catch (e) {
      shell.notify((e as Error).message, 'error');
    }
  }

  return (
    <div className="page">
      <h1>Players</h1>
      {!shell.db ? (
        <p className="lead">
          Open a database to look players up.{' '}
          <button className="button" onClick={shell.openDatabase}>
            Open a database
          </button>
        </p>
      ) : (
        <form
          className="player-search"
          onSubmit={(e) => {
            e.preventDefault();
            void look();
          }}
        >
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Part of a name, for example Carlsen" aria-label="Player" />
          <button className="button primary" disabled={busy !== null}>
            {busy ?? 'Look up'}
          </button>
          <button type="button" className="button" onClick={() => shell.go('browse', 'database')}>
            All players
          </button>
        </form>
      )}
      {none && <p className="muted">No player in this database matches “{query}”.</p>}

      {!d && !none && !busy && (
        <Starters
          shell={shell}
          kind="player"
          title="Most games in this database"
          onPick={(name) => {
            setQuery(name);
            void look(`"${name}"`);
          }}
        />
      )}
      {d && (
        <>
          <h2>{d.name}</h2>
          <p className="muted">
            {d.total.toLocaleString()} games{d.total > d.games.length ? ` (the first ${d.games.length.toLocaleString()} are counted)` : ''}
            {d.years ? ` · ${d.years[0]}–${d.years[1]}` : ''}
          </p>
          <table className="report">
            <thead>
              <tr>
                <th />
                <th>Games</th>
                <th>Won</th>
                <th>Drawn</th>
                <th>Lost</th>
                <th>Score</th>
              </tr>
            </thead>
            <tbody>
              {(
                [
                  ['All', d.overall],
                  ['As White', d.white],
                  ['As Black', d.black],
                ] as const
              ).map(([label, s]) => (
                <tr key={label}>
                  <td>{label}</td>
                  <td>{s.games}</td>
                  <td>{s.wins}</td>
                  <td>{s.draws}</td>
                  <td>{s.losses}</td>
                  <td>{scorePct(s).toFixed(0)}%</td>
                </tr>
              ))}
            </tbody>
          </table>

          <div className="two-col">
            {(['w', 'b'] as const).map((c) => (
              <div key={c}>
                <h2>Openings as {c === 'w' ? 'White' : 'Black'}</h2>
                {d.openings[c].length === 0 ? (
                  <p className="muted small">No ECO codes in these games.</p>
                ) : (
                  <table className="report">
                    <tbody>
                      {d.openings[c].map((o) => (
                        <tr key={o.eco}>
                          <td>{o.eco}</td>
                          <td>{o.score.games} games</td>
                          <td>{scorePct(o.score).toFixed(0)}%</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            ))}
          </div>

          <h2>Rating by year</h2>
          <RatingChart points={d.ratings} />

          <h2>Latest games</h2>
          <ul className="game-list">
            {[...d.games]
              .sort((a, b) => b.date.localeCompare(a.date))
              .slice(0, 12)
              .map((g) => (
                <li key={g.id}>
                  <button className="link" onClick={() => open(g.id)}>
                    {g.white} – {g.black}
                  </button>
                  <span className="muted small">
                    {g.result} · {g.event} · {g.date}
                  </span>
                </li>
              ))}
          </ul>
        </>
      )}
    </div>
  );
}

function RatingChart({ points }: { points: { year: number; elo: number }[] }) {
  if (points.length < 2) return <p className="muted small">Not enough rated games to draw a chart.</p>;
  const W = 640;
  const H = 180;
  const minY = points[0].year;
  const maxY = points[points.length - 1].year;
  const lo = Math.floor(Math.min(...points.map((p) => p.elo)) / 50) * 50 - 50;
  const hi = Math.ceil(Math.max(...points.map((p) => p.elo)) / 50) * 50 + 50;
  const x = (y: number) => 30 + ((y - minY) / Math.max(1, maxY - minY)) * (W - 40);
  const yy = (e: number) => 10 + (1 - (e - lo) / (hi - lo)) * (H - 30);
  return (
    <div className="graph">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Rating by year">
        <rect width={W} height={H} className="graph-bg" />
        <polyline points={points.map((p) => `${x(p.year)},${yy(p.elo)}`).join(' ')} className="graph-line" fill="none" />
        {points.map((p) => (
          <circle key={p.year} cx={x(p.year)} cy={yy(p.elo)} r={3} className="graph-dot">
            <title>{`${p.year}: ${p.elo}`}</title>
          </circle>
        ))}
        <text x={2} y={yy(hi - 50) + 4} className="graph-label">{hi - 50}</text>
        <text x={2} y={yy(lo + 50) + 4} className="graph-label">{lo + 50}</text>
        <text x={x(minY)} y={H - 4} className="graph-label">{minY}</text>
        <text x={x(maxY) - 24} y={H - 4} className="graph-label">{maxY}</text>
      </svg>
    </div>
  );
}
