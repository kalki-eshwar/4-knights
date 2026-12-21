// The tabs: Home first, then every screen and game that was opened. A tab
// closes with its x (or a middle click), moves when dragged, and shows a
// preview when the pointer rests on it. Tabs shrink to share the width
// instead of running off the edge.

import { useEffect, useRef, useState } from 'react';
import type { Shell } from '../App';
import { Diagram } from './Diagram';
import { Icon } from './Icon';
import { Logo } from './Logo';
import { RIcon } from './Art';
import { screenInfo } from '../shell/screens';
import { HOME_ID, tabTitle, type Tab } from '../shell/tabs';
import { TAGLINE } from '../logo';

interface Props {
  shell: Shell;
  tabs: Tab[];
  activeId: string;
  onActivate: (id: string) => void;
  onClose: (id: string) => void;
  onMove: (id: string, to: number) => void;
  onNew: () => void;
  /** Phones have no pointer to rest on a tab. */
  previews: boolean;
}

const resultText = (r: string) => (r === '1/2-1/2' ? '½-½' : r);

function Preview({ tab, shell }: { tab: Tab; shell: Shell }) {
  if (tab.kind === 'home') {
    return (
      <div className="tab-preview">
        <div className="preview-head">
          <Logo size={28} />
          <strong>{shell.info?.name ?? '4Knights'}</strong>
        </div>
        <p className="muted small">{TAGLINE}</p>
      </div>
    );
  }
  if (tab.kind === 'screen') {
    const info = screenInfo(tab.module ?? '');
    return (
      <div className="tab-preview">
        <strong>{info.label}</strong>
        {info.hint && <p className="muted small">{info.hint}</p>}
      </div>
    );
  }
  const header = tab.snap?.header ?? tab.line?.header;
  const fen = tab.snap?.fen ?? tab.line?.startFen ?? '';
  const meta = header
    ? [header.event, header.site, header.date, header.round && `Round ${header.round}`, header.eco].filter((x) => x && !/^[?.\s]*$/.test(x)).join(' · ')
    : '';
  const plies = tab.snap?.plies ?? 0;
  const at = tab.snap ? tab.snap.tree.nodes[tab.snap.cur] : null;
  return (
    <div className="tab-preview game">
      {fen && <Diagram fen={fen} size={150} orientation={tab.snap?.orientation ?? tab.line?.orientation ?? 'w'} />}
      <div className="preview-text">
        <strong>{tabTitle(tab, (m) => screenInfo(m).label)}</strong>
        {header && (
          <span className="muted small">
            {resultText(header.result)}
            {header.white_elo || header.black_elo ? ` · ${header.white_elo ?? '?'} / ${header.black_elo ?? '?'}` : ''}
          </span>
        )}
        {meta && <span className="muted small">{meta}</span>}
        <span className="muted small">
          {plies > 0 ? `${Math.ceil(plies / 2)} moves` : 'No moves yet'}
          {at?.move ? ` · at ${at.move.san}` : ''}
        </span>
        {tab.list && tab.list.index >= 0 && (
          <span className="muted small">
            Game {(tab.list.index + 1).toLocaleString()} of {(tab.list.total ?? tab.list.ids?.length ?? 0).toLocaleString()}
          </span>
        )}
      </div>
    </div>
  );
}

export function TabBar({ shell, tabs, activeId, onActivate, onClose, onMove, onNew, previews }: Props) {
  const strip = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const press = useRef<{ id: string; x: number; y: number; started: boolean } | null>(null);
  const swallow = useRef(false);
  const latest = useRef({ tabs, onMove });
  latest.current = { tabs, onMove };
  const [peek, setPeek] = useState<{ id: string; left: number; top: number } | null>(null);
  const hoverTimer = useRef<number | undefined>(undefined);

  useEffect(() => {
    const onMoveEvent = (e: PointerEvent) => {
      const p = press.current;
      if (!p) return;
      if (!p.started) {
        if (Math.hypot(e.clientX - p.x, e.clientY - p.y) < 6) return;
        p.started = true;
        setDragging(p.id);
        setPeek(null);
      }
      const box = strip.current;
      if (!box) return;
      let to = 0;
      for (const t of latest.current.tabs) {
        if (t.id === p.id) continue;
        const el = box.querySelector<HTMLElement>(`[data-tab-id="${CSS.escape(t.id)}"]`);
        if (!el) continue;
        const r = el.getBoundingClientRect();
        if (e.clientX > r.left + r.width / 2) to++;
      }
      latest.current.onMove(p.id, to);
    };
    const onUp = () => {
      const p = press.current;
      press.current = null;
      if (p?.started) {
        setDragging(null);
        swallow.current = true;
        setTimeout(() => (swallow.current = false), 0);
      }
    };
    window.addEventListener('pointermove', onMoveEvent);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointermove', onMoveEvent);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, []);

  useEffect(() => () => window.clearTimeout(hoverTimer.current), []);
  // The tab in front is always in view, even when there are more tabs than room.
  useEffect(() => {
    strip.current?.querySelector<HTMLElement>(`[data-tab-id="${CSS.escape(activeId)}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activeId, tabs.length]);
  // A preview of a tab that has gone is not left on screen.
  useEffect(() => {
    if (peek && !tabs.some((t) => t.id === peek.id)) setPeek(null);
  }, [tabs, peek]);

  const rest = (e: React.MouseEvent, id: string) => {
    if (!previews) return;
    const r = e.currentTarget.getBoundingClientRect();
    window.clearTimeout(hoverTimer.current);
    hoverTimer.current = window.setTimeout(() => setPeek({ id, left: Math.max(8, Math.min(r.left, window.innerWidth - 356)), top: r.bottom + 6 }), 350);
  };
  const leave = () => {
    window.clearTimeout(hoverTimer.current);
    setPeek(null);
  };

  const peeked = peek ? tabs.find((t) => t.id === peek.id) : null;
  return (
    <div className="tab-bar">
      <div className="tab-strip" role="tablist" aria-label="Open tabs" ref={strip} onMouseLeave={leave}>
        {tabs.map((t) => {
          const home = t.id === HOME_ID;
          const label = home ? (shell.info?.name ?? '4Knights') : tabTitle(t, (m) => screenInfo(m).label);
          const active = t.id === activeId;
          return (
            <div
              key={t.id}
              data-tab-id={t.id}
              role="tab"
              tabIndex={0}
              aria-selected={active}
              className={`tab-item ${active ? 'active' : ''} ${home ? 'home' : ''} ${dragging === t.id ? 'dragging' : ''}`}
              title={previews ? undefined : label}
              onPointerDown={(e) => {
                if (e.button === 1) e.preventDefault();
                if (e.button === 0 && !home && !(e.target as HTMLElement).closest('.tab-close')) press.current = { id: t.id, x: e.clientX, y: e.clientY, started: false };
              }}
              onAuxClick={(e) => {
                if (e.button === 1 && !home) {
                  e.preventDefault();
                  onClose(t.id);
                }
              }}
              onClick={() => !swallow.current && onActivate(t.id)}
              onMouseEnter={(e) => !dragging && rest(e, t.id)}
              onMouseDown={leave}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onActivate(t.id);
                } else if (e.key === 'Delete' && !home) onClose(t.id);
              }}
            >
              {home ? <Logo size={22} /> : t.kind === 'game' ? <Icon name="board" size={16} /> : <RIcon name="layers" size={16} />}
              <span className="tab-title">{label}</span>
              {!home && (
                <button
                  className="tab-close"
                  aria-label={`Close ${label}`}
                  title="Close"
                  tabIndex={-1}
                  onClick={(e) => {
                    e.stopPropagation();
                    onClose(t.id);
                  }}
                >
                  <Icon name="x" size={12} />
                </button>
              )}
            </div>
          );
        })}
      </div>
      <button className="tab-new" onClick={onNew} aria-label="New board in a new tab" title="New board in a new tab">
        <Icon name="plus" size={16} />
      </button>
      {peek && peeked && !dragging && (
        <div className="tab-peek" style={{ left: peek.left, top: peek.top }} role="tooltip">
          <Preview tab={peeked} shell={shell} />
        </div>
      )}
    </div>
  );
}
