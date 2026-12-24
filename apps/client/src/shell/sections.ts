// The four working areas of the app, and every page in them. Which of them a
// page's ribbon has is in ribbon.ts. What is not built yet is not shown: see
// docs/FEATURES.md.

import type { RName, SectionKey } from '../components/Art';
import type { ModuleId } from './modules';

export type SectionId = Exclude<SectionKey, 'home'>;
export type ScreenId = Exclude<ModuleId, 'home'>;

export interface Section {
  id: SectionId;
  label: string;
  tagline: string;
  /** Opened when the section is clicked. */
  start: ScreenId;
}

export const SECTIONS: Section[] = [
  { id: 'play', label: 'Play', tagline: 'Games against the engine, a friend or the world.', start: 'newgame' },
  { id: 'analyse', label: 'Analyse', tagline: 'Engines, evaluation and the opening tree on one board.', start: 'analysis' },
  { id: 'prepare', label: 'Prepare', tagline: 'Openings, opponents and training for your next game.', start: 'prepare' },
  { id: 'database', label: 'Database', tagline: 'Millions of games: open a database to search it, import and manage.', start: 'manager' },
];

export interface PageInfo {
  label: string;
  hint: string;
  icon: RName;
}

const page = (label: string, icon: RName, hint: string): PageInfo => ({ label, icon, hint });

export const PAGES: Record<ScreenId, PageInfo> = {
  newgame: page('New game', 'swords', 'Choose who to play'),
  play: page('Computer', 'computer', 'Eight engine levels, with clocks, odds and strength that adapts'),
  lichess: page('Lichess', 'knight', 'Play on lichess.org from here'),
  online: page('4Knights server', 'globe', 'Rated and casual games on a server of your own or a club’s'),
  correspondence: page('Correspondence', 'cloud', 'Games with days for each move, on the 4Knights server'),
  people: page('Friends', 'users', 'Friends, people you follow, and anybody’s results'),
  broadcasts: page('Broadcasts', 'trophy', 'Live and past tournaments from lichess.org'),
  match: page('Engine match', 'bolt', 'Two engines play each other'),
  engines: page('Engines', 'cog', 'Add and choose UCI engines, and set threads and hash'),

  analysis: page('Analysis board', 'board', 'Moves, variations, engines and the database on one board'),
  review: page('Review', 'chart', 'Evaluation graph, mistakes, accuracy and critical moments'),
  print: page('Print and PDF', 'print', 'Diagrams and notation, printed or saved as PDF'),
  deep: page('Deep analysis', 'target', 'Long background analysis of the position'),
  cloud: page('Cloud analysis', 'cloud', 'Shared engine results for the position'),
  tablebases: page('Tablebases', 'table', 'Perfect play with seven pieces or fewer'),
  crowd: page('Crowd check', 'users', 'What strong players have played in the position'),

  prepare: page('Prepare', 'home', 'What is due today, your puzzles and your opponents'),
  trainer: page('Practise', 'star', 'Play your lines from memory; each comes back when it is due'),
  repertoire: page('Repertoire', 'tree', 'The lines you play, and openings to add'),
  tactics: page('Puzzles', 'target', 'Tactics by theme, at your level'),
  replay: page('Guess the move', 'bolt', 'Play through a game and find each move yourself'),
  endgames: page('Endgames', 'flag', 'The technique that wins and saves games'),
  mistakes: page('My mistakes', 'shield', 'The moves that cost you in your own games, until you find better ones'),
  middlegame: page('Middlegames', 'swords', 'Typical positions: the plans, model games, and playing them out'),
  openings: page('Opening report', 'bars', 'Results, players and games for an opening'),
  books: page('Opening books', 'book', 'The Masters book, your own, and files'),
  eco: page('Opening codes', 'list', 'Name the opening of a game by its ECO code'),
  opponent: page('Opponent', 'user', 'What they play, where they lose, and how your lines meet theirs'),
  players: page('Players', 'user', 'Look a player up: record, openings, rating'),
  onlinegames: page('Games from the internet', 'cloud', 'Bring in games played on Lichess or Chess.com'),

  manager: page('Databases', 'layers', 'All your databases: open, rename, merge, export'),
  database: page('Games', 'list', 'Search the games of the open database, and import into it'),
  browse: page('Browse', 'users', 'Every player, tournament, place and tag, with their games'),
  motifs: page('Advanced search', 'search', 'Find games by pawn structure, material, sacrifices and more'),
  tournaments: page('Tournaments', 'trophy', 'Events with standings and crosstables'),
  stats: page('Statistics', 'bars', 'Results by period and rating'),
  weekly: page('Weekly games', 'globe', 'The newest tournament games, every Monday, from The Week in Chess'),
  reference: page('Reference databases', 'database', 'Large free collections, and where to get them'),
  cleanup: page('Clean up', 'table', 'Find games stored twice, and names spelled in several ways'),
  export: page('Export', 'export', 'Save games or a whole database as PGN'),

  settings: page('Settings', 'cog', 'Appearance, engines, updates and about'),
};

export function sectionOf(module: string): SectionId | null {
  switch (module) {
    case 'newgame':
    case 'play':
    case 'online':
    case 'correspondence':
    case 'people':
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
    case 'crowd':
    case 'engines':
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
    case 'mistakes':
    case 'middlegame':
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
