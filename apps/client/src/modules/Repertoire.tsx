// Repertoire: the lines you play, kept from the analysis board.

import { useState } from 'react';
import type { Shell } from '../App';
import { START_FEN } from '../chess';
import { writeMoves, useRepertoire } from '../repertoire';
import type { Color } from '../types';

export function Repertoire({ shell }: { shell: Shell }) {
  const rep = useRepertoire();
  const line = shell.boardLine;
  const [name, setName] = useState('');
  const [color, setColor] = useState<Color>('w');
  const canAdd = line.startFen === START_FEN && line.moves.length > 0;

  return (
    <div className="page narrow">
      <h1>Repertoire</h1>
      <p className="lead">The lines you play. Add the moves on the analysis board, then drill them in the opening trainer.</p>

      <section className="setting-block">
        <h2>Add the line on the analysis board</h2>
        {canAdd ? (
          <>
            <p className="notation">{writeMoves(line.moves)}</p>
            <div className="form-grid">
              <label>
                Name
                <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Najdorf, 6.Be3" />
              </label>
              <label>
                You play
                <select value={color} onChange={(e) => setColor(e.target.value as Color)}>
                  <option value="w">White</option>
                  <option value="b">Black</option>
                </select>
              </label>
            </div>
            <p>
              <button
                className="button primary"
                onClick={() => {
                  rep.add(name.trim() || writeMoves(line.moves.slice(0, 4)), color, line.moves);
                  setName('');
                  shell.notify('Added to your repertoire', 'success');
                }}
              >
                Add to repertoire
              </button>
            </p>
          </>
        ) : (
          <p className="muted">
            Play the line from the starting position on the analysis board (or open a game), and it appears here.{' '}
            <button className="link" onClick={() => shell.go('analysis', 'prepare')}>
              Go to the analysis board
            </button>
          </p>
        )}
      </section>

      {(['w', 'b'] as const).map((c) => {
        const mine = rep.lines.filter((l) => l.color === c);
        return (
          <section className="setting-block" key={c}>
            <h2>
              As {c === 'w' ? 'White' : 'Black'} <span className="muted">({mine.length})</span>
            </h2>
            {mine.length === 0 ? (
              <p className="muted small">No lines yet.</p>
            ) : (
              <ul className="rep-list">
                {mine.map((l) => (
                  <li key={l.id}>
                    <div>
                      <strong>{l.name}</strong>
                      <span className="notation small muted">{writeMoves(l.moves)}</span>
                    </div>
                    <span className="tag">{l.tries ? `${l.correct}/${l.tries} clean` : 'new'}</span>
                    <button
                      className="button ghost"
                      onClick={() => shell.openInAnalysis({ startFen: START_FEN, moves: l.moves, title: l.name, orientation: l.color })}
                    >
                      Open
                    </button>
                    <button className="button ghost" onClick={() => rep.remove(l.id)}>
                      Delete
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        );
      })}
      {rep.lines.length > 0 && (
        <button className="button primary" onClick={() => shell.go('trainer', 'prepare')}>
          Train these lines
        </button>
      )}
    </div>
  );
}
