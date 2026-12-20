// Motif search: finds games by theme. The themes here are material
// patterns, which the database index can search quickly; each runs the
// ordinary game search with its pattern.

import { useState } from 'react';
import type { Shell } from '../App';
import { call } from '../api';
import type { GameJson, SearchReport } from '../types';

const THEMES: { id: string; name: string; material: string; note: string }[] = [
  { id: 'rooks', name: 'Rook endings', material: 'RPPvRP', note: 'A rook and pawns each, one pawn up.' },
  { id: 'qvr', name: 'Queen against two rooks', material: 'QvRR', note: 'Q against R+R, the old imbalance.' },
  { id: 'exchange', name: 'The exchange', material: 'RPPPvBPPP', note: 'Rook against a minor piece and a pawn.' },
  { id: 'bishops', name: 'Bishop against knight', material: 'BPPPvNPPP', note: 'The classic minor-piece ending.' },
  { id: 'pair', name: 'The bishop pair', material: 'BBPPPvBNPPP', note: 'Two bishops against bishop and knight.' },
  { id: 'queenless', name: 'Queens off, pieces on', material: 'RRBNPPPvRRBNPPP', note: 'Heavy and minor pieces, no queens.' },
  { id: 'pawns', name: 'Pure pawn ending', material: 'PPPvPP', note: 'Only kings and pawns.' },
  { id: 'qp', name: 'Queen endings', material: 'QPPvQP', note: 'A queen each and some pawns.' },
];

export function Motifs({ shell }: { shell: Shell }) {
  const [theme, setTheme] = useState(THEMES[0]);
  const [report, setReport] = useState<SearchReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [custom, setCustom] = useState('');

  async function find(material: string) {
    setBusy(true);
    try {
      setReport(await call<SearchReport>('search_games', { material, limit: 50, offset: 0 }));
    } catch (e) {
      shell.notify((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }

  async function open(id: number) {
    try {
      const g = await call<GameJson>('load_game', { id });
      shell.openInAnalysis({ startFen: g.start_fen, moves: g.moves, header: g.header });
    } catch (e) {
      shell.notify((e as Error).message, 'error');
    }
  }

  if (!shell.db) {
    return (
      <div className="page narrow">
        <h1>Motif search</h1>
        <p className="lead">Open a database to search it by theme.</p>
        <button className="button primary" onClick={shell.openDatabase}>Open a database</button>
      </div>
    );
  }
  return (
    <div className="page narrow">
      <h1>Motif search</h1>
      <p className="lead">Find games by the kind of position they reach. The search looks for games in which the material is exactly that at some point.</p>
      <div className="chips">
        {THEMES.map((t) => (
          <button key={t.id} className={`chip ${theme.id === t.id ? 'active' : ''}`} onClick={() => (setTheme(t), void find(t.material))}>{t.name}</button>
        ))}
      </div>
      <p className="muted">{theme.note} <span className="small">({theme.material})</span></p>
      <div className="form-grid">
        <label>
          Your own pattern
          <input value={custom} onChange={(e) => setCustom(e.target.value)} placeholder="RPPvBNP" />
        </label>
        <button className="button" onClick={() => void find(custom)} disabled={!custom.trim() || busy}>Search</button>
      </div>
      {busy && <p className="muted">Searching…</p>}
      {report && (
        <>
          <h2>{report.total.toLocaleString()} games</h2>
          <ul className="game-list">
            {report.games.map((g) => (
              <li key={g.id}>
                <button className="link" onClick={() => void open(g.id)}>
                  {g.white} – {g.black}
                </button>
                <span className="muted small"> {g.result} · {g.event} {g.date}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
