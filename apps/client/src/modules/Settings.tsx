// Settings: how the app looks, which engine it uses, and the state of its
// connection to the chess backend. Technical detail lives here and nowhere
// else, so the working screens stay clean.

import type { Shell, Theme } from '../App';
import { useState } from 'react';
import { inDesktopApp, inNativeApp, isMobile, pickFolder } from '../api';
import { storageSet } from '../chess';
import { syzygyPath } from '../engines';
import { RIcon } from '../components/Art';
import { ShortcutSettings } from '../components/ShortcutSettings';
import { coverage } from '../shell/sections';

const THEMES: { id: Theme; label: string }[] = [
  { id: 'system', label: 'Automatic' },
  { id: 'light', label: 'Light' },
  { id: 'dark', label: 'Dark' },
];

export function Settings({ shell }: { shell: Shell }) {
  const cover = coverage();
  const [syzygy, setSyzygy] = useState(syzygyPath());
  const connected = shell.backendError === null && shell.info !== null;
  return (
    <div className="page narrow">
      <h1>Settings</h1>

      <section className="setting-block">
        <h2>Appearance</h2>
        <div className="segmented" role="radiogroup" aria-label="Theme">
          {THEMES.map((t) => (
            <button
              key={t.id}
              role="radio"
              aria-checked={shell.theme === t.id}
              className={shell.theme === t.id ? 'active' : ''}
              onClick={() => shell.setTheme(t.id)}
            >
              {t.label}
            </button>
          ))}
        </div>
        <p>
          <button className="button" onClick={shell.openBoardSettings}>
            <RIcon name="palette" size={18} /> Board and pieces
          </button>
        </p>
      </section>

      <ShortcutSettings />

      <section className="setting-block">
        <h2>Engines</h2>
        <p className="muted">Choose which engine analyses, and add others.</p>
        <button className="button" onClick={() => shell.go('engines', 'play')}>
          <RIcon name="cog" size={18} /> Manage engines
        </button>
      </section>

      {inDesktopApp && (
        <section className="setting-block">
          <h2>Tablebases</h2>
          <p className="muted">A folder of downloaded Syzygy files, used by the engines you add. The Tablebases screen needs no files.</p>
          <p>
            <button
              className="button"
              onClick={async () => {
                const f = await pickFolder('Choose the folder with the Syzygy tablebase files');
                if (f) (storageSet('sq.syzygy', f), setSyzygy(f));
              }}
            >
              {syzygy ? 'Change the folder…' : 'Choose a folder…'}
            </button>
            {syzygy && (
              <button className="button ghost" onClick={() => (storageSet('sq.syzygy', ''), setSyzygy(''))}>Forget it</button>
            )}
          </p>
          {syzygy && <p className="muted small">{syzygy}</p>}
        </section>
      )}

      <section className="setting-block">
        <h2>Connection</h2>
        <p>
          <span className={`status-dot ${connected ? 'ok' : 'bad'}`} aria-hidden />{' '}
          {connected ? 'Connected to the chess backend.' : 'Not connected to the chess backend.'}
        </p>
        {!connected && shell.backendError && (
          <details>
            <summary>Details</summary>
            <p className="muted small">{shell.backendError}</p>
            {!inNativeApp && (
              <p className="muted small">
                In the browser preview the backend is the <code>sq serve</code> program; start it and this page
                reconnects by itself.
              </p>
            )}
          </details>
        )}
      </section>

      <section className="setting-block">
        <h2>About</h2>
        <p className="muted">
          {shell.info?.name ?? '4Knights'} {shell.info?.version ?? ''} ·{' '}
          {inNativeApp ? (isMobile ? 'Mobile app' : 'Desktop app') : 'Browser preview'}
        </p>
        <p className="muted small">
          {cover.built} tools work today; {cover.planned} more are planned and marked as such in the ribbon.
        </p>
      </section>
    </div>
  );
}
