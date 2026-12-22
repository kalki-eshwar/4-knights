// The user's opening repertoire: lines they play as White and as Black,
// kept in local storage, with how well each has been learned.

import { useSyncExternalStore } from 'react';
import { storageGet, storageSet } from './chess';
import { practised, type Learned } from './shell/schedule';
import type { Color, MoveJson } from './types';

export interface RepLine extends Learned {
  id: string;
  name: string;
  /** The side the user plays. */
  color: Color;
  moves: MoveJson[];
}

let lines: RepLine[] = storageGet<RepLine[]>('sq.repertoire', []);
const listeners = new Set<() => void>();

function set(next: RepLine[]) {
  lines = next;
  storageSet('sq.repertoire', lines);
  listeners.forEach((l) => l());
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export function useRepertoire() {
  const all = useSyncExternalStore(subscribe, () => lines);
  return {
    lines: all,
    /** Adds a line; the answer is its id. */
    add(name: string, color: Color, moves: MoveJson[]): string {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      set([...lines, { id, name, color, moves, tries: 0, correct: 0 }]);
      return id;
    },
    /** Takes a line out; the answer puts it back where it was. */
    remove(id: string): () => void {
      const at = lines.findIndex((l) => l.id === id);
      const gone = lines[at];
      set(lines.filter((l) => l.id !== id));
      return () => {
        if (gone && !lines.some((l) => l.id === id)) set([...lines.slice(0, at), gone, ...lines.slice(at)]);
      };
    },
    record(id: string, clean: boolean) {
      set(lines.map((l) => (l.id === id ? practised(l, clean) : l)));
    },
  };
}

let wanted: string | null = null;
/** The line the trainer starts with when it is opened next, due or not. */
export const practiseFirst = (id: string) => void (wanted = id);
/** That line, for the screen that opens now: React may ask twice while it does, so it is forgotten a moment later. */
export function takeWanted(): RepLine | null {
  const id = wanted;
  if (id === null) return null;
  setTimeout(() => {
    if (wanted === id) wanted = null;
  });
  return lines.find((l) => l.id === id) ?? null;
}

/** Moves in the usual written form: "1. e4 e5 2. Nf3". */
export function writeMoves(moves: { san: string }[]): string {
  return moves.map((m, i) => (i % 2 === 0 ? `${i / 2 + 1}. ${m.san}` : m.san)).join(' ');
}
