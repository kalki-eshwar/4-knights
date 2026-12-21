// Repertoire: the lines you play. Add well-known openings in one click, or
// build a line on a board with an opening book beside it; then drill them in
// the opening trainer.

import { useState } from 'react';
import type { Shell } from '../App';
import { LineBuilder } from '../components/LineBuilder';
import { START_FEN } from '../chess';
import { lineTokens, OPENING_LINES, type OpeningLine } from '../openingLines';
import { writeMoves, useRepertoire, type RepLine } from '../repertoire';
import { setPref } from '../shell/prefs';
import { movesFromSan } from '../shell/sanLine';

type Way = 'popular' | 'build';

const rowKey = (name: string, side: string) => `${side}:${name}`;

export function Repertoire({ shell }: { shell: Shell }) {
  const rep = useRepertoire();
  const [way, setWay] = useState<Way>('popular');
  const [adding, setAdding] = useState<string | null>(null);

  const has = (o: OpeningLine) => rep.lines.some((l) => l.name === o.name && l.color === o.side);

  async function addOpening(o: OpeningLine) {
    setAdding(rowKey(o.name, o.side));
    try {
      const moves = await movesFromSan(lineTokens(o.moves));
      rep.add(o.name, o.side, moves);
      shell.notify(`${o.name} added to your repertoire`, 'success');
    } catch (e) {
      shell.notify((e as Error).message, 'error');
    } finally {
      setAdding(null);
    }
  }

  function train(mode: 'lines' | 'book') {
    setPref('trainerMode', mode);
    shell.go('trainer', 'prepare');
  }

  return (
    <div className="page rep-page">
      <div className="page-head">
        <div>
          <h1>Repertoire</h1>
          <p className="muted">The openings you play, as White and as Black. Add them from an opening book, then drill them.</p>
        </div>
        <div className="head-actions">
          <button className="button primary" onClick={() => train('lines')} disabled={rep.lines.length === 0}>
            Train my lines
          </button>
          <button className="button" onClick={() => train('book')}>
            Train from a book
          </button>
        </div>
      </div>

      <section className="rep-add">
        <div className="segmented review-tabs" role="tablist" aria-label="How to add a line">
          {(
            [
              ['popular', 'Popular openings'],
              ['build', 'Build from an opening book'],
            ] as const
          ).map(([id, label]) => (
            <button key={id} role="tab" aria-selected={way === id} className={way === id ? 'active' : ''} onClick={() => setWay(id)}>
              {label}
            </button>
          ))}
        </div>

        {way === 'popular' ? (
          <div className="opening-grid">
            {OPENING_LINES.map((o) => {
              const k = rowKey(o.name, o.side);
              const got = has(o);
              return (
                <div key={k} className="opening-card">
                  <div className="opening-card-head">
                    <strong>{o.name}</strong>
                    <span className={`tag side-${o.side}`}>{o.side === 'w' ? 'White' : 'Black'}</span>
                  </div>
                  <p className="muted small">{o.about}</p>
                  <p className="notation small opening-moves">{o.moves}</p>
                  <button className="button" onClick={() => addOpening(o)} disabled={got || adding === k}>
                    {got ? 'In your repertoire' : adding === k ? 'Adding…' : 'Add to repertoire'}
                  </button>
                </div>
              );
            })}
          </div>
        ) : (
          <LineBuilder shell={shell} />
        )}
      </section>

      {(['w', 'b'] as const).map((c) => {
        const mine = rep.lines.filter((l) => l.color === c);
        return (
          <section className="rep-side" key={c}>
            <h2>
              As {c === 'w' ? 'White' : 'Black'} <span className="muted">({mine.length})</span>
            </h2>
            {mine.length === 0 ? (
              <p className="muted small">
                No lines yet. Add one above.
              </p>
            ) : (
              <div className="rep-cards">
                {mine.map((l) => (
                  <RepCard key={l.id} line={l} shell={shell} onRemove={() => rep.remove(l.id)} />
                ))}
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}

function RepCard({ line, shell, onRemove }: { line: RepLine; shell: Shell; onRemove: () => void }) {
  const clean = line.tries ? Math.round((line.correct / line.tries) * 100) : null;
  return (
    <div className="rep-card">
      <div className="rep-card-head">
        <strong>{line.name}</strong>
        <span className="tag">{clean === null ? 'new' : `${clean}% clean · ${line.tries} ${line.tries === 1 ? 'try' : 'tries'}`}</span>
      </div>
      <p className="notation small muted rep-moves">{writeMoves(line.moves)}</p>
      <div className="rep-meter" aria-hidden="true">
        <i style={{ width: `${clean ?? 0}%` }} />
      </div>
      <div className="rep-card-actions">
        <button className="button" onClick={() => shell.openInAnalysis({ startFen: START_FEN, moves: line.moves, title: line.name, orientation: line.color })}>
          Open
        </button>
        <button className="button ghost" onClick={onRemove}>
          Delete
        </button>
      </div>
    </div>
  );
}
