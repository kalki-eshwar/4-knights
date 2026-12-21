// The release notes that travel inside the app: every version's, newest
// first, so Settings can say what is new offline.

import { newerFirst } from './notesText';

const files = import.meta.glob('../release-notes/*.md', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;

export interface Release {
  version: string;
  notes: string;
}

export const RELEASES: Release[] = Object.entries(files)
  .map(([path, notes]) => ({ version: /([^/]+)\.md$/.exec(path)?.[1] ?? '', notes }))
  .filter((r) => r.version !== '')
  .sort((a, b) => newerFirst(a.version, b.version));

export const notesFor = (version: string): string | undefined => RELEASES.find((r) => r.version === version.replace(/^v/, ''))?.notes;
