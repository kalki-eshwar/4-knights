// Which tools a screen has. The start page of a section offers everything in
// the section. Any other screen shows only what applies to what is being done
// there and can be used now: playing the computer, there is nothing about
// Lichess; with no moves on the board, nothing to save. To begin
// something else, one goes to Home or to the start page (a click on the
// section's name).

import type { ModuleId } from './modules';
import { GAME_TOOLS, SECTIONS, sectionOf, type RibbonItem, type Section, type SectionId } from './sections';

/** Tools by section and name. */
type Names = Partial<Record<SectionId, string[]>>;

interface ToolSet {
  screens: ModuleId[];
  /** Only when opened from this section. */
  section?: SectionId;
  /** On the bar. */
  bar: Names[];
  /** In its More menu, if there is any more. */
  more?: Names[];
}

const SETS: ToolSet[] = [
  { screens: ['lichess'], bar: [{ play: ['Lichess games'] }] },
  { screens: ['match'], bar: [{ play: ['Engines'] }] },
  // The game on the analysis board, and the position on it.
  { screens: ['review', 'print'], bar: [{ analyse: ['Board', 'Review', 'Print and PDF', 'Save'] }] },
  { screens: ['deep', 'cloud', 'tablebases', 'crowd'], bar: [{ analyse: ['Board', 'Deep analysis', 'Cloud analysis', 'Tablebases', 'Crowd check'] }] },
  // Openings and opponents.
  { screens: ['repertoire', 'trainer'], bar: [{ prepare: ['Repertoire', 'Practise', 'Opening books'] }] },
  { screens: ['openings', 'books', 'eco'], bar: [{ prepare: ['Opening report', 'Opening books', 'Opening codes'] }] },
  { screens: ['opponent', 'players', 'onlinegames'], section: 'prepare', bar: [{ prepare: ['Opponent', 'Players', 'Games from the internet', 'Repertoire'] }] },
  // The open database.
  {
    screens: ['database', 'browse', 'motifs', 'cleanup', 'players', 'tournaments', 'stats', 'export'],
    bar: [{ database: ['Games', 'Browse', 'Advanced search', 'Clean up'] }],
    more: [{ database: ['Players', 'Tournaments', 'Statistics', 'Export'] }],
  },
  // More games to get.
  { screens: ['weekly', 'onlinegames', 'reference'], bar: [{ database: ['Databases', 'Weekly games', 'Games from the internet', 'Reference databases'] }] },
];
// Puzzles, endgames, guess the move, broadcasts and engines have on the page
// all they need, and so no tools here.

/** What the tools depend on, besides the screen. */
export interface Now {
  /** The screens with a game on them, being played or over. */
  games: Partial<Record<ModuleId, boolean>>;
  /** Whether the game that Copy and Save would take has any moves. */
  moves: boolean;
  /** Whether a database is open. */
  db: boolean;
}

const NEEDS_DB: ModuleId[] = ['database', 'browse', 'motifs', 'cleanup', 'players', 'tournaments', 'stats', 'export'];
const NEEDS_MOVES = ['Review', 'Print and PDF', 'Save'];

const sectionById = (id: SectionId): Section => SECTIONS.find((s) => s.id === id)!;
export const itemsOf = (s: Section): RibbonItem[] => s.groups.flatMap((g) => g.items);
const pick = (names: Names[]): RibbonItem[] =>
  names.flatMap((n) => Object.entries(n).flatMap(([id, labels]) => labels.flatMap((l) => itemsOf(sectionById(id as SectionId)).filter((i) => i.label === l))));
const gameTool = (label: string): RibbonItem[] => GAME_TOOLS.filter((i) => i.label === label);
const isScreen = (i: RibbonItem, module: ModuleId): boolean => 'module' in i.target && i.target.module === module;

/** Whether a tool can do anything now: one that cannot is not shown. The screen that is open always is. */
const works = (now: Now, module: ModuleId) => (i: RibbonItem): boolean =>
  isScreen(i, module) || ((now.db || !('module' in i.target && NEEDS_DB.includes(i.target.module))) && (now.moves || !NEEDS_MOVES.includes(i.label)));

export interface Tools {
  /** The section this is the start page of, with everything in it that can be used from here. */
  start: Section | null;
  bar: RibbonItem[];
  more: RibbonItem[];
}

/** The tools of a screen opened from `section`. `pinned`: those of a section's bar, by section. */
export function toolsFor(module: ModuleId, section: SectionId | null, now: Now, pinned: (id: SectionId) => RibbonItem[]): Tools {
  const works_ = works(now, module);
  const page = SECTIONS.find((s) => s.start === module);
  if (page) {
    // Not the page itself: one is there already.
    const useful = (i: RibbonItem) => !isScreen(i, module) && works_(i);
    const groups = page.groups.map((g) => ({ ...g, items: g.items.filter(useful) })).filter((g) => g.items.length > 0);
    return { start: { ...page, groups }, bar: pinned(page.id).filter(useful), more: [] };
  }
  const flip = gameTool('Flip board');
  // Before a game against the computer there is nothing to copy or save:
  // these would take the game of another board.
  if (module === 'play') return { start: null, bar: now.games.play ? [...gameTool('New game'), ...flip, ...pick([{ analyse: ['Review', 'Copy', 'Save'] }]).filter(works_)] : [], more: [] };
  if ((module === 'lichess' || module === 'online') && now.games[module]) return { start: null, bar: flip, more: [] };
  const set = SETS.find((s) => s.screens.includes(module) && (!s.section || s.section === section));
  const bar = pick(set?.bar ?? []).filter(works_);
  const more = pick(set?.more ?? []).filter(works_);
  // Nothing but the screen itself is no choice.
  if ([...bar, ...more].every((i) => isScreen(i, module))) return { start: null, bar: [], more: [] };
  return { start: null, bar, more };
}

/** Whether there is anything to show at all. */
export const anyTools = (t: Tools): boolean => !!t.start || t.bar.length + t.more.length > 0;

/** The section a tool's screen opens in: this one if it lists that screen, else its own. */
export function sectionFor(item: RibbonItem, here: SectionId): SectionId {
  const { target } = item;
  if (!('module' in target) || itemsOf(sectionById(here)).some((i) => isScreen(i, target.module))) return here;
  return sectionOf(target.module) ?? here;
}
