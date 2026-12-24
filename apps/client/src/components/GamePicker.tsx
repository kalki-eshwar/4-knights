// Choosing games of the main database for the repertoire: whose games and
// with which colour, then the ones to take.

import { useEffect, useRef, useState } from 'react';
import type { Shell } from '../App';
import { call } from '../api';
import { MOST_GAMES, repGames } from '../shell/repGames';
import type { Color, SearchReport } from '../types';

const SHOWN = 200;

export function GamePicker({ shell }: { shell: Shell }) {
  const [side, setSide] = useState<Color>('w');
  const [player, setPlayer] = useState('');
  const [eco, setEco] = useState('');
  const [found, setFound] = useState<SearchReport | null>(null);
  const [picked, setPicked] = useState<ReadonlySet<number>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);
  const path = shell.db?.path;
  const query = { ...(player.trim() ? { [side === 'w' ? 'white' : 'black']: player.trim() } : {}), eco: eco.trim(), sort: 'date', descending: true };

  useEffect(() => {
    if (!path) return;
    const mine = ++seq.current;
    const timer = window.setTimeout(() => {
      call<SearchReport>('search_games', { ...query, limit: SHOWN }).then(
        (r) => mine === seq.current && (setFound(r), setPicked(new Set()), setError(null)),
        (e: Error) => mine === seq.current && (setFound(null), setError(e.message)),
      );
    }, 250);
    return () => window.clearTimeout(timer);
  }, [path, side, player, eco, shell.gamesVersion]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!path) {
    return (
      <p className="muted">
        Open the database with your games first.{' '}
        <button className="button" onClick={() => shell.go('manager', 'database')}>
          Databases
        </button>
      </p>
    );
  }

  async function all() {
    try {
      const r = await call<SearchReport>('search_games', { ...query, all_ids: true });
      setPicked(new Set(r.ids.slice(0, MOST_GAMES)));
      if (r.total > MOST_GAMES) shell.notify(`The latest ${MOST_GAMES} are selected.`, 'info');
    } catch (e) {
      shell.notify((e as Error).message, 'error');
    }
  }

  async function build() {
    setBusy(true);
    try {
      shell.toRepertoire({ ...(await repGames([...picked], player)), color: side });
    } catch (e) {
      shell.notify((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }

  const toggle = (id: number) => {
    const next = new Set(picked);
    if (!next.delete(id)) next.add(id);
    setPicked(next);
  };

  return (
    <div className="game-picker">
      <p className="muted">
        Choose games from <strong>{shell.db!.name}</strong>. Their openings become a tree, which you can trim before it goes into your repertoire.{' '}
        <button className="link" onClick={() => shell.go('manager', 'database')}>
          Another database
        </button>
      </p>
      <div className="add-games-bar">
        <div className="field">
          <span>You play</span>
          <div className="segmented" role="radiogroup" aria-label="You play">
            {(['w', 'b'] as const).map((c) => (
              <button key={c} role="radio" aria-checked={side === c} className={side === c ? 'active' : ''} onClick={() => setSide(c)}>
                {c === 'w' ? 'White' : 'Black'}
              </button>
            ))}
          </div>
        </div>
        <label className="field add-games-name">
          <span>{side === 'w' ? 'Player with White' : 'Player with Black'}</span>
          <input value={player} onChange={(e) => setPlayer(e.target.value)} placeholder="Your name, or a player you follow" />
        </label>
        <label className="field">
          <span>Opening code</span>
          <input value={eco} maxLength={3} onChange={(e) => setEco(e.target.value)} placeholder="e.g. B90" />
        </label>
      </div>
      {error && <p className="settings-error">{error}</p>}
      {found && (
        <>
          <div className="game-picker-head">
            <span className="muted small" role="status">
              {found.total === 0 ? 'No games match.' : `${picked.size.toLocaleString()} of ${found.total.toLocaleString()} ${found.total === 1 ? 'game' : 'games'} chosen`}
            </span>
            {found.total > 0 && (
              <button className="link small" onClick={() => (picked.size ? setPicked(new Set()) : void all())}>
                {picked.size ? 'None' : 'All'}
              </button>
            )}
            <button className="button primary" disabled={!picked.size || busy} onClick={() => void build()}>
              {busy ? 'Reading the games…' : 'Build the tree'}
            </button>
          </div>
          <ul className="game-picker-list">
            {found.games.map((g) => (
              <li key={g.id}>
                <label>
                  <input type="checkbox" checked={picked.has(g.id)} onChange={() => toggle(g.id)} />
                  <span className="game-picker-names">
                    {g.white} – {g.black}
                  </span>
                  <span className="muted small">
                    {g.result === '1/2-1/2' ? '½-½' : g.result} · {g.date.replace(/\.\?\?/g, '')} {g.eco ?? ''}
                  </span>
                </label>
              </li>
            ))}
          </ul>
          {found.total > found.games.length && <p className="muted small">The latest {found.games.length} are listed. “All” also takes the others.</p>}
        </>
      )}
    </div>
  );
}
