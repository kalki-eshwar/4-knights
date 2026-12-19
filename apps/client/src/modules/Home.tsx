// Home: quick starts and an honest map of what works today.

import { TAGLINE } from '../logo';
import type { Shell } from '../App';
import { inNativeApp, isMobile } from '../api';
import { Icon, type IconName } from '../components/Icon';

const ROADMAP: { icon: IconName; title: string; text: string }[] = [
  { icon: 'globe', title: 'Tournaments', text: 'Arenas and Swiss events on the game server, with live standings.' },
  { icon: 'cloud', title: 'Cloud sync', text: 'Databases, repertoires and training progress shared across PC, mobile and web.' },
  { icon: 'phone', title: 'Board scanning', text: 'Photograph a board or a book diagram and carry on from that position.' },
  { icon: 'cpu', title: 'More engines', text: 'Run external UCI engines alongside the built-in one, with multi-line analysis.' },
];

export function Home({ shell }: { shell: Shell }) {
  const { db, info } = shell;
  return (
    <div className="page narrow">
      <h1>{info?.name ?? '4Knights'}</h1>
      <p className="tagline">{TAGLINE}</p>
      <p className="lead">Chess database, analysis, play and training in one app.</p>

      <div className="card-grid">
        <button
          className="card action"
          onClick={db || isMobile ? () => shell.go('database') : shell.openDatabase}
        >
          <Icon name="database" size={22} />
          <strong>{db ? `Browse ${db.name}` : 'Open a database'}</strong>
          <span className="muted small">
            {db
              ? `${db.games.toLocaleString()} games. Search by player, event, result, rating, opening or material.`
              : 'Search games, import PGN and see opening statistics.'}
          </span>
        </button>
        <button className="card action" onClick={() => shell.go('analysis')}>
          <Icon name="board" size={22} />
          <strong>Analyse a position</strong>
          <span className="muted small">Try moves with the built-in engine and the opening tree beside you.</span>
        </button>
        <button className="card action" onClick={() => shell.go('play')}>
          <Icon name="play" size={22} />
          <strong>Play</strong>
          <span className="muted small">
            Eight engine levels from beginner to maximum, or two players on one board, with clocks.
          </span>
        </button>
        <button className="card action" onClick={() => shell.go('online')}>
          <Icon name="globe" size={22} />
          <strong>Play online</strong>
          <span className="muted small">
            Rated and casual games against people, challenges by name, and live games to watch.
          </span>
        </button>
        <button className="card action" onClick={() => shell.go('tactics')}>
          <Icon name="target" size={22} />
          <strong>Solve puzzles</strong>
          <span className="muted small">
            Classic mating patterns, plus mate finishes found in your own games, each proved by the solver.
          </span>
        </button>
      </div>

      {!db && !isMobile && (
        <p className="muted small">
          No database yet?{' '}
          <button className="link" onClick={shell.newDatabase}>
            Create an empty one
          </button>{' '}
          and import a PGN file.
        </p>
      )}

      <h2>Not built yet</h2>
      <div className="roadmap">
        {ROADMAP.map((r) => (
          <div className="roadmap-item" key={r.title}>
            <Icon name={r.icon} />
            <div>
              <strong>{r.title}</strong>
              <span className="muted small">{r.text}</span>
            </div>
          </div>
        ))}
      </div>

      <div className="narrow-only">
        <h2>Appearance</h2>
        <div className="segmented" role="radiogroup" aria-label="Theme">
          {(['system', 'light', 'dark'] as const).map((t) => (
            <button
              key={t}
              role="radio"
              aria-checked={shell.theme === t}
              className={shell.theme === t ? 'active' : ''}
              onClick={() => shell.setTheme(t)}
            >
              {t === 'system' ? 'Automatic' : t === 'light' ? 'Light' : 'Dark'}
            </button>
          ))}
        </div>
        <button className="button board-style-button" onClick={shell.openBoardSettings}>
          <Icon name="palette" /> Board style
        </button>
      </div>

      <p className="muted small footer-note">
        Version {info?.version ?? '–'} ·{' '}
        {inNativeApp ? (isMobile ? 'Mobile app' : 'Desktop app') : 'Browser preview connected to sq serve'}
      </p>
    </div>
  );
}
