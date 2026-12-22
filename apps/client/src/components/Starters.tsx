// Something to click before anything is typed: the names on the most games
// of the open database.

import { useEffect, useState } from 'react';
import type { Shell } from '../App';
import { call } from '../api';
import type { NameUse } from '../types';

export function Starters({ shell, kind, title, onPick }: { shell: Shell; kind: 'player' | 'event'; title: string; onPick: (name: string) => void }) {
  const [names, setNames] = useState<NameUse[]>([]);
  const path = shell.db?.path;
  useEffect(() => {
    setNames([]);
    if (!path) return;
    let stale = false;
    // Only a shortcut: without it the search above still works.
    call<{ names: NameUse[] }>('browse_names', { path, kind, text: '', sort: 'games', descending: true, offset: 0, limit: 24 })
      .then((r) => !stale && setNames(r.names.filter((n) => n.name.trim() && n.name !== '?')))
      .catch(() => undefined);
    return () => {
      stale = true;
    };
  }, [path, kind, shell.gamesVersion]);
  if (!names.length) return null;
  return (
    <section className="starters">
      <h2>{title}</h2>
      <div className="chips">
        {names.map((n) => (
          <button key={n.name} className="chip" onClick={() => onPick(n.name)}>
            {n.name} <span className="muted">{n.games.toLocaleString()}</span>
          </button>
        ))}
      </div>
    </section>
  );
}
