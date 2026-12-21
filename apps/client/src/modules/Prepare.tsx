// Prepare: the home of everything for getting ready for a game, with the
// openings first. Each card opens the screen it names.

import type { Shell } from '../App';
import { RIcon } from '../components/Art';
import { useRepertoire } from '../repertoire';
import { useBooks } from '../books';
import { setPref } from '../shell/prefs';
import { SECTIONS, type RibbonItem } from '../shell/sections';

const section = SECTIONS.find((s) => s.id === 'prepare')!;

export function Prepare({ shell }: { shell: Shell }) {
  const rep = useRepertoire();
  const lib = useBooks();

  function open(item: RibbonItem) {
    const t = item.target;
    if ('module' in t) shell.go(t.module, 'prepare');
    else if ('action' in t && t.action === 'buildBook') shell.openBuildBook();
  }

  function trainBook() {
    setPref('trainerMode', 'book');
    shell.go('trainer', 'prepare');
  }

  return (
    <div className="page prepare-page">
      <div className="page-head">
        <div>
          <h1>Prepare</h1>
          <p className="muted">{section.tagline}</p>
        </div>
      </div>

      <div className="prepare-hero">
        <div>
          <h2>Learn an opening from the masters</h2>
          <p className="muted">
            Play an opening against a book made from {lib.books.length > 0 ? 'over 200,000' : ''} master games. They answer as the masters did, and any move the masters
            played counts as right.
          </p>
        </div>
        <div className="prepare-hero-actions">
          <button className="button primary" onClick={trainBook}>
            Train from a book
          </button>
          <button className="button" onClick={() => shell.go('repertoire', 'prepare')}>
            {rep.lines.length ? `Repertoire (${rep.lines.length} ${rep.lines.length === 1 ? 'line' : 'lines'})` : 'Build a repertoire'}
          </button>
        </div>
      </div>

      {section.groups
        .filter((g) => g.label !== 'Position')
        .map((g) => (
          <section key={g.label} className="prepare-group">
            <h2>{g.label}</h2>
            <div className="prepare-grid">
              {g.items.map((item) => (
                <button key={item.label} className="prepare-card" onClick={() => open(item)}>
                  <span className="prepare-icon">
                    <RIcon name={item.icon} size={26} />
                  </span>
                  <span className="prepare-text">
                    <strong>{item.label}</strong>
                    <span className="muted small">{item.hint}</span>
                  </span>
                </button>
              ))}
            </div>
          </section>
        ))}
    </div>
  );
}
