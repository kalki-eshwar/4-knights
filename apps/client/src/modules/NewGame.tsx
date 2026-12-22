// Play: who against? One question, and the ways to play behind each answer.

import type { Shell } from '../App';
import { RIcon, type RName } from '../components/Art';
import type { ScreenId } from '../shell/sections';

const WAYS: { icon: RName; title: string; about: string; module: ScreenId }[] = [
  { icon: 'computer', title: 'The computer', about: 'From beginner to master strength, with a clock or without. Or two people at this board.', module: 'play' },
  { icon: 'knight', title: 'Someone on Lichess', about: 'Rated or casual games with your Lichess account, or a challenge to a friend.', module: 'lichess' },
  { icon: 'globe', title: 'Someone on a 4Knights server', about: 'For clubs and friends who run a server of their own.', module: 'online' },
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
              <span className="muted">{w.about}</span>
            </span>
          </button>
        ))}
      </div>
      <p className="muted">
        Or{' '}
        <button className="link" onClick={() => shell.go('broadcasts', 'play')}>
          watch a tournament live
        </button>
        , or look at{' '}
        <button className="link" onClick={() => void shell.openOwnDatabase('mine')}>
          your own games
        </button>
        .
      </p>
    </div>
  );
}
