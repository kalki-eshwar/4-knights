// Desktop: the top bar with the section tabs, and the ribbon of tools for
// the open section.

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ModuleId, Shell } from '../App';
import { runTarget } from '../shell/run';
import { SECTIONS, type RibbonGroup, type RibbonItem, type SectionId, type Target } from '../shell/sections';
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

      {open && <Ribbon key={open.id} shell={shell} groups={open.groups} section={open.id} label={`${open.label} tools`} module={module} soon={soon} />}
    </header>
  );
}

/** One ribbon button: large (icon over label), small (icon beside label) or a drop-down. */
function RibbonButton({
  item,
  shell,
  section,
  module,
  soon,
}: {
  item: RibbonItem;
  shell: Shell;
  section: SectionId;
  module: ModuleId;
  soon: string | null;
}) {
  const [menu, setMenu] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) return;
    const close = (e: Event) => {
      if (e.type === 'keydown' ? (e as KeyboardEvent).key === 'Escape' : !box.current?.contains(e.target as Node)) setMenu(false);
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', close);
    };
  }, [menu]);

  const planned = 'soon' in item.target;
  const current = !item.menu && isCurrent(item.target, module, soon);
  const size = item.small ? 'small' : 'large';
  return (
    <div className={`ribbon-slot ${size}`} ref={box}>
      <button
        className={`ribbon-button ${size} ${current ? 'active' : ''} ${planned ? 'planned' : ''} ${menu ? 'open' : ''}`}
        onClick={() => (item.menu ? setMenu((v) => !v) : runTarget(shell, item.target, section))}
        title={planned ? `${item.hint} (not built yet)` : item.hint}
        aria-current={current ? 'page' : undefined}
        aria-haspopup={item.menu ? 'menu' : undefined}
        aria-expanded={item.menu ? menu : undefined}
      >
        <RIcon name={item.icon} size={item.small ? 18 : 28} />
        <span>{item.label}</span>
        {item.menu && <span className="caret" aria-hidden>▾</span>}
      </button>
      {item.menu && menu && (
        <div className="ribbon-menu" role="menu">
          {item.menu.map((entry) => (
            <button
              key={entry.label}
              role="menuitem"
              className="ribbon-menu-item"
              title={entry.hint}
              onClick={() => {
                setMenu(false);
                runTarget(shell, entry.target, section);
              }}
            >
              <RIcon name={entry.icon} size={18} />
              <span>{entry.label}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * The ribbon never scrolls. The groups that do not fit the window go into
 * a "More" menu at the end, and come back when the window is wider.
 */
function Ribbon({
  shell,
  groups,
  section,
  label,
  module,
  soon,
}: {
  shell: Shell;
  groups: RibbonGroup[];
  section: SectionId;
  label: string;
  module: ModuleId;
  soon: string | null;
}) {
  const bar = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(groups.length);
  const [more, setMore] = useState(false);
  const [width, setWidth] = useState(0);

  // A new window width starts again from "everything fits".
  useEffect(() => {
    const el = bar.current;
    if (!el) return;
    const watch = new ResizeObserver(() => setWidth(el.clientWidth));
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  useLayoutEffect(() => setShown(groups.length), [width, groups]);
  // Then groups leave from the end until the rest fits.
  useLayoutEffect(() => {
    const el = bar.current;
    if (el && el.scrollWidth > el.clientWidth + 1 && shown > 1) setShown(shown - 1);
  });
  useEffect(() => {
    if (!more) return;
    const close = (e: Event) => {
      if (e.type === 'keydown' ? (e as KeyboardEvent).key === 'Escape' : !(e.target as HTMLElement).closest('.ribbon-more')) setMore(false);
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', close);
    };
  }, [more]);

  const rest = groups.slice(shown);
  return (
    <div className="ribbon" ref={bar} role="toolbar" aria-label={label}>
      {groups.slice(0, shown).map((g) => (
        <div className="ribbon-group" key={g.label}>
          <div className="ribbon-items">
            {g.items.map((item) => (
              <RibbonButton key={item.label} item={item} shell={shell} section={section} module={module} soon={soon} />
            ))}
          </div>
          <div className="ribbon-group-label">{g.label}</div>
        </div>
      ))}
      {rest.length > 0 && (
        <div className="ribbon-group ribbon-more">
          <div className="ribbon-items">
            <div className="ribbon-slot large">
              <button className={`ribbon-button large ${more ? 'open' : ''}`} onClick={() => setMore((v) => !v)} aria-haspopup="menu" aria-expanded={more}>
                <RIcon name="menu" size={28} />
                <span>More <span aria-hidden>▾</span></span>
              </button>
              {more && (
                <div className="ribbon-menu wide" role="menu">
                  {rest.map((g) => (
                    <div key={g.label}>
                      <div className="ribbon-menu-head">{g.label}</div>
                      {g.items
                        .flatMap((it) => it.menu ?? [it])
                        .map((entry) => (
                          <button
                            key={entry.label}
                            role="menuitem"
                            className="ribbon-menu-item"
                            title={entry.hint}
                            onClick={() => {
                              setMore(false);
                              runTarget(shell, entry.target, section);
                            }}
                          >
                            <RIcon name={entry.icon} size={18} />
                            <span>{entry.label}</span>
                          </button>
                        ))}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
          <div className="ribbon-group-label">More</div>
        </div>
      )}
    </div>
  );
}
