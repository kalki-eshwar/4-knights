// Repertoire: the lines you play, as White and as Black, with when each is
// to be practised next. Below them, well-known openings to add in one click
// and a board to build a line on.

import { useMemo, useRef, useState } from 'react';
import type { Shell } from '../App';
import { GamePicker } from '../components/GamePicker';
import { LineBuilder } from '../components/LineBuilder';
import { RepTree } from '../components/RepTree';
import { START_FEN } from '../chess';
import { lineTokens, OPENING_LINES, type OpeningLine } from '../openingLines';
import { writeMoves, useRepertoire, type RepLine } from '../repertoire';
import { setPref } from '../shell/prefs';
import { treeOf } from '../shell/repTree';
import { movesFromSan } from '../shell/sanLine';
import type { Color } from '../types';
import { dueLines, isDue, isNew, strength, whenText } from '../shell/schedule';

type Way = 'games' | 'popular' | 'build';

const rowKey = (name: string, side: string) => `${side}:${name}`;

export function Repertoire({ shell }: { shell: Shell }) {
  const rep = useRepertoire();
  const [way, setWay] = useState<Way>('popular');
  const [view, setView] = useState<'lines' | 'tree'>('lines');
  const [treeSide, setTreeSide] = useState<Color | null>(null);
  const [adding, setAdding] = useState<string | null>(null);
  const [side, setSide] = useState<'all' | 'w' | 'b'>('all');
  const add = useRef<HTMLElement>(null);
  const due = dueLines(rep.lines).length;
  // The side with lines, unless the user looks at the other one.
  const shownSide: Color = treeSide ?? (rep.lines.some((l) => l.color === 'w') ? 'w' : 'b');
  const tree = useMemo(() => treeOf(rep.lines.filter((l) => l.color === shownSide)), [rep.lines, shownSide]);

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

  function remove(l: RepLine) {
    const undo = rep.remove(l.id);
    shell.notify(`${l.name} removed`, 'info', { label: 'Undo', run: undo });
  }

  const offered = OPENING_LINES.filter((o) => side === 'all' || o.side === side);

  return (
    <div className="page rep-page">
      <div className="page-head">
        <div>
          <h1>Repertoire</h1>
          <p className="muted">
            {rep.lines.length === 0
              ? 'The openings you play. Add a few, then practise them until they stick.'
              : due > 0
                ? `${due} ${due === 1 ? 'line is' : 'lines are'} due today.`
                : 'Nothing is due today.'}
          </p>
        </div>
        {rep.lines.length > 0 && (
          <div className="head-actions">
            <button className="button primary" onClick={() => train('lines')}>
              {due > 0 ? 'Practise now' : 'Practise anyway'}
            </button>
            <button className="button" onClick={() => add.current?.scrollIntoView({ behavior: 'smooth' })}>
              Add lines
            </button>
          </div>
        )}
      </div>

      {rep.lines.length > 0 && (
        <div className="rep-add-bar rep-view">
          <div className="segmented" role="tablist" aria-label="Show the repertoire as">
            {(['lines', 'tree'] as const).map((v) => (
              <button key={v} role="tab" aria-selected={view === v} className={view === v ? 'active' : ''} onClick={() => setView(v)}>
                {v === 'lines' ? 'Lines' : 'Opening tree'}
              </button>
            ))}
          </div>
          {view === 'tree' && (
            <div className="segmented" role="radiogroup" aria-label="Side">
              {(['w', 'b'] as const).map((c) => (
                <button key={c} role="radio" aria-checked={shownSide === c} className={shownSide === c ? 'active' : ''} onClick={() => setTreeSide(c)}>
                  As {c === 'w' ? 'White' : 'Black'}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {rep.lines.length > 0 && view === 'tree' && (tree.next.length ? <RepTree key={shownSide} root={tree} color={shownSide} unit="line" /> : <p className="muted">No lines as {shownSide === 'w' ? 'White' : 'Black'} yet.</p>)}

      {rep.lines.length > 0 &&
        view === 'lines' &&
        (['w', 'b'] as const).map((c) => {
          const mine = rep.lines.filter((l) => l.color === c);
          return (
            <section className="rep-side" key={c}>
              <h2>
                As {c === 'w' ? 'White' : 'Black'} <span className="muted">({mine.length})</span>
              </h2>
              {mine.length === 0 ? (
                <p className="muted small">
                  No lines yet.{' '}
                  <button
                    className="link"
                    onClick={() => {
                      setSide(c);
                      setWay('popular');
                      add.current?.scrollIntoView({ behavior: 'smooth' });
                    }}
                  >
                    Add one for {c === 'w' ? 'White' : 'Black'}
                  </button>
                </p>
              ) : (
                <div className="rep-cards">
                  {mine.map((l) => (
                    <RepCard key={l.id} line={l} shell={shell} onRemove={() => remove(l)} />
                  ))}
                </div>
              )}
            </section>
          );
        })}

      <section className="rep-add" ref={add}>
        <h2>Add openings</h2>
        <div className="rep-add-bar">
          <div className="segmented" role="tablist" aria-label="How to add a line">
            {(
              [
                ['popular', 'Popular openings'],
                ['games', 'From games'],
                ['build', 'Build a line'],
              ] as const
            ).map(([id, label]) => (
              <button key={id} role="tab" aria-selected={way === id} className={way === id ? 'active' : ''} onClick={() => setWay(id)}>
                {label}
              </button>
            ))}
          </div>
          {way === 'popular' && (
            <div className="segmented" role="radiogroup" aria-label="Side">
              {(['all', 'w', 'b'] as const).map((f) => (
                <button key={f} role="radio" aria-checked={side === f} className={side === f ? 'active' : ''} onClick={() => setSide(f)}>
                  {f === 'all' ? 'Both' : f === 'w' ? 'White' : 'Black'}
                </button>
              ))}
            </div>
          )}
        </div>

        {way === 'games' ? (
          <GamePicker shell={shell} />
        ) : way === 'popular' ? (
          <div className="opening-grid">
            {offered.map((o) => {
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
                    {got ? 'In your repertoire' : adding === k ? 'Adding…' : 'Add'}
                  </button>
                </div>
              );
            })}
          </div>
        ) : (
          <LineBuilder shell={shell} />
        )}
      </section>
    </div>
  );
}

function RepCard({ line, shell, onRemove }: { line: RepLine; shell: Shell; onRemove: () => void }) {
  const due = isDue(line);
  return (
    <div className="rep-card">
      <div className="rep-card-head">
        <strong>{line.name}</strong>
        <span className={`tag ${due ? 'due' : ''}`}>{isNew(line) ? 'New' : due ? 'Due today' : `Back ${whenText(line.due!)}`}</span>
      </div>
      <p className="notation small muted rep-moves">{writeMoves(line.moves)}</p>
      <div className="rep-meter" role="img" aria-label={`${Math.round(strength(line) * 100)}% learned`} title={line.tries ? `Played clean ${line.correct} of ${line.tries} times` : 'Not practised yet'}>
        <i style={{ width: `${strength(line) * 100}%` }} />
      </div>
      <div className="rep-card-actions">
        <button className="button" onClick={() => shell.openInAnalysis({ startFen: START_FEN, moves: line.moves, title: line.name, orientation: line.color })}>
          Open
        </button>
        <button className="button ghost" onClick={onRemove} aria-label={`Remove ${line.name}`}>
          Remove
        </button>
      </div>
    </div>
  );
}
