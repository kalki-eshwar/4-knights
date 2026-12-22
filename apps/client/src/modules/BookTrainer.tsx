// Train an opening from an opening book: you play your side from the start,
// the other side's replies are chosen from the book in proportion to how often
// they were played, and any move the book lists is right. The line ends where
// the book does.

import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Shell } from '../App';
import { call } from '../api';
import { bookMoves, pickBookMove, useBooks } from '../books';
import { Board } from '../components/Board';
import { START_FEN } from '../chess';
import { MASTERS_BOOK } from '../data/builtinBooks';
import { useRepertoire, writeMoves } from '../repertoire';
import type { Color, MoveJson, PlayResult, PositionJson } from '../types';

type Choice = Color | 'random';

const turnOf = (fen: string): Color => (fen.split(' ')[1] === 'b' ? 'b' : 'w');

export function BookTrainer({ shell, active, modeSwitch }: { shell: Shell; active: boolean; modeSwitch: ReactNode }) {
  const lib = useBooks();
  const rep = useRepertoire();
  const [bookName, setBookName] = useState(MASTERS_BOOK);
  const [choice, setChoice] = useState<Choice>('w');
  const [side, setSide] = useState<Color>('w');
  const [moves, setMoves] = useState<MoveJson[]>([]);
  const [position, setPosition] = useState<PositionJson | null>(null);
  const [over, setOver] = useState(false);
  const [mistakes, setMistakes] = useState(0);
  const [wrongHere, setWrongHere] = useState(0);
  const [flash, setFlash] = useState<{ square: string; kind: 'bad' } | null>(null);
  const [note, setNote] = useState('');
  const [saved, setSaved] = useState(false);
  const [rounds, setRounds] = useState({ done: 0, clean: 0 });
  const timer = useRef<number | undefined>(undefined);
  const busy = useRef(false);

  const book = lib.books.find((b) => b.name === bookName) ?? lib.books[0] ?? null;
  const fen = moves.length ? moves[moves.length - 1].fen : START_FEN;
  const options = bookMoves(book, fen);
  const userToMove = !over && !!book && turnOf(fen) === side;
  const last = moves[moves.length - 1];
  const hint = userToMove && wrongHere >= 2 && options[0] ? options[0].uci : null;

  function start(c: Choice = choice) {
    window.clearTimeout(timer.current);
    busy.current = false;
    setSide(c === 'random' ? (Math.random() < 0.5 ? 'w' : 'b') : c);
    setMoves([]);
    setOver(false);
    setMistakes(0);
    setWrongHere(0);
    setFlash(null);
    setNote('');
    setSaved(false);
  }

  // A new line when the book or the side is changed, and when the screen is first shown.
  useEffect(() => {
    if (active) start();
    return () => window.clearTimeout(timer.current);
  }, [bookName, choice, !!book]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    let cancelled = false;
    call<PositionJson>('position', { fen })
      .then((p) => !cancelled && setPosition(p))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [fen]);

  async function push(uci: string) {
    const r = await call<PlayResult>('play', { fen, uci });
    setMoves((m) => [...m, { uci: r.uci, san: r.san, fen: r.position.fen }]);
  }

  // The book moves for the other side; the line ends when it has none.
  useEffect(() => {
    if (!book || over) return;
    if (options.length === 0) {
      setOver(true);
      setRounds((r) => ({ done: r.done + 1, clean: r.clean + (mistakes === 0 ? 1 : 0) }));
      return;
    }
    if (turnOf(fen) !== side) {
      const pick = pickBookMove(options);
      if (!pick) return;
      timer.current = window.setTimeout(() => {
        push(pick.uci).catch((e) => shell.notify((e as Error).message, 'error'));
      }, 450);
      return () => window.clearTimeout(timer.current);
    }
  }, [fen, side, over, book]); // eslint-disable-line react-hooks/exhaustive-deps

  async function move(uci: string) {
    if (!userToMove || busy.current) return;
    const mine = options.find((m) => m.uci === uci);
    if (!mine) {
      setMistakes((n) => n + 1);
      setWrongHere((n) => n + 1);
      setFlash({ square: uci.slice(2, 4), kind: 'bad' });
      window.setTimeout(() => setFlash(null), 700);
      setNote('Not in the book. Try another move.');
      return;
    }
    busy.current = true;
    try {
      setWrongHere(0);
      setFlash(null);
      const others = options.filter((m) => m.uci !== uci).slice(0, 3);
      setNote(others.length ? `Instead of ${mine.san}, also played: ${others.map((m) => `${m.san} (${m.weight.toFixed(0)}%)`).join(', ')}.` : `${mine.san} is the only book move there.`);
      await push(uci);
    } catch (e) {
      shell.notify((e as Error).message, 'error');
    } finally {
      busy.current = false;
    }
  }

  const choices: [Choice, string][] = [
    ['w', 'White'],
    ['b', 'Black'],
    ['random', 'Either'],
  ];

  return (
    <div className="page trainer">
      <div className="trainer-board">
        <Board
          fen={fen}
          orientation={side}
          legal={userToMove && position?.fen === fen ? position.legal : []}
          onMove={move}
          lastMove={last ? { from: last.uci.slice(0, 2), to: last.uci.slice(2, 4) } : null}
          checkSquare={position?.fen === fen ? position.check_square : null}
          arrows={hint ? [{ from: hint.slice(0, 2), to: hint.slice(2, 4), kind: 'hint' }] : []}
          flash={flash}
        />
      </div>
      <div className="trainer-side">
        <h1>Practise</h1>
        {modeSwitch}
        <label className="trainer-field">
          Opening book
          <select value={book?.name ?? ''} onChange={(e) => setBookName(e.target.value)} disabled={lib.books.length === 0}>
            {lib.books.length === 0 && <option>Loading the book…</option>}
            {lib.books.map((b) => (
              <option key={b.name} value={b.name}>
                {b.name}
              </option>
            ))}
          </select>
        </label>
        <div className="trainer-field">
          <span className="label-text">You play</span>
          <div className="segmented" role="radiogroup" aria-label="You play">
            {choices.map(([c, label]) => (
              <button key={c} role="radio" aria-checked={choice === c} className={choice === c ? 'active' : ''} onClick={() => setChoice(c)}>
                {label}
              </button>
            ))}
          </div>
        </div>

        {over ? (
          <div className="trainer-result">
            <p>
              <strong>{mistakes === 0 ? 'Clean.' : `Done, with ${mistakes} wrong ${mistakes === 1 ? 'move' : 'moves'}.`}</strong>{' '}
              <span className="muted">The book ends after {moves.length} half-moves.</span>
            </p>
            <p className="notation small muted">{writeMoves(moves)}</p>
            <div className="trainer-buttons">
              <button className="button primary" onClick={() => start()}>
                Next line
              </button>
              <button
                className="button"
                disabled={saved || moves.length < 2}
                onClick={() => {
                  rep.add(writeMoves(moves.slice(0, 4)), side, moves);
                  setSaved(true);
                  shell.notify('Added to your repertoire', 'success');
                }}
              >
                {saved ? 'In your repertoire' : 'Add to repertoire'}
              </button>
              <button className="button ghost" onClick={() => shell.openInAnalysis({ startFen: START_FEN, moves, title: 'Book line', orientation: side })}>
                Open
              </button>
            </div>
          </div>
        ) : (
          <>
            <p className="trainer-status">
              <strong>{!book ? 'Loading the book…' : userToMove ? 'Your move.' : '…'}</strong>{' '}
              <span className="muted small">{wrongHere >= 2 ? 'The arrow shows the book’s most played move.' : ''}</span>
            </p>
            {moves.length > 0 && <p className="notation small muted">{writeMoves(moves)}</p>}
            {note && <p className="small muted">{note}</p>}
            <div className="trainer-buttons">
              <button className="button ghost" onClick={() => start()}>
                Start again
              </button>
            </div>
          </>
        )}
        {rounds.done > 0 && (
          <p className="muted small">
            This session: {rounds.done} {rounds.done === 1 ? 'line' : 'lines'}, {rounds.clean} without a mistake.
          </p>
        )}
      </div>
    </div>
  );
}
