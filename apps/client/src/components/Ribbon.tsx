// Desktop: the top bar with back and the tabs, and under it the ribbon of tools
// for the page that is open (see shell/ribbon.ts).

import { AccountButton } from './AccountButton';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import type { ModuleId, Shell } from '../App';
import { usePref } from '../shell/prefs';
import type { RibbonGroup, RibbonItem } from '../shell/ribbon';
import { runTarget } from '../shell/run';
import type { SectionId } from '../shell/sections';
import { RIcon } from './Art';
import { Icon } from './Icon';
import { usePlaces } from '../shell/cloud/where';

interface Props {
  shell: Shell;
  module: ModuleId;
  section: SectionId | null;
  groups: RibbonGroup[];
  /** The tabs, drawn at the left of the bar. */
  tabBar: ReactNode;
}

const isCurrent = (item: RibbonItem, module: ModuleId): boolean => !item.menu && 'module' in item.target && item.target.module === module;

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

export function TopBar({ shell, module, section, groups, tabBar }: Props) {
  const { db } = shell;
  const places = usePlaces();
  const known = db && shell.known.find((d) => d.path === db.path);
  const inCloud = !!known && places.of(known) !== 'here';
  const back = shell.back ? `Back to ${shell.back.label}` : 'Back';
  return (
    <header className="topbar">
      <div className="topbar-row">
        <button className="back-button" disabled={!shell.back} onClick={() => shell.back?.go()} title={back} aria-label={back}>
          <Icon name="prev" size={16} />
        </button>
        {tabBar}

        <button className="db-chip" onClick={() => shell.go('database', 'database')} title={db ? `${db.path}\n${inCloud ? 'Kept in your cloud' : 'On this device only'}` : undefined}>
          <RIcon name={db && inCloud ? 'cloud' : 'database'} size={18} />
          {db ? (
            <span>
              <strong>{db.name}</strong> <span className="muted">{db.games.toLocaleString()}</span>
            </span>
          ) : (
            <span className="muted">No database</span>
          )}
        </button>

        <AccountButton shell={shell} className="icon-tool top-settings" size={20} />
        <button className={`icon-tool top-settings ${module === 'settings' ? 'active' : ''}`} onClick={() => shell.go('settings')} title="Settings" aria-label="Settings" aria-current={module === 'settings' ? 'page' : undefined}>
          <RIcon name="cog" size={20} />
        </button>
      </div>
      {section && groups.length > 0 && <Ribbon shell={shell} groups={groups} section={section} module={module} />}
    </header>
  );
}

function MenuItems({ items, run }: { items: RibbonItem[]; run: (item: RibbonItem) => void }) {
  return (
    <>
      {items.map((entry) => (
        <button key={entry.label} role="menuitem" className="ribbon-menu-item" title={entry.hint} disabled={entry.disabled} onClick={() => run(entry)}>
          <RIcon name={entry.icon} size={18} />
          <span>{entry.label}</span>
        </button>
      ))}
    </>
  );
}

/** One button: large (icon over label), small (icon beside label) or a drop-down. */
function RibbonButton({ item, module, run }: { item: RibbonItem; module: ModuleId; run: (item: RibbonItem) => void }) {
  const [menu, setMenu] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useDismiss(menu, box, () => setMenu(false));
  const annotating = usePref('annotate');
  const toggle = 'action' in item.target && item.target.action === 'annotate';
  const here = isCurrent(item, module);
  const size = item.small ? 'small' : 'large';
  return (
    <div className={`ribbon-slot ${size}`} ref={box}>
      <button
        className={`ribbon-button ${size} ${here || (toggle && annotating) ? 'active' : ''} ${menu ? 'open' : ''}`}
        onClick={() => (item.menu ? setMenu((v) => !v) : run(item))}
        disabled={item.disabled}
        title={item.hint}
        aria-current={here ? 'page' : undefined}
        aria-pressed={toggle ? annotating : undefined}
        aria-haspopup={item.menu ? 'menu' : undefined}
        aria-expanded={item.menu ? menu : undefined}
      >
        <RIcon name={item.icon} size={item.small ? 18 : 28} />
        <span>{item.label}</span>
        {item.menu && <span className="caret" aria-hidden>▾</span>}
      </button>
      {item.menu && menu && (
        <div className="ribbon-menu" role="menu" aria-label={item.label}>
          <MenuItems
            items={item.menu}
            run={(entry) => {
              setMenu(false);
              run(entry);
            }}
          />
        </div>
      )}
    </div>
  );
}

/**
 * The ribbon never scrolls. The groups that do not fit the window go into
 * a "More" menu at the end, and come back when the window is wider.
 */
function Ribbon({ shell, groups, section, module }: { shell: Shell; groups: RibbonGroup[]; section: SectionId; module: ModuleId }) {
  const bar = useRef<HTMLDivElement>(null);
  const moreBox = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(groups.length);
  const [more, setMore] = useState(false);
  const [width, setWidth] = useState(0);
  const names = groups.map((g) => `${g.label}:${g.items.length}`).join('|');
  useDismiss(more, moreBox, () => setMore(false));

  // A new window width, or other tools, start again from "everything fits".
  useEffect(() => {
    const el = bar.current;
    if (!el) return;
    const watch = new ResizeObserver(() => setWidth(el.clientWidth));
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  useLayoutEffect(() => {
    setShown(groups.length);
    setMore(false);
  }, [width, names, module]); // eslint-disable-line react-hooks/exhaustive-deps
  // Then groups leave from the end until the rest fits.
  useLayoutEffect(() => {
    const el = bar.current;
    const last = el?.lastElementChild as HTMLElement | null | undefined;
    if (el && last && last.offsetLeft + last.offsetWidth > el.clientWidth + 1 && shown > 1) setShown(shown - 1);
  });

  const run = (item: RibbonItem) => runTarget(shell, item.target, section);
  const rest = groups.slice(shown);
  return (
    <div className="ribbon" ref={bar} role="toolbar" aria-label="Tools">
      {groups.slice(0, shown).map((g) => (
        <div className="ribbon-group" key={g.label} role="group" aria-label={g.label}>
          <div className="ribbon-items">
            {g.items.map((item) => (
              <RibbonButton key={item.label} item={item} module={module} run={run} />
            ))}
          </div>
          <div className="ribbon-group-label" aria-hidden>{g.label}</div>
        </div>
      ))}
      {rest.length > 0 && (
        <div className="ribbon-group">
          <div className="ribbon-items">
            <div className="ribbon-slot large" ref={moreBox}>
              <button className={`ribbon-button large ${more ? 'open' : ''}`} onClick={() => setMore((v) => !v)} aria-haspopup="menu" aria-expanded={more}>
                <RIcon name="menu" size={28} />
                <span>
                  More <span aria-hidden>▾</span>
                </span>
              </button>
              {more && (
                <div className="ribbon-menu wide" role="menu" aria-label="More tools">
                  {rest.map((g) => (
                    <div key={g.label}>
                      <div className="ribbon-menu-head">{g.label}</div>
                      <MenuItems
                        items={g.items.flatMap((i) => (i.disabled ? [i] : (i.menu ?? [i])))}
                        run={(entry) => {
                          setMore(false);
                          run(entry);
                        }}
                      />
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
          <div className="ribbon-group-label" aria-hidden>More</div>
        </div>
      )}
    </div>
  );
}
