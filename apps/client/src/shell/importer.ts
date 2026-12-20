import { call, inDesktopApp, pickFile, readPgnFile } from '../api';
import type { ImportReport } from '../types';

/** Asks for a PGN file (also .zst and .gz) and adds its games to the open database. null if cancelled. */
export async function importPgnFile(): Promise<ImportReport | null> {
  if (inDesktopApp) {
    const path = await pickFile('Add games from a PGN file', 'PGN (also .zst and .gz)', ['pgn', 'zst', 'gz']);
    return path ? call<ImportReport>('import_pgn', { path }) : null;
  }
  const file = await readPgnFile();
  return file ? call<ImportReport>('import_pgn_text', file) : null;
}

export function importSummary(r: ImportReport): string {
  return (
    `Imported ${r.games.toLocaleString()} games in ${r.seconds.toFixed(1)} s` +
    (r.duplicates ? `, skipped ${r.duplicates.toLocaleString()} duplicates` : '') +
    (r.errors ? `, ${r.errors} with errors` : '')
  );
}
