// The parts of 4Knights that are chosen, not forced on anybody: databases,
// puzzles, engines and books. What there is, what is on this device, and
// what each costs to download.

import type { Offer } from '../updates';
import type { PuzzleSet } from './puzzleStore';

export type PartGroup = 'Databases' | 'Puzzles' | 'Engines' | 'Books';

export interface Part {
  id: string;
  group: PartGroup;
  name: string;
  about: string;
  /** Bytes to download. */
  size: number;
  installed: boolean;
  /** There is a newer version of what is installed. */
  update: boolean;
  /** It can be taken off this device from here. */
  removable: boolean;
  /** Ticked when the app asks for the first time. */
  suggested: boolean;
  /** What installs it: a published pack, or a set of puzzles. */
  offer?: Offer;
  set?: PuzzleSet;
}

export interface Have {
  offers: Offer[];
  /** Versions of the packs installed here, by id. */
  versions: Record<string, string>;
  /** The built-in databases that are here, by id. */
  databases: { id: string; name: string; about: string; installed: boolean }[];
  sets: PuzzleSet[];
  /** How many puzzles are here; null when none can be kept. */
  puzzles: number | null;
}

const GROUP: Record<Offer['kind'], PartGroup> = { games: 'Databases', database: 'Databases', book: 'Books', engine: 'Engines' };
const ORDER: PartGroup[] = ['Databases', 'Puzzles', 'Books', 'Engines'];

export function partsOf(h: Have): Part[] {
  const out: Part[] = h.offers.map((o) => {
    const db = o.kind === 'database' ? h.databases.find((d) => d.id === (o.database ?? o.id)) : undefined;
    const had = h.versions[o.id];
    const installed = db ? db.installed : had !== undefined;
    return {
      id: o.id,
      group: GROUP[o.kind],
      name: o.name,
      about: o.description,
      size: o.size,
      installed,
      update: installed && had !== undefined && had !== o.version,
      removable: !!db && db.installed,
      suggested: o.id === 'mcd',
      offer: o,
    };
  });
  // A database that is here stays on the list (to be removed) when it is not offered, or offline.
  for (const d of h.databases) {
    if (d.installed && !out.some((p) => p.offer?.kind === 'database' && (p.offer.database ?? p.id) === d.id)) {
      out.push({ id: d.id, group: 'Databases', name: d.name, about: d.about, size: 0, installed: true, update: false, removable: true, suggested: false });
    }
  }
  if (h.puzzles !== null) {
    if (h.puzzles > 0) {
      out.push({ id: 'puzzles', group: 'Puzzles', name: `${h.puzzles.toLocaleString('en')} puzzles`, about: 'By theme and rating, without the internet.', size: 0, installed: true, update: false, removable: true, suggested: false });
    } else {
      h.sets.forEach((s, i) =>
        out.push({ id: s.id, group: 'Puzzles', name: `${s.puzzles.toLocaleString('en')} puzzles`, about: 'By theme and rating, without the internet.', size: s.size, installed: false, update: false, removable: false, suggested: i === 0, set: s }),
      );
    }
  }
  return out.sort((a, b) => ORDER.indexOf(a.group) - ORDER.indexOf(b.group));
}

/** Ticks a part, or takes the tick away. Of the puzzle sets only one can be had, so one takes the place of another. */
export function pick(parts: Part[], picked: Set<string>, id: string): Set<string> {
  const next = new Set(picked);
  if (next.delete(id)) return next;
  if (parts.find((p) => p.id === id)?.set) for (const p of parts) if (p.set) next.delete(p.id);
  return next.add(id);
}

/** Whether to ask what to install: once, and only somebody who has none of it. */
export const shouldAsk = (asked: boolean, parts: Part[]): boolean => !asked && parts.some((p) => !p.installed && p.suggested) && !parts.some((p) => p.installed);
