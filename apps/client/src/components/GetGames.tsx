// Fetches a player's public games from Lichess or Chess.com into one of the
// user's own databases.

import { useState } from 'react';
import type { Shell } from '../App';
import { DESTINATIONS, fetchInto, SITES, type Destination, type Site } from '../shell/onlineGames';
import type { DbInfo } from '../types';

const HOW_MANY = [100, 300, 1000, 5000];

export function GetGames({ shell, to, button, onDone }: { shell: Shell; to: Destination; button: string; onDone?: (user: string, db: DbInfo) => void | Promise<void> }) {
  const [site, setSite] = useState<Site>('lichess');
  const [user, setUser] = useState('');
  const [max, setMax] = useState(300);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function get() {
    const name = user.trim();
    if (!name || busy) return;
    setError(null);
    setBusy('Fetching the games…');
    try {
      const r = await fetchInto(shell, to, site, name, max, setBusy);
      const old = r.duplicates > 0 ? ` (${r.duplicates.toLocaleString()} were there already)` : '';
      shell.notify(`${r.games.toLocaleString()} new ${r.games === 1 ? 'game' : 'games'} of ${name} in ${DESTINATIONS[to].label}${old}`, 'success');
      await onDone?.(name, r.database);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <form
      className="get-games"
      onSubmit={(e) => {
        e.preventDefault();
        void get();
      }}
    >
      <div className="segmented" role="radiogroup" aria-label="Site">
        {SITES.map((s) => (
          <button key={s.id} type="button" role="radio" aria-checked={site === s.id} className={site === s.id ? 'active' : ''} disabled={!!busy} onClick={() => setSite(s.id)}>
            {s.label}
          </button>
        ))}
      </div>
      <input value={user} onChange={(e) => setUser(e.target.value)} placeholder="User name" aria-label="User name" autoCapitalize="none" autoCorrect="off" spellCheck={false} disabled={!!busy} />
      <select value={max} onChange={(e) => setMax(Number(e.target.value))} aria-label="How many games" disabled={!!busy}>
        {HOW_MANY.map((n) => (
          <option key={n} value={n}>
            Latest {n.toLocaleString()}
          </option>
        ))}
      </select>
      <button className="button primary" disabled={!!busy || !user.trim()}>
        {busy ? 'Working…' : button}
      </button>
      <p className="muted small" role="status">
        {error ? <span className="settings-error">{error}</span> : (busy ?? `They go into your database “${DESTINATIONS[to].label}”.`)}
      </p>
    </form>
  );
}
