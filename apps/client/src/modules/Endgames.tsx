// Endgame trainer: positions that are won or must be held, played against the
// engine at full strength. Each is a known result, so the goal is clear.

import { useEffect, useRef, useState } from 'react';
import type { Shell } from '../App';
import { call } from '../api';
import { Board } from '../components/Board';
import { endingText, type Ending } from '../game/ending';
import { tablebase } from '../shell/lichess';
import type { Color, PlayResult, PositionJson } from '../types';

interface Drill {
  id: string;
  name: string;
  fen: string;
  goal: 'win' | 'draw';
  hint: string;
}

// Each position's result is checked against the Syzygy tablebases.
export const DRILLS: Drill[] = [
  { id: 'kqk', name: 'King and queen against king', fen: '8/8/8/4k3/8/8/8/3QK3 w - - 0 1', goal: 'win', hint: 'Drive the king to the edge with the queen a knight\u2019s move away, then bring your king up.' },
  { id: 'krk', name: 'King and rook against king', fen: '8/8/8/4k3/8/8/8/R3K3 w - - 0 1', goal: 'win', hint: 'Cut the king off along a file, then use the box method and your own king.' },
  { id: 'kbnk', name: 'Bishop and knight mate', fen: '8/8/8/4k3/8/8/8/3BKN2 w - - 0 1', goal: 'win', hint: 'Drive the king to a corner of the bishop\u2019s colour. It takes up to 33 moves.' },
  { id: 'kpk', name: 'King and pawn against king', fen: '4k3/8/8/8/8/8/4P3/4K3 w - - 0 1', goal: 'win', hint: 'Use the opposition: keep your king in front of the pawn.' },
  { id: 'kpk-draw', name: 'Hold the pawn ending', fen: '8/8/4k3/8/4K3/4P3/8/8 w - - 0 1', goal: 'draw', hint: 'This is a draw with best play from both sides. Take the opposition.' },
  { id: 'lucena', name: 'Lucena position', fen: '1K1k4/1P6/8/8/8/8/r7/2R5 w - - 0 1', goal: 'win', hint: 'Build a bridge with the rook on the fourth rank.' },
  { id: 'rook-pawn', name: 'Rook ending with an extra pawn', fen: '3k4/R7/8/3PK3/8/8/r7/8 b - - 0 1', goal: 'win', hint: 'Black to move and White wins with correct play. Try to hold it.' },
];

export function Endgames({ shell, active }: { shell: Shell; active: boolean }) {
  const [drill, setDrill] = useState<Drill>(DRILLS[0]);
  const [moves, setMoves] = useState<{ uci: string; san: string }[]>([]);
  const [position, setPosition] = useState<PositionJson | null>(null);
  const [thinking, setThinking] = useState(false);
  const [showHint, setShowHint] = useState(false);
  const [tip, setTip] = useState<string | null>(null);
  const run = useRef(0);
  const player: Color = drill.fen.split(' ')[1] === 'b' && drill.goal === 'win' && drill.id === 'rook-pawn' ? 'b' : drill.fen.split(' ')[1] as Color;
  const ending: Ending | null = position?.ending ? { result: position.ending.result, termination: position.ending.termination, winner: position.ending.winner } : null;

  async function reset(d: Drill) {
    run.current++;
    setDrill(d);
    setMoves([]);
    setShowHint(false);
    setTip(null);
    setThinking(false);
    try {
      setPosition(await call<PositionJson>('game_state', { start_fen: d.fen, moves: [] }));
    } catch (e) {
      shell.notify((e as Error).message, 'error');
    }
  }

  useEffect(() => {
    if (active && !position) void reset(drill);
  }, [active]); // eslint-disable-line react-hooks/exhaustive-deps

  async function play(uci: string) {
    if (!position || thinking || ending || position.turn !== player) return;
    const mine = ++run.current;
    try {
      const r = await call<PlayResult>('play', { fen: position.fen, uci });
      const list = [...moves, { uci: r.uci, san: r.san }];
      let pos = await call<PositionJson>('game_state', { start_fen: drill.fen, moves: list.map((m) => m.uci) });
      if (run.current !== mine) return;
      setMoves(list);
      setPosition(pos);
      setTip(null);
      if (pos.ending) return;
      setThinking(true);
      const reply = await call<PlayResult>('bot_move', { start_fen: drill.fen, moves: list.map((m) => m.uci), level: 8 });
      if (run.current !== mine) return;
      const both = [...list, { uci: reply.uci, san: reply.san }];
      pos = await call<PositionJson>('game_state', { start_fen: drill.fen, moves: both.map((m) => m.uci) });
      if (run.current !== mine) return;
      setMoves(both);
      setPosition(pos);
    } catch (e) {
      shell.notify((e as Error).message, 'error');
    } finally {
      if (run.current === mine) setThinking(false);
    }
  }

  async function bestMove() {
    if (!position) return;
    try {
      const t = await tablebase(position.fen);
      const best = t.moves[0];
      setTip(best ? `The tablebase plays ${best.san}.` : 'The tablebase has no move here.');
    } catch (e) {
      setTip((e as Error).message);
    }
  }

  const result = ending
    ? drill.goal === 'win'
      ? ending.winner === player
        ? 'You won.'
        : 'Not this time.'
      : ending.winner === null
        ? 'You held the draw.'
        : ending.winner === player
          ? 'You won, better than the draw.'
          : 'The draw slipped away.'
    : null;
  const lastMove = moves.length ? moves[moves.length - 1].uci : null;

  return (
    <div className="page trainer">
      <div className="trainer-board">
        <Board
          fen={position?.fen ?? drill.fen}
          orientation={player}
          legal={!ending && !thinking && position?.turn === player ? position.legal : []}
          onMove={play}
          lastMove={lastMove ? { from: lastMove.slice(0, 2), to: lastMove.slice(2, 4) } : null}
          checkSquare={position?.check_square ?? null}
        />
      </div>
      <div className="trainer-side">
        <h1>Endgame trainer</h1>
        <label className="form-grid">
          Position
          <select value={drill.id} onChange={(e) => void reset(DRILLS.find((d) => d.id === e.target.value)!)}>
            {DRILLS.map((d) => (
              <option key={d.id} value={d.id}>{d.name}</option>
            ))}
          </select>
        </label>
        <p>
          <strong>{drill.goal === 'win' ? 'Win it' : 'Draw it'}</strong>
          <span className="muted"> as {player === 'w' ? 'White' : 'Black'}, against the engine at full strength.</span>
        </p>
        {result ? (
          <p>
            <strong>{result}</strong> <span className="muted">{ending ? endingText(ending) : ''}</span>
          </p>
        ) : (
          <p className="muted">{thinking ? 'The engine is thinking…' : 'Your move.'}</p>
        )}
        <p>
          <button className="button" onClick={() => void reset(drill)}>Start again</button>
          <button className="button" onClick={() => setShowHint(!showHint)}>{showHint ? 'Hide the idea' : 'The idea'}</button>
          <button className="button" onClick={bestMove} disabled={!position || !!ending}>Best move</button>
        </p>
        {showHint && <p className="muted">{drill.hint}</p>}
        {tip && <p className="muted small">{tip}</p>}
        <p className="muted small">Best move asks the lichess.org tablebase, so it needs the internet.</p>
      </div>
    </div>
  );
}
