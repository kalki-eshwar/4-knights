// Piece styles. Most restyle the glyphs the board always draws (see
// `.piece` in styles.css, keyed by the `data-pieces` attribute on the page
// root); "geometric" and "lichess" replace them with pictures: shapes drawn
// here, and the pieces of Lichess.

import { CBURNETT } from './cburnett';

export interface PieceSet {
  id: string;
  name: string;
}

export const PIECE_SETS: PieceSet[] = [
  { id: 'classic', name: 'Classic' },
  { id: 'lichess', name: 'Lichess' },
  { id: 'outline', name: 'Outline' },
  { id: 'flat', name: 'Flat' },
  { id: 'bold', name: 'Bold' },
  { id: 'geometric', name: 'Geometric' },
  { id: 'letters', name: 'Letters' },
  { id: 'neo', name: 'Neo' },
  { id: 'ivory', name: 'Ivory and ebony' },
  { id: 'wood', name: 'Boxwood' },
  { id: 'steel', name: 'Steel' },
  { id: 'glass', name: 'Glass' },
  { id: 'custom', name: 'Your own' },
];

const CUSTOM_KEY = 'sq.pieces.custom';
const ROLES = 'kqrbnp';

/** The twelve pictures of a piece set the user loaded, as CSS `url(...)` values by piece code (wk, bn, ...). */
export function customPieces(): Record<string, string> | null {
  try {
    const raw = JSON.parse(localStorage.getItem(CUSTOM_KEY) ?? 'null') as Record<string, string> | null;
    if (!raw) return null;
    for (const c of 'wb') for (const r of ROLES) if (typeof raw[c + r] !== 'string') return null;
    return raw;
  } catch {
    return null;
  }
}

/**
 * Turns the files of a piece set (SVG pictures named like Lichess's: wK.svg,
 * bN.svg, ...) into the stored custom set. Throws a message that names
 * what is missing.
 */
export function loadCustomPieces(files: { name: string; text: string }[]): void {
  const found: Record<string, string> = {};
  for (const f of files) {
    const m = /^([wb])([kqrbnp])\.svg$/i.exec(f.name.trim());
    if (!m) continue;
    if (!/<svg[\s>]/i.test(f.text)) throw new Error(`${f.name} is not an SVG picture.`);
    found[m[1].toLowerCase() + m[2].toLowerCase()] = `url("data:image/svg+xml,${encodeURIComponent(f.text)}")`;
  }
  const missing: string[] = [];
  for (const c of 'wb') for (const r of ROLES) if (!found[c + r]) missing.push(`${c}${r.toUpperCase()}.svg`);
  if (missing.length) throw new Error(`Choose all twelve files at once, named wK.svg to bP.svg. Missing: ${missing.slice(0, 6).join(', ')}${missing.length > 6 ? ', …' : ''}.`);
  try {
    localStorage.setItem(CUSTOM_KEY, JSON.stringify(found));
  } catch {
    throw new Error('These pictures are too big to keep. Try a lighter set.');
  }
}

export function clearCustomPieces(): void {
  localStorage.removeItem(CUSTOM_KEY);
}

/** The set to use: "Your own" only once files have been loaded. */
export function usablePieceSet(id: string): string {
  if (!PIECE_SETS.some((x) => x.id === id)) return DEFAULT_PIECE_SET;
  return id === 'custom' && !customPieces() ? DEFAULT_PIECE_SET : id;
}

export const DEFAULT_PIECE_SET = 'classic';

/** Paths in a 100 × 100 box, each piece standing on a shared base. */
const SHAPES: Record<string, string[]> = {
  p: ['M50 18a11 11 0 1 1 0 22a11 11 0 1 1 0-22Z', 'M38 80C38 62 42 54 46 48H54C58 54 62 62 62 80Z', 'M28 88V80H72V88Z'],
  r: [
    'M30 28H40V35H45V28H55V35H60V28H70V46H64L66 78H34L36 46H30Z',
    'M26 88V78H74V88Z',
  ],
  n: [
    'M32 78C34 62 40 56 48 50C42 50 36 54 32 58L24 50C28 34 38 24 50 22L56 12L62 24C72 30 76 44 74 60L72 78Z',
    'M26 88V78H76V88Z',
  ],
  b: [
    'M50 14C58 22 62 30 62 38C62 46 57 50 55 54H60V60H55C55 68 58 74 62 78H68V88H32V78H38C42 74 45 68 45 60H40V54H45C43 50 38 46 38 38C38 30 42 22 50 14Z',
  ],
  q: [
    'M28 88V78L24 40L38 58L42 30L50 54L58 30L62 58L76 40L72 78V88Z',
    'M24 36a5 5 0 1 0 0.1 0Z',
    'M42 24a5 5 0 1 0 0.1 0Z',
    'M50 20a5 5 0 1 0 0.1 0Z',
    'M58 24a5 5 0 1 0 0.1 0Z',
    'M76 36a5 5 0 1 0 0.1 0Z',
  ],
  k: [
    'M32 88V78C32 66 38 58 44 52C40 48 40 42 44 38H56C60 42 60 48 56 52C62 58 68 66 68 78V88Z',
    'M47 12H53V22H59V28H53V38H47V28H41V22H47Z',
  ],
};

const COLOURS = {
  w: { fill: '#f7f4ec', stroke: '#1f2429' },
  b: { fill: '#2b3239', stroke: '#0f1316' },
};

/** The drawing of a piece (`color`: 'w' or 'b'; `role`: p, n, b, r, q, k) as SVG text. */
export function pieceSvg(color: 'w' | 'b', role: string): string {
  const shape = SHAPES[role];
  if (!shape) throw new Error(`No such piece: ${role}`);
  const { fill, stroke } = COLOURS[color];
  const paths = shape.map((d) => `<path d="${d}"/>`).join('');
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">` +
    `<g fill="${fill}" stroke="${stroke}" stroke-width="3.5" stroke-linejoin="round">${paths}</g></svg>`
  );
}

const asImage = (svg: string) => `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;

/** The drawing as a CSS `url(...)` value. */
export function pieceImage(color: 'w' | 'b', role: string): string {
  return asImage(pieceSvg(color, role));
}

/** Sets the CSS variables the styles made of pictures draw from. */
export function applyPieceImages(root: HTMLElement) {
  const own = customPieces();
  for (const color of ['w', 'b'] as const) {
    for (const role of Object.keys(SHAPES)) {
      const v = `--custom-img-${color}${role}`;
      if (own) root.style.setProperty(v, own[color + role]);
      else root.style.removeProperty(v);
    }
  }
  for (const color of ['w', 'b'] as const) {
    for (const role of Object.keys(SHAPES)) {
      root.style.setProperty(`--piece-img-${color}${role}`, pieceImage(color, role));
      root.style.setProperty(`--lichess-img-${color}${role}`, asImage(CBURNETT[color + role]));
    }
  }
}
