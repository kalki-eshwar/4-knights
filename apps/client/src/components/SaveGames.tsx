// The question before boards with something unsaved on them go: save it (and
// where), let it go, or stay.

import { useState } from 'react';
import type { Shell } from '../App';
import { storageGet, storageSet } from '../chess';
import { kindOf, nameOf } from '../shell/databases';
import { tabTitle, unsaved, type Tab } from '../shell/tabs';
import { Modal } from './Modal';

/** What makes the boards go. */
export type SaveReason = 'close' | 'replace' | 'quit';

interface Props {
  shell: Shell;
  tabs: Tab[];
  reason: SaveReason;
  /** Whether the tabs come back at the next start. */
  comeBack: boolean;
  /** Saves them: the user's own games into the database at `path` (null: a PGN file). False when something is still not saved. */
  onSave: (path: string | null) => Promise<boolean>;
  onLeave: () => void;
  onCancel: () => void;
}

const FILE = '';

export function SaveGames({ shell, tabs, reason, comeBack, onSave, onLeave, onCancel }: Props) {
  const games = tabs.filter((t) => unsaved(t) === 'game');
  const changes = tabs.filter((t) => unsaved(t) === 'changes');
  // A tactics database takes a position and its solution, not a game.
  const databases = shell.known.filter((d) => kindOf(d) !== 'tactics');
  const [target, setTarget] = useState(() => {
    const last = storageGet<unknown>('sq.save.target', null);
    if (last === FILE || databases.some((d) => d.path === last)) return last as string;
    return databases.find((d) => d.path === shell.db?.path)?.path ?? databases[0]?.path ?? FILE;
  });
  const [busy, setBusy] = useState(false);
  const one = tabs.length === 1 ? tabs[0] : null;
  const title = (t: Tab) => tabTitle(t, () => '');
  const databaseOf = (t: Tab) => {
    const d = shell.known.find((k) => k.path === t.snap?.dbPath);
    return d ? nameOf(d) : 'its database';
  };

  const save = async () => {
    setBusy(true);
    if (games.length) storageSet('sq.save.target', target);
    try {
      await onSave(target || null);
    } finally {
      setBusy(false);
    }
  };

  const kept = 'The changes stay on this device, and are there when you open the game again.';
  const left =
    reason === 'quit' && comeBack
      ? one
        ? 'If you leave it, it is on its board again the next time 4Knights starts.'
        : 'If you leave them, they are on their boards again the next time 4Knights starts.'
      : changes.length === tabs.length
        ? reason === 'quit'
          ? kept
          : 'Without saving, the changes are thrown away.'
        : one
          ? 'Without saving, it is lost.'
          : 'Without saving, the new games are lost.';

  return (
    <Modal
      title={one ? 'Save this game?' : `Save ${tabs.length} games?`}
      onClose={() => !busy && onCancel()}
      className="save-games"
      footer={
        <>
          <button className="button ghost" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
          <span className="spacer" />
          <button className="button" onClick={onLeave} disabled={busy}>
            {reason === 'quit' ? 'Quit without saving' : 'Don’t save'}
          </button>
          <button className="button primary" onClick={() => void save()} disabled={busy}>
            {busy ? 'Saving…' : 'Save'}
          </button>
        </>
      }
    >
      {one ? (
        <p>
          <strong>{title(one)}</strong>{' '}
          {changes.length ? `has changes that are not in ${databaseOf(one)} yet.` : 'has moves or notes that are not saved.'}
        </p>
      ) : (
        <ul className="save-games-list">
          {tabs.map((t) => (
            <li key={t.id}>
              <strong>{title(t)}</strong> <span className="muted small">{unsaved(t) === 'changes' ? `changes, for ${databaseOf(t)}` : 'not saved'}</span>
            </li>
          ))}
        </ul>
      )}
      {games.length > 0 && (
        <label className="save-games-to">
          <span>{changes.length ? 'Save the new ones to' : 'Save to'}</span>
          <select value={target} onChange={(e) => setTarget(e.target.value)} disabled={busy}>
            {databases.map((d) => (
              <option key={d.path} value={d.path}>
                {nameOf(d)}
              </option>
            ))}
            <option value={FILE}>A PGN file…</option>
          </select>
        </label>
      )}
      <p className="muted small">{left}</p>
    </Modal>
  );
}
