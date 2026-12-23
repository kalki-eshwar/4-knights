// Comments, symbols and drawn shapes for the positions of a game. They are
// kept with the node's path (the moves that lead to it) and written into
// PGN. Games from a database remember their annotations between visits.

import { storageGet, storageKeep } from './chess';
import { notesByMove, type GTree } from './shell/gametree';

/** Colours of arrows and highlights, as in PGN's %cal and %csl commands. */
export type ShapeColor = 'G' | 'R' | 'B' | 'Y';
export interface Shape {
  from: string;
  /** Absent for a highlighted square. */
  to?: string;
  color: ShapeColor;
}

export interface Note {
  /** Key into SYMBOLS, or ''. */
  symbol: string;
  comment: string;
  shapes: Shape[];
}

export const EMPTY_NOTE: Note = { symbol: '', comment: '', shapes: [] };
export type Notes = Record<string, Note>;

/** Symbols and their PGN numeric annotation glyphs. */
export const SYMBOLS: { id: string; text: string; nag: number; label: string }[] = [
  { id: '!', text: '!', nag: 1, label: 'Good move' },
  { id: '?', text: '?', nag: 2, label: 'Mistake' },
  { id: '!!', text: '!!', nag: 3, label: 'Brilliant move' },
  { id: '??', text: '??', nag: 4, label: 'Blunder' },
  { id: '!?', text: '!?', nag: 5, label: 'Interesting move' },
  { id: '?!', text: '?!', nag: 6, label: 'Dubious move' },
  { id: '=', text: '=', nag: 10, label: 'Equal' },
  { id: '+=', text: '\u2a72', nag: 14, label: 'White is slightly better' },
  { id: '=+', text: '\u2a71', nag: 15, label: 'Black is slightly better' },
  { id: '+/-', text: '\u00b1', nag: 16, label: 'White is better' },
  { id: '-/+', text: '\u2213', nag: 17, label: 'Black is better' },
  { id: '+-', text: '+\u2212', nag: 18, label: 'White is winning' },
  { id: '-+', text: '\u2212+', nag: 19, label: 'Black is winning' },
  { id: '~', text: '\u221e', nag: 13, label: 'Unclear' },
  { id: 'N', text: 'N', nag: 146, label: 'Novelty' },
  { id: 'cmp', text: '\u21c6', nag: 132, label: 'Counterplay' },
  { id: 'tempo', text: '\u27f3', nag: 140, label: 'With the idea' },
];

/** The notes whose move is still in the tree (`notes` itself when all are). */
export function notesIn(tree: GTree, notes: Notes): Notes {
  const keys = new Set(notesByMove(tree, Object.fromEntries(Object.keys(notes).map((k) => [k, k]))).values());
  const left = Object.entries(notes).filter(([k]) => keys.has(k));
  return left.length === Object.keys(notes).length ? notes : Object.fromEntries(left);
}

export const symbolText = (id: string): string => SYMBOLS.find((s) => s.id === id)?.text ?? '';

export const isEmptyNote = (n: Note): boolean => !n.symbol && !n.comment.trim() && n.shapes.length === 0;

/** `[%csl Gd4,Rd5][%cal Ge2e4]` for a note's shapes. */
export function shapeCommands(shapes: Shape[]): string {
  const squares = shapes.filter((s) => !s.to || s.to === s.from).map((s) => `${s.color}${s.from}`);
  const arrows = shapes.filter((s) => s.to && s.to !== s.from).map((s) => `${s.color}${s.from}${s.to}`);
  return (squares.length ? `[%csl ${squares.join(',')}]` : '') + (arrows.length ? `[%cal ${arrows.join(',')}]` : '');
}

/** Toggles a shape: drawing the same one again takes it away; the same squares in another colour change colour. */
export function toggleShape(shapes: Shape[], s: Shape): Shape[] {
  const same = (a: Shape) => a.from === s.from && (a.to ?? a.from) === (s.to ?? s.from);
  const old = shapes.find(same);
  if (!old) return [...shapes, s];
  if (old.color === s.color) return shapes.filter((a) => !same(a));
  return shapes.map((a) => (same(a) ? s : a));
}

// ---- Keeping the annotations of a database game between visits ----

export interface SavedGame {
  tree: GTree;
  notes: Notes;
  /** The database game these belong to (`originOf`): its number alone could come to mean another game. */
  origin?: string;
}

/** Keeps the notes of a database's games with it when its folder moves. False when the device had no room. */
export function moveSaved(from: string, to: string): boolean {
  const all = storageGet<Record<string, SavedGame>>('sq.annotated', {});
  const mine = Object.entries(all).filter(([k]) => k.startsWith(`${from}#`) && /^\d+$/.test(k.slice(from.length + 1)));
  if (!mine.length) return true;
  for (const [k, v] of mine) {
    delete all[k];
    all[`${to}${k.slice(from.length)}`] = v;
  }
  return storageKeep('sq.annotated', all);
}

export function loadSaved(key: string): SavedGame | null {
  return storageGet<Record<string, SavedGame>>('sq.annotated', {})[key] ?? null;
}

/** Keeps `data` (or forgets it, for null). False when the device had no room for it. */
export function save(key: string, data: SavedGame | null): boolean {
  const all = storageGet<Record<string, SavedGame>>('sq.annotated', {});
  if (!data && !(key in all)) return true;
  if (data) all[key] = data;
  else delete all[key];
  return storageKeep('sq.annotated', all);
}
