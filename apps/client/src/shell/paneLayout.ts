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
}

export const DEFAULT_LAYOUT: PaneLayout = { mode: 'tabs', order: [...PANES], hidden: [], folded: [] };

const isPane = (x: unknown): x is PaneTab => PANES.includes(x as PaneTab);
const panes = (x: unknown): PaneTab[] => (Array.isArray(x) ? [...new Set(x.filter(isPane))] : []);

/** A stored layout made sound: every pane once, at least one shown. */
export function cleanLayout(raw: unknown): PaneLayout {
  const r = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  const given = panes(r.order);
  const order = [...given, ...PANES.filter((p) => !given.includes(p))];
  let hidden = panes(r.hidden);
  if (hidden.length >= order.length) hidden = [];
  return { mode: r.mode === 'stack' ? 'stack' : 'tabs', order, hidden, folded: panes(r.folded).filter((p) => !hidden.includes(p)) };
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
