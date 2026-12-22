// Opening report: for an ECO code (or the start of one) the results, the
// players who use it most and the latest games.

import { useState } from 'react';
import type { Shell } from '../App';
import { call } from '../api';
import { fetchHeaders, yearOf } from '../shell/headers';
import { lineOfGame } from '../shell/storedGame';
import type { GameHeader, GameJson } from '../types';

const GROUPS: [string, string][] = [
  ['A', 'Flank openings'],
  ['B', 'Semi-open games'],
  ['C', 'Open games and the French'],
  ['D', 'Closed and semi-closed'],
  ['E', 'Indian defences'],
];

interface Report {
  code: string;
  total: number;
  sample: GameHeader[];
  w: number;
  d: number;
  b: number;
  avgElo: number | null;
  players: [string, number][];
}

export function Openings({ shell }: { shell: Shell }) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [r, setR] = useState<Report | null>(null);

  async function run(c: string) {
    const eco = c.trim().toUpperCase();
    if (!eco) return;
    setCode(eco);
    setBusy(true);
    try {
      const { games, total } = await fetchHeaders({ eco }, 2000);
      const tally = { w: 0, d: 0, b: 0 };
      const players = new Map<string, number>();
      let elos = 0;
      let n = 0;
      for (const g of games) {
        if (g.result === '1-0') tally.w++;
        else if (g.result === '0-1') tally.b++;
        else if (g.result === '1/2-1/2') tally.d++;
        for (const [name, elo] of [[g.white, g.white_elo], [g.black, g.black_elo]] as const) {
          players.set(name, (players.get(name) ?? 0) + 1);
          if (elo) {
            elos += elo;
            n++;
          }
        }
      }
      setR({
        code: eco,
        total,
        sample: games,
        ...tally,
        avgElo: n ? Math.round(elos / n) : null,
        players: [...players.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8),
      });
    } catch (e) {
      shell.notify((e as Error).message, 'error');
    } finally {
      setBusy(false);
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

  const decided = r ? r.w + r.d + r.b || 1 : 1;
  return (
    <div className="page narrow">
      <h1>Opening report</h1>
      {!shell.db ? (
        <p className="lead">
          Open a database first.{' '}
          <button className="button" onClick={shell.openDatabase}>
            Open a database
          </button>
        </p>
      ) : (
        <>
          <form
            className="player-search"
            onSubmit={(e) => {
              e.preventDefault();
              void run(code);
            }}
          >
            <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="An ECO code or its start: B90, C4, E" aria-label="ECO code" maxLength={3} />
            <button className="button primary" disabled={busy}>
              {busy ? 'Reading…' : 'Report'}
            </button>
          </form>
          <div className="chips">
            {GROUPS.map(([g, label]) => (
              <button key={g} className="chip" onClick={() => void run(g)} title={label}>
                {g} · {label}
              </button>
            ))}
          </div>
        </>
      )}

      {r && (
        <>
          <h2>{r.code}</h2>
          <p className="muted">
            {r.total.toLocaleString()} games{r.total > r.sample.length ? `; the first ${r.sample.length.toLocaleString()} are summarised` : ''}
            {r.avgElo ? ` · average rating ${r.avgElo}` : ''}
          </p>
          <div className="result-bar" role="img" aria-label="Results">
            <span style={{ flex: r.w }} className="rb-w">{((r.w / decided) * 100).toFixed(0)}%</span>
            <span style={{ flex: r.d }} className="rb-d">{((r.d / decided) * 100).toFixed(0)}%</span>
            <span style={{ flex: r.b }} className="rb-b">{((r.b / decided) * 100).toFixed(0)}%</span>
          </div>
          <h2>Who plays it</h2>
          <p>{r.players.map(([n, c]) => `${n} (${c})`).join(' · ')}</p>
          <h2>Latest games</h2>
          <ul className="game-list">
            {[...r.sample]
              .sort((a, b) => (yearOf(b.date) ?? 0) - (yearOf(a.date) ?? 0) || b.date.localeCompare(a.date))
              .slice(0, 10)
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
