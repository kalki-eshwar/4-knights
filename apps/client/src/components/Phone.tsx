// Phones: a slim app bar, tabs along the bottom and a sheet of tools. The
// ribbon is a desktop idea; here the same tools are large rows you can hit
// with a thumb.

import type { ModuleId, Shell } from '../App';
import { runTarget } from '../shell/run';
import { SECTIONS, type SectionId } from '../shell/sections';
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
      {sec && (
        <button className="phone-tool" onClick={onTools} aria-label={`${sec.label} tools`}>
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
          onClick={() => shell.go(s.start, s.id)}
          aria-current={section === s.id ? 'page' : undefined}
        >
          <SectionMark id={s.id} size={26} />
          <span>{s.label}</span>
        </button>
      ))}
      {/* A phone held sideways has no app bar: the tools and settings sit in the rail. */}
      <button className="nav-item rail-only" onClick={onTools} disabled={!section}>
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
  soon,
  module,
  onClose,
}: {
  shell: Shell;
  section: SectionId;
  soon: string | null;
  module: ModuleId;
  onClose: () => void;
}) {
  const sec = SECTIONS.find((s) => s.id === section);
  if (!sec) return null;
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
          {sec.groups.map((g) => (
            <div key={g.label}>
              <div className="sheet-group">{g.label}</div>
              {g.items.flatMap((it) => it.menu ?? [it]).map((item) => {
                const planned = 'soon' in item.target;
                const current =
                  ('module' in item.target && item.target.module === module) ||
                  ('soon' in item.target && module === 'soon' && item.target.soon === soon);
                return (
                  <button
                    key={item.label}
                    className={`sheet-row ${planned ? 'planned' : ''} ${current ? 'active' : ''}`}
                    onClick={() => {
                      onClose();
                      runTarget(shell, item.target, sec.id);
                    }}
                  >
                    <RIcon name={item.icon} size={28} />
                    <span className="sheet-row-text">
                      <strong>{item.label}</strong>
                      <span className="muted small">{item.hint}</span>
                    </span>
                    {planned && <span className="tag">Soon</span>}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
