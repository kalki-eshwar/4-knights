// How the panes on the right of a game are laid out: which are shown, in what
// order, as tabs or stacked one above the other, and which are folded away.
// One choice for every game tab, kept on this device.

import { useSyncExternalStore } from 'react';
import { storageGet, storageSet } from '../chess';
import type { PaneTab } from './pane';

export const PANES: readonly PaneTab[] = ['notation', 'engine', 'book', 'database'];
export const PANE_LABEL: Record<PaneTab, string> = { notation: 'Notation', engine: 'Engine', book: 'Book', database: 'Database' };

export interface PaneLayout {
  mode: 'tabs' | 'stack';
  /** Every pane, in the order shown. */
  order: PaneTab[];
  /** Panes taken off the screen (the Panes menu brings them back). */
  hidden: PaneTab[];
  /** Stacked panes folded to their title. */
  folded: PaneTab[];
  /** Width of the column of panes next to the board, in pixels. */
  sideWidth: number;
  /** Heights the user gave stacked panes, in pixels; the others share what is left. */
  heights: Partial<Record<PaneTab, number>>;
}

export const SIDE_MIN = 300;
export const SIDE_MAX = 1000;
export const PANE_MIN = 90;
export const DEFAULT_SIDE = 440;

export const DEFAULT_LAYOUT: PaneLayout = { mode: 'stack', order: [...PANES], hidden: [], folded: [], sideWidth: DEFAULT_SIDE, heights: {} };

const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));
const size = (x: unknown, lo: number, hi: number): number | null => (typeof x === 'number' && Number.isFinite(x) ? clamp(Math.round(x), lo, hi) : null);

const isPane = (x: unknown): x is PaneTab => PANES.includes(x as PaneTab);
const panes = (x: unknown): PaneTab[] => (Array.isArray(x) ? [...new Set(x.filter(isPane))] : []);

/** A stored layout made sound: every pane once, at least one shown. */
export function cleanLayout(raw: unknown): PaneLayout {
  const r = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  const given = panes(r.order);
  const order = [...given, ...PANES.filter((p) => !given.includes(p))];
  let hidden = panes(r.hidden);
  if (hidden.length >= order.length) hidden = [];
  const heights: PaneLayout['heights'] = {};
  const given_h = typeof r.heights === 'object' && r.heights !== null ? (r.heights as Record<string, unknown>) : {};
  for (const p of PANES) {
    const h = size(given_h[p], PANE_MIN, 3000);
    if (h !== null) heights[p] = h;
  }
  return {
    mode: r.mode === 'tabs' ? 'tabs' : 'stack',
    order,
    hidden,
    folded: panes(r.folded).filter((p) => !hidden.includes(p)),
    sideWidth: size(r.sideWidth, SIDE_MIN, SIDE_MAX) ?? DEFAULT_SIDE,
    heights,
  };
}

/** The layout with the side column given a width, kept within bounds. */
export const withSideWidth = (l: PaneLayout, width: number): PaneLayout => ({ ...l, sideWidth: clamp(Math.round(width), SIDE_MIN, SIDE_MAX) });

/** The layout with a stacked pane given a height (null: back to its share of the room). */
export function withHeight(l: PaneLayout, id: PaneTab, height: number | null): PaneLayout {
  const heights = { ...l.heights };
  if (height === null) delete heights[id];
  else heights[id] = clamp(Math.round(height), PANE_MIN, 3000);
  return { ...l, heights };
}

/** The panes on show, in order; `available` leaves out the ones that cannot be used (a book needs a book). */
export function shownPanes(l: PaneLayout, available: (p: PaneTab) => boolean = () => true): PaneTab[] {
  const list = l.order.filter((p) => !l.hidden.includes(p) && available(p));
  return list.length ? list : (['notation'] as PaneTab[]);
}

/** `id` moved to position `to` of the order (clamped). */
export function moveTo(order: PaneTab[], id: PaneTab, to: number): PaneTab[] {
  const from = order.indexOf(id);
  if (from < 0) return order;
  const rest = order.filter((p) => p !== id);
  const at = Math.max(0, Math.min(rest.length, to));
  if (at === from) return order;
  rest.splice(at, 0, id);
  return rest;
}

/** `id` moved one place earlier (-1) or later (1) among the panes that are shown. */
export function nudge(l: PaneLayout, id: PaneTab, by: -1 | 1, shown: PaneTab[]): PaneTab[] {
  const at = shown.indexOf(id);
  const other = shown[at + by];
  if (at < 0 || other === undefined) return l.order;
  return moveTo(l.order, id, l.order.indexOf(other));
}

export function toggleIn(list: PaneTab[], id: PaneTab): PaneTab[] {
  return list.includes(id) ? list.filter((p) => p !== id) : [...list, id];
}

/** Hides `id`, unless it is the last one shown; shows it again if it was hidden. */
export function toggleHidden(l: PaneLayout, id: PaneTab, shown: PaneTab[]): PaneLayout {
  if (l.hidden.includes(id)) return { ...l, hidden: l.hidden.filter((p) => p !== id) };
  if (shown.length <= 1 && shown[0] === id) return l;
  return { ...l, hidden: [...l.hidden, id], folded: l.folded.filter((p) => p !== id) };
}

// -------------------------------------------------------------- the store

let layout: PaneLayout = cleanLayout(storageGet<unknown>('sq.panes', DEFAULT_LAYOUT));
const listeners = new Set<() => void>();

export function setLayout(next: PaneLayout) {
  layout = cleanLayout(next);
  storageSet('sq.panes', layout);
  listeners.forEach((l) => l());
}

export const usePaneLayout = (): PaneLayout =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => layout,
  );
