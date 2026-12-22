// The panes on the right of a game (notation, engine, book, database): stacked
// one above the other (the default) or as tabs, in the order the user chose.
// Drag a pane by the grip before its title to move it (or focus the title and
// press the arrow keys; a finger on the title scrolls, like anywhere else),
// drag the edge under a stacked pane to change its height, fold a
// stacked pane to its title, and take panes off the screen or bring them back
// from the Panes menu. Tabs or stacked is chosen in Settings. The choice is
// shared by every game (see shell/paneLayout.ts).

import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { PaneTab } from '../shell/pane';
import { DEFAULT_LAYOUT, PANE_LABEL, PANES, moveTo, nudge, setLayout, toggleHidden, toggleIn, withHeight, type PaneLayout } from '../shell/paneLayout';
import { Icon } from './Icon';

export interface PaneDef {
  /** False when the pane cannot be used (no book yet); it is then not listed. */
  available: boolean;
  body: () => ReactNode;
}

interface Props {
  layout: PaneLayout;
  defs: Record<PaneTab, PaneDef>;
  /** The panes on show, in order. */
  shown: PaneTab[];
  /** The pane in front when they are tabs. */
  activeTab: PaneTab;
  onActive: (p: PaneTab) => void;
}

export function PaneHost({ layout, defs, shown, activeTab, onActive }: Props) {
  const strip = useRef<HTMLDivElement>(null);
  const stack = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState<PaneTab | null>(null);
  const press = useRef<{ id: PaneTab; x: number; y: number; started: boolean } | null>(null);
  const swallow = useRef(false);
  const latest = useRef({ layout, shown });
  latest.current = { layout, shown };
  const [menu, setMenu] = useState(false);
  const menuBox = useRef<HTMLDivElement>(null);
  const stacked = layout.mode === 'stack';

  // Dragging: the pane follows the pointer along the row (tabs) or the column (stack).
  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const p = press.current;
      if (!p) return;
      if (!p.started) {
        if (Math.hypot(e.clientX - p.x, e.clientY - p.y) < 5) return;
        p.started = true;
        setDragging(p.id);
      }
      const { layout: l, shown: s } = latest.current;
      const box = l.mode === 'stack' ? stack.current : strip.current;
      if (!box) return;
      const horizontal = l.mode !== 'stack';
      const others = s.filter((x) => x !== p.id);
      let target = 0;
      for (const o of others) {
        const el = box.querySelector<HTMLElement>(`[data-pane-id="${o}"]`);
        if (!el) continue;
        const r = el.getBoundingClientRect();
        const centre = horizontal ? r.left + r.width / 2 : r.top + r.height / 2;
        if ((horizontal ? e.clientX : e.clientY) > centre) target++;
      }
      const rest = l.order.filter((x) => x !== p.id);
      const at = target < others.length ? rest.indexOf(others[target]) : rest.indexOf(others[others.length - 1]) + 1;
      const next = moveTo(l.order, p.id, at);
      if (next !== l.order) setLayout({ ...l, order: next });
    };
    const onUp = () => {
      const p = press.current;
      press.current = null;
      if (p?.started) {
        setDragging(null);
        // The click that ends the drag must not select the pane.
        swallow.current = true;
        setTimeout(() => (swallow.current = false), 0);
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, []);

  useEffect(() => {
    if (!menu) return;
    const close = (e: Event) => {
      if (e.type === 'keydown' ? (e as KeyboardEvent).key === 'Escape' : !menuBox.current?.contains(e.target as Node)) setMenu(false);
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', close);
    };
  }, [menu]);

  const down = (e: React.PointerEvent, id: PaneTab) => {
    if (e.button !== 0) return;
    press.current = { id, x: e.clientX, y: e.clientY, started: false };
  };
  /** Dragging the edge under a stacked pane gives it a height. */
  const startResize = (e: React.PointerEvent, id: PaneTab) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const section = (e.currentTarget as HTMLElement).closest('section') as HTMLElement;
    const startHeight = section.getBoundingClientRect().height;
    const y0 = e.clientY;
    const move = (ev: PointerEvent) => setLayout(withHeight(latest.current.layout, id, startHeight + ev.clientY - y0));
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };
  const arrows = (e: React.KeyboardEvent, id: PaneTab, prev: string, next: string) => {
    const by = e.key === prev ? -1 : e.key === next ? 1 : 0;
    if (!by) return;
    e.preventDefault();
    const order = nudge(layout, id, by, shown);
    if (order !== layout.order) setLayout({ ...layout, order });
  };

  const listed = layout.order.filter((p) => defs[p].available);
  const toolbar = (
    <div className="side-toolbar">
      {stacked ? (
        <span className="side-toolbar-title">Panes</span>
      ) : (
        <div className="pane-tabs" role="tablist" aria-label="Panes" ref={strip}>
          {shown.map((p) => (
            <button
              key={p}
              role="tab"
              data-pane-id={p}
              aria-selected={activeTab === p}
              className={`tab ${activeTab === p ? 'active' : ''} ${dragging === p ? 'dragging' : ''}`}
              onPointerDown={(e) => down(e, p)}
              onKeyDown={(e) => e.altKey && arrows(e, p, 'ArrowLeft', 'ArrowRight')}
              onClick={() => !swallow.current && onActive(p)}
              title="Drag to move; Alt and the arrow keys move it too"
            >
              {PANE_LABEL[p]}
            </button>
          ))}
        </div>
      )}
      <div className="side-toolbar-tools" ref={menuBox}>
        <button className={`icon-button ${menu ? 'active' : ''}`} onClick={() => setMenu((v) => !v)} aria-haspopup="menu" aria-expanded={menu} title="Choose the panes">
          <Icon name="layers" />
        </button>
        {menu && (
          <div className="pane-menu" role="menu">
            {listed.map((p) => (
              <label key={p} className="pane-menu-item" role="menuitemcheckbox" aria-checked={shown.includes(p)}>
                <input type="checkbox" checked={shown.includes(p)} onChange={() => setLayout(toggleHidden(layout, p, shown))} />
                {PANE_LABEL[p]}
              </label>
            ))}
            <button
              className="pane-menu-item link"
              role="menuitem"
              onClick={() => {
                setLayout(DEFAULT_LAYOUT);
                setMenu(false);
              }}
            >
              Reset the layout
            </button>
          </div>
        )}
      </div>
    </div>
  );

  if (!stacked) {
    return (
      <div className="panel side-pane">
        {toolbar}
        <div className="pane-body">{defs[activeTab].body()}</div>
      </div>
    );
  }

  return (
    <div className="side-stack" ref={stack}>
      {toolbar}
      {shown.map((p) => {
        const folded = layout.folded.includes(p);
        return (
          <section
            key={p}
            data-pane-id={p}
            className={`panel stack-pane ${folded ? 'folded' : ''} ${dragging === p ? 'dragging' : ''} pane-${p}`}
            aria-label={PANE_LABEL[p]}
            style={!folded && layout.heights[p] ? { flex: `0 0 ${layout.heights[p]}px` } : undefined}
          >
            <div
              className="stack-head"
              tabIndex={0}
              onKeyDown={(e) => e.target === e.currentTarget && arrows(e, p, 'ArrowUp', 'ArrowDown')}
              aria-label={`${PANE_LABEL[p]} pane. Drag the grip to move it, or use the up and down arrow keys.`}
            >
              <span className="pane-grip" title="Drag to move" onPointerDown={(e) => down(e, p)} aria-hidden>
                <Icon name="grip" />
              </span>
              <strong>{PANE_LABEL[p]}</strong>
              <span className="controls-gap" />
              <button
                className="icon-button"
                onClick={() => setLayout({ ...layout, folded: toggleIn(layout.folded, p) })}
                aria-expanded={!folded}
                aria-label={folded ? `Unfold the ${PANE_LABEL[p]} pane` : `Fold the ${PANE_LABEL[p]} pane`}
                title={folded ? 'Unfold' : 'Fold'}
              >
                <Icon name={folded ? 'chevron-down' : 'chevron-up'} />
              </button>
              {shown.length > 1 && (
                <button className="icon-button" onClick={() => setLayout(toggleHidden(layout, p, shown))} aria-label={`Hide the ${PANE_LABEL[p]} pane`} title="Hide">
                  <Icon name="x" />
                </button>
              )}
            </div>
            {!folded && <div className="pane-body">{defs[p].body()}</div>}
            {!folded && (
              <div
                className="pane-resize"
                role="separator"
                aria-orientation="horizontal"
                aria-label={`Change the height of the ${PANE_LABEL[p]} pane (drag, or use the up and down arrow keys; double-click to reset)`}
                tabIndex={0}
                onPointerDown={(e) => startResize(e, p)}
                onDoubleClick={() => setLayout(withHeight(layout, p, null))}
                onKeyDown={(e) => {
                  const by = e.key === 'ArrowUp' ? -24 : e.key === 'ArrowDown' ? 24 : 0;
                  if (!by) return;
                  e.preventDefault();
                  const h = (e.currentTarget.closest('section') as HTMLElement).getBoundingClientRect().height;
                  setLayout(withHeight(layout, p, h + by));
                }}
              />
            )}
          </section>
        );
      })}
    </div>
  );
}

export { PANES };
