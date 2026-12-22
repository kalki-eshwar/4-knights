// A player's clock in a broadcast game: counting down while they think.

import { useEffect, useState } from 'react';
import { formatClock } from '../online';
import { clockRuns, timeLeft, toMove, type RoundGame } from '../shell/broadcasts';
import type { Color } from '../types';

export function RunningClock({ game, side }: { game: RoundGame; side: Color }) {
  const running = clockRuns(game) === side;
  const [, tick] = useState(0);
  const ms = timeLeft(game, side);
  useEffect(() => {
    if (!running) return;
    // Again when the number shown changes: at the next whole second, or tenth near the end.
    let timer: number;
    const next = () => {
      const left = timeLeft(game, side) ?? 0;
      if (left > 0) timer = window.setTimeout(() => (tick((n) => n + 1), next()), (left <= 10_000 ? left % 100 : left % 1000) + 10);
    };
    next();
    return () => window.clearTimeout(timer);
  }, [running, game, side]);
  if (ms === null) return null;
  return <ClockTime ms={ms} running={running} side={side} />;
}

export function ClockTime({ ms, running = false, side }: { ms: number; running?: boolean; side: Color }) {
  return (
    <span className={`clock-time ${running ? 'running' : ''}`} role="timer" aria-label={`${side === 'w' ? 'White' : 'Black'} has ${formatClock(ms)} left`} title={running ? 'To move: the clock is running' : 'Time left'}>
      {formatClock(ms)}
    </span>
  );
}

/** Says that a game is being played now. */
export const LiveBadge = () => <span className="bc-badge live">Live</span>;

/** The side to move, as a white or black dot. */
export function TurnDot({ side }: { side: Color }) {
  const text = side === 'w' ? 'White to move' : 'Black to move';
  return <span className={`turn-dot ${side}`} role="img" aria-label={text} title={text} />;
}

/** The dot beside the name of the player who is to move in a live game. */
export const MoveMark = ({ game, side }: { game: RoundGame; side: Color }) => (toMove(game) === side ? <TurnDot side={side} /> : null);
