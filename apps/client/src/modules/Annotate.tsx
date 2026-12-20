// Annotation: comments and evaluation symbols for the moves of the game on
// the analysis board. They are kept with the game and written into PGN.

import type { Shell } from '../App';
import { gameKey, SYMBOLS, useAnnotations } from '../annotations';
import { turnOf } from '../chess';

export function Annotate({ shell }: { shell: Shell }) {
  const line = shell.boardLine;
  const key = gameKey(line.startFen, line.moves.map((m) => m.uci));
  const ann = useAnnotations(key);
  const first = turnOf(line.startFen);
  const startNumber = Number(line.startFen.split(' ')[5]) || 1;

  if (line.moves.length === 0) {
    return (
      <div className="page narrow">
        <h1>Annotation</h1>
        <p className="lead">Open or play a game on the analysis board first.</p>
        <button className="button primary" onClick={() => shell.go('analysis', 'analyse')}>Go to the analysis board</button>
      </div>
    );
  }
  return (
    <div className="page narrow">
      <h1>Annotation</h1>
      <p className="lead">Add a symbol and a comment to any move. They are saved with the game and included when you export or print it.</p>
      <ol className="annotate">
        {line.moves.map((m, i) => {
          const white = (i % 2 === 0) === (first === 'w');
          const n = startNumber + Math.floor((i + (first === 'b' ? 1 : 0)) / 2);
          const note = ann.notes[i] ?? { symbol: '', comment: '' };
          return (
            <li key={i}>
              <span className="num">{n}{white ? '.' : '...'}</span>
              <strong>{m.san}</strong>
              <select value={note.symbol} onChange={(e) => ann.set(i, { ...note, symbol: e.target.value })} aria-label={`Symbol for ${m.san}`}>
                <option value="">–</option>
                {SYMBOLS.map((s) => (
                  <option key={s.id} value={s.id}>{s.text} {s.label}</option>
                ))}
              </select>
              <input value={note.comment} onChange={(e) => ann.set(i, { ...note, comment: e.target.value })} placeholder="Comment" aria-label={`Comment on ${m.san}`} />
            </li>
          );
        })}
      </ol>
    </div>
  );
}
