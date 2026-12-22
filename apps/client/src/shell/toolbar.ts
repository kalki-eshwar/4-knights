// The tools on the bar of a section's start page: a few to begin with, then
// whichever the user pinned there from the More menu.

import { useSyncExternalStore } from 'react';
import { storageGet, storageSet } from '../chess';
import { SECTIONS, type RibbonItem, type SectionId } from './sections';

const KEY = 'sq.toolbar';
type Pins = Partial<Record<SectionId, string[]>>;

const itemsOf = (id: SectionId): RibbonItem[] => SECTIONS.find((s) => s.id === id)?.groups.flatMap((g) => g.items) ?? [];

/** The usual tools of a section, by name. */
export const usualTools = (id: SectionId): string[] =>
  itemsOf(id)
    .filter((i) => i.main)
    .map((i) => i.label);

/** Tools that have been given another name, so a pin of the old one stays. */
const RENAMED: Record<string, string> = {
  Cloud: 'Cloud analysis',
  Books: 'Opening books',
  ECO: 'Opening codes',
  'Player dossier': 'Players',
  'Lichess and Chess.com': 'Games from the internet',
  Reference: 'Reference databases',
};

/** Stored pins made sound: only tools that exist, each once. An empty bar is a choice too. */
export function cleanPins(raw: unknown): Pins {
  const out: Pins = {};
  if (typeof raw !== 'object' || raw === null) return out;
  for (const s of SECTIONS) {
    const list = (raw as Record<string, unknown>)[s.id];
    if (!Array.isArray(list)) continue;
    const there = new Set(itemsOf(s.id).map((i) => i.label));
    out[s.id] = [...new Set(list.map((x) => (typeof x === 'string' && !there.has(x) ? RENAMED[x] : x)).filter((x): x is string => typeof x === 'string' && there.has(x)))];
  }
  return out;
}

/** `pins` with a tool put on the bar of a section (at the end) or taken off it. */
export function togglePin(pins: Pins, id: SectionId, label: string): Pins {
  const now = pins[id] ?? usualTools(id);
  return { ...pins, [id]: now.includes(label) ? now.filter((l) => l !== label) : [...now, label] };
}

/** The usual tools, for where there is no bar to pin to (phones). */
export const usualBarOf = (id: SectionId): RibbonItem[] => toolsOf({}, id);

/** The tools on the bar, in order. */
export function toolsOf(pins: Pins, id: SectionId): RibbonItem[] {
  const all = itemsOf(id);
  return (pins[id] ?? usualTools(id)).flatMap((l) => all.find((i) => i.label === l) ?? []);
}

let pins: Pins | null = null;
const listeners = new Set<() => void>();
const get = () => (pins ??= cleanPins(storageGet<unknown>(KEY, null)));
function set(next: Pins) {
  pins = next;
  storageSet(KEY, next);
  listeners.forEach((l) => l());
}

export const usePins = (): Pins =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    get,
  );
export const pin = (id: SectionId, label: string) => set(togglePin(get(), id, label));
export const usualBar = (id: SectionId) => {
  const { [id]: _, ...rest } = get();
  set(rest);
};
