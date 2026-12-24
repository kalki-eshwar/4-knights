// The window with a link to send somebody: to a game, a position, or a game
// being played or broadcast.

import { useEffect, useState } from 'react';
import type { Shell } from '../App';
import { Modal } from './Modal';

export interface Shareable {
  id: string;
  /** "The game", "This position". */
  label: string;
  /** What whoever opens it sees. */
  about: string;
  /** Makes the link; what it returns besides is said under it. */
  make: () => Promise<{ link: string; note?: string }>;
}

const canSend = typeof navigator !== 'undefined' && typeof navigator.share === 'function';

export function ShareLink({ shell, title, ways, onClose }: { shell: Shell; title: string; ways: Shareable[]; onClose: () => void }) {
  const [id, setId] = useState(ways[0].id);
  const way = ways.find((w) => w.id === id) ?? ways[0];
  const [made, setMade] = useState<{ id: string; link: string; note?: string } | { id: string; error: string } | null>(null);
  useEffect(() => {
    let on = true;
    way.make().then(
      (m) => on && setMade({ id: way.id, ...m }),
      (e: Error) => on && setMade({ id: way.id, error: e.message }),
    );
    return () => void (on = false);
  }, [way.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const now = made?.id === way.id ? made : null;
  const link = now && 'link' in now ? now.link : '';

  async function copy() {
    try {
      await navigator.clipboard.writeText(link);
      shell.notify('Link copied.', 'success');
      onClose();
    } catch {
      shell.notify('The link could not be copied. Select it and copy it yourself.', 'info');
    }
  }
  return (
    <Modal title="Share" className="share-link-window" onClose={onClose}>
      <p>
        <strong>{title}</strong>
      </p>
      {ways.length > 1 && (
        <div className="segmented" role="radiogroup" aria-label="What to share">
          {ways.map((w) => (
            <button key={w.id} role="radio" aria-checked={w.id === way.id} className={w.id === way.id ? 'active' : ''} onClick={() => setId(w.id)}>
              {w.label}
            </button>
          ))}
        </div>
      )}
      <p className="muted">{way.about}</p>
      {now && 'error' in now ? (
        <p className="account-error" role="alert">
          {now.error}
        </p>
      ) : (
        <>
          <input className="share-link" readOnly value={link} placeholder="Making the link…" aria-label="Link" onFocus={(e) => e.target.select()} />
          {now?.note && <p className="muted small">{now.note}</p>}
          <div className="panel-actions">
            <button className="button primary" disabled={!link} onClick={() => void copy()}>
              Copy the link
            </button>
            {canSend && (
              <button className="button" disabled={!link} onClick={() => void navigator.share({ title: `${title} · 4Knights`, url: link }).then(onClose, () => undefined)}>
                Send…
              </button>
            )}
          </div>
        </>
      )}
    </Modal>
  );
}
