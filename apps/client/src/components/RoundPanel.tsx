// The tournament beside the board: its rounds, and every game of the round
// with its clocks and result. A click puts another game on the board.

import { useEffect, useRef } from 'react';
import { who, type RoundGame } from '../shell/broadcasts';
import type { RoundList } from '../shell/tabs';
import type { Color } from '../types';
import { Icon } from './Icon';
import { LiveBadge, MoveMark, RunningClock } from './RunningClock';

interface Props {
  round: RoundList;
  onMove: (to: { index?: number; roundId?: string }) => void;
  /** To the page of the tournament, with everything else about it. */
  onOverview: () => void;
  onHide: () => void;
}

const POINTS: Record<string, [string, string]> = { '1-0': ['1', '0'], '0-1': ['0', '1'], '1/2-1/2': ['½', '½'] };

function Side({ game, side }: { game: RoundGame; side: Color }) {
  const name = side === 'w' ? who(game.white, game.whiteTitle, '') : who(game.black, game.blackTitle, '');
  const points = POINTS[game.result]?.[side === 'w' ? 0 : 1];
  return (
    <span className="rp-side">
      <span className={`rp-colour ${side}`} aria-hidden />
      <span className="rp-name">{name}</span>
      <MoveMark game={game} side={side} />
      {game.live ? <RunningClock game={game} side={side} /> : <strong className="rp-points">{points ?? '–'}</strong>}
    </span>
  );
}

export function RoundPanel({ round, onMove, onOverview, onHide }: Props) {
  const list = useRef<HTMLDivElement>(null);
  // The game on the board is in view, also when it was stepped to.
  useEffect(() => {
    list.current?.querySelector('.rp-game.on')?.scrollIntoView({ block: 'nearest' });
  }, [round.key, round.roundId, !round.games]);
  const live = round.games?.filter((g) => g.live).length ?? 0;
  return (
    <aside className="round-panel" aria-label="Tournament">
      <div className="rp-head">
        <button className="rp-title" onClick={onOverview} title="Show the tournament on the Broadcasts screen">
          {round.tourName || 'Tournament'}
        </button>
        <button className="icon-button" onClick={onHide} aria-label="Hide the list of games" title="Hide the list of games">
          <Icon name="x" size={14} />
        </button>
      </div>
      <label className="rp-round">
        <span className="muted small">Round</span>
        <select value={round.roundId} onChange={(e) => onMove({ roundId: e.target.value })} disabled={!round.rounds || round.rounds.length < 2}>
          {(round.rounds ?? [{ id: round.roundId, name: round.roundName }]).map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </select>
      </label>
      <p className="rp-count muted small">
        {!round.games ? 'Reading the games…' : `${round.games.length} ${round.games.length === 1 ? 'game' : 'games'}`}
        {live > 0 && <LiveBadge />}
        {live > 0 && round.games && live < round.games.length && `${live} being played`}
      </p>
      <div className="rp-games" ref={list}>
        {round.games?.map((g, i) => (
          <button key={g.key} className={`rp-game ${i === round.index ? 'on' : ''}`} aria-current={i === round.index || undefined} onClick={() => i !== round.index && onMove({ index: i })}>
            <span className="rp-board" title={`Board ${g.board}${g.moves ? `, move ${g.moves}` : ''}`}>
              {g.board}
            </span>
            <span className="rp-sides">
              <Side game={g} side="w" />
              <Side game={g} side="b" />
            </span>
          </button>
        ))}
      </div>
    </aside>
  );
}
