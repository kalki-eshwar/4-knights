// Home: six tiles: the four working areas, Lichess and Broadcasts. On a desktop
// each is a card; on a phone they are large tiles, like an app launcher.

import type { Shell } from '../App';
import { isMobile } from '../api';
import { Logo } from '../components/Logo';
import { RIcon, SectionMark, type TileKey } from '../components/Art';
import { TAGLINE } from '../logo';
import { SECTIONS } from '../shell/sections';
import { usePhone } from '../shell/usePhone';
import { FriendsCard } from './People';

function DatabaseLine({ shell }: { shell: Shell }) {
  const { db } = shell;
  return db ? (
    <>
      <RIcon name="database" size={20} />
      <span>
        <strong>{db.name}</strong> · {db.games.toLocaleString()} games
      </span>
    </>
  ) : (
    <>
      <span className="muted">No database open</span>
      {!isMobile && (
        <>
          <button className="button" onClick={shell.openDatabase}>
            Open
          </button>
          <button className="button" onClick={shell.newDatabase}>
            New
          </button>
        </>
      )}
    </>
  );
}

interface Tile {
  id: TileKey;
  label: string;
  tagline: string;
  open: () => void;
}

export function Home({ shell, active }: { shell: Shell; active: boolean }) {
  const phone = usePhone();
  const { info } = shell;
  const tiles: Tile[] = [
    ...SECTIONS.map((s) => ({ id: s.id as TileKey, label: s.label, tagline: s.tagline, open: () => shell.go(s.start, s.id) })),
    { id: 'lichess', label: 'Lichess', tagline: 'Play on lichess.org from here, and keep your games in a database.', open: () => shell.go('lichess', 'play') },
    { id: 'broadcasts', label: 'Broadcasts', tagline: 'Live and past tournaments from lichess.org, game by game.', open: () => shell.go('broadcasts', 'play') },
  ];

  if (phone) {
    return (
      <div className="page launcher">
        <p className="tagline">{TAGLINE}</p>
        <div className="launcher-grid">
          {tiles.map((s) => (
            <button key={s.id} className="launcher-tile" onClick={s.open}>
              <SectionMark id={s.id} size={72} />
              <strong>{s.label}</strong>
              <span className="muted small">{s.tagline}</span>
            </button>
          ))}
        </div>
        <FriendsCard shell={shell} active={active} />
        <div className="home-db">
          <DatabaseLine shell={shell} />
        </div>
      </div>
    );
  }

  return (
    <div className="page home">
      <div className="home-hero">
        <Logo size={72} />
        <div>
          <h1>{info?.name ?? '4Knights'}</h1>
          <p className="tagline">{TAGLINE}</p>
        </div>
        {/* An open database is named in the bar above. */}
        {!shell.db && (
          <div className="home-db">
            <DatabaseLine shell={shell} />
          </div>
        )}
      </div>

      <div className="section-cards">
        {tiles.map((s) => (
          <article className="section-card" key={s.id}>
            <button className="section-card-main" onClick={s.open}>
              <SectionMark id={s.id} size={64} />
              <span className="section-card-text">
                <strong>{s.label}</strong>
                <span className="muted">{s.tagline}</span>
              </span>
            </button>
          </article>
        ))}
      </div>
      <FriendsCard shell={shell} active={active} />
    </div>
  );
}
