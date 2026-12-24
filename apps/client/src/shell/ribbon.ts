// The tools on the ribbon. Each page has those that go with what is being done
// there, in named groups, and no others: playing the computer, there is
// nothing about Lichess. To begin something else one goes to Home. A tool that
// belongs here but cannot be used yet (no moves to save, no database open) is
// greyed, so nothing jumps about while one works.

import type { RName } from '../components/Art';
import type { ModuleId } from './modules';
import { PAGES, sectionOf, type ScreenId, type SectionId } from './sections';

export type ShellAction =
  | 'copyFen'
  | 'copyPgn'
  | 'paste'
  | 'savePgn'
  | 'share'
  | 'toRepertoire'
  | 'saveToDatabase'
  | 'saveAsNewGame'
  | 'playHere'
  | 'newComputerGame'
  | 'flip'
  | 'boardStyle'
  | 'annotate'
  | 'buildBook'
  | 'openLichessGames'
  | 'openMyGames';

export type Target = { module: ScreenId } | { action: ShellAction };

export interface RibbonItem {
  label: string;
  icon: RName;
  hint: string;
  /** For a drop-down this is its first entry; the button itself opens the list. */
  target: Target;
  /** Small ones stack three to a column; the others fill the height. */
  small?: boolean;
  /** Entries of a drop-down. */
  menu?: RibbonItem[];
  /** What it cannot do without. */
  needs?: 'moves' | 'db';
  /** It cannot be used now. */
  disabled?: boolean;
}

export interface RibbonGroup {
  label: string;
  items: RibbonItem[];
}

/** What the tools depend on, besides the page. */
export interface Now {
  /** The pages with a game on them, being played or over. */
  games: Partial<Record<ModuleId, boolean>>;
  /** Whether the game that Copy and Save would take has any moves. */
  moves: boolean;
  /** Whether a database is open. */
  db: boolean;
}

const NEEDS_DB: ScreenId[] = ['database', 'browse', 'motifs', 'cleanup', 'players', 'tournaments', 'stats', 'export'];
const NEEDS_MOVES: ScreenId[] = ['review', 'print'];

const page = (module: ScreenId): RibbonItem => ({
  label: PAGES[module].label,
  icon: PAGES[module].icon,
  hint: PAGES[module].hint,
  target: { module },
  needs: NEEDS_DB.includes(module) ? 'db' : NEEDS_MOVES.includes(module) ? 'moves' : undefined,
});
const act = (label: string, icon: RName, hint: string, action: ShellAction, needs?: RibbonItem['needs']): RibbonItem => ({ label, icon, hint, target: { action }, needs });
const sm = (item: RibbonItem): RibbonItem => ({ ...item, small: true });
const group = (label: string, ...items: RibbonItem[]): RibbonGroup => ({ label, items });

const COPY: RibbonItem = {
  ...sm(act('Copy', 'copy', 'Copy the position or the game', 'copyFen')),
  menu: [act('Copy position', 'copy', 'Copy the position as FEN', 'copyFen'), act('Copy game', 'list', 'Copy the game as PGN, with variations, comments and drawings', 'copyPgn', 'moves')],
};
const SAVE: RibbonItem = {
  ...sm(act('Save', 'save', 'Save the game to a database, or as a PGN file', 'saveToDatabase', 'moves')),
  menu: [
    act('Save to database', 'database', 'Save the changes to a game from a database, or add a new game to one', 'saveToDatabase'),
    act('Save as a new game…', 'plus', 'Add the game, with its variations and comments, to a database', 'saveAsNewGame'),
    act('Save as PGN file…', 'save', 'Save the game as a PGN file', 'savePgn'),
  ],
};
const PASTE = sm(act('Paste', 'paste', 'Open a FEN or a PGN from the clipboard (also Cmd/Ctrl+V)', 'paste'));
const SHARE = sm(act('Share', 'link', 'Make a link to the game or the position, for anyone', 'share'));
const TO_REPERTOIRE = sm(act('To repertoire', 'book', 'Add the opening of this game to your repertoire, up to the move you choose', 'toRepertoire', 'moves'));
const FLIP = act('Flip board', 'board', 'See the board from the other side (F)', 'flip');
const STYLE = act('Board style', 'palette', 'The colours of the board, and the pieces', 'boardStyle');

const BOARD = group('Board', STYLE);
const GAME_BOARD = group('Board', FLIP, STYLE);
const MY_GAMES = group('My games', act('My games', 'user', 'Open your own database of games', 'openMyGames'), act('Lichess games', 'knight', 'Open the database of your games played on Lichess', 'openLichessGames'));
const WATCH = group('Watch', page('broadcasts'), page('match'));
const ENGINES = group('Setup', page('engines'));
const REVIEW = group('Review', page('review'), page('print'));
const POSITION = group('Position', page('deep'), sm(page('cloud')), sm(page('tablebases')), sm(page('crowd')));
const OPENINGS = group('Openings', page('repertoire'), page('trainer'), sm(page('books')), sm(page('openings')), sm(page('eco')), sm(act('Build a book', 'plus', 'Make a book from your database', 'buildBook', 'db')));
const OPPONENT = group('Opponent', page('opponent'), sm(page('players')), sm(page('onlinegames')));
const TRAINING = group('Training', page('tactics'), page('mistakes'), sm(page('middlegame')), sm(page('endgames')), sm(page('replay')));
const DATABASE = [
  group('Databases', page('manager')),
  group('Look up', page('database'), page('browse'), page('motifs'), sm(page('players')), sm(page('tournaments')), sm(page('stats'))),
  group('Get games', sm(page('weekly')), sm(page('onlinegames')), sm(page('reference'))),
  group('Look after', sm(page('cleanup')), sm(page('export'))),
];

function groupsOf(module: ModuleId, section: SectionId | null, now: Now): RibbonGroup[] {
  switch (module) {
    case 'home':
    case 'settings':
      return [];

    case 'newgame':
      return [group('People', page('people')), MY_GAMES, WATCH, ENGINES];
    case 'play':
      // Before a game there is nothing to turn, copy or save: these would
      // take the game of another board.
      return now.games.play ? [group('Game', act('New game', 'swords', 'Choose the strength, colour and clock of another game', 'newComputerGame')), GAME_BOARD, group('This game', page('review'), COPY, SAVE, SHARE)] : [BOARD];
    case 'lichess':
      return now.games.lichess ? [GAME_BOARD] : [group('My games', MY_GAMES.items[1])];
    case 'online':
      return now.games.online ? [GAME_BOARD] : [group('People', page('people')), group('My games', MY_GAMES.items[0])];
    case 'correspondence':
      return now.games.correspondence ? [GAME_BOARD] : [group('People', page('people')), group('My games', MY_GAMES.items[0])];
    case 'broadcasts':
      return [WATCH];
    case 'people':
      return [group('Play', page('online'), page('correspondence'))];
    case 'match':
      return [WATCH, ENGINES, BOARD];
    case 'engines':
      return section === 'play' ? [WATCH, ENGINES] : [group('Board', page('analysis')), POSITION, ENGINES];

    case 'analysis':
      return [
        group('Board', act('Annotate', 'pen', 'Add symbols, comments and drawings to the game', 'annotate')),
        group('Game', PASTE, COPY, SAVE, SHARE, TO_REPERTOIRE),
        REVIEW,
        group('Position', act('Play from here', 'swords', 'Play against the engine from this position', 'playHere'), ...POSITION.items),
        ENGINES,
      ];
    case 'review':
    case 'print':
      return [group('Board', page('analysis')), REVIEW, group('Game', COPY, SAVE, SHARE)];
    case 'deep':
    case 'cloud':
    case 'tablebases':
    case 'crowd':
      return [group('Board', page('analysis')), POSITION, ENGINES];

    case 'prepare':
      return [OPENINGS, OPPONENT, TRAINING];
    case 'repertoire':
    case 'openings':
    case 'books':
    case 'eco':
      return [OPENINGS];
    case 'trainer':
      return [OPENINGS, BOARD];
    case 'opponent':
      return [OPPONENT];
    case 'tactics':
    case 'endgames':
    case 'mistakes':
    case 'middlegame':
    case 'replay':
      return [TRAINING, BOARD];

    // Opened from Prepare these are about an opponent, else about the database.
    case 'players':
    case 'onlinegames':
      return section === 'prepare' ? [OPPONENT] : DATABASE;
    case 'manager':
    case 'database':
    case 'browse':
    case 'motifs':
    case 'tournaments':
    case 'stats':
    case 'cleanup':
    case 'export':
    case 'weekly':
    case 'reference':
      return DATABASE;
  }
}

/** The ribbon of a page opened from `section`; empty if the page has none. */
export function ribbonFor(module: ModuleId, section: SectionId | null, now: Now): RibbonGroup[] {
  // The page that is open is never greyed.
  const usable = (i: RibbonItem): RibbonItem => ({
    ...i,
    menu: i.menu?.map(usable),
    disabled: !('module' in i.target && i.target.module === module) && ((i.needs === 'moves' && !now.moves) || (i.needs === 'db' && !now.db)),
  });
  return groupsOf(module, section, now).map((g) => ({ ...g, items: g.items.map(usable) }));
}

/** Pages that belong to more than one section stay in the one they were opened from. */
const SHARED: Partial<Record<ScreenId, SectionId[]>> = {
  engines: ['play', 'analyse'],
  players: ['prepare', 'database'],
  onlinegames: ['prepare', 'database'],
};

/** The section a tool used in `here` opens in. */
export function sectionFor(target: Target, here: SectionId): SectionId {
  if (!('module' in target) || SHARED[target.module]?.includes(here)) return here;
  return sectionOf(target.module) ?? here;
}
