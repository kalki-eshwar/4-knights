// Desktop: the top bar with the tabs, and under it one row: back, the four
// sections, and the tools of the one that is open. The row shows a few tools;
// all of them are in its More menu, where each can be pinned to the row.

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import type { ModuleId, Shell } from '../App';
import { usePref } from '../shell/prefs';
import { runTarget } from '../shell/run';
import { SECTIONS, type RibbonItem, type Section, type SectionId, type Target } from '../shell/sections';
import { pin, toolsOf, usePins, usualBar } from '../shell/toolbar';
import { RIcon } from './Art';
import { Icon } from './Icon';

interface Props {
  shell: Shell;
  module: ModuleId;
  section: SectionId | null;
  /** The tabs, drawn at the left of the bar. */
  tabBar: ReactNode;
}

const isCurrent = (target: Target, module: ModuleId): boolean => 'module' in target && target.module === module;

/** Calls `close` on a press outside `box` and on Escape, while `open`. */
function useDismiss(open: boolean, box: RefObject<HTMLElement | null>, close: () => void) {
  const latest = useRef(close);
  latest.current = close;
  useEffect(() => {
    if (!open) return;
    const on = (e: Event) => {
      if (e.type === 'keydown' ? (e as KeyboardEvent).key === 'Escape' : !box.current?.contains(e.target as Node)) latest.current();
    };
    document.addEventListener('pointerdown', on);
    document.addEventListener('keydown', on);
    return () => {
      document.removeEventListener('pointerdown', on);
      document.removeEventListener('keydown', on);
    };
  }, [open, box]);
}

export function TopBar({ shell, module, section, tabBar }: Props) {
  const { db } = shell;
  const open = SECTIONS.find((s) => s.id === section) ?? null;

  return (
    <header className={`topbar ${module === 'home' ? 'compact' : ''}`}>
      <div className="topbar-row">
        {tabBar}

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

        <button className={`icon-tool top-settings ${module === 'settings' ? 'active' : ''}`} onClick={() => shell.go('settings')} title="Settings" aria-label="Settings" aria-current={module === 'settings' ? 'page' : undefined}>
          <RIcon name="cog" size={20} />
        </button>
      </div>

      {module !== 'home' && (
        <div className="toolbar">
          <button className="tool back" disabled={!shell.back} onClick={() => shell.back?.go()} title={shell.back ? `Back to ${shell.back.label}` : 'Back'} aria-label={shell.back ? `Back to ${shell.back.label}` : 'Back'}>
            <Icon name="prev" size={16} />
          </button>
          <nav className="section-switch" aria-label="Sections">
            {SECTIONS.map((s) => (
              <button key={s.id} className={s.id === section ? 'active' : ''} aria-current={s.id === section ? 'true' : undefined} title={s.tagline} onClick={() => shell.openSection(s.id)}>
                {s.label}
              </button>
            ))}
          </nav>
          {open && <Tools key={open.id} shell={shell} section={open} module={module} />}
        </div>
      )}
    </header>
  );
}

/** One tool of the row, or a drop-down of them. */
function Tool({ item, shell, section, module }: { item: RibbonItem; shell: Shell; section: SectionId; module: ModuleId }) {
  const [menu, setMenu] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useDismiss(menu, box, () => setMenu(false));
  const annotating = usePref('annotate');
  const toggle = 'action' in item.target && item.target.action === 'annotate';
  const current = !item.menu && (isCurrent(item.target, module) || (toggle && annotating));
  return (
    <div className="tool-slot" ref={box}>
      <button
        className={`tool ${current ? 'active' : ''} ${menu ? 'open' : ''}`}
        onClick={() => (item.menu ? setMenu((v) => !v) : runTarget(shell, item.target, section))}
        title={item.hint}
        aria-current={current && !toggle ? 'page' : undefined}
        aria-pressed={toggle ? annotating : undefined}
        aria-haspopup={item.menu ? 'menu' : undefined}
        aria-expanded={item.menu ? menu : undefined}
      >
        <RIcon name={item.icon} size={18} />
        <span>{item.label}</span>
        {item.menu && <span className="caret" aria-hidden>▾</span>}
      </button>
      {item.menu && menu && (
        <div className="tool-menu" role="menu">
          {item.menu.map((entry) => (
            <button
              key={entry.label}
              role="menuitem"
              className="tool-menu-item"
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
 * The tools of a section. The row never scrolls: those that do not fit the
 * window are left to the More menu, which has every tool anyway, and come
 * back when the window is wider.
 */
function Tools({ shell, section, module }: { shell: Shell; section: Section; module: ModuleId }) {
  const pins = usePins();
  const tools = toolsOf(pins, section.id);
  const names = tools.map((t) => t.label).join('|');
  const bar = useRef<HTMLDivElement>(null);
  const more = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(tools.length);
  const [open, setOpen] = useState(false);
  const [width, setWidth] = useState(0);
  useDismiss(open, more, () => setOpen(false));

  // A new window width, or other tools, start again from "everything fits".
  useEffect(() => {
    const el = bar.current;
    if (!el) return;
    const watch = new ResizeObserver(() => setWidth(el.clientWidth));
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  useLayoutEffect(() => setShown(tools.length), [width, names, module]); // eslint-disable-line react-hooks/exhaustive-deps
  // Then tools leave from the end until the rest fits.
  useLayoutEffect(() => {
    const el = bar.current;
    const last = more.current;
    if (el && last && last.offsetLeft + last.offsetWidth > el.clientWidth + 1 && shown > 0) setShown(shown - 1);
  });

  const onBar = new Set(tools.map((t) => t.label));
  const hidden = tools.slice(shown);
  const run = (item: RibbonItem) => {
    setOpen(false);
    runTarget(shell, item.target, section.id);
  };
  const current = section.groups.flatMap((g) => g.items).find((i) => isCurrent(i.target, module));
  // The screen that is open is always on the bar, pinned or not, fitting or not.
  const visible = tools.slice(0, shown);
  if (current && !visible.some((t) => isCurrent(t.target, module))) visible.push(current);
  return (
    <div className="tools" ref={bar} role="toolbar" aria-label={`${section.label} tools`}>
      {visible.map((item) => (
        <Tool key={item.label} item={item} shell={shell} section={section.id} module={module} />
      ))}
      <div className="tool-slot" ref={more}>
        <button className={`tool ${open ? 'open' : ''}`} onClick={() => setOpen((v) => !v)} aria-haspopup="menu" aria-expanded={open} title={`Everything in ${section.label}`}>
          <RIcon name="menu" size={18} />
          <span>More</span>
          <span className="caret" aria-hidden>▾</span>
        </button>
        {open && (
          <div className="tool-menu all" role="menu" aria-label={`Everything in ${section.label}`}>
            <div className="tool-columns">
              {section.groups.map((g) => (
                <div key={g.label} className="tool-group">
                  <div className="tool-menu-head">{g.label}</div>
                  {g.items.map((item) => (
                    <div key={item.label}>
                      <div className="tool-row">
                        {item.menu ? (
                          <span className="tool-menu-item heading">
                            <RIcon name={item.icon} size={18} />
                            <span>{item.label}</span>
                          </span>
                        ) : (
                          <button role="menuitem" className={`tool-menu-item ${item === current ? 'active' : ''}`} title={item.hint} onClick={() => run(item)}>
                            <RIcon name={item.icon} size={18} />
                            <span>{item.label}</span>
                          </button>
                        )}
                        <button
                          className={`tool-pin ${onBar.has(item.label) ? 'on' : ''}`}
                          aria-pressed={onBar.has(item.label)}
                          aria-label={`Show ${item.label} on the bar`}
                          title={onBar.has(item.label) ? 'Take off the bar' : 'Put on the bar'}
                          onClick={() => pin(section.id, item.label)}
                        >
                          {onBar.has(item.label) ? '★' : '☆'}
                        </button>
                      </div>
                      {item.menu?.map((entry) => (
                        <button key={entry.label} role="menuitem" className="tool-menu-item entry" title={entry.hint} onClick={() => run(entry)}>
                          <span>{entry.label}</span>
                        </button>
                      ))}
                    </div>
                  ))}
                </div>
              ))}
            </div>
            <div className="tool-menu-foot">
              <span className="muted small">{hidden.length ? 'Some do not fit this window. ' : ''}★ shows on the bar.</span>
              {pins[section.id] && (
                <button className="link small" onClick={() => usualBar(section.id)}>
                  Usual tools
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
