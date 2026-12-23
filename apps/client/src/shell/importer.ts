import { call, inDesktopApp, pickFile, readPgnFile } from '../api';
import type { ImportReport } from '../types';

/** Asks for a PGN file (also .zst and .gz) and adds its games to the database `into`, or the open one. null if cancelled. */
export async function importPgnFile(into?: string): Promise<ImportReport | null> {
  if (inDesktopApp) {
    const path = await pickFile('Add games from a PGN file', 'PGN (also .zst and .gz)', ['pgn', 'zst', 'gz']);
    return path ? call<ImportReport>('import_pgn', { path, into }) : null;
  }
  const file = await readPgnFile();
  return file ? call<ImportReport>('import_pgn_text', { ...file, into }) : null;
}

/** What an import did, in a sentence. */
export function importSummary(r: ImportReport): string {
  if (!r.games && !r.duplicates) return `There are no games in ${r.file.split(/[\\/]/).pop() || 'this file'}.`;
  const some = (n: number, one: string, more: string) => `${n.toLocaleString()} ${n === 1 ? one : more}`;
  return (
    `Imported ${some(r.games, 'game', 'games')} in ${r.seconds.toFixed(1)} s` +
    (r.duplicates ? `, skipped ${some(r.duplicates, 'duplicate', 'duplicates')}` : '') +
    (r.errors ? `, ${r.errors.toLocaleString()} with errors` : '')
  );
}
