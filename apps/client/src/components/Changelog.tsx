// The changelog on its own: every version's notes, newest first, as Markdown.

import { useEffect, useRef } from 'react';
import { RELEASES } from '../releaseNotes';
import { Icon } from './Icon';
import { Markdown } from './Markdown';

export function Changelog({ version, onClose }: { version: string; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const downOnBackdrop = useRef(false);
  useEffect(() => {
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div
      className="modal-backdrop"
      onPointerDown={(e) => {
        downOnBackdrop.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        if (downOnBackdrop.current && e.target === e.currentTarget) onClose();
        downOnBackdrop.current = false;
      }}
    >
      <div className="modal changelog" role="dialog" aria-modal="true" aria-label="Changelog" tabIndex={-1} ref={ref}>
        <div className="modal-head">
          <strong>Changelog</strong>
          <button className="icon-button" onClick={onClose} aria-label="Close">
            <Icon name="x" />
          </button>
        </div>
        <div className="changelog-body">
          {RELEASES.length === 0 && <p className="muted">There are no release notes in this build.</p>}
          {RELEASES.map((r) => (
            <section key={r.version} className="changelog-release">
              <h2>
                {r.version}
                {r.version === version && <span className="badge">Installed</span>}
              </h2>
              <Markdown text={r.notes} />
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
