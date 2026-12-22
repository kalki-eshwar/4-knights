// Engine match: two engines play a game against each other, move by move,
// and the game can be saved or studied.

import { useEffect, useRef, useState } from 'react';
import type { Shell } from '../App';
import { call } from '../api';
import { Board } from '../components/Board';
import { START_FEN } from '../chess';
import { STOCKFISH, useEngines } from '../engines';
import { writeMoves } from '../repertoire';
import { buildPgn } from '../shell/pgn';
import { saveText } from '../api';
import type { Analysis as AnalysisJson, MoveJson, PositionJson } from '../types';

const MAX_PLIES = 400;

export function Match({ shell }: { shell: Shell }) {
  const store = useEngines();
  const canAdd = shell.info?.external_engines === true;
  const options = [
    ...(shell.info?.stockfish ? [{ name: shell.info.stockfish, path: STOCKFISH }] : []),
    { name: shell.info?.engine ?? 'Built-in engine', path: '' },
    ...(canAdd ? store.engines : []),
  ];
  const [white, setWhite] = useState('');
  const [black, setBlack] = useState('');
  const [ms, setMs] = useState(1000);
  const [moves, setMoves] = useState<MoveJson[]>([]);
  const [position, setPosition] = useState<PositionJson | null>(null);
  const [running, setRunning] = useState(false);
  const [outcome, setOutcome] = useState<string | null>(null);
  const run = useRef(0);
  useEffect(() => () => void run.current++, []);

  const nameOf = (path: string) => options.find((o) => o.path === path)?.name ?? 'Engine';
  const fen = moves.length ? moves[moves.length - 1].fen : START_FEN;

  async function start() {
    const mine = ++run.current;
    setRunning(true);
    setOutcome(null);
    const played: MoveJson[] = [];
    setMoves([]);
    try {
      for (let ply = 0; ply < MAX_PLIES; ply++) {
        if (run.current !== mine) return;
        const cur = played.length ? played[played.length - 1].fen : START_FEN;
        const state = await call<PositionJson>('game_state', { start_fen: START_FEN, moves: played.map((m) => m.uci) });
        setPosition(state);
        if (state.ending) {
          setOutcome(state.ending.result);
          break;
        }
        const path = ply % 2 === 0 ? white : black;
        const a = await call<AnalysisJson>('analyse', {
          fen: cur,
          ms,
          start_fen: START_FEN,
          moves: played.map((m) => m.uci),
          ...(path ? { engine: path, lines: 1 } : {}),
        });
        if (run.current !== mine) return;
        if (!a.best_uci) {
          setOutcome('*');
          break;
        }
        const r = await call<{ uci: string; san: string; position: PositionJson }>('play', { fen: cur, uci: a.best_uci });
        played.push({ uci: r.uci, san: r.san, fen: r.position.fen });
        setMoves([...played]);
        if (ply === MAX_PLIES - 1) {
          // The last move allowed may itself end the game (a mate, say):
          // only a game still going is called a draw at the limit.
          const last = await call<PositionJson>('game_state', { start_fen: START_FEN, moves: played.map((m) => m.uci) });
          if (run.current !== mine) return;
          setPosition(last);
          setOutcome(last.ending?.result ?? '1/2-1/2');
        }
      }
    } catch (e) {
      if (run.current === mine) shell.notify((e as Error).message, 'error');
    } finally {
      if (run.current === mine) setRunning(false);
    }
  }

  // Today's date where the user is (toISOString would give the UTC date,
  // a day out in the evening west of Greenwich).
  const today = new Date();
  const date = `${today.getFullYear()}.${String(today.getMonth() + 1).padStart(2, '0')}.${String(today.getDate()).padStart(2, '0')}`;
  const header = { white: nameOf(white), black: nameOf(black), event: 'Engine match', site: '4Knights', result: outcome ?? '*', date };
  const pgn = moves.length ? buildPgn({ header, startFen: START_FEN, moves }) : '';

  return (
    <div className="page match">
      <div className="match-board">
        <Board fen={fen} orientation="w" lastMove={moves.length ? { from: moves[moves.length - 1].uci.slice(0, 2), to: moves[moves.length - 1].uci.slice(2, 4) } : null} checkSquare={position?.fen === fen ? position.check_square : null} />
      </div>
      <div className="match-side">
        <h1>Engine match</h1>
        <div className="form-grid">
          <label>
            White
            <select value={white} onChange={(e) => setWhite(e.target.value)} disabled={running}>
              {options.map((o) => (
                <option key={o.path} value={o.path}>{o.name}</option>
              ))}
            </select>
          </label>
          <label>
            Black
            <select value={black} onChange={(e) => setBlack(e.target.value)} disabled={running}>
              {options.map((o) => (
                <option key={o.path} value={o.path}>{o.name}</option>
              ))}
            </select>
          </label>
          <label>
            Time per move
            <select value={ms} onChange={(e) => setMs(Number(e.target.value))} disabled={running}>
              <option value={250}>0.25 s</option>
              <option value={1000}>1 s</option>
              <option value={3000}>3 s</option>
              <option value={10000}>10 s</option>
            </select>
          </label>
        </div>
        <p>
          {!running ? (
            <button className="button primary" onClick={start}>
              {moves.length ? 'New match' : 'Start match'}
            </button>
          ) : (
            <button className="button" onClick={() => ((run.current += 1), setRunning(false))}>
              Stop
            </button>
          )}
        </p>
        {!canAdd && <p className="muted small">Add engines in the desktop app to match different engines; here both sides use the same engine.</p>}
        {outcome && <p><strong>Result: {outcome === '1/2-1/2' ? '½-½' : outcome}</strong></p>}
        {moves.length > 0 && (
          <>
            <p className="notation small">{writeMoves(moves)}</p>
            <p>
              <button className="button" onClick={() => shell.openInAnalysis({ own: true, startFen: START_FEN, moves, header: undefined, title: 'Engine match' })}>
                Study it
              </button>
              <button className="button" onClick={() => saveText('match.pgn', pgn).catch((e) => shell.notify((e as Error).message, 'error'))}>
                Save PGN
              </button>
            </p>
          </>
        )}
      </div>
    </div>
  );
}
