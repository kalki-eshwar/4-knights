// Statistics: results by period and by rating band for the open database,
// counted with searches, so they stay right for a database of any size.

import { useEffect, useState } from 'react';
import type { Shell } from '../App';
import { countGames } from '../shell/headers';

interface Bucket {
  label: string;
  total: number;
  w: number;
  d: number;
  b: number;
}

async function bucket(label: string, args: object): Promise<Bucket> {
  const [total, w, d, b] = await Promise.all([
    countGames(args),
    countGames({ ...args, result: '1-0' }),
    countGames({ ...args, result: '1/2-1/2' }),
    countGames({ ...args, result: '0-1' }),
  ]);
  return { label, total, w, d, b };
}

export function Stats({ shell, active }: { shell: Shell; active: boolean }) {
  const db = shell.db;
  const [periods, setPeriods] = useState<Bucket[] | null>(null);
  const [bands, setBands] = useState<Bucket[] | null>(null);

  useEffect(() => {
    if (!db || !active) return;
    let cancelled = false;
    setPeriods(null);
    setBands(null);
    (async () => {
      try {
        const from = db.first_year;
        const to = db.last_year;
        if (from !== null && to !== null) {
          const step = Math.max(1, Math.ceil((to - from + 1) / 12));
          const out: Bucket[] = [];
          for (let y = from; y <= to; y += step) {
            const end = Math.min(to, y + step - 1);
            out.push(await bucket(step === 1 ? `${y}` : `${y}–${end}`, { year_from: y, year_to: end }));
            if (cancelled) return;
          }
          setPeriods(out);
        } else setPeriods([]);
        const out: Bucket[] = [];
        for (const elo of [2000, 2200, 2400, 2600, 2700]) {
          out.push(await bucket(`Both over ${elo}`, { min_elo: elo }));
          if (cancelled) return;
        }
        setBands(out);
      } catch (e) {
        if (!cancelled) shell.notify((e as Error).message, 'error');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [db?.path, active]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!db) {
    return (
      <div className="page narrow">
        <h1>Statistics</h1>
        <p className="lead">Open a database to see its statistics.</p>
        <button className="button primary" onClick={shell.openDatabase}>
          Open a database
        </button>
      </div>
    );
  }
  const decided = db.white_wins + db.draws + db.black_wins || 1;
  return (
    <div className="page narrow">
      <h1>Statistics</h1>
      <p className="lead">
        {db.name}: {db.games.toLocaleString()} games, {db.players.toLocaleString()} players, {db.events.toLocaleString()} {db.events === 1 ? 'event' : 'events'}
        {db.first_year ? `, ${db.first_year}–${db.last_year}` : ''}.
      </p>
      <h2>Overall</h2>
      <ResultBar w={db.white_wins} d={db.draws} b={db.black_wins} total={decided} />
      <h2>By period</h2>
      {periods === null ? <p className="muted">Counting…</p> : <Table rows={periods} />}
      <h2>By rating</h2>
      {bands === null ? <p className="muted">Counting…</p> : <Table rows={bands} />}
    </div>
  );
}

function ResultBar({ w, d, b, total }: { w: number; d: number; b: number; total: number }) {
  const p = (n: number) => `${((n / total) * 100).toFixed(0)}%`;
  return (
    <div className="result-bar" role="img" aria-label={`White ${p(w)}, draws ${p(d)}, Black ${p(b)}`}>
      <span style={{ flex: w }} className="rb-w">{p(w)}</span>
      <span style={{ flex: d }} className="rb-d">{p(d)}</span>
      <span style={{ flex: b }} className="rb-b">{p(b)}</span>
    </div>
  );
}

function Table({ rows }: { rows: Bucket[] }) {
  if (rows.length === 0) return <p className="muted">No dated games.</p>;
  return (
    <table className="report tally">
      <tbody>
        {rows.map((r) => (
          <tr key={r.label}>
            <td>{r.label}</td>
            <td>{r.total.toLocaleString()}</td>
            <td className="bar-cell">{r.total ? <ResultBar w={r.w} d={r.d} b={r.b} total={r.w + r.d + r.b || 1} /> : null}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
