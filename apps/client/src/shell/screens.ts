// The names and one-line descriptions of the screens, for the labels of their
// tabs and the preview when the pointer rests on one. Taken from the tools,
// which already name every screen.

import type { RName } from '../components/Art';
import { SECTIONS } from './sections';

export interface ScreenInfo {
  label: string;
  hint: string;
  icon: RName;
}

const EXTRA: Record<string, ScreenInfo> = {
  settings: { label: 'Settings', hint: 'Appearance, engines, updates and about.', icon: 'cog' },
  engines: { label: 'Engines', hint: 'Add and choose UCI engines.', icon: 'cog' },
  analysis: { label: 'Analysis board', hint: 'Moves, variations, engines and the database on one board.', icon: 'board' },
  prepare: { label: 'Prepare', hint: 'Openings, opponents and training for your next game.', icon: 'home' },
};

const table: Record<string, ScreenInfo> = { ...EXTRA };
for (const section of SECTIONS) {
  for (const group of section.groups) {
    for (const item of group.items) {
      for (const entry of [item, ...(item.menu ?? [])]) {
        if ('module' in entry.target && !(entry.target.module in table)) table[entry.target.module] = { label: entry.label, hint: entry.hint, icon: entry.icon };
      }
    }
  }
}
// The Database screen is the database section's own start.
table.database = { label: 'Database', hint: 'Search, import and manage millions of games.', icon: 'database' };

export function screenInfo(module: string): ScreenInfo {
  return table[module] ?? { label: module.charAt(0).toUpperCase() + module.slice(1), hint: '', icon: 'layers' };
}
