// What the advanced search looks for: a kind of position (pieces on some
// squares, ranges of material, features of the pawns) or something that
// happens in a game (a sacrifice, a mate). The backend's side of this is
// crates/db/src/pattern.rs.

import { parseBoard, squareName, storageGet, storageSet } from '../chess';

export interface PatternSpec {
  /** By square: piece letters, "." for empty, "+" any White piece, "-" any Black one. */
  squares: Record<string, string>;
  /** By piece letter ("Q" White's queens, "q" Black's): fewest and most. */
  material: Record<string, [number, number]>;
  features: string[];
  events: string[];
  /** Positions in a row that must fit; 1 is once. */
  lasting: number;
  move_from?: number;
  move_to?: number;
  either_color: boolean;
  mirrored: boolean;
}

export const NOTHING: PatternSpec = { squares: {}, material: {}, features: [], events: [], lasting: 1, either_color: false, mirrored: false };

export const FEATURES: [string, string][] = [
  ['iqp', 'Isolated queen’s pawn'],
  ['hanging_pawns', 'Hanging pawns'],
  ['doubled_pawns', 'Doubled pawns'],
  ['passed_pawn', 'Passed pawn'],
  ['connected_passed', 'Connected passed pawns'],
  ['pawn_on_seventh', 'Pawn on the 7th'],
  ['rooks_on_seventh', 'Two rooks on the 7th'],
  ['bishop_pair', 'Bishop pair'],
  ['opposite_bishops', 'Opposite-coloured bishops'],
  ['opposite_castling', 'Castled on opposite sides'],
];

export const EVENTS: [string, string][] = [
  ['sacrifice', 'Winning piece sacrifice'],
  ['queen_sacrifice', 'Queen sacrifice'],
  ['exchange_sacrifice', 'Exchange sacrifice'],
  ['checkmate', 'Ends in checkmate'],
  ['smothered_mate', 'Smothered mate'],
  ['underpromotion', 'Underpromotion'],
  ['en_passant', 'En passant'],
  ['stalemate', 'Stalemate'],
];

export interface Preset {
  name: string;
  note: string;
  spec: Partial<PatternSpec>;
}

const only = (counts: Record<string, [number, number]>): Record<string, [number, number]> => {
  const none: Record<string, [number, number]> = {};
  for (const p of 'QRBNqrbn') none[p] = [0, 0];
  return { ...none, ...counts };
};
const one: [number, number] = [1, 1];
const structure = (name: string, note: string, squares: Record<string, string>): Preset => ({ name, note, spec: { squares, lasting: 6 } });

export const STRUCTURES: Preset[] = [
  structure('Carlsbad', 'From the Queen’s Gambit Exchange: White has a half-open c-file, Black the e-file.', { c2: '.', c3: '.', c4: '.', d4: 'P', e3: 'P', d5: 'p', c6: 'p', e7: '.', e6: '.', e5: '.' }),
  structure('Maroczy Bind', 'White’s pawns on c4 and e4 hold d5.', { c4: 'P', e4: 'P', d2: '.', d3: '.', d4: '.', d6: 'p', c7: '.', c6: '.', c5: '.' }),
  structure('Hedgehog', 'Black waits behind pawns on a6, b6, d6 and e6.', { c4: 'P', e4: 'P', a6: 'p', b6: 'p', d6: 'p', e6: 'p', c5: '.' }),
  structure('French chain', 'White’s pawns on d4 and e5 against d5 and e6.', { d4: 'P', e5: 'P', d5: 'p', e6: 'p' }),
  structure('King’s Indian chain', 'The centre is closed: d5 and e4 against d6 and e5.', { d5: 'P', e4: 'P', d6: 'p', e5: 'p' }),
  structure('Modern Benoni', 'White’s centre against Black’s queenside majority.', { d5: 'P', e4: 'P', c5: 'p', d6: 'p', e7: '.', e6: '.', e5: '.' }),
  { name: 'Stonewall', note: 'Pawns on d4, e3 and f4, or Black’s on d5, e6 and f5.', spec: { squares: { d4: 'P', e3: 'P', f4: 'P', d5: 'p' }, lasting: 6, either_color: true } },
  { name: 'Isolated queen’s pawn', note: 'A d-pawn with no neighbours, for either side, while there are pieces to use it.', spec: { features: ['iqp'], material: { Q: [1, 9], q: [1, 9] }, lasting: 10 } },
  { name: 'Hanging pawns', note: 'Pawns on the c- and d-files with none beside them, for either side.', spec: { features: ['hanging_pawns'], material: { Q: [1, 9], q: [1, 9] }, lasting: 6 } },
];

const ending = (name: string, note: string, material: Record<string, [number, number]>, more: Partial<PatternSpec> = {}): Preset => ({
  name,
  note,
  spec: { material: only(material), lasting: 6, either_color: true, ...more },
});
export const ENDINGS: Preset[] = [
  ending('Rook endings', 'A rook each and any pawns.', { R: one, r: one }),
  ending('Pawn endings', 'Only kings and pawns.', { P: [1, 8] }),
  ending('Queen endings', 'A queen each and any pawns.', { Q: one, q: one }),
  ending('Bishop against knight', 'And any pawns.', { B: one, n: one }),
  ending('Opposite-coloured bishops', 'A bishop each, on different colours.', { B: one, b: one }, { features: ['opposite_bishops'] }),
  ending('Rook against knight', 'And any pawns.', { R: one, n: one }),
  ending('Rook against bishop', 'And any pawns.', { R: one, b: one }),
  ending('Queen against two rooks', 'And any pawns.', { Q: one, r: [2, 2] }),
  ending('Double rook endings', 'Two rooks each.', { R: [2, 2], r: [2, 2] }),
  ending('Rook and bishop v rook', 'With no pawns left.', { R: one, B: one, r: one, P: [0, 0], p: [0, 0] }),
];

export const HAPPENINGS: Preset[] = EVENTS.map(([id, name]) => ({ name, note: 'Something that happens in the game.', spec: { events: [id] } }));

export const withPreset = (p: Preset): PatternSpec => ({ ...NOTHING, ...p.spec });

export function isEmpty(s: PatternSpec): boolean {
  return !Object.keys(s.squares).length && !Object.keys(s.material).length && !s.features.length && !s.events.length;
}

/** The pawns of a position, and the squares in front of nothing left open: games with the same structure. */
export function structureOf(fen: string): PatternSpec {
  const squares: Record<string, string> = {};
  parseBoard(fen).forEach((p, i) => {
    if (p?.role === 'p') squares[squareName(i)] = p.color === 'w' ? 'P' : 'p';
  });
  // The same number of pawns, or it would be a structure with more in it.
  const n = (c: string): [number, number] => {
    const count = Object.values(squares).filter((x) => x === c).length;
    return [count, count];
  };
  return { ...NOTHING, squares, material: { P: n('P'), p: n('p') } };
}

/** The pieces of a position, whatever their squares: games that reach the same ending. */
export function materialOf(fen: string): PatternSpec {
  const material: Record<string, [number, number]> = {};
  for (const c of 'QRBNPqrbnp') material[c] = [0, 0];
  for (const p of parseBoard(fen)) {
    if (!p || p.role === 'k') continue;
    const c = p.color === 'w' ? p.role.toUpperCase() : p.role;
    material[c] = [material[c][0] + 1, material[c][1] + 1];
  }
  return { ...NOTHING, material, either_color: true };
}

/** A range as typed: "2", "1-3", "2+"; null is not one, undefined is empty. */
export function readRange(text: string): [number, number] | null | undefined {
  const t = text.replace(/\s+/g, '').replace('–', '-');
  if (!t) return undefined;
  const m = /^(\d{1,2})(?:(\+)|-(\d{1,2}))?$/.exec(t);
  if (!m) return null;
  const lo = Number(m[1]);
  const hi = m[2] ? 10 : m[3] !== undefined ? Number(m[3]) : lo;
  return lo <= hi ? [lo, hi] : null;
}

export const showRange = (r?: [number, number]): string => (!r ? '' : r[0] === r[1] ? String(r[0]) : r[1] >= 9 ? `${r[0]}+` : `${r[0]}-${r[1]}`);

// Saved searches ------------------------------------------------------------

export interface SavedSearch {
  name: string;
  spec: PatternSpec;
  comment?: string;
  annotated?: boolean;
}
const KEY = 'sq.searches';

export function loadSearches(): SavedSearch[] {
  const raw = storageGet<unknown>(KEY, []);
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((x): x is SavedSearch => typeof x === 'object' && x !== null && typeof x.name === 'string' && typeof x.spec === 'object' && x.spec !== null)
    .map((x) => ({ ...x, spec: { ...NOTHING, ...x.spec } }));
}

/** Adds a search, in place of one with the same name. */
export function keepSearch(list: SavedSearch[], s: SavedSearch): SavedSearch[] {
  const next = [...list.filter((x) => x.name !== s.name), s];
  storageSet(KEY, next);
  return next;
}

export function dropSearch(list: SavedSearch[], name: string): SavedSearch[] {
  const next = list.filter((x) => x.name !== name);
  storageSet(KEY, next);
  return next;
}
