// Endgame trainer: positions that are won or must be held, played against the
// engine playing its best. Each is a known result, so the goal is clear.

import { useEffect, useRef, useState } from 'react';
import type { Shell } from '../App';
import { call } from '../api';
import { Board } from '../components/Board';
import { endingText, type Ending } from '../game/ending';
import { doneDrills, DRILLS, GROUPS, markDone, nextDrill, outcomeOf, type Drill } from '../shell/endgames';
import { tablebase } from '../shell/lichess';
import type { Color, PlayResult, PositionJson } from '../types';

export function Endgames({ shell, active }: { shell: Shell; active: boolean }) {
  const [done, setDone] = useState(doneDrills);
  const [drill, setDrill] = useState<Drill>(() => DRILLS.find((d) => !doneDrills().has(d.id)) ?? DRILLS[0]);
  /** The best move was asked for: it does not count as done. */
  const [helped, setHelped] = useState(false);
  const [moves, setMoves] = useState<{ uci: string; san: string }[]>([]);
  const [position, setPosition] = useState<PositionJson | null>(null);
  const [thinking, setThinking] = useState(false);
  const [showHint, setShowHint] = useState(false);
  const [tip, setTip] = useState<string | null>(null);
  const run = useRef(0);
  const player = drill.fen.split(' ')[1] as Color;
  const ending: Ending | null = position?.ending ? { result: position.ending.result, termination: position.ending.termination, winner: position.ending.winner } : null;

  async function reset(d: Drill) {
    run.current++;
    setDrill(d);
    setMoves([]);
    setShowHint(false);
    setTip(null);
    setHelped(false);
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

  const outcome = outcomeOf(drill, player, ending, Math.ceil(moves.length / 2));
  useEffect(() => {
    if (outcome === 'done' && !helped) setDone(markDone(drill.id));
  }, [outcome]); // eslint-disable-line react-hooks/exhaustive-deps

  async function play(uci: string) {
    if (!position || thinking || outcome || position.turn !== player) return;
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
      const reply = await call<PlayResult>('bot_move', { start_fen: drill.fen, moves: list.map((m) => m.uci), level: 7 });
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
    const mine = run.current;
    setHelped(true);
    try {
      const t = await tablebase(position.fen);
      if (run.current !== mine) return;
      const best = t.moves[0];
      setTip(best ? `The tablebase plays ${best.san}.` : 'The tablebase has no move here.');
    } catch (e) {
      if (run.current === mine) setTip((e as Error).message);
    }
  }

  const result = !outcome
    ? null
    : outcome === 'done'
      ? ending?.winner === player
        ? drill.goal === 'win'
          ? 'You won.'
          : 'You won, better than the draw.'
        : 'You held the draw.'
      : drill.goal === 'win'
        ? 'Not this time.'
        : 'The draw slipped away.';
  const lastMove = moves.length ? moves[moves.length - 1].uci : null;

  return (
    <div className="page trainer">
      <div className="trainer-board">
        <Board
          fen={position?.fen ?? drill.fen}
          orientation={player}
          legal={!outcome && !thinking && position?.turn === player ? position.legal : []}
          onMove={play}
          lastMove={lastMove ? { from: lastMove.slice(0, 2), to: lastMove.slice(2, 4) } : null}
          checkSquare={position?.check_square ?? null}
          rival={{ color: player === 'w' ? 'b' : 'w', thinking, ended: !ending ? null : ending.winner === null ? 'drawn' : ending.winner === player ? 'lost' : 'won', round: drill.id, live: true, hurry: false }}
        />
      </div>
      <div className="trainer-side">
        <h1>Endgames</h1>
        <label className="form-line">
          Position
          <select value={drill.id} onChange={(e) => void reset(DRILLS.find((d) => d.id === e.target.value)!)}>
            {GROUPS.map((g) => (
              <optgroup key={g} label={g}>
                {DRILLS.filter((d) => d.group === g).map((d) => (
                  <option key={d.id} value={d.id}>{`${done.has(d.id) ? '✓ ' : ''}${d.name}`}</option>
                ))}
              </optgroup>
            ))}
          </select>
        </label>
        <div className="drill-progress">
          <progress value={done.size} max={DRILLS.length} aria-label="Endgames done" />
          <span className="muted small">{done.size} of {DRILLS.length} done</span>
        </div>
        <p>
          <strong>{drill.goal === 'win' ? 'Win it' : 'Draw it'}</strong>
          <span className="muted"> as {player === 'w' ? 'White' : 'Black'}, against the engine.</span>
        </p>
        {result ? (
          <div className="trainer-result" role="status">
            <p>
              <strong>{result}</strong> <span className="muted">{ending ? `${endingText(ending).replace(/\.$/, '')}.` : 'The engine could not break through.'}{outcome === 'done' && helped ? ' With help, so it stays on the list.' : ''}</span>
            </p>
            <button className="button primary" onClick={() => void reset(outcome === 'done' && !helped ? nextDrill(drill.id, done) : drill)}>{outcome === 'done' && !helped ? 'Next endgame' : 'Try again'}</button>
          </div>
        ) : (
          <p className="muted">{thinking ? 'The engine is thinking…' : 'Your move.'}</p>
        )}
        <p>
          <button className="button" onClick={() => void reset(drill)}>Start again</button>
          <button className="button" onClick={() => setShowHint(!showHint)}>{showHint ? 'Hide the idea' : 'The idea'}</button>
          <button className="button" onClick={bestMove} disabled={!position || !!outcome || thinking}>Best move</button>
        </p>
        {showHint && <p className="muted">{drill.hint}</p>}
        {tip && <p className="muted small">{tip}</p>}
        <p className="muted small">Best move asks the lichess.org tablebase, so it needs the internet.</p>
      </div>
    </div>
  );
}
