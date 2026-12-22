// Opening trainer: you play your side of a repertoire line from memory and
// the other side's moves are played for you. The lines that are due come
// first; when none is left, that is it for the day.

import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Shell } from '../App';
import { call } from '../api';
import { Board } from '../components/Board';
import { START_FEN } from '../chess';
import { takeWanted, useRepertoire, writeMoves, type RepLine } from '../repertoire';
import { attempt, newDrill, prompt, reply, reveal } from '../shell/practise';
import { setPref, usePref } from '../shell/prefs';
import { dueLines, nextDue, nextTime, whenText } from '../shell/schedule';
import type { Color, PositionJson } from '../types';
import { BookTrainer } from './BookTrainer';

type Filter = 'all' | Color;

/** The opening trainer: drills the lines of the repertoire, or an opening book. */
export function Trainer({ shell, active }: { shell: Shell; active: boolean }) {
  const mode = usePref('trainerMode');
  const modeSwitch = (
    <div className="segmented" role="radiogroup" aria-label="What to train">
      {(
        [
          ['lines', 'My repertoire'],
          ['book', 'From a book'],
        ] as const
      ).map(([id, label]) => (
        <button key={id} role="radio" aria-checked={mode === id} className={mode === id ? 'active' : ''} onClick={() => setPref('trainerMode', id)}>
          {label}
        </button>
      ))}
    </div>
  );
  return mode === 'book' ? <BookTrainer shell={shell} active={active} modeSwitch={modeSwitch} /> : <LineTrainer shell={shell} active={active} modeSwitch={modeSwitch} />;
}

function LineTrainer({ shell, active, modeSwitch }: { shell: Shell; active: boolean; modeSwitch: ReactNode }) {
  const rep = useRepertoire();
  const [filter, setFilter] = useState<Filter>('all');
  const [currentId, setCurrentId] = useState<string | null>(null);
  // Bumped with every line, so the same one can come again.
  const [round, setRound] = useState(0);
  const [drill, setDrill] = useState(newDrill);
  const { step, mistakes, shown } = drill;
  const [done, setDone] = useState(false);
  /** Go on with lines that are not due yet. */
  const [ahead, setAhead] = useState(false);
  const [position, setPosition] = useState<PositionJson | null>(null);
  const [flash, setFlash] = useState<{ square: string; kind: 'bad' } | null>(null);
  const timer = useRef<number | undefined>(undefined);

  const current: RepLine | null = rep.lines.find((l) => l.id === currentId) ?? null;
  const pool = rep.lines.filter((l) => filter === 'all' || l.color === filter);
  const left = dueLines(pool).length;
  const later = nextTime(pool);

  function next(further = ahead, first: RepLine | null = null) {
    window.clearTimeout(timer.current);
    let pick: RepLine | null = first ?? nextDue(pool, currentId);
    if (!pick && further) {
      // Ahead of time: the lines known least come up most.
      const others = pool.length > 1 ? pool.filter((l) => l.id !== currentId) : pool;
      pick = [...others].sort((a, b) => (a.level ?? 0) - (b.level ?? 0) + (Math.random() - 0.5) * 2)[0] ?? null;
    }
    setCurrentId(pick?.id ?? null);
    setRound((r) => r + 1);
    setDrill(newDrill());
    setDone(false);
    setFlash(null);
  }

  // A line when the screen is shown, the side is changed or lines were added; a line half played stays.
  const asked = useRef(filter);
  useEffect(() => {
    const first = active ? takeWanted() : null;
    if (first) {
      // One that was asked for comes at once, whichever side is chosen here.
      const side = filter === 'all' || filter === first.color ? filter : 'all';
      setFilter(side);
      next(ahead, first);
      asked.current = side;
      return () => window.clearTimeout(timer.current);
    }
    if (active && (!current || done || asked.current !== filter)) next();
    asked.current = filter;
    return () => window.clearTimeout(timer.current);
  }, [active, filter, rep.lines.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const fen = current ? (step === 0 ? START_FEN : current.moves[step - 1].fen) : START_FEN;
  const userToMove = !!current && !done && (step % 2 === 0) === (current.color === 'w');

  // The other side moves by itself.
  useEffect(() => {
    if (!active || !current || done) return;
    if (step >= current.moves.length) {
      setDone(true);
      rep.record(current.id, mistakes === 0);
      return;
    }
    if (!userToMove) {
      timer.current = window.setTimeout(() => setDrill(reply), 450);
      return () => window.clearTimeout(timer.current);
    }
  }, [active, currentId, round, step, done]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    let cancelled = false;
    call<PositionJson>('position', { fen })
      .then((p) => !cancelled && setPosition(p))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [fen]);

  function move(uci: string) {
    if (!current || !userToMove) return;
    const { uci: expected } = current.moves[step];
    setDrill(attempt(drill, uci, expected));
    if (uci === expected) {
      setFlash(null);
    } else {
      setFlash({ square: uci.slice(2, 4), kind: 'bad' });
      window.setTimeout(() => setFlash(null), 700);
    }
  }

  if (rep.lines.length === 0) {
    return (
      <div className="page narrow">
        <h1>Practise</h1>
        {modeSwitch}
        <p className="lead">Your repertoire has no lines yet. Choose some openings, or train straight from a book.</p>
        <p>
          <button className="button primary" onClick={() => shell.go('repertoire', 'prepare')}>
            Choose openings
          </button>{' '}
          <button className="button" onClick={() => setPref('trainerMode', 'book')}>
            Train from a book
          </button>
        </p>
      </div>
    );
  }

  const hint = shown && userToMove && current ? current.moves[step].uci : null;
  const last = step > 0 && current ? current.moves[step - 1].uci : null;
  const more = left > 0 || ahead;

  return (
    <div className="page trainer">
      <div className="trainer-board">
        <Board
          fen={fen}
          orientation={current?.color ?? (filter === 'b' ? 'b' : 'w')}
          legal={userToMove && position?.fen === fen ? position.legal : []}
          onMove={move}
          lastMove={last ? { from: last.slice(0, 2), to: last.slice(2, 4) } : null}
          checkSquare={position?.fen === fen ? position.check_square : null}
          arrows={hint ? [{ from: hint.slice(0, 2), to: hint.slice(2, 4), kind: 'hint' }] : []}
          flash={flash}
        />
      </div>
      <div className="trainer-side">
        <h1>Practise</h1>
        {modeSwitch}
        <div className="segmented" role="radiogroup" aria-label="Side">
          {(['all', 'w', 'b'] as const).map((f) => (
            <button key={f} role="radio" aria-checked={filter === f} className={filter === f ? 'active' : ''} onClick={() => setFilter(f)}>
              {f === 'all' ? 'Both' : f === 'w' ? 'White' : 'Black'}
            </button>
          ))}
        </div>
        {current ? (
          <>
            <p>
              <strong>{current.name}</strong>
              <br />
              <span className="muted small">
                You play {current.color === 'w' ? 'White' : 'Black'}
                {!done && ` · move ${Math.floor(step / 2) + 1} of ${Math.ceil(current.moves.length / 2)}`}
              </span>
            </p>
            {done ? (
              <div className="trainer-result" role="status">
                <p>
                  <strong>{mistakes === 0 ? 'Clean.' : `${mistakes} wrong ${mistakes === 1 ? 'move' : 'moves'}.`}</strong>{' '}
                  <span className="muted">
                    {mistakes > 0 ? 'It comes back today, until you play it clean.' : current.due !== undefined ? `It comes back ${whenText(current.due)}.` : ''}
                  </span>
                </p>
                <p className="notation small muted">{writeMoves(current.moves)}</p>
                <button className="button primary" onClick={() => next()} autoFocus>
                  {more ? 'Next line' : 'Finish'}
                </button>
              </div>
            ) : (
              <>
                <p className="trainer-status" role="status">
                  <strong>{prompt(drill, userToMove)}</strong>
                </p>
                <div className="trainer-buttons">
                  <button
                    className="button"
                    disabled={!userToMove || shown}
                    onClick={() => setDrill(reveal)}
                  >
                    Show the move
                  </button>
                </div>
              </>
            )}
            <p className="muted small">{left > 0 ? `${left} ${left === 1 ? 'line' : 'lines'} left today` : 'Nothing more is due today.'}</p>
          </>
        ) : pool.length === 0 ? (
          <p className="muted">
            No lines for {filter === 'w' ? 'White' : 'Black'} yet.{' '}
            <button className="link" onClick={() => shell.go('repertoire', 'prepare')}>
              Add one
            </button>
          </p>
        ) : (
          <div className="trainer-result" role="status">
            <p className="trainer-status">
              <strong>All done for today.</strong>
            </p>
            <p className="muted">{later !== null ? `The next line comes back ${whenText(later)}.` : ''}</p>
            <div className="trainer-buttons">
              <button className="button primary" onClick={() => shell.go('prepare', 'prepare')}>
                Back to Prepare
              </button>
              <button
                className="button"
                onClick={() => {
                  setAhead(true);
                  next(true);
                }}
              >
                Practise anyway
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
