// Opening trainer: you play your side of a repertoire line from memory and
// the other side's moves are played for you.

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Shell } from '../App';
import { call } from '../api';
import { Board } from '../components/Board';
import { START_FEN } from '../chess';
import { useRepertoire, writeMoves, type RepLine } from '../repertoire';
import { setPref, usePref } from '../shell/prefs';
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
  const [current, setCurrent] = useState<RepLine | null>(null);
  const [step, setStep] = useState(0);
  const [mistakes, setMistakes] = useState(0);
  const [done, setDone] = useState(false);
  const [position, setPosition] = useState<PositionJson | null>(null);
  const [flash, setFlash] = useState<{ square: string; kind: 'bad' } | null>(null);
  const timer = useRef<number | undefined>(undefined);

  const pool = useMemo(() => rep.lines.filter((l) => filter === 'all' || l.color === filter), [rep.lines, filter]);

  function next() {
    if (pool.length === 0) return setCurrent(null);
    // Lines you get wrong most often come up most.
    const weights = pool.map((l) => 1 + (l.tries - l.correct) * 2 + (l.tries === 0 ? 2 : 0));
    let r = Math.random() * weights.reduce((a, b) => a + b, 0);
    let pick = pool[0];
    for (let i = 0; i < pool.length; i++) {
      r -= weights[i];
      if (r <= 0) {
        pick = pool[i];
        break;
      }
    }
    setCurrent(pick);
    setStep(0);
    setMistakes(0);
    setDone(false);
    setFlash(null);
  }

  useEffect(() => {
    if (active && !current) next();
    return () => window.clearTimeout(timer.current);
  }, [active, pool.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const fen = current ? (step === 0 ? START_FEN : current.moves[step - 1].fen) : START_FEN;
  const userToMove = !!current && !done && (step % 2 === 0) === (current.color === 'w');

  // The other side moves by itself.
  useEffect(() => {
    if (!current || done) return;
    if (step >= current.moves.length) {
      setDone(true);
      rep.record(current.id, mistakes === 0);
      return;
    }
    if (!userToMove) {
      timer.current = window.setTimeout(() => setStep((s) => s + 1), 450);
      return () => window.clearTimeout(timer.current);
    }
  }, [current, step, done]); // eslint-disable-line react-hooks/exhaustive-deps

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
    const expected = current.moves[step];
    if (uci === expected.uci) {
      setFlash(null);
      setStep(step + 1);
    } else {
      setMistakes((m) => m + 1);
      setFlash({ square: uci.slice(2, 4), kind: 'bad' });
      window.setTimeout(() => setFlash(null), 700);
    }
  }

  if (rep.lines.length === 0) {
    return (
      <div className="page narrow">
        <h1>Opening trainer</h1>
        {modeSwitch}
        <p className="lead">Your repertoire has no lines yet. Add some from an opening book, or train straight from a book.</p>
        <p>
          <button className="button primary" onClick={() => shell.go('repertoire', 'prepare')}>
            Open the repertoire
          </button>{' '}
          <button className="button" onClick={() => setPref('trainerMode', 'book')}>
            Train from a book
          </button>
        </p>
      </div>
    );
  }

  const hint = mistakes >= 2 && userToMove && current ? current.moves[step].uci : null;
  const last = step > 0 && current ? current.moves[step - 1].uci : null;

  return (
    <div className="page trainer">
      <div className="trainer-board">
        <Board
          fen={fen}
          orientation={current?.color ?? 'w'}
          legal={userToMove && position?.fen === fen ? position.legal : []}
          onMove={move}
          lastMove={last ? { from: last.slice(0, 2), to: last.slice(2, 4) } : null}
          checkSquare={position?.fen === fen ? position.check_square : null}
          arrows={hint ? [{ from: hint.slice(0, 2), to: hint.slice(2, 4), kind: 'hint' }] : []}
          flash={flash}
        />
      </div>
      <div className="trainer-side">
        <h1>Opening trainer</h1>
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
                You play {current.color === 'w' ? 'White' : 'Black'} · move {Math.floor(step / 2) + 1} of {Math.ceil(current.moves.length / 2)}
              </span>
            </p>
            {done ? (
              <div className="trainer-result">
                <p>
                  <strong>{mistakes === 0 ? 'Clean.' : `Finished with ${mistakes} wrong ${mistakes === 1 ? 'move' : 'moves'}.`}</strong>
                </p>
                <p className="notation small muted">{writeMoves(current.moves)}</p>
                <button className="button primary" onClick={next}>
                  Next line
                </button>
              </div>
            ) : (
              <p className="muted">{userToMove ? 'Your move.' : '…'} {mistakes >= 2 ? 'The arrow shows the move.' : ''}</p>
            )}
          </>
        ) : (
          <p className="muted">No lines for this side.</p>
        )}
      </div>
    </div>
  );
}
