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
export type ShellAction = 'openDatabase' | 'newDatabase' | 'boardStyle' | 'settings';
export type ScreenId = Exclude<ModuleId, 'home' | 'soon'>;

export type Target = { module: ScreenId } | { action: ShellAction } | { soon: string };

export interface RibbonItem {
  label: string;
  icon: RName;
  hint: string;
  target: Target;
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
          s('Lichess', 'link', 'Play on lichess.org from here', 'lichess'),
          s('Correspondence', 'clock', 'Days-per-move games', 'correspondence'),
        ],
      },
      {
        label: 'Training partner',
        items: [
          s('Sparring', 'swords', 'An opponent that adapts its strength to you', 'sparring'),
          s('Handicap', 'sliders', 'Time, material and opening odds', 'sparring'),
        ],
      },
      {
        label: 'Events',
        items: [
          s('Engine match', 'bolt', 'Two engines play each other', 'engine-match'),
          s('Tournaments', 'trophy', 'Arenas and Swiss events', 'tournaments'),
        ],
      },
      {
        label: 'Setup',
        items: [
          m('Engines', 'cog', 'Add and choose UCI engines', 'engines'),
          x('Board', 'palette', 'Board and piece style', 'boardStyle'),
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
          m('Analysis board', 'board', 'Engine, opening tree, notation and position search', 'analysis'),
          s('Annotate', 'pen', 'Comments, symbols, arrows and coloured squares', 'annotate'),
        ],
      },
      {
        label: 'Engines',
        items: [
          m('Engines', 'cog', 'Add and choose UCI engines', 'engines'),
          s('Multi-engine', 'layers', 'Several engines on the same position', 'multi-engine'),
          s('Deep analysis', 'target', 'Long background analysis of a position', 'deep-analysis'),
          s('Cloud', 'cloud', 'Shared engine results for a position', 'cloud-analysis'),
          s('Tablebases', 'table', 'Perfect play with seven pieces or fewer', 'tablebases'),
        ],
      },
      {
        label: 'Review a game',
        items: [
          s('Centipawn graph', 'chart', 'Evaluation after every move', 'centipawn'),
          s('Blunder check', 'shield', 'Find the moves that threw the game away', 'blunder-check'),
          s('Game report', 'list', 'Mistakes, blunders and accuracy', 'report'),
          s('Critical moments', 'flag', 'Positions where the game turned', 'critical'),
        ],
      },
      {
        label: 'Share',
        items: [s('Print and PDF', 'print', 'Diagrams, notation and annotations', 'print')],
      },
    ],
  },
  {
    id: 'prepare',
    label: 'Prepare',
    tagline: 'Openings, opponents and training for your next game.',
    start: 'tactics',
    groups: [
      {
        label: 'Openings',
        items: [
          s('Books', 'book', 'Open Polyglot (.bin) opening books', 'books'),
          s('Build a book', 'plus', 'Make a book from your database', 'book-builder'),
          s('Repertoire', 'tree', 'Lines you play, with training', 'repertoire'),
          s('Opening report', 'bars', 'Results, ratings and plans for an opening', 'opening-report'),
          s('ECO', 'list', 'Classify games by opening', 'eco'),
        ],
      },
      {
        label: 'Opponent',
        items: [
          s('Player dossier', 'user', 'Openings, results and form of one player', 'scouting'),
          s('Motif search', 'search', 'Find tactical and strategic themes', 'motifs'),
        ],
      },
      {
        label: 'Train',
        items: [
          m('Puzzles', 'target', 'Mating patterns and finishes from your games', 'tactics'),
          s('Opening trainer', 'star', 'Drill your repertoire', 'opening-trainer'),
          s('Endgames', 'flag', 'Practise the technique that wins and saves games', 'endgame-trainer'),
          s('Crowd check', 'users', 'See what others found in a position', 'crowd-eval'),
        ],
      },
    ],
  },
  {
    id: 'database',
    label: 'Database',
    tagline: 'Millions of games: search, import and manage.',
    start: 'database',
    groups: [
      {
        label: 'File',
        items: [
          x('Open', 'folder', 'Open a database folder', 'openDatabase'),
          x('New', 'plus', 'Create an empty database', 'newDatabase'),
          m('Import', 'import', 'Import PGN files, also .zst and .gz', 'database'),
          s('Export', 'export', 'Save games as PGN', 'export'),
        ],
      },
      {
        label: 'Find',
        items: [m('Search', 'search', 'Players, events, results, ratings, openings, material and positions', 'database')],
      },
      {
        label: 'Look up',
        items: [
          s('Players', 'user', 'Every player, with their games', 'player-index'),
          s('Tournaments', 'trophy', 'Events with crosstables', 'tournament-view'),
          s('Rating chart', 'chart', 'A player\u2019s rating over time', 'rating-chart'),
          s('Statistics', 'bars', 'Results by opening, year and rating', 'stats'),
        ],
      },
      {
        label: 'Manage',
        items: [
          s('Manager', 'layers', 'Merge, deduplicate and compact databases', 'db-manager'),
          s('Reference', 'database', 'Large curated reference databases', 'reference'),
          s('Cloud sync', 'sync', 'Share databases across devices', 'cloud'),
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

const ANALYSE = { label: 'Use the analysis board', module: 'analysis' } as const;
const DB = { label: 'Search the database', module: 'database' } as const;

export const FEATURES: Record<string, Feature> = {
  lichess: f('Lichess', 'link', 'Play rated games on lichess.org, watch top games live and import your game history.', [
    'Sign-in with a Lichess personal token (OAuth with PKCE).',
    'The Board API for playing: seeks, the event stream and the move stream.',
    'Game export into the open database.',
  ], { label: 'Play online here', module: 'online' }),
  correspondence: f('Correspondence chess', 'clock', 'Games with days to move, kept across restarts and devices.', ['Game storage on the server.', 'Notifications when it is your move.'], { label: 'Play online here', module: 'online' }),
  sparring: f('Sparring and handicap', 'swords', 'A partner that adapts its strength to yours, with odds of time, material or opening.', ['Strength control in the engine.', 'Handicap options on the Play screen.'], { label: 'Play the computer', module: 'play' }),
  'engine-match': f('Engine against engine', 'bolt', 'Pit two engines against each other with a time control and keep the games.', ['A match runner that drives two UCI engines.', 'Saving finished games to the open database.'], { label: 'Manage engines', module: 'engines' }),
  tournaments: f('Tournaments', 'trophy', 'Arena and Swiss events on the game server, with live standings.', ['Pairing and standings on the server.', 'A lobby and standings screen.'], { label: 'Play online', module: 'online' }),

  annotate: f('Annotation', 'pen', 'Comment on moves, add symbols such as !? and \u00b1, and draw arrows and coloured squares.', ['Comments and symbols stored with a game (PGN already carries them).', 'Arrow and square drawing on the board.'], ANALYSE),
  'multi-engine': f('Several engines at once', 'layers', 'Run two or more engines on the same position and compare their lines.', ['More than one running engine process.', 'A column per engine in the analysis panel.'], { label: 'Manage engines', module: 'engines' }),
  'deep-analysis': f('Deep analysis', 'target', 'Let an engine think for a long time on a position, in the background, and keep what it found.', ['Long-running analysis that survives leaving the screen.', 'A saved result per position.'], ANALYSE),
  'cloud-analysis': f('Cloud analysis', 'cloud', 'Look up and share engine results for a position.', ['A shared store of evaluations on the server.'], ANALYSE),
  tablebases: f('Endgame tablebases', 'table', 'Exact results for positions with seven pieces or fewer.', ['A tablebase reader (Syzygy) in the backend.', 'A result panel beside the board.'], ANALYSE),
  centipawn: f('Centipawn graph', 'chart', 'Chart the evaluation after every move of a game and mark where it swung.', ['A background pass that analyses each position of a game.', 'A graph under the board that jumps to the move you click.'], ANALYSE),
  'blunder-check': f('Blunder check', 'shield', 'Find the moves that changed the result and see what should have been played.', ['The centipawn pass.', 'Thresholds for inaccuracies, mistakes and blunders.'], ANALYSE),
  report: f('Game report', 'list', 'Count mistakes for each side and give an accuracy score.', ['The centipawn pass.', 'A summary view.'], ANALYSE),
  critical: f('Critical moments', 'flag', 'Jump to the positions where the game turned.', ['The centipawn pass.', 'A list of swings above a chosen size.'], ANALYSE),
  print: f('Print and PDF', 'print', 'Print a game with diagrams, notation and annotations, or save it as a PDF.', ['Diagram rendering to print layout.', 'A print stylesheet or PDF writer.'], ANALYSE),

  books: f('Opening books', 'book', 'Open Polyglot (.bin) book files, see book moves with weights and let engines use them.', ['A book reader in the Rust backend.', 'A book panel beside the board and a book choice for engine games.'], ANALYSE),
  'book-builder': f('Build a book', 'plus', 'Make an opening book from the games in a database.', ['The opening tree written out as a Polyglot file.'], ANALYSE),
  repertoire: f('Repertoire', 'tree', 'Build the lines you play as White and Black and keep them with comments.', ['A repertoire store: a tree of moves with notes.', 'Import from games and from the opening tree.'], { label: 'Practise with puzzles', module: 'tactics' }),
  'opening-report': f('Opening report', 'bars', 'Results, average rating, typical plans and key games for an opening.', ['Statistics by ECO code or position.', 'A report view.'], ANALYSE),
  eco: f('ECO classification', 'list', 'Name the opening of every game and search by code.', ['An ECO table and a pass over the database to label games.'], DB),
  scouting: f('Player dossier', 'user', 'How a player opens with each colour, how they score and what they have played lately.', ['A player filter on the opening tree.', 'A summary by colour and period.'], DB),
  motifs: f('Motif search', 'search', 'Find games with a tactical or strategic theme: a sacrifice, a passed pawn, an opposite-coloured bishops ending.', ['Pattern detectors over the games.', 'A theme filter in the search.'], DB),
  'opening-trainer': f('Opening trainer', 'star', 'Drill your repertoire with spaced repetition.', ['A repertoire.', 'A scheduler for repeats.'], { label: 'Practise with puzzles', module: 'tactics' }),
  'endgame-trainer': f('Endgame trainer', 'flag', 'Practise the technique that wins and saves games, against the engine.', ['A set of starting positions.', 'Tablebase checking of your moves.'], { label: 'Play the computer', module: 'play' }),
  'crowd-eval': f('Crowd check', 'users', 'See what other players and engines found in a position.', ['A shared store of evaluations.'], ANALYSE),

  export: f('Export', 'export', 'Save the games you have found, or a whole database, as PGN.', ['A PGN writer in the database crate.', 'A save dialog.'], DB),
  'player-index': f('Players', 'user', 'Browse every player in the database with their games.', ['A name index with counts.'], DB),
  'tournament-view': f('Tournaments', 'trophy', 'Browse events and open a crosstable.', ['An event index.', 'A crosstable view.'], DB),
  'rating-chart': f('Rating chart', 'chart', 'A player\u2019s rating over time.', ['Ratings by date per player.'], DB),
  stats: f('Statistics', 'bars', 'Results by opening, year, rating band and colour.', ['Aggregate queries over the index.'], DB),
  'db-manager': f('Database manager', 'layers', 'Merge databases, remove duplicate games and compact storage.', ['Merge and de-duplication in the database crate.', 'A list of databases with sizes.'], DB),
  reference: f('Reference databases', 'database', 'Large, curated game collections ready to download.', ['A catalogue and a downloader.'], DB),
  cloud: f('Cloud sync', 'sync', 'Databases, repertoires and training progress shared across PC, mobile and web.', ['Accounts and storage on the server.', 'Conflict-safe sync of database folders.'], DB),
};

export function sectionOf(module: string): SectionId | null {
  switch (module) {
    case 'play':
    case 'online':
    case 'engines':
      return 'play';
    case 'analysis':
      return 'analyse';
    case 'tactics':
      return 'prepare';
    case 'database':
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
      for (const i of g.items) {
        const t = i.target;
        const key = 'module' in t ? `m:${t.module}:${i.label}` : 'soon' in t ? `s:${t.soon}` : `a:${t.action}`;
        if (seen.has(key)) continue;
        seen.add(key);
        if ('soon' in t) planned++;
        else built++;
      }
  return { built, planned };
}
