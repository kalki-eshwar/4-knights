// A player's clock in a broadcast game: counting down while they think.

import { useEffect, useState } from 'react';
import { formatClock } from '../online';
import { clockRuns, timeLeft, type RoundGame } from '../shell/broadcasts';
import type { Color } from '../types';

export function RunningClock({ game, side }: { game: RoundGame; side: Color }) {
  const running = clockRuns(game) === side;
  const [, tick] = useState(0);
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => tick((n) => n + 1), 1000);
    return () => window.clearInterval(timer);
  }, [running]);
  const ms = timeLeft(game, side);
  if (ms === null) return null;
  return <ClockTime ms={ms} running={running} side={side} />;
}

export function ClockTime({ ms, running = false, side }: { ms: number; running?: boolean; side: Color }) {
  return (
    <span className={`clock-time ${running ? 'running' : ''}`} aria-label={`${side === 'w' ? 'White' : 'Black'} has ${formatClock(ms)} left`} title={running ? 'To move: the clock is running' : 'Time left'}>
      {formatClock(ms)}
    </span>
  );
}
