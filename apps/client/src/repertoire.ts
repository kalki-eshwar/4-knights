// The user's opening repertoire: lines they play as White and as Black,
// kept in local storage, with how well each has been learned.

import { useSyncExternalStore } from 'react';
import { storageGet, storageSet } from './chess';
import type { Color, MoveJson } from './types';

export interface RepLine {
  id: string;
  name: string;
  /** The side the user plays. */
  color: Color;
  moves: MoveJson[];
  tries: number;
  correct: number;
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
    add(name: string, color: Color, moves: MoveJson[]) {
      set([...lines, { id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, name, color, moves, tries: 0, correct: 0 }]);
    },
    remove(id: string) {
      set(lines.filter((l) => l.id !== id));
    },
    record(id: string, clean: boolean) {
      set(lines.map((l) => (l.id === id ? { ...l, tries: l.tries + 1, correct: l.correct + (clean ? 1 : 0) } : l)));
    },
  };
}

/** Moves in the usual written form: "1. e4 e5 2. Nf3". */
export function writeMoves(moves: { san: string }[]): string {
  return moves.map((m, i) => (i % 2 === 0 ? `${i / 2 + 1}. ${m.san}` : m.san)).join(' ');
}
