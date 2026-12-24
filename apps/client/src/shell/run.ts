import type { Shell } from '../App';
import { START_FEN } from '../chess';
import { UP_TO } from './repGames';
import { getPrefs, setPref } from './prefs';
import { sectionFor, type Target } from './ribbon';
import type { SectionId } from './sections';

const ON_SCREEN = { playHere: 'board.playHere', newComputerGame: 'play.new', flip: 'board.flip' } as const;

/** The game on the board, up to the move that is shown. */
function boardToRepertoire(shell: Shell): void {
  const { startFen, moves, title, header, orientation } = shell.boardLine;
  if (startFen !== START_FEN) return shell.notify('A repertoire line begins from the usual starting position, and this game does not.', 'info');
  const at = moves.findIndex((m) => m.fen === shell.boardFen) + 1;
  const end = at === 0 || at === moves.length;
  shell.toRepertoire({
    games: [{ moves }],
    name: header ? `${header.white} – ${header.black}` : (title ?? 'My line'),
    color: orientation ?? 'w',
    upTo: end ? UP_TO : Math.ceil(at / 2),
  });
}

/** Does what a tool says, from within `section`. */
export function runTarget(shell: Shell, target: Target, section: SectionId): void {
  if ('module' in target) shell.go(target.module, sectionFor(target, section));
  else if (target.action === 'copyFen') void shell.copyPosition();
  else if (target.action === 'copyPgn') void shell.copyGame();
  else if (target.action === 'paste') void shell.pasteFromClipboard(section);
  else if (target.action === 'share') shell.share();
  else if (target.action === 'savePgn') void shell.saveGame();
  else if (target.action === 'saveToDatabase') void shell.saveToDatabase();
  else if (target.action === 'saveAsNewGame') void shell.saveToDatabase(true);
  else if (target.action === 'openLichessGames') void shell.openOwnDatabase('lichess');
  else if (target.action === 'openMyGames') void shell.openOwnDatabase('mine');
  else if (target.action === 'boardStyle') shell.openBoardSettings();
  else if (target.action === 'toRepertoire') boardToRepertoire(shell);
  else if (target.action === 'buildBook') shell.openBuildBook();
  else if (target.action === 'annotate') setPref('annotate', !getPrefs().annotate);
  // The rest is for the screen in front, as when a key is pressed.
  else window.dispatchEvent(new CustomEvent('sq-action', { detail: { id: ON_SCREEN[target.action], handled: false } }));
}
