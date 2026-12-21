// The names and one-line descriptions of the screens, for the labels of their
// tabs and the preview when the pointer rests on one. Taken from the ribbon,
// which already names every screen.

import { SECTIONS } from './sections';

export interface ScreenInfo {
  label: string;
  hint: string;
}

const EXTRA: Record<string, ScreenInfo> = {
  settings: { label: 'Settings', hint: 'Appearance, engines, updates and about.' },
  analysis: { label: 'Analysis board', hint: 'Moves, variations, engines and the database on one board.' },
  prepare: { label: 'Prepare', hint: 'Openings, opponents and training for your next game.' },
  soon: { label: 'Planned feature', hint: 'Not built yet.' },
};

const table: Record<string, ScreenInfo> = { ...EXTRA };
for (const section of SECTIONS) {
  for (const group of section.groups) {
    for (const item of group.items) {
      for (const entry of [item, ...(item.menu ?? [])]) {
        if ('module' in entry.target && !(entry.target.module in table)) table[entry.target.module] = { label: entry.label, hint: entry.hint };
      }
    }
  }
}
// The Database screen is the database section's own start.
table.database = { label: 'Database', hint: 'Search, import and manage millions of games.' };

export function screenInfo(module: string): ScreenInfo {
  return table[module] ?? { label: module.charAt(0).toUpperCase() + module.slice(1), hint: '' };
}
