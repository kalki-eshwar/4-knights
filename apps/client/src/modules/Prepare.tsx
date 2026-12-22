// Prepare: three things to do (practise your openings, solve puzzles, get
// ready for an opponent), each with where you are and one button to start.
// Everything else is a line further down.

import { useState, useSyncExternalStore } from 'react';
import type { ModuleId, Shell } from '../App';
import { RIcon, type RName } from '../components/Art';
import { useRepertoire, type RepLine } from '../repertoire';
import { doneDrills, DRILLS } from '../shell/endgames';
import { allLessons, subscribeLessons } from '../shell/mistakes';
import { showOpponent, askFor, useOpponents } from '../shell/opponents';
import { setPref } from '../shell/prefs';
import { chooseTheme, MIX, themeOf, usePuzzles } from '../shell/puzzles';
import { dueLines, nextTime, strength, whenText } from '../shell/schedule';

const lines = (n: number) => `${n} ${n === 1 ? 'line' : 'lines'}`;

export function Prepare({ shell }: { shell: Shell }) {
  const go = (m: ModuleId) => shell.go(m, 'prepare');
  const mistakes = useSyncExternalStore(subscribeLessons, allLessons);
  const dueNow = dueLines(mistakes).length;
  const endgames = doneDrills();
  const train = (mode: 'lines' | 'book') => {
    setPref('trainerMode', mode);
    go('trainer');
  };

  return (
    <div className="page prep">
      <div className="page-head">
        <div>
          <h1>Prepare</h1>
          <p className="muted">What would you like to work on?</p>
        </div>
      </div>

      <div className="prep-main">
        <Openings go={go} train={train} />
        <Puzzles go={go} />
        <Opponents go={go} />
      </div>

      <div className="prep-more">
        <More
          title="More training"
          items={[
            ['shield', 'Learn from your mistakes', mistakes.length ? (dueNow ? `${dueNow} to do today` : 'Nothing more is due today') : 'Your own games, and the moves that cost you', () => go('mistakes')],
            ['book', 'Learn an opening from a book', 'Play against the moves the masters chose', () => train('book')],
            ['bolt', 'Guess the move', 'Play through a game and find each move yourself', () => go('replay')],
            ['swords', 'Middlegames', 'Typical positions and their plans, played out against the engine', () => go('middlegame')],
            ['flag', 'Endgames', endgames.size ? `${endgames.size} of ${DRILLS.length} done` : 'The technique that wins and saves games', () => go('endgames')],
          ]}
        />
        <More
          title="Look up openings"
          items={[
            ['bars', 'Opening report', 'Results, players and games for an opening', () => go('openings')],
            ['book', 'Opening books', 'The Masters book, your own, and files', () => go('books')],
            ['plus', 'Build a book', 'Make one from your database', shell.openBuildBook],
            ['list', 'Opening codes (ECO)', 'Classify games by opening', () => go('eco')],
          ]}
        />
      </div>
    </div>
  );
}

function Openings({ go, train }: { go: (m: ModuleId) => void; train: (mode: 'lines' | 'book') => void }) {
  const rep = useRepertoire();
  const due = dueLines(rep.lines);
  const next = nextTime(rep.lines);
  const none = rep.lines.length === 0;
  return (
    <section className="prep-card" aria-labelledby="prep-openings">
      <header>
        <RIcon name="tree" size={26} />
        <h2 id="prep-openings">Practise your openings</h2>
      </header>
      {none ? (
        <p>Choose the openings you want to play. You practise them until they stick, and each comes back just before you would forget it.</p>
      ) : due.length > 0 ? (
        <p>
          <strong className="prep-number">{due.length}</strong> {due.length === 1 ? 'line' : 'lines'} to practise today
        </p>
      ) : (
        <p>
          <strong className="prep-number good">✓</strong> All done for today.{next !== null && <> More {whenText(next)}.</>}
        </p>
      )}
      {!none && (
        <div className="prep-sides">
          <Side label="White" lines={rep.lines.filter((l) => l.color === 'w')} />
          <Side label="Black" lines={rep.lines.filter((l) => l.color === 'b')} />
        </div>
      )}
      <footer>
        {none ? (
          <button className="button primary" onClick={() => go('repertoire')}>
            Choose openings
          </button>
        ) : (
          <>
            <button className={`button ${due.length ? 'primary' : ''}`} onClick={() => train('lines')}>
              {due.length ? 'Start' : 'Practise anyway'}
            </button>
            <button className="button ghost" onClick={() => go('repertoire')}>
              My repertoire
            </button>
          </>
        )}
      </footer>
    </section>
  );
}

/** How well the lines of one side are known, together. */
function Side({ label, lines: mine }: { label: string; lines: RepLine[] }) {
  const known = mine.length ? mine.reduce((n, l) => n + strength(l), 0) / mine.length : 0;
  return (
    <div className="prep-side">
      <span>{label}</span>
      <span className="prep-meter" role="img" aria-label={`${Math.round(known * 100)}% learned`}>
        <i style={{ width: `${known * 100}%` }} />
      </span>
      <span className="muted small">{lines(mine.length)}</span>
    </div>
  );
}

function Puzzles({ go }: { go: (m: ModuleId) => void }) {
  const p = usePuzzles();
  const start = (theme: string) => {
    chooseTheme(theme);
    go('tactics');
  };
  const last = themeOf(p.theme) ?? MIX;
  const offered = [MIX.id, 'fork', 'mateIn2', 'rookEndgame', 'sacrifice'].filter((t) => t !== last.id).slice(0, 4);
  return (
    <section className="prep-card" aria-labelledby="prep-puzzles">
      <header>
        <RIcon name="target" size={26} />
        <h2 id="prep-puzzles">Solve puzzles</h2>
      </header>
      {p.played === 0 ? (
        <p>Positions from real games, by theme and at your level. Pick what you want to get better at.</p>
      ) : (
        <p>
          <strong className="prep-number">{p.rating}</strong> your puzzle rating
          {p.missed.length > 0 && <span className="muted"> · {p.missed.length} to try again</span>}
        </p>
      )}
      <div className="chips" role="group" aria-label="Themes">
        {offered.map((t) => (
          <button key={t} className="prep-chip" onClick={() => start(t)}>
            {themeOf(t)!.label}
          </button>
        ))}
      </div>
      <footer>
        <button className="button primary" onClick={() => start(last.id)}>
          {p.played === 0 ? 'Start' : last.id === MIX.id ? 'Carry on' : `Carry on: ${last.label}`}
        </button>
      </footer>
    </section>
  );
}

function Opponents({ go }: { go: (m: ModuleId) => void }) {
  const { all } = useOpponents();
  const [text, setText] = useState('');
  return (
    <section className="prep-card" aria-labelledby="prep-opponent">
      <header>
        <RIcon name="user" size={26} />
        <h2 id="prep-opponent">Get ready for an opponent</h2>
      </header>
      <p>See what they play, where they lose, and how your openings meet theirs.</p>
      <form
        className="prep-ask"
        onSubmit={(e) => {
          e.preventDefault();
          askFor(text.trim());
          setText('');
          go('opponent');
        }}
      >
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Their name" aria-label="Your opponent’s name" />
        <button className="button primary">Prepare</button>
      </form>
      {all.length > 0 && (
        <div className="chips" role="group" aria-label="Opponents you have looked at">
          {all.slice(0, 4).map((o) => (
            <button
              key={o.id}
              className="prep-chip"
              onClick={() => {
                showOpponent(o.id);
                go('opponent');
              }}
            >
              {o.name}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

function More({ title, items }: { title: string; items: [RName, string, string, () => void][] }) {
  return (
    <section>
      <h2>{title}</h2>
      <ul>
        {items.map(([icon, label, hint, open]) => (
          <li key={label}>
            <button onClick={open}>
              <RIcon name={icon} size={20} />
              <strong>{label}</strong>
              <span className="muted small">{hint}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
