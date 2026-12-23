// Board looks: square colours (some with a drawn grain), and whether the
// coordinates are shown. Every board in the app follows the choice, which
// is kept on this device.

import { useSyncExternalStore } from 'react';
import { isMobile } from './api';
import type { PlaceId } from './board3d/places';
import type { PersonId } from './board3d/people';
import type { MenId } from './board3d/materials';
import { storageGet, storageSet } from './chess';
import { DEFAULT_PIECE_SET, PIECE_SETS, applyPieceImages, usablePieceSet } from './pieceSets';

export interface BoardTheme {
  id: string;
  name: string;
  light: string;
  dark: string;
  /** Optional pattern drawn over the square colours. */
  lightImage?: string;
  darkImage?: string;
}

const GRAIN_LIGHT =
  'repeating-linear-gradient(96deg, rgba(120, 78, 36, 0.07) 0 1px, transparent 1px 5px, rgba(120, 78, 36, 0.05) 5px 7px, transparent 7px 13px)';
const GRAIN_DARK =
  'repeating-linear-gradient(84deg, rgba(60, 30, 10, 0.12) 0 1px, transparent 1px 6px, rgba(60, 30, 10, 0.08) 6px 8px, transparent 8px 15px)';
const VEIN_LIGHT =
  'radial-gradient(120% 60% at 20% 30%, rgba(150, 150, 160, 0.18), transparent 60%), linear-gradient(135deg, transparent 45%, rgba(140, 140, 150, 0.14) 50%, transparent 55%)';
const VEIN_DARK =
  'radial-gradient(110% 70% at 70% 60%, rgba(255, 255, 255, 0.12), transparent 60%), linear-gradient(45deg, transparent 40%, rgba(255, 255, 255, 0.1) 47%, transparent 54%)';

export const BOARD_THEMES: BoardTheme[] = [
  { id: 'slate', name: 'Slate', light: '#dfe4e8', dark: '#8ba2b2' },
  { id: 'walnut', name: 'Walnut', light: '#ecd6b0', dark: '#b2825a' },
  { id: 'wood', name: 'Wood', light: '#e6c79c', dark: '#9c6a40', lightImage: GRAIN_LIGHT, darkImage: GRAIN_DARK },
  { id: 'tournament', name: 'Tournament', light: '#efefe3', dark: '#4f8a5f' },
  { id: 'meadow', name: 'Meadow', light: '#e9edcf', dark: '#7f9d5a' },
  { id: 'ocean', name: 'Ocean', light: '#d6e4f0', dark: '#5f88b0' },
  { id: 'marble', name: 'Marble', light: '#ecebe7', dark: '#8f979e', lightImage: VEIN_LIGHT, darkImage: VEIN_DARK },
  { id: 'stone', name: 'Stone', light: '#d9d9d6', dark: '#8f908c' },
  { id: 'lavender', name: 'Lavender', light: '#e7def0', dark: '#9a80b8' },
  { id: 'coral', name: 'Coral', light: '#f5dfd0', dark: '#cf876a' },
  { id: 'sand', name: 'Sand', light: '#f1e6c9', dark: '#bca46b' },
  { id: 'midnight', name: 'Midnight', light: '#8a96a2', dark: '#46525e' },
];

export interface BoardPrefs {
  theme: string;
  coords: boolean;
  /** The piece style (see pieceSets.ts). */
  pieces: string;
  /** Blindfold: the pieces are hidden on every board (the position editor excepted). */
  blindfold: boolean;
  /** Flat, or in 3D, standing in a place. */
  view: '2d' | '3d';
  place: PlaceId;
  /** What the 3D pieces are made of. */
  men: MenId;
  /** The 3D picture is ray traced while nothing moves. */
  rays: boolean;
  /** Who sits across the 3D board in a game against the engine. */
  rival: RivalId | 'none';
}

export type RivalId = PersonId;
export const RIVALS: { id: RivalId; name: string; about: string }[] = [
  { id: 'turk', name: 'Mechanical Turk', about: 'The chess machine of 1770, clockwork and all' },
  { id: 'kofi', name: 'Grandpa Kofi', about: 'Has played under the same tree for fifty years' },
  { id: 'arjun', name: 'Arjun', about: 'Quick hands, and he enjoys a good move, yours too' },
  { id: 'betty', name: 'Grandma Betty', about: 'Bakes on Sundays and takes your pawns on Mondays' },
  { id: 'daisy', name: 'Daisy', about: 'Eight years old, and claps when she wins' },
];

export const PLACE_IDS: PlaceId[] = ['park', 'library', 'beach', 'roof', 'lake'];
export const MEN_IDS: MenId[] = ['wood', 'marble', 'metal'];

const DEFAULT_PREFS: BoardPrefs = { theme: 'slate', coords: true, pieces: DEFAULT_PIECE_SET, blindfold: false, view: '2d', place: 'park', men: 'wood', rays: !isMobile, rival: 'turk' };

const listeners = new Set<() => void>();
let applied: BoardPrefs | null = null;
/** The choice now in use, for the boards that draw themselves (the 3D one). */
export const useBoardPrefs = (): BoardPrefs =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    () => (applied ??= loadBoardPrefs()),
  );

/** The stored choice. Runs before the app's first render, outside any
 *  error boundary, so a damaged entry must never throw here. */
export function loadBoardPrefs(): BoardPrefs {
  const stored = storageGet<Partial<BoardPrefs>>('sq.board', DEFAULT_PREFS);
  const p: Partial<BoardPrefs> = stored && typeof stored === 'object' ? stored : DEFAULT_PREFS;
  return {
    theme: BOARD_THEMES.some((t) => t.id === p.theme) ? (p.theme as string) : DEFAULT_PREFS.theme,
    coords: typeof p.coords === 'boolean' ? p.coords : DEFAULT_PREFS.coords,
    // Choices stored before piece styles existed have none.
    pieces: PIECE_SETS.some((x) => x.id === p.pieces) ? (p.pieces as string) : DEFAULT_PREFS.pieces,
    // The old switch lived on the analysis board and kept its own entry.
    blindfold: typeof p.blindfold === 'boolean' ? p.blindfold : storageGet<boolean>('sq.blindfold', false) === true,
    view: p.view === '3d' ? '3d' : '2d',
    place: PLACE_IDS.find((x) => x === p.place) ?? DEFAULT_PREFS.place,
    men: MEN_IDS.find((x) => x === p.men) ?? DEFAULT_PREFS.men,
    rays: typeof p.rays === 'boolean' ? p.rays : DEFAULT_PREFS.rays,
    rival: p.rival === 'none' ? 'none' : (RIVALS.find((x) => x.id === p.rival)?.id ?? DEFAULT_PREFS.rival),
  };
}

/** Applies the choice to every board and remembers it. The default board
 *  keeps the stylesheet's colours, which differ a little in dark mode. */
export function applyBoardPrefs(prefs: BoardPrefs) {
  const root = document.documentElement;
  const theme = BOARD_THEMES.find((t) => t.id === prefs.theme) ?? BOARD_THEMES[0];
  const vars: Record<string, string | undefined> =
    theme.id === 'slate'
      ? {}
      : {
          '--sq-light': theme.light,
          '--sq-dark': theme.dark,
          '--sq-light-image': theme.lightImage ?? 'none',
          '--sq-dark-image': theme.darkImage ?? 'none',
          '--coord-on-light': theme.dark,
          '--coord-on-dark': theme.light,
        };
  for (const name of ['--sq-light', '--sq-dark', '--sq-light-image', '--sq-dark-image', '--coord-on-light', '--coord-on-dark']) {
    const value = vars[name];
    if (value) root.style.setProperty(name, value);
    else root.style.removeProperty(name);
  }
  root.dataset.board = theme.id;
  root.dataset.coords = prefs.coords ? 'on' : 'off';
  root.dataset.blindfold = prefs.blindfold ? 'on' : 'off';
  applyPieceImages(root);
  root.dataset.pieces = usablePieceSet(prefs.pieces);
  storageSet('sq.board', prefs);
  applied = prefs;
  listeners.forEach((l) => l());
}
