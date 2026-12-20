// Settings: how the app looks, which engine it uses, and the state of its
// connection to the chess backend. Technical detail lives here and nowhere
// else, so the working screens stay clean.

import type { Shell, Theme } from '../App';
import { useState } from 'react';
import { inDesktopApp, inNativeApp, isMobile, pickFolder } from '../api';
import { storageSet } from '../chess';
import { syzygyPath } from '../engines';
import { RIcon } from '../components/Art';
import { checkForUpdates, contentDue, installAppUpdate, installContent, setAutoCheck, setAutoInstall, useUpdates, type Offer } from '../updates';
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

      {inNativeApp && <UpdatesBlock />}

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

const mb = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1e6))} MB`);
const KINDS: Record<Offer['kind'], string> = { games: 'Games', book: 'Opening book', engine: 'Engine' };

function UpdatesBlock() {
  const u = useUpdates();
  const due = new Set(contentDue(u).map((o) => o.id));
  const percent = (id: string) => (u.busy?.id === id && u.busy.progress !== null ? ` ${Math.round(u.busy.progress * 100)}%` : '');
  return (
    <section className="setting-block">
      <h2>Updates</h2>
      {inDesktopApp ? (
        <p>
          {u.app ? (
            <>
              4Knights {u.app.version} is available.{' '}
              <button className="button" disabled={!!u.busy} onClick={() => void installAppUpdate().catch(() => undefined)}>
                {u.busy?.id === 'app' ? `Downloading…${percent('app')}` : 'Install and restart'}
              </button>
            </>
          ) : (
            <span className="muted">The app is up to date.</span>
          )}
        </p>
      ) : (
        <p className="muted">The app updates through the store.</p>
      )}
      {u.app?.notes && <p className="muted small">{u.app.notes}</p>}

      <h3>Content</h3>
      {u.content.length === 0 && <p className="muted small">{u.checkedAt ? 'Nothing is published for this device yet.' : 'Not checked yet.'}</p>}
      <ul className="plain-list">
        {u.content.map((o) => (
          <li key={o.id}>
            <strong>{o.name}</strong> <span className="muted small">{KINDS[o.kind]} · {mb(o.size)} · {o.version}</span>
            {o.description && <div className="muted small">{o.description}</div>}
            <button className="button" disabled={!!u.busy} onClick={() => void installContent(o).catch(() => undefined)}>
              {u.busy?.id === o.id
                ? `Downloading…${percent(o.id)}`
                : u.installed[o.id] === undefined
                  ? 'Download'
                  : due.has(o.id)
                    ? 'Update'
                    : 'Download again'}
            </button>
          </li>
        ))}
      </ul>

      <p>
        <button className="button" disabled={u.checking || !!u.busy} onClick={() => void checkForUpdates()}>
          {u.checking ? 'Checking…' : 'Check for updates'}
        </button>
        {u.checkedAt > 0 && <span className="muted small"> Last checked {new Date(u.checkedAt).toLocaleString()}.</span>}
      </p>
      {u.error && <p className="muted small">{u.error}</p>}
      <label className="update-check">
        <input type="checkbox" checked={u.auto} onChange={(e) => setAutoCheck(e.target.checked)} /> Check for updates once a day
      </label>
      <label className="update-check">
        <input type="checkbox" checked={u.autoInstall} onChange={(e) => setAutoInstall(e.target.checked)} disabled={!u.auto} /> Install
        updates to books and engines I have already downloaded automatically
      </label>
    </section>
  );
}
