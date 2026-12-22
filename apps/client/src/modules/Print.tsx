// Print and PDF: the game as a page, with notation and diagrams. The print
// dialog of the system also saves a PDF.

import { useState } from 'react';
import type { Shell } from '../App';
import { Diagram } from '../components/Diagram';
import { placeText } from '../shell/place';
import { START_FEN, turnOf } from '../chess';

export function Print({ shell }: { shell: Shell }) {
  const line = shell.boardLine;
  const h = line.header;
  const [every, setEvery] = useState(10);
  const first = turnOf(line.startFen);
  const startNumber = Number(line.startFen.split(' ')[5]) || 1;

  if (line.moves.length === 0) {
    return (
      <div className="page narrow">
        <h1>Print and PDF</h1>
        <p className="lead">Open a game on the analysis board first.</p>
        <button className="button primary" onClick={() => shell.go('analysis', 'analyse')}>
          Go to the analysis board
        </button>
      </div>
    );
  }

  const rows: { n: number; w?: string; b?: string }[] = [];
  line.moves.forEach((m, i) => {
    const white = (i % 2 === 0) === (first === 'w');
    const n = startNumber + Math.floor((i + (first === 'b' ? 1 : 0)) / 2);
    if (white) rows.push({ n, w: m.san });
    else if (rows.length && rows[rows.length - 1].n === n && !rows[rows.length - 1].b) rows[rows.length - 1].b = m.san;
    else rows.push({ n, b: m.san });
  });
  const diagrams: { fen: string; caption: string }[] = [{ fen: line.startFen, caption: line.startFen === START_FEN ? 'Start' : 'Start position' }];
  if (every > 0)
    line.moves.forEach((m, i) => {
      if ((i + 1) % (every * 2) === 0 && i + 1 < line.moves.length) diagrams.push({ fen: m.fen, caption: `After move ${Math.ceil((i + 1) / 2)}` });
    });
  diagrams.push({ fen: line.moves[line.moves.length - 1].fen, caption: 'Final position' });

  return (
    <div className="page print-page">
      <div className="no-print print-bar">
        <h1>Print and PDF</h1>
        <label className="field-row">
          <span>Diagram every</span>
          <select value={every} onChange={(e) => setEvery(Number(e.target.value))}>
            <option value={0}>none (start and end only)</option>
            <option value={5}>5 moves</option>
            <option value={10}>10 moves</option>
            <option value={20}>20 moves</option>
          </select>
        </label>
        <button className="button primary" onClick={() => window.print()}>
          Print or save as PDF
        </button>
        <p className="muted small">Choose “Save as PDF” in the print dialog to make a file.</p>
      </div>

      <article className="sheet-paper">
        <h2 className="paper-title">
          {h?.white || 'White'} – {h?.black || 'Black'} {h?.result ? ` ${h.result}` : ''}
        </h2>
        <p className="paper-sub">{[h?.event, placeText(h?.site), h?.date].filter((v) => v && v !== '?').join(' · ')}</p>
        <div className="paper-diagrams">
          {diagrams.map((d, i) => (
            <Diagram key={i} fen={d.fen} size={170} caption={d.caption} />
          ))}
        </div>
        <ol className="paper-moves">
          {rows.map((r) => (
            <li key={r.n + (r.w ? 'w' : 'b')}>
              <span className="num">{r.n}.</span> {r.w ?? '…'} {r.b ?? ''}
            </li>
          ))}
        </ol>
      </article>
    </div>
  );
}
