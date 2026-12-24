// Where to save the game on the board: one of the databases, with its icon.
// A database of tactics takes the position and the moves from it, not the
// whole game.

import type { Shell } from '../App';
import { kindInfo, kindOf, nameOf } from '../shell/databases';
import { RIcon } from './Art';
import { WhereOf } from './Where';
import { Modal } from './Modal';

interface Props {
  shell: Shell;
  onPick: (path: string) => void;
  onClose: () => void;
}

export function SaveToDialog({ shell, onPick, onClose }: Props) {
  // The main database first, then the rest as they were last used.
  const list = [...shell.known].sort((a, b) => (a.path === shell.db?.path ? -1 : b.path === shell.db?.path ? 1 : 0));
  return (
    <Modal title="Save to database" onClose={onClose} className="save-to">
      <ul className="save-to-list">
        {list.map((d) => {
          const kind = kindInfo(kindOf(d));
          return (
            <li key={d.path}>
              <button className="save-to-row" onClick={() => onPick(d.path)}>
                <span className="db-kind-icon">
                  <RIcon name={kind.icon} size={24} />
                </span>
                <span className="save-to-text">
                  <strong>{nameOf(d)}</strong>
                  <span className="muted small">
                    {kind.label} · {d.games.toLocaleString()} games
                    {kindOf(d) === 'tactics' ? ' · saves the position and the moves from here' : ''}
                  </span>
                </span>
                <WhereOf db={d} />
                {d.path === shell.db?.path && <span className="tag">Main</span>}
              </button>
            </li>
          );
        })}
      </ul>
    </Modal>
  );
}
