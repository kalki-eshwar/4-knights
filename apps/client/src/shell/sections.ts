// The four working areas of the app and the tools the ribbon shows for each.
//
// A ribbon item opens a screen that exists (`module`), runs a shell action
// (`action`), or names a feature that is not built yet (`soon`). Unbuilt
// features are listed in FEATURES with what they still need, so the ribbon
// shows the whole map of a chess workstation without pretending that every
// part of it works today.

import type { RName, SectionKey } from '../components/Art';
import type { ModuleId } from '../App';

export type SectionId = Exclude<SectionKey, 'home'>;
export type ShellAction =
  | 'openDatabase'
  | 'newDatabase'
  | 'boardStyle'
  | 'settings'
  | 'copyFen'
  | 'copyPgn'
  | 'paste'
  | 'savePgn'
  | 'saveToDatabase'
  | 'searchHere'
  | 'engineHere'
  | 'playHere'
  | 'annotate'
  | 'buildBook'
  | 'openLichessGames'
  | 'openMyGames';
export type ScreenId = Exclude<ModuleId, 'home' | 'soon'>;

export type Target = { module: ScreenId } | { action: ShellAction } | { soon: string };

export interface RibbonItem {
  label: string;
  icon: RName;
  hint: string;
  /** For a drop-down this is its first entry; the button itself opens the list. */
  target: Target;
  /** A small button: icon and label on one line, three to a column. */
  small?: boolean;
  /** Entries of a drop-down. */
  menu?: RibbonItem[];
}

export interface RibbonGroup {
  label: string;
  items: RibbonItem[];
}

export interface Section {
  id: SectionId;
  label: string;
  tagline: string;
  /** Opened when the section tab is clicked. */
  start: ScreenId;
  groups: RibbonGroup[];
}

const m = (label: string, icon: RName, hint: string, module: ScreenId): RibbonItem => ({ label, icon, hint, target: { module } });
const s = (label: string, icon: RName, hint: string, soon: string): RibbonItem => ({ label, icon, hint, target: { soon } });
const x = (label: string, icon: RName, hint: string, action: ShellAction): RibbonItem => ({ label, icon, hint, target: { action } });
/** The same item as a small button. */
const sm = (item: RibbonItem): RibbonItem => ({ ...item, small: true });
/** A drop-down of items, as a small button. */
const dd = (label: string, icon: RName, hint: string, menu: RibbonItem[]): RibbonItem => ({
  label,
  icon,
  hint,
  target: menu[0].target,
  menu,
  small: true,
});

const copyMenu = () =>
  dd('Copy', 'copy', 'Copy the position or the game', [
    x('Copy position', 'copy', 'Copy the position as FEN', 'copyFen'),
    x('Copy game', 'list', 'Copy the game as PGN, with variations, comments and drawings', 'copyPgn'),
  ]);

const saveMenu = () =>
  dd('Save', 'save', 'Save the game to the open database, or as a PGN file', [
    x('Save to database', 'database', 'Add the game, with its variations and comments, to the open database', 'saveToDatabase'),
    x('Save as PGN file…', 'save', 'Save the game as a PGN file', 'savePgn'),
  ]);

const paste = () => sm(x('Paste', 'paste', 'Open a FEN or a PGN from the clipboard (also Cmd/Ctrl+V)', 'paste'));
const search = () => x('Search database', 'search', 'Find games that reached this position', 'searchHere');
const playHere = () => x('Play from here', 'swords', 'Play against the engine from this position', 'playHere');
const engineHere = () => x('Engine here', 'bolt', 'Run the engine on this position', 'engineHere');

export const SECTIONS: Section[] = [
  {
    id: 'play',
    label: 'Play',
    tagline: 'Games against the engine, a friend or the world.',
    start: 'play',
    groups: [
      {
        label: 'Opponent',
        items: [
          m('Computer', 'computer', 'Eight engine levels, with clocks', 'play'),
          m('Online', 'globe', 'Rated and casual games against people', 'online'),
          m('Lichess', 'knight', 'Play on lichess.org from here', 'lichess'),
          s('Correspondence', 'clock', 'Days-per-move games', 'correspondence'),
        ],
      },
      {
        label: 'My games',
        items: [
          x('Lichess games', 'knight', 'Open the database of your games played on Lichess', 'openLichessGames'),
          x('My games', 'user', 'Open your own database of games', 'openMyGames'),
        ],
      },
      {
        label: 'Training',
        items: [m('Sparring', 'swords', 'Adapting strength and handicap odds', 'play')],
      },
      {
        label: 'Events',
        items: [
          sm(m('Engine match', 'bolt', 'Two engines play each other', 'match')),
          sm(m('Broadcasts', 'trophy', 'Live and past tournaments from lichess.org', 'broadcasts')),
          sm(s('Tournaments', 'trophy', 'Arenas and Swiss events', 'tournaments')),
        ],
      },
      {
        label: 'Setup',
        items: [
          sm(m('Engines', 'cog', 'Add and choose UCI engines', 'engines')),
          sm(x('Board', 'palette', 'Board and piece style', 'boardStyle')),
        ],
      },
    ],
  },
  {
    id: 'analyse',
    label: 'Analyse',
    tagline: 'Engines, evaluation and the opening tree on one board.',
    start: 'analysis',
    groups: [
      {
        label: 'Board',
        items: [
          m('Analysis board', 'board', 'Variations, engines, book and database', 'analysis'),
          x('Annotate', 'pen', 'Annotation mode: add symbols, comments and drawings to the game', 'annotate'),
        ],
      },
      { label: 'Position', items: [paste(), copyMenu(), saveMenu(), search(), engineHere(), playHere()] },
      {
        label: 'Engines',
        items: [
          m('Engines', 'cog', 'Add and choose UCI engines and set threads and hash', 'engines'),
          sm(m('Deep analysis', 'target', 'Long background analysis of a position', 'deep')),
          sm(m('Cloud', 'cloud', 'Shared engine results for a position', 'cloud')),
          sm(m('Tablebases', 'table', 'Perfect play with seven pieces or fewer', 'tablebases')),
        ],
      },
      {
        label: 'Review',
        items: [
          m('Game review', 'chart', 'Evaluation graph, mistakes, accuracy and critical moments', 'review'),
          sm(m('Print and PDF', 'print', 'Diagrams and notation, printed or saved as PDF', 'print')),
        ],
      },
    ],
  },
  {
    id: 'prepare',
    label: 'Prepare',
    tagline: 'Openings, opponents and training for your next game.',
    start: 'prepare',
    groups: [
      { label: 'Position', items: [paste(), copyMenu(), saveMenu(), search(), engineHere()] },
      {
        label: 'Openings',
        items: [
          m('Books', 'book', 'Opening books: the Masters book, your own, and files', 'books'),
          m('Repertoire', 'tree', 'Lines you play, with training', 'repertoire'),
          sm(x('Build a book', 'plus', 'Make a book from your database', 'buildBook')),
          sm(m('Opening report', 'bars', 'Results, players and games for an opening', 'openings')),
          sm(m('ECO', 'list', 'Classify games by opening', 'eco')),
        ],
      },
      {
        label: 'Opponent',
        items: [
          m('Player dossier', 'user', 'Record, openings and rating of one player', 'players'),
          m('Motif search', 'search', 'Find tactical and strategic themes', 'motifs'),
        ],
      },
      {
        label: 'Train',
        items: [
          m('Puzzles', 'target', 'Mating patterns and finishes from your games', 'tactics'),
          sm(m('Opening trainer', 'star', 'Drill your repertoire', 'trainer')),
          sm(m('Endgames', 'flag', 'Practise the technique that wins and saves games', 'endgames')),
          sm(m('Crowd check', 'users', 'See what others found in a position', 'crowd')),
        ],
      },
    ],
  },
  {
    id: 'database',
    label: 'Database',
    tagline: 'Millions of games: open a database to search it, import and manage.',
    start: 'manager',
    groups: [
      {
        label: 'File',
        items: [
          x('Open', 'folder', 'Open a database folder and make it the main one', 'openDatabase'),
          sm(x('New', 'plus', 'Create an empty database', 'newDatabase')),
          sm(m('Import', 'import', 'Import PGN files, also .zst and .gz, into the open database', 'database')),
          sm(m('Export', 'export', 'Save games or a whole database as PGN', 'export')),
        ],
      },
      {
        label: 'Look up',
        items: [
          sm(m('Players', 'user', 'Look a player up: record, openings, rating', 'players')),
          sm(m('Tournaments', 'trophy', 'Events with standings and crosstables', 'tournaments')),
          sm(m('Statistics', 'bars', 'Results by period and rating', 'stats')),
        ],
      },
      {
        label: 'Manage',
        items: [
          m('Databases', 'layers', 'All your databases: click one to open it; rename, merge, export', 'manager'),
          sm(m('Reference', 'database', 'Large curated reference databases', 'reference')),
          sm(s('Cloud sync', 'sync', 'Share databases across devices', 'cloud')),
        ],
      },
    ],
  },
];

export interface Feature {
  title: string;
  icon: RName;
  summary: string;
  needs: string[];
  /** What to use today, if anything comes close. */
  meanwhile?: { label: string; module: ScreenId };
}

const f = (
  title: string,
  icon: RName,
  summary: string,
  needs: string[],
  meanwhile?: Feature['meanwhile'],
): Feature => ({ title, icon, summary, needs, meanwhile });

const DB = { label: 'Search the database', module: 'database' } as const;

export const FEATURES: Record<string, Feature> = {
  correspondence: f('Correspondence chess', 'clock', 'Games with days to move, kept across restarts and devices.', ['Game storage on the server.', 'Notifications when it is your move.'], { label: 'Play online here', module: 'online' }),
  tournaments: f('Tournaments', 'trophy', 'Arena and Swiss events on the game server, with live standings.', ['Pairing and standings on the server.', 'A lobby and standings screen.'], { label: 'Play online', module: 'online' }),



  cloud: f('Cloud sync', 'sync', 'Databases, repertoires and training progress shared across PC, mobile and web.', ['Accounts and storage on the server.', 'Conflict-safe sync of database folders.'], DB),
};

export function sectionOf(module: string): SectionId | null {
  switch (module) {
    case 'play':
    case 'online':
    case 'engines':
    case 'match':
    case 'lichess':
    case 'broadcasts':
      return 'play';
    case 'analysis':
    case 'review':
    case 'print':
    case 'deep':
    case 'cloud':
    case 'tablebases':
      return 'analyse';
    case 'prepare':
    case 'tactics':
    case 'repertoire':
    case 'trainer':
    case 'openings':
    case 'books':
    case 'eco':
    case 'endgames':
    case 'crowd':
      return 'prepare';
    case 'database':
    case 'export':
    case 'tournaments':
    case 'stats':
    case 'players':
    case 'manager':
    case 'reference':
    case 'motifs':
      return 'database';
    default:
      return null;
  }
}

/** How many ribbon tools work today, and how many are planned. */
export function coverage(): { built: number; planned: number } {
  const seen = new Set<string>();
  let built = 0;
  let planned = 0;
  for (const sec of SECTIONS)
    for (const g of sec.groups)
      for (const i of g.items.flatMap((it) => it.menu ?? [it])) {
        const t = i.target;
        const key = 'module' in t ? `m:${t.module}:${i.label}` : 'soon' in t ? `s:${t.soon}` : `a:${t.action}`;
        if (seen.has(key)) continue;
        seen.add(key);
        if ('soon' in t) planned++;
        else built++;
      }
  return { built, planned };
}
