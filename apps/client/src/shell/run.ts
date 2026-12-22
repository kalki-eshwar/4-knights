import type { Shell } from '../App';
import { getPrefs, setPref } from './prefs';
import type { SectionId, Target } from './sections';

/** Does what a tool or home chip says, from within `section`. */
export function runTarget(shell: Shell, target: Target, section: SectionId): void {
  if ('module' in target) shell.go(target.module, section);
  else if (target.action === 'openDatabase') void shell.openDatabase();
  else if (target.action === 'newDatabase') void shell.newDatabase();
  else if (target.action === 'settings') shell.go('settings');
  else if (target.action === 'copyFen') void shell.copyPosition();
  else if (target.action === 'copyPgn') void shell.copyGame();
  else if (target.action === 'paste') void shell.pasteFromClipboard(section);
  else if (target.action === 'savePgn') void shell.saveGame();
  else if (target.action === 'saveToDatabase') void shell.saveToDatabase();
  else if (target.action === 'saveAsNewGame') void shell.saveToDatabase(true);
  else if (target.action === 'buildBook') shell.openBuildBook();
  else if (target.action === 'openLichessGames') void shell.openOwnDatabase('lichess');
  else if (target.action === 'openMyGames') void shell.openOwnDatabase('mine');
  else if (target.action === 'searchHere') shell.showInAnalysis('database', section);
  else if (target.action === 'engineHere') shell.showInAnalysis('engine', section);
  else if (target.action === 'annotate') setPref('annotate', !getPrefs().annotate);
  else if (target.action === 'playHere') window.dispatchEvent(new CustomEvent('sq-action', { detail: { id: 'board.playHere', handled: false } }));
  else shell.openBoardSettings();
}
