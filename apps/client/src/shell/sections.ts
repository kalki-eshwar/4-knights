// The four working areas of the app and the tools of each. A tool opens a
// screen (`module`) or runs a shell action (`action`). The bar under the tabs
// shows the main ones, or those the user pinned (see toolbar.ts); the rest are
// in its More menu. What is not built yet is not shown: see docs/FEATURES.md.

import type { RName, SectionKey } from '../components/Art';
import type { ModuleId } from './modules';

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
  | 'saveAsNewGame'
  | 'searchHere'
  | 'engineHere'
  | 'playHere'
  | 'annotate'
  | 'buildBook'
  | 'openLichessGames'
  | 'openMyGames';
export type ScreenId = Exclude<ModuleId, 'home'>;

export type Target = { module: ScreenId } | { action: ShellAction };

export interface RibbonItem {
  label: string;
  icon: RName;
  hint: string;
  /** For a drop-down this is its first entry; the button itself opens the list. */
  target: Target;
  /** One of the few on the bar until the user chooses. */
  main?: boolean;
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
const x = (label: string, icon: RName, hint: string, action: ShellAction): RibbonItem => ({ label, icon, hint, target: { action } });
/** A tool that is on the bar from the start. */
const top = (item: RibbonItem): RibbonItem => ({ ...item, main: true });
/** A drop-down of items. */
const dd = (label: string, icon: RName, hint: string, menu: RibbonItem[]): RibbonItem => ({
  label,
  icon,
  hint,
  target: menu[0].target,
  menu,
});

const copyMenu = () =>
  dd('Copy', 'copy', 'Copy the position or the game', [
    x('Copy position', 'copy', 'Copy the position as FEN', 'copyFen'),
    x('Copy game', 'list', 'Copy the game as PGN, with variations, comments and drawings', 'copyPgn'),
  ]);

const saveMenu = () =>
  dd('Save', 'save', 'Save the game to a database, or as a PGN file', [
    x('Save to database', 'database', 'Save the changes to a game from a database, or add a new game to one', 'saveToDatabase'),
    x('Save as a new game…', 'plus', 'Add the game, with its variations and comments, to a database', 'saveAsNewGame'),
    x('Save as PGN file…', 'save', 'Save the game as a PGN file', 'savePgn'),
  ]);

const paste = () => x('Paste', 'paste', 'Open a FEN or a PGN from the clipboard (also Cmd/Ctrl+V)', 'paste');
const search = () => x('Search database', 'search', 'Find games that reached this position', 'searchHere');
const playHere = () => x('Play from here', 'swords', 'Play against the engine from this position', 'playHere');
const engineHere = () => x('Engine here', 'bolt', 'Run the engine on this position', 'engineHere');

export const SECTIONS: Section[] = [
  {
    id: 'play',
    label: 'Play',
    tagline: 'Games against the engine, a friend or the world.',
    start: 'newgame',
    groups: [
      {
        label: 'Play',
        items: [
          top(m('New game', 'swords', 'Choose who to play', 'newgame')),
          m('Computer', 'computer', 'Eight engine levels, with clocks, odds and strength that adapts', 'play'),
          m('Lichess', 'knight', 'Play on lichess.org from here', 'lichess'),
          m('4Knights server', 'globe', 'Rated and casual games on a server of your own or a club’s', 'online'),
        ],
      },
      {
        label: 'Your games',
        items: [
          top(x('My games', 'user', 'Open your own database of games', 'openMyGames')),
          x('Lichess games', 'knight', 'Open the database of your games played on Lichess', 'openLichessGames'),
        ],
      },
      {
        label: 'Watch',
        items: [
          top(m('Broadcasts', 'trophy', 'Live and past tournaments from lichess.org', 'broadcasts')),
          m('Engine match', 'bolt', 'Two engines play each other', 'match'),
        ],
      },
      {
        label: 'Setup',
        items: [m('Engines', 'cog', 'Add and choose UCI engines', 'engines'), x('Board', 'palette', 'Board and piece style', 'boardStyle')],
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
        label: 'Game',
        items: [
          top(m('Board', 'board', 'Variations, engines, book and database', 'analysis')),
          top(m('Review', 'chart', 'Evaluation graph, mistakes, accuracy and critical moments', 'review')),
          top(x('Annotate', 'pen', 'Annotation mode: add symbols, comments and drawings to the game', 'annotate')),
          m('Print and PDF', 'print', 'Diagrams and notation, printed or saved as PDF', 'print'),
        ],
      },
      { label: 'Position', items: [top(paste()), top(copyMenu()), top(saveMenu()), search(), engineHere(), playHere()] },
      {
        label: 'Engines',
        items: [
          m('Engines', 'cog', 'Add and choose UCI engines and set threads and hash', 'engines'),
          m('Deep analysis', 'target', 'Long background analysis of a position', 'deep'),
          m('Cloud analysis', 'cloud', 'Shared engine results for a position', 'cloud'),
          m('Tablebases', 'table', 'Perfect play with seven pieces or fewer', 'tablebases'),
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
      {
        label: 'Train',
        items: [
          top(m('Overview', 'home', 'What is due today, your puzzles and your opponents', 'prepare')),
          top(m('Practise', 'star', 'Play your lines from memory; each comes back when it is due', 'trainer')),
          top(m('Puzzles', 'target', 'Tactics by theme, at your level', 'tactics')),
          m('Guess the move', 'bolt', 'Play through a game and find each move yourself', 'replay'),
          m('Endgames', 'flag', 'Practise the technique that wins and saves games', 'endgames'),
          m('Crowd check', 'users', 'See what others found in a position', 'crowd'),
        ],
      },
      {
        label: 'Openings',
        items: [
          top(m('Repertoire', 'tree', 'The lines you play, and openings to add', 'repertoire')),
          m('Opening report', 'bars', 'Results, players and games for an opening', 'openings'),
          m('Opening books', 'book', 'Opening books: the Masters book, your own, and files', 'books'),
          m('Opening codes', 'list', 'Name the opening of a game by its ECO code', 'eco'),
        ],
      },
      {
        label: 'Opponent',
        items: [
          top(m('Opponent', 'user', 'What they play, where they lose, and how your lines meet theirs', 'opponent')),
          m('Players', 'user', 'Look a player up: record, openings, rating', 'players'),
        ],
      },
      // For the board, opened from here.
      { label: 'Position', items: [paste(), copyMenu(), saveMenu(), search(), engineHere()] },
    ],
  },
  {
    id: 'database',
    label: 'Database',
    tagline: 'Millions of games: open a database to search it, import and manage.',
    start: 'manager',
    groups: [
      {
        label: 'Look up',
        items: [
          top(m('Databases', 'layers', 'All your databases: click one to open it; rename, merge, export', 'manager')),
          top(m('Games', 'list', 'Search the games of the open database, and import into it', 'database')),
          top(m('Browse', 'users', 'Every player, tournament, place and tag, with their games', 'browse')),
          top(m('Advanced search', 'search', 'Find games by pawn structure, material, sacrifices and more', 'motifs')),
          m('Players', 'user', 'Look a player up: record, openings, rating', 'players'),
          m('Tournaments', 'trophy', 'Events with standings and crosstables', 'tournaments'),
          m('Statistics', 'bars', 'Results by period and rating', 'stats'),
        ],
      },
      {
        label: 'Get games',
        items: [
          m('Import a file', 'import', 'Import PGN files, also .zst and .gz, into the open database', 'database'),
          m('Weekly games', 'globe', 'The newest tournament games, every Monday, from The Week in Chess', 'weekly'),
          m('Games from the internet', 'cloud', 'Bring in the games you played on Lichess or Chess.com', 'onlinegames'),
          m('Reference databases', 'database', 'Large free collections, and where to get them', 'reference'),
        ],
      },
      {
        label: 'File',
        items: [
          x('Open', 'folder', 'Open a database folder and make it the main one', 'openDatabase'),
          x('New', 'plus', 'Create an empty database', 'newDatabase'),
          m('Export', 'export', 'Save games or a whole database as PGN', 'export'),
          m('Clean up', 'table', 'Find games stored twice, and players whose name is spelled in several ways', 'cleanup'),
        ],
      },
    ],
  },
];

export function sectionOf(module: string): SectionId | null {
  switch (module) {
    case 'newgame':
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
    case 'opponent':
    case 'tactics':
    case 'repertoire':
    case 'trainer':
    case 'openings':
    case 'books':
    case 'eco':
    case 'endgames':
    case 'crowd':
    case 'replay':
      return 'prepare';
    case 'database':
    case 'export':
    case 'tournaments':
    case 'stats':
    case 'players':
    case 'manager':
    case 'onlinegames':
    case 'cleanup':
    case 'browse':
    case 'weekly':
    case 'reference':
    case 'motifs':
      return 'database';
    default:
      return null;
  }
}
