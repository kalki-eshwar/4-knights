// The app's own artwork, drawn in the language of the 4Knights logo: the
// knight's head, a pinwheel, a board.
//
// SectionMark is the app-icon style tile for a section (dark ink, light
// pieces, one warm accent). RIcon is the small two-tone icon for
// tools: ink strokes with the accent on the part that matters. The accent
// is the brand colour and is the only colour the interface uses.

import { useId } from 'react';
import { KNIGHT_HEAD } from '../logo';

export type SectionKey = 'home' | 'play' | 'analyse' | 'prepare' | 'database';
/** The tiles on the Home screen: the sections, Lichess and Broadcasts (Settings has its glyph too). */
export type TileKey = SectionKey | 'settings' | 'lichess' | 'broadcasts';

const LIGHT = '#f4efeb';
const WARM = '#e08d63';

/** A knight's head centred on (cx, cy), `size` wide, turned left or right. */
function head(cx: number, cy: number, size: number, fill: string, facing: 'left' | 'right' = 'left', turn = 0) {
  const k = size / 70;
  const flip = facing === 'right' ? -1 : 1;
  return (
    <path
      d={KNIGHT_HEAD}
      fill={fill}
      fillRule="evenodd"
      transform={`translate(${cx} ${cy}) rotate(${turn}) scale(${k * flip} ${k}) translate(-47 -48)`}
    />
  );
}

function SectionGlyph({ id }: { id: TileKey }) {
  switch (id) {
    case 'home':
      return (
        <>
          {head(33, 33, 36, LIGHT, 'left', 0)}
          {head(67, 33, 36, WARM, 'left', 90)}
          {head(67, 67, 36, LIGHT, 'left', 180)}
          {head(33, 67, 36, WARM, 'left', 270)}
        </>
      );
    case 'play':
      // Two knights, face to face.
      return (
        <>
          {head(30, 47, 36, LIGHT, 'right')}
          {head(70, 47, 36, WARM, 'left')}
          <path d="M18 82h64" stroke={LIGHT} strokeOpacity={0.35} strokeWidth={4} strokeLinecap="round" />
          <path d="M42 82h16" stroke={WARM} strokeWidth={4} strokeLinecap="round" />
        </>
      );
    case 'analyse':
      // A knight under a lens.
      return (
        <>
          <circle cx={44} cy={44} r={26} fill="none" stroke={LIGHT} strokeWidth={5.5} />
          {head(44, 46, 30, LIGHT)}
          <path d="m64 64 15 15" stroke={WARM} strokeWidth={8} strokeLinecap="round" />
          <path d="M30 30a20 20 0 0 1 12-8" stroke={WARM} strokeWidth={3.5} strokeLinecap="round" fill="none" />
        </>
      );
    case 'prepare':
      // A board with a knight's move across it.
      return (
        <>
          {Array.from({ length: 16 }, (_, i) => {
            const c = i % 4;
            const r = Math.floor(i / 4);
            const dark = (c + r) % 2 === 1;
            return (
              <rect
                key={i}
                x={22 + c * 14}
                y={22 + r * 14}
                width={14}
                height={14}
                fill={LIGHT}
                fillOpacity={dark ? 0.2 : 0.9}
              />
            );
          })}
          <path d="M29 71V43h16" fill="none" stroke="#141314" strokeWidth={9} strokeLinecap="round" strokeLinejoin="round" />
          <path d="M29 71V43h16" fill="none" stroke={WARM} strokeWidth={5} strokeLinecap="round" strokeLinejoin="round" />
          <path d="M43 34l14 9-14 9z" fill={WARM} stroke="#141314" strokeWidth={2.5} strokeLinejoin="round" />
        </>
      );
    case 'database':
      return (
        <>
          <path d="M24 30v40c0 6.6 11.6 12 26 12s26-5.4 26-12V30" fill="none" stroke={LIGHT} strokeWidth={5.5} />
          <path d="M24 50c0 6.6 11.6 12 26 12s26-5.4 26-12" fill="none" stroke={LIGHT} strokeOpacity={0.55} strokeWidth={4} />
          <ellipse cx={50} cy={30} rx={26} ry={12} fill={WARM} stroke={LIGHT} strokeWidth={5.5} />
          {head(50, 31, 17, '#141314')}
        </>
      );
    case 'settings':
      // A cog.
      return (
        <>
          <circle cx={50} cy={50} r={16} fill="none" stroke={LIGHT} strokeWidth={5.5} />
          <path d="M50 18v10M50 72v10M18 50h10M72 50h10M27.5 27.5l7 7M65.500 65.500l7 7M72.500 27.500l-7 7M34.500 65.500l-7 7" stroke={WARM} strokeWidth={6} strokeLinecap="round" />
          <circle cx={50} cy={50} r={5} fill={WARM} />
        </>
      );
    case 'broadcasts':
      // A signal going out from a board square: games sent live.
      return (
        <>
          <rect x={22} y={56} width={22} height={22} fill={LIGHT} fillOpacity={0.9} />
          <rect x={44} y={56} width={22} height={22} fill={LIGHT} fillOpacity={0.2} />
          <circle cx={33} cy={67} r={6} fill={WARM} />
          <path d="M33 45a22 22 0 0 1 22 22M33 31a36 36 0 0 1 36 36" fill="none" stroke={WARM} strokeWidth={6} strokeLinecap="round" />
          <path d="M33 22a45 45 0 0 1 45 45" fill="none" stroke={LIGHT} strokeOpacity={0.55} strokeWidth={5} strokeLinecap="round" />
        </>
      );
    case 'lichess':
      // A knight over the globe: games from the web.
      return (
        <>
          <circle cx={50} cy={50} r={29} fill="none" stroke={LIGHT} strokeWidth={5.5} />
          <path d="M21 50h58M50 21c10 8 14 17 14 29s-4 21-14 29c-10-8-14-17-14-29s4-21 14-29z" fill="none" stroke={LIGHT} strokeOpacity={0.4} strokeWidth={3.5} />
          {head(50, 52, 26, WARM)}
        </>
      );
  }
}

/** An app-icon tile: dark rounded square, light pieces, a warm accent. */
export function SectionMark({ id, size = 40 }: { id: TileKey; size?: number }) {
  const gid = `tile${useId().replace(/:/g, '')}`;
  return (
    <svg className="section-mark" width={size} height={size} viewBox="0 0 100 100" aria-hidden>
      <defs>
        <linearGradient id={gid} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#34323a" />
          <stop offset="1" stopColor="#121113" />
        </linearGradient>
      </defs>
      <rect width="100" height="100" rx="22" fill={`url(#${gid})`} />
      <rect x="1" y="1" width="98" height="98" rx="21" fill="none" stroke="#ffffff" strokeOpacity="0.14" strokeWidth="2" />
      <SectionGlyph id={id} />
    </svg>
  );
}

type Parts = {
  /** Ink strokes. */
  l?: string;
  /** Accent strokes. */
  a?: string;
  /** Solid accent fill. */
  f?: string;
  /** Faint accent fill behind the strokes. */
  g?: string;
};

const R = {
  computer: { l: 'M6 6h12v12H6zM9 3v3m6-3v3M9 18v3m6-3v3M3 9h3m-3 6h3m12-6h3m-3 6h3', f: 'M10 10h4v4h-4z' },
  globe: { l: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z', a: 'M3 12h18M12 3c2.5 2.5 3.5 5.5 3.5 9s-1 6.5-3.5 9c-2.5-2.5-3.5-5.5-3.5-9s1-6.5 3.5-9Z' },
  link: { l: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1', a: 'M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1' },
  bolt: { l: 'M13 3 5 14h6l-1 7 8-11h-6z', g: 'M13 3 5 14h6l-1 7 8-11h-6z' },
  trophy: { l: 'M8 4h8v5a4 4 0 0 1-8 0zM8 6H5v1a3 3 0 0 0 3 3m8-4h3v1a3 3 0 0 1-3 3M12 13v4m-3 3h6', g: 'M8 4h8v5a4 4 0 0 1-8 0z' },
  sliders: { l: 'M4 7h16M4 17h16', f: 'M9 4.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5ZM15 14.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5Z' },
  palette: {
    l: 'M12 3a9 9 0 0 0 0 18c1.1 0 1.6-.8 1.6-1.6 0-.9-.7-1.3-.7-2.1 0-.8.7-1.4 1.5-1.4H17a4 4 0 0 0 4-4c0-5-4-8.9-9-8.9Z',
    f: 'M7.5 10.3a1.2 1.2 0 1 0 0 2.4 1.2 1.2 0 0 0 0-2.4ZM10 6.3a1.2 1.2 0 1 0 0 2.4 1.2 1.2 0 0 0 0-2.4ZM14.5 6.3a1.2 1.2 0 1 0 0 2.4 1.2 1.2 0 0 0 0-2.4Z',
  },
  board: { l: 'M4 4h16v16H4z', f: 'M4 4h8v8H4zM12 12h8v8h-8z' },
  layers: { l: 'M3 13l9 5 9-5M3 8l9 5 9-5-9-5z', g: 'm12 3-9 5 9 5 9-5z' },
  chart: { l: 'M4 4v16h16', a: 'M7.5 15l3.5-4.5 3 3 4.5-6' },
  list: { l: 'M4 6h16M4 12h8M4 18h12', a: 'M15 12h5' },
  book: { l: 'M4 5.5A1.5 1.5 0 0 1 5.5 4H12v16H5.5A1.5 1.5 0 0 1 4 18.5zM12 4h6.5A1.5 1.5 0 0 1 20 5.5v13a1.5 1.5 0 0 1-1.5 1.5H12', g: 'M12 4h6.5A1.5 1.5 0 0 1 20 5.5v13a1.5 1.5 0 0 1-1.5 1.5H12z' },
  tree: { l: 'M12 7v5m0 0H6.5v3.5M12 12h5.5v3.5', f: 'M9.5 3h5v4h-5zM4 15.5h5v4H4zM15 15.5h5v4h-5z' },
  eye: { l: 'M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z', f: 'M12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5Z' },
  target: { l: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm0 4.5a4.5 4.5 0 1 0 0 9 4.5 4.5 0 0 0 0-9Z', f: 'M12 10.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3Z' },
  folder: { l: 'M3 6.5A1.5 1.5 0 0 1 4.5 5H9l2 2h8.5A1.5 1.5 0 0 1 21 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z', g: 'M3 10h18v7.5a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z' },
  plus: { l: 'M5 5h14v14H5z', a: 'M12 8.5v7M8.5 12h7' },
  search: { l: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14Z', a: 'm16.5 16.5 4 4' },
  laptop: { l: 'M5 6h14v10H5zM2 19h20', f: 'M9.5 9.5h5v3h-5z' },
  cloud: { l: 'M7 18a4 4 0 0 1-.6-8A6 6 0 0 1 18 9a4.5 4.5 0 0 1-.5 9z', g: 'M7 18a4 4 0 0 1-.6-8A6 6 0 0 1 18 9a4.5 4.5 0 0 1-.5 9z' },
  database: { l: 'M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3Zm0 0v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3', g: 'M4 6c0 1.7 3.6 3 8 3s8-1.3 8-3-3.6-3-8-3-8 1.3-8 3Z' },
  import: { l: 'M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4', a: 'M12 3v12m0 0-4-4m4 4 4-4' },
  export: { l: 'M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4', a: 'M12 15V3m0 0L8 7m4-4 4 4' },
  users: { l: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Zm-6 9c0-3.3 2.7-6 6-6s6 2.7 6 6', a: 'M16 4.3a3.5 3.5 0 0 1 0 6.4M18 14.3c1.8.9 3 2.9 3 5.7' },
  user: { l: 'M5 21c0-3.9 3.1-7 7-7s7 3.1 7 7', g: 'M12 4a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z', a: 'M12 4a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z' },
  clock: { l: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z', a: 'M12 7.5v4.7l3 1.8' },
  pen: { l: 'M4 20h4L19 9l-4-4L4 16z', f: 'M15 5l4 4-2 2-4-4z' },
  print: { l: 'M7 8V4h10v4M7 17H5v-7h14v7h-2', g: 'M7 14h10v6H7z', a: 'M7 14h10v6H7z' },
  flag: { l: 'M5 21V4', a: 'M5 4h12l-2 4 2 4H5' },
  shield: { l: 'M12 3 4.5 6v5.5c0 4.5 3 8 7.5 9.5 4.5-1.5 7.5-5 7.5-9.5V6z', a: 'm9 12 2.2 2.2L15.5 10' },
  table: { l: 'M4 5h16v14H4zM4 10h16M4 15h16M10 5v14', g: 'M4 5h16v5H4z' },
  sync: { l: 'M20 11a8 8 0 0 0-14.5-4M4 4v3.5h3.5', a: 'M4 13a8 8 0 0 0 14.5 4M20 20v-3.5h-3.5' },
  bars: { l: 'M4 20h16', f: 'M6 11h3v9H6zM11 5h3v15h-3zM16 14h3v6h-3z' },
  home: { l: 'M3 11 12 4l9 7M5 10v10h14V10', g: 'M5 10v10h14V10l-7-6z' },
  phone: { l: 'M8 3h8a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Z', a: 'M11 18h2' },
  star: { l: 'm12 3.5 2.6 5.4 5.9.8-4.3 4.2 1 5.9L12 17l-5.2 2.8 1-5.9-4.3-4.2 5.9-.8z', g: 'm12 3.5 2.6 5.4 5.9.8-4.3 4.2 1 5.9L12 17l-5.2 2.8 1-5.9-4.3-4.2 5.9-.8z' },
  swords: { l: 'M4 4l9 9M20 4l-9 9', a: 'M8 16l-4 4m2-6 4 4M16 16l4 4m-6-2 4-4' },
  film: { l: 'M4 5h16v14H4zM8 5v14M16 5v14', f: 'M10 10l4 2-4 2z' },
  // Gear after the Feather icon set (MIT licence).
  cog: {
    l: 'M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z',
    f: 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z',
  },
  info: { l: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z', a: 'M12 11v5m0-8.5h.01' },
  copy: { l: 'M9 9h11v11H9z', a: 'M5 15V4h11' },
  paste: { l: 'M8 5H5v15h14v-3M13 12h7m-3-3 3 3-3 3', f: 'M9 3h6v4H9z' },
  save: { l: 'M5 4h12l3 3v13H5z', f: 'M8 4h7v5H8z', a: 'M8 20v-6h8v6' },
  menu: { l: 'M4 7h16M4 12h16M4 17h16' },
} satisfies Record<string, Parts>;

export type RName = keyof typeof R | 'knight';

export function RIcon({ name, size = 24 }: { name: RName; size?: number }) {
  if (name === 'knight') {
    return (
      <svg className="ricon" width={size} height={size} viewBox="0 0 24 24" aria-hidden>
        <path
          d={KNIGHT_HEAD}
          fillRule="evenodd"
          transform="translate(1.5 2) scale(0.215)"
          fill="none"
          stroke="currentColor"
          strokeWidth={7}
          strokeLinejoin="round"
        />
        <path
          d={KNIGHT_HEAD}
          fillRule="evenodd"
          transform="translate(1.5 2) scale(0.215)"
          className="ricon-a-fill"
          opacity="0.22"
        />
      </svg>
    );
  }
  const p: Parts = R[name];
  return (
    <svg
      className="ricon"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      {p.g && <path d={p.g} className="ricon-a-fill" opacity="0.2" />}
      {p.f && <path d={p.f} className="ricon-a-fill" />}
      {p.l && <path d={p.l} stroke="currentColor" strokeWidth={1.6} />}
      {p.a && <path d={p.a} className="ricon-a-stroke" strokeWidth={2.2} />}
    </svg>
  );
}
