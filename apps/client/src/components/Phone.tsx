// Phones: a slim app bar, tabs along the bottom and a sheet of tools. The
// bar of tools is a desktop idea; here the same tools are large rows you can hit
// with a thumb.

import type { ModuleId, Shell } from '../App';
import { runTarget } from '../shell/run';
import { anyTools, sectionFor, toolsFor } from '../shell/screenTools';
import { usualBarOf } from '../shell/toolbar';
import { SECTIONS, type RibbonGroup, type SectionId } from '../shell/sections';
import { RIcon, SectionMark } from './Art';
import { Logo } from './Logo';

export function PhoneBar({
  shell,
  module,
  section,
  onTools,
}: {
  shell: Shell;
  module: ModuleId;
  section: SectionId | null;
  onTools: () => void;
}) {
  const sec = SECTIONS.find((s) => s.id === section);
  const title = sec ? sec.label : module === 'settings' ? 'Settings' : shell.info?.name ?? '4Knights';
  return (
    <header className="phonebar">
      {sec ? <SectionMark id={sec.id} size={30} /> : <Logo size={30} />}
      <h1>{title}</h1>
      <div className="phonebar-spacer" />
      {sec && anyTools(toolsFor(module, section, shell.now, usualBarOf)) && (
        <button className="phone-tool" onClick={onTools} aria-label="Tools">
          <RIcon name="menu" size={22} />
          <span>Tools</span>
        </button>
      )}
      <button className="phone-tool round" onClick={() => shell.go('settings')} aria-label="Settings">
        <RIcon name="cog" size={22} />
      </button>
    </header>
  );
}

export function PhoneTabs({
  shell,
  module,
  section,
  onTools,
}: {
  shell: Shell;
  module: ModuleId;
  section: SectionId | null;
  onTools: () => void;
}) {
  return (
    <nav className="sidebar" aria-label="Sections">
      <button
        className={`nav-item ${module === 'home' ? 'active' : ''}`}
        onClick={() => shell.go('home')}
        aria-current={module === 'home' ? 'page' : undefined}
      >
        <Logo size={26} />
        <span>Home</span>
      </button>
      {SECTIONS.map((s) => (
        <button
          key={s.id}
          className={`nav-item ${section === s.id ? 'active' : ''}`}
          onClick={() => shell.openSection(s.id)}
          aria-current={section === s.id ? 'page' : undefined}
        >
          <SectionMark id={s.id} size={26} />
          <span>{s.label}</span>
        </button>
      ))}
      {/* A phone held sideways has no app bar: the tools and settings sit in the rail. */}
      <button className="nav-item rail-only" onClick={onTools} disabled={!section || !anyTools(toolsFor(module, section, shell.now, usualBarOf))}>
        <RIcon name="menu" size={24} />
        <span>Tools</span>
      </button>
      <button className="nav-item rail-only" onClick={() => shell.go('settings')}>
        <RIcon name="cog" size={24} />
        <span>Settings</span>
      </button>
    </nav>
  );
}

export function ToolsSheet({
  shell,
  section,
  module,
  onClose,
}: {
  shell: Shell;
  section: SectionId;
  module: ModuleId;
  onClose: () => void;
}) {
  const sec = SECTIONS.find((s) => s.id === section);
  if (!sec) return null;
  // Everything on a section's start page; elsewhere what applies to the screen.
  const { start, bar, more } = toolsFor(module, section, shell.now, usualBarOf);
  const groups: RibbonGroup[] = start ? start.groups : [{ label: 'On this screen', items: [...bar, ...more] }];
  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet" role="dialog" aria-label={`${sec.label} tools`} onClick={(e) => e.stopPropagation()}>
        <div className="sheet-grab" aria-hidden />
        <div className="sheet-head">
          <SectionMark id={sec.id} size={34} />
          <div>
            <strong>{sec.label}</strong>
            <span className="muted small">{sec.tagline}</span>
          </div>
        </div>
        <div className="sheet-body">
          {groups.map((g) => (
            <div key={g.label}>
              <div className="sheet-group">{g.label}</div>
              {g.items.flatMap((it) => it.menu ?? [it]).map((item) => {
                const current =
                  'module' in item.target && item.target.module === module;
                return (
                  <button
                    key={item.label}
                    className={`sheet-row ${current ? 'active' : ''}`}
                    onClick={() => {
                      onClose();
                      runTarget(shell, item.target, sectionFor(item, sec.id));
                    }}
                  >
                    <RIcon name={item.icon} size={28} />
                    <span className="sheet-row-text">
                      <strong>{item.label}</strong>
                      <span className="muted small">{item.hint}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          ))}
          {!start && (
            <div>
              <div className="sheet-group">Something else</div>
              <button
                className="sheet-row"
                onClick={() => {
                  onClose();
                  shell.go(sec.start, sec.id);
                }}
              >
                <SectionMark id={sec.id} size={28} />
                <span className="sheet-row-text">
                  <strong>Everything in {sec.label}</strong>
                  <span className="muted small">Go to its start page</span>
                </span>
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
