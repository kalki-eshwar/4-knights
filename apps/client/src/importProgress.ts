// What the Database screen says while an import runs, from the app's
// `import_progress` answer.

import type { ImportProgress } from './types';

export interface ProgressView {
  /** The sentence to show. */
  text: string;
  /** How far along, 0 to 1, or null when that is not known (unpacking). */
  fraction: number | null;
}

const MB = 1024 * 1024;

function size(bytes: number): string {
  return bytes >= 1024 * MB ? `${(bytes / (1024 * MB)).toFixed(1)} GB` : `${Math.round(bytes / MB)} MB`;
}

function left(seconds: number): string {
  if (seconds < 90) return `${Math.max(1, Math.round(seconds))} s`;
  return `${Math.round(seconds / 60)} min`;
}

/** Null when no import is running. */
export function describeProgress(p: ImportProgress | null): ProgressView | null {
  if (!p || !p.active) return null;
  if (p.unpacking) {
    return { text: `Unpacking ${p.file}… ${size(p.bytes_done)} so far`, fraction: null };
  }
  if (p.games === 0 && p.bytes_done === 0) {
    return { text: `Starting ${p.file}…`, fraction: null };
  }
  const fraction = p.bytes_total > 0 ? Math.min(1, p.bytes_done / p.bytes_total) : null;
  const parts = [`${p.games.toLocaleString()} games`];
  if (fraction !== null) parts.push(`${Math.floor(fraction * 100)}%`);
  if (p.seconds >= 2 && p.games > 0) parts.push(`${Math.round(p.games / p.seconds).toLocaleString()} games/s`);
  // Reading speed varies little, so the rest takes about as long again as
  // the part done, in proportion.
  if (fraction !== null && fraction > 0.02 && fraction < 1 && p.seconds >= 5) {
    parts.push(`about ${left((p.seconds * (1 - fraction)) / fraction)} left`);
  }
  return { text: `Importing… ${parts.join(' · ')}`, fraction };
}
