// The names and one-line descriptions of the screens, for the labels of their
// tabs and the preview when the pointer rests on one.

import { PAGES, type PageInfo, type ScreenId } from './sections';

export function screenInfo(module: string): PageInfo {
  // The tab of a database is named after it; without one it is just that.
  if (module === 'database') return { label: 'Database', hint: 'Search, import and manage millions of games.', icon: 'database' };
  return PAGES[module as ScreenId] ?? { label: module.charAt(0).toUpperCase() + module.slice(1), hint: '', icon: 'layers' };
}
