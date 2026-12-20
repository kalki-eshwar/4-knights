// Desktop: the top bar with the section tabs, and the ribbon of tools for
// the open section.

import type { ModuleId, Shell } from '../App';
import { runTarget } from '../shell/run';
import { SECTIONS, type SectionId, type Target } from '../shell/sections';
import { RIcon, SectionMark } from './Art';
import { Logo } from './Logo';

interface Props {
  shell: Shell;
  module: ModuleId;
  section: SectionId | null;
  soon: string | null;
}

function isCurrent(target: Target, module: ModuleId, soon: string | null): boolean {
  if ('module' in target) return target.module === module;
  if ('soon' in target) return module === 'soon' && target.soon === soon;
  return false;
}

export function TopBar({ shell, module, section, soon }: Props) {
  const { db } = shell;
  const open = SECTIONS.find((s) => s.id === section) ?? null;

  return (
    <header className={`topbar ${open ? '' : 'compact'}`}>
      <div className="topbar-row">
        <button
          className={`brand-button ${module === 'home' ? 'active' : ''}`}
          onClick={() => shell.go('home')}
          aria-label="Home"
          title="Home"
        >
          <Logo size={26} />
          <span className="brand-name">{shell.info?.name ?? '4Knights'}</span>
        </button>

        {module !== 'home' && (
        <nav className="section-tabs" aria-label="Sections">
          {SECTIONS.map((s) => (
            <button
              key={s.id}
              className={`section-tab ${section === s.id ? 'active' : ''}`}
              onClick={() => shell.go(s.start, s.id)}
              aria-current={section === s.id ? 'page' : undefined}
            >
              <SectionMark id={s.id} size={30} />
              <span>{s.label}</span>
            </button>
          ))}
        </nav>
        )}

        <div className="topbar-spacer" />

        <button className="db-chip" onClick={() => shell.go('database', 'database')} title={db?.path}>
          <RIcon name="database" size={18} />
          {db ? (
            <span>
              <strong>{db.name}</strong> <span className="muted">{db.games.toLocaleString()}</span>
            </span>
          ) : (
            <span className="muted">No database</span>
          )}
        </button>
        <button
          className={`icon-tool ${module === 'settings' ? 'active' : ''}`}
          onClick={() => shell.go('settings')}
          aria-label="Settings"
          title="Settings"
        >
          <RIcon name="cog" size={22} />
        </button>
      </div>

      <div className="ribbon" role="toolbar" aria-label={open ? `${open.label} tools` : 'Tools'}>
        {open?.groups.map((g) => (
          <div className="ribbon-group" key={g.label}>
            <div className="ribbon-items">
              {g.items.map((item) => {
                const current = isCurrent(item.target, module, soon);
                const planned = 'soon' in item.target;
                return (
                  <button
                    key={item.label}
                    className={`ribbon-button ${current ? 'active' : ''} ${planned ? 'planned' : ''}`}
                    onClick={() => runTarget(shell, item.target, open.id)}
                    title={planned ? `${item.hint} (not built yet)` : item.hint}
                    aria-current={current ? 'page' : undefined}
                  >
                    <RIcon name={item.icon} size={28} />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </div>
            <div className="ribbon-group-label">{g.label}</div>
          </div>
        ))}
      </div>
    </header>
  );
}
