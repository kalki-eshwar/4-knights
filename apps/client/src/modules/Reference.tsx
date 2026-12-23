// Reference databases are large, so they are downloaded outside the app and
// added from the file. This lists good free sources and has the import button.

import { useState } from 'react';
import type { Shell } from '../App';
import { ExternalLink } from '../components/ExternalLink';
import { importPgnFile, importSummary } from '../shell/importer';

const SOURCES: { name: string; size: string; about: string; url: string }[] = [
  { name: 'Lichess monthly games', size: '0.1 to 30 GB a month (.pgn.zst)', about: 'Every rated game played on lichess.org, one file per month and variant.', url: 'https://database.lichess.org/' },
  { name: 'Lichess elite database', size: 'About 100 MB a month', about: 'Games between players rated 2400 and up, filtered from the monthly files.', url: 'https://database.nikonoel.fr/' },
  { name: 'The Week in Chess (TWIC)', size: 'About 4 MB a week, zipped', about: 'Over-the-board games from top events, weekly since 1994.', url: 'https://theweekinchess.com/twic' },
  { name: 'PGN Mentor', size: 'Small files by player and event', about: 'Games by famous players, world championships and openings.', url: 'https://www.pgnmentor.com/files.html' },
  { name: 'Syzygy tablebases (3 to 6 pieces)', size: 'About 1 GB for 3 to 5, 150 GB for 6', about: 'For engines you add. Choose the folder in Settings.', url: 'https://syzygy-tables.info/' },
];

export function Reference({ shell }: { shell: Shell }) {
  const [busy, setBusy] = useState(false);

  async function add() {
    setBusy(true);
    try {
      const r = await importPgnFile(shell.db?.path);
      if (r) {
        shell.setDb(r.database);
        shell.notify(importSummary(r), r.games || r.duplicates ? 'success' : 'info');
      }
    } catch (e) {
      shell.notify((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="page narrow">
      <h1>Reference databases</h1>
      <p className="lead">The big collections are free but large, so they are downloaded from their own sites and added from the file you save.</p>
      <ul className="sources">
        {SOURCES.map((s) => (
          <li key={s.url}>
            <strong>{s.name}</strong>
            <span className="muted small">{s.size}</span>
            <span className="muted">{s.about}</span>
            <ExternalLink href={s.url}>Open the download page</ExternalLink>
          </li>
        ))}
      </ul>
      <p>
        {shell.db ? (
          <button className="button primary" onClick={add} disabled={busy}>{busy ? 'Importing…' : `Add a downloaded PGN to ${shell.db.name}…`}</button>
        ) : (
          <button className="button primary" onClick={shell.openDatabase}>Open a database first</button>
        )}
      </p>
      <p className="muted small">The app reads .pgn, .pgn.zst and .pgn.gz files. Import speed is about 13,000 games a second.</p>
    </div>
  );
}
