import type { Shell } from '../App';
import type { SectionId, Target } from './sections';

/** Does what a ribbon item or home chip says, from within `section`. */
export function runTarget(shell: Shell, target: Target, section: SectionId): void {
  if ('module' in target) shell.go(target.module, section);
  else if ('soon' in target) shell.goSoon(target.soon, section);
  else if (target.action === 'openDatabase') void shell.openDatabase();
  else if (target.action === 'newDatabase') void shell.newDatabase();
  else if (target.action === 'settings') shell.go('settings');
  else shell.openBoardSettings();
}
