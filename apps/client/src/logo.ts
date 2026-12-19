// The 4Knights logo: four knight heads in a 2 × 2 pinwheel, each turned a
// quarter further than the one before, so that every head faces the next
// around the square. The square is the board, and the shape holds up at
// icon size.

/** The brand colours: the two tones of the default board, the ink the
 *  interface writes in, and the one accent for links and highlights. */
export const BRAND = {
  light: '#dfe4e8',
  dark: '#8ba2b2',
  ink: '#1c2430',
  accent: '#2f6f9f',
  /** The accent as it is on dark backgrounds. */
  accentOnDark: '#5d9fd1',
};

export const TAGLINE = 'Your games, your prep, everywhere';

/** A knight's head and neck facing left, in a 100 × 100 box, with a hole for the eye. */
export const KNIGHT_HEAD =
  'M26 88C26 72 32 62 42 54C36 56 28 58 20 56C14 55 12 48 16 44L32 24L38 8L48 18L54 12C70 24 82 46 80 70L80 88Z' +
  'M33 40a3.2 3.2 0 1 0 6.4 0a3.2 3.2 0 1 0-6.4 0Z';

export interface LogoOptions {
  /** Colours of the heads, alternating around the square. */
  a: string;
  b: string;
  /** A rounded square behind the heads (for app icons); none if omitted. */
  background?: string;
  /** Space kept clear round the heads, in the 100 × 100 box. */
  margin?: number;
}

/** The logo as SVG text. */
export function logoSvg({ a, b, background, margin = 4 }: LogoOptions): string {
  const span = 100 - 2 * margin;
  const cell = span / 2;
  const scale = (cell / 70) * 0.88;
  const heads = [
    { cx: margin + cell / 2, cy: margin + cell / 2, turn: 0, fill: a },
    { cx: margin + cell * 1.5, cy: margin + cell / 2, turn: 90, fill: b },
    { cx: margin + cell * 1.5, cy: margin + cell * 1.5, turn: 180, fill: a },
    { cx: margin + cell / 2, cy: margin + cell * 1.5, turn: 270, fill: b },
  ];
  const paths = heads
    .map(
      (h) =>
        `<path d="${KNIGHT_HEAD}" fill="${h.fill}" fill-rule="evenodd" ` +
        `transform="translate(${h.cx.toFixed(2)} ${h.cy.toFixed(2)}) rotate(${h.turn}) ` +
        `scale(${scale.toFixed(4)}) translate(-47 -48)"/>`,
    )
    .join('');
  const back = background ? `<rect width="100" height="100" rx="22" fill="${background}"/>` : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">${back}${paths}</svg>`;
}
