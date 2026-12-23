// Play: who against? One question, and the ways to play behind each answer.

import type { Shell } from '../App';
import { RIcon, type RName } from '../components/Art';
import type { ScreenId } from '../shell/sections';

const WAYS: { icon: RName; title: string; about: string; module: ScreenId }[] = [
  { icon: 'computer', title: 'The computer', about: 'From beginner to master strength, with a clock or without. Or two people at this board.', module: 'play' },
  { icon: 'knight', title: 'Someone on Lichess', about: 'Rated or casual games with your Lichess account, or a challenge to a friend.', module: 'lichess' },
  { icon: 'globe', title: 'Someone on a 4Knights server', about: 'Anyone who has 4Knights: as a guest, or rated with a free account.', module: 'online' },
];

export function NewGame({ shell }: { shell: Shell }) {
  return (
    <div className="page narrow new-game">
      <h1>Who do you want to play?</h1>
      <div className="ways">
        {WAYS.map((w) => (
          <button key={w.module} className="way" onClick={() => shell.go(w.module, 'play')}>
            <RIcon name={w.icon} size={40} />
            <span>
              <strong>{w.title}</strong>
              <span className="muted">{w.module === 'play' && shell.now.games.play ? 'Go on with your game, or begin another.' : w.about}</span>
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
