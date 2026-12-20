// Home: the four working areas. On a desktop each is a card with its tools;
// on a phone they are large tiles, like an app launcher.

import type { Shell } from '../App';
import { isMobile } from '../api';
import { Logo } from '../components/Logo';
import { RIcon, SectionMark } from '../components/Art';
import { TAGLINE } from '../logo';
import { runTarget } from '../shell/run';
import { SECTIONS } from '../shell/sections';
import { usePhone } from '../shell/usePhone';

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

export function Home({ shell }: { shell: Shell }) {
  const phone = usePhone();
  const { info } = shell;

  if (phone) {
    return (
      <div className="page launcher">
        <p className="tagline">{TAGLINE}</p>
        <div className="launcher-grid">
          {SECTIONS.map((s) => (
            <button key={s.id} className="launcher-tile" onClick={() => shell.go(s.start, s.id)}>
              <SectionMark id={s.id} size={72} />
              <strong>{s.label}</strong>
              <span className="muted small">{s.tagline}</span>
            </button>
          ))}
        </div>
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
        <div className="home-db">
          <DatabaseLine shell={shell} />
        </div>
      </div>

      <div className="section-cards">
        {SECTIONS.map((s) => (
          <article className="section-card" key={s.id}>
            <button className="section-card-main" onClick={() => shell.go(s.start, s.id)}>
              <SectionMark id={s.id} size={64} />
              <span className="section-card-text">
                <strong>{s.label}</strong>
                <span className="muted">{s.tagline}</span>
              </span>
            </button>
            <div className="section-card-tools">
              {s.groups
                .flatMap((g) => g.items)
                .filter((item, i, all) => all.findIndex((o) => o.label === item.label) === i)
                .map((item) => {
                  const planned = 'soon' in item.target;
                  return (
                    <button
                      key={item.label}
                      className={`chip ${planned ? 'planned' : ''}`}
                      title={planned ? `${item.hint} (not built yet)` : item.hint}
                      onClick={() => runTarget(shell, item.target, s.id)}
                    >
                      <RIcon name={item.icon} size={18} />
                      {item.label}
                    </button>
                  );
                })}
            </div>
          </article>
        ))}
      </div>
      <p className="muted small legend">Dashed tools are planned and not built yet; opening one says what it needs.</p>
    </div>
  );
}
