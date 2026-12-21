// Settings: how the app looks, which engine it uses, how it keeps itself up
// to date, and its keyboard shortcuts. One group at a time, so a screen
// never turns into a long scroll.

import type { Shell, Theme } from '../App';
import { useEffect, useRef, useState } from 'react';
import { inDesktopApp, inNativeApp, isMobile, pickFolder } from '../api';
import { storageSet } from '../chess';
import { syzygyPath } from '../engines';
import { RIcon } from '../components/Art';
import { Icon } from '../components/Icon';
import { Switch } from '../components/Switch';
import { ShortcutSettings } from '../components/ShortcutSettings';
import { checkForUpdates, contentDue, installAppUpdate, installContent, setAutoCheck, setAutoInstall, useUpdates, type Offer } from '../updates';
import { ExternalLink } from '../components/ExternalLink';
import { ReleaseNotes } from '../components/ReleaseNotes';
import { RELEASES } from '../releaseNotes';

const THEMES: { id: Theme; label: string }[] = [
  { id: 'system', label: 'Automatic' },
  { id: 'light', label: 'Light' },
  { id: 'dark', label: 'Dark' },
];

type Group = 'appearance' | 'engines' | 'updates' | 'about';

export function Settings({ shell }: { shell: Shell }) {
  const [group, setGroup] = useState<Group>('appearance');
  const updates = useUpdates();
  const waiting = (updates.app ? 1 : 0) + contentDue(updates).length;
  const groups: { id: Group; label: string; badge?: number; hidden?: boolean }[] = [
    { id: 'appearance', label: 'General' },
    { id: 'engines', label: 'Engines' },
    { id: 'updates', label: 'Updates', badge: waiting, hidden: !inNativeApp },
    { id: 'about', label: 'About' },
  ];
  return (
    <div className="page settings">
      <h1>Settings</h1>
      <div className="settings-layout">
        <nav className="settings-nav" aria-label="Settings groups">
          {groups
            .filter((g) => !g.hidden)
            .map((g) => (
              <button key={g.id} className={group === g.id ? 'active' : ''} aria-current={group === g.id ? 'page' : undefined} onClick={() => setGroup(g.id)}>
                {g.label}
                {!!g.badge && <span className="settings-badge">{g.badge}</span>}
              </button>
            ))}
        </nav>
        <div className="settings-panel">
          {group === 'appearance' && <Appearance shell={shell} />}
          {group === 'engines' && <Engines shell={shell} />}
          {group === 'updates' && inNativeApp && <Updates />}
          {group === 'about' && <About shell={shell} />}
        </div>
      </div>
    </div>
  );
}

/** A row in a card: the label and its explanation on the left, the control on the right. */
function Row({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="settings-row">
      <div className="settings-row-text">
        <div className="settings-row-title">{title}</div>
        {hint && <div className="settings-row-hint">{hint}</div>}
      </div>
      <div className="settings-row-control">{children}</div>
    </div>
  );
}

function Appearance({ shell }: { shell: Shell }) {
  const [shortcuts, setShortcuts] = useState(false);
  return (
    <>
    <div className="settings-card">
      <h2>Appearance</h2>
      <Row title="Theme" hint="Automatic follows your system.">
        <div className="segmented small" role="radiogroup" aria-label="Theme">
          {THEMES.map((t) => (
            <button key={t.id} role="radio" aria-checked={shell.theme === t.id} className={shell.theme === t.id ? 'active' : ''} onClick={() => shell.setTheme(t.id)}>
              {t.label}
            </button>
          ))}
        </div>
      </Row>
      <Row title="Board and pieces" hint="Square colours, piece style and coordinates.">
        <button className="button" onClick={shell.openBoardSettings}>
          <RIcon name="palette" size={18} /> Change
        </button>
      </Row>
    </div>
      {!isMobile && (
        <div className="settings-card">
          <h2>Keyboard</h2>
          <Row title="Keyboard shortcuts" hint="See every shortcut and change the keys.">
            <button className="button" onClick={() => setShortcuts(true)}>
              Customise…
            </button>
          </Row>
        </div>
      )}
      {shortcuts && <ShortcutsDialog onClose={() => setShortcuts(false)} />}
    </>
  );
}

/** The shortcut editor in a pane of its own. */
function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const downOnBackdrop = useRef(false);
  useEffect(() => {
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // Esc also cancels choosing a key; that handler marks the event, so look after it ran.
      setTimeout(() => {
        if (!e.defaultPrevented) onClose();
      }, 0);
    };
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
      <div className="modal wide" role="dialog" aria-modal="true" aria-label="Keyboard shortcuts" tabIndex={-1} ref={ref}>
        <div className="modal-head">
          <strong>Keyboard shortcuts</strong>
          <button className="icon-button" onClick={onClose} aria-label="Close">
            <Icon name="x" />
          </button>
        </div>
        <ShortcutSettings />
      </div>
    </div>
  );
}

function Engines({ shell }: { shell: Shell }) {
  const [syzygy, setSyzygy] = useState(syzygyPath());
  return (
    <div className="settings-card">
      <h2>Engines</h2>
      <Row title="Analysis engine" hint="Choose which engine analyses, and add others.">
        <button className="button" onClick={() => shell.go('engines', 'play')}>
          <RIcon name="cog" size={18} /> Manage
        </button>
      </Row>
      {inDesktopApp && (
        <Row title="Tablebases" hint={syzygy || 'A folder of Syzygy files, used by the engines you add. The Tablebases screen needs none.'}>
          <button
            className="button"
            onClick={async () => {
              const f = await pickFolder('Choose the folder with the Syzygy tablebase files');
              if (f) (storageSet('sq.syzygy', f), setSyzygy(f));
            }}
          >
            {syzygy ? 'Change…' : 'Choose…'}
          </button>
          {syzygy && (
            <button className="button ghost" onClick={() => (storageSet('sq.syzygy', ''), setSyzygy(''))}>
              Forget
            </button>
          )}
        </Row>
      )}
    </div>
  );
}

const mb = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1e6))} MB`);
const KINDS: Record<Offer['kind'], string> = { games: 'Games', book: 'Opening book', engine: 'Engine' };

function Updates() {
  const u = useUpdates();
  const due = new Set(contentDue(u).map((o) => o.id));
  const percent = (id: string) => (u.busy?.id === id && u.busy.progress !== null ? ` ${Math.round(u.busy.progress * 100)}%` : '');
  return (
    <>
      <div className="settings-card">
        <h2>Updates</h2>
        <Row
          title="Check for updates automatically"
          hint="Looks when 4Knights starts and every few hours while it is open. Switched off, it only looks when you press Check for updates."
        >
          <Switch on={u.autoCheck} onChange={setAutoCheck} label="Check for updates automatically" />
        </Row>
        <Row
          title="Install updates automatically"
          hint={
            inDesktopApp
              ? 'Installs a new version of the app as it starts, and keeps the books and engines you have downloaded up to date. Game collections always wait for you.'
              : 'Keeps the books and engines you have downloaded up to date. Game collections always wait for you.'
          }
        >
          <Switch on={u.autoCheck && u.autoInstall} onChange={setAutoInstall} label="Install updates automatically" disabled={!u.autoCheck} />
        </Row>
        <Row
          title={inDesktopApp ? (u.app ? `4Knights ${u.app.version} is available` : 'The app is up to date') : 'The app'}
          hint={inDesktopApp ? (u.checkedAt ? `Last checked ${new Date(u.checkedAt).toLocaleString()}.` : 'Not checked yet.') : 'This app updates through the store.'}
        >
          {inDesktopApp && u.app && (
            <button className="button primary" disabled={!!u.busy} onClick={() => void installAppUpdate().catch(() => undefined)}>
              {u.busy?.id === 'app' ? `Downloading…${percent('app')}` : 'Install and restart'}
            </button>
          )}
          <button className="button" disabled={u.checking || !!u.busy} onClick={() => void checkForUpdates()}>
            {u.checking ? 'Checking…' : 'Check for updates'}
          </button>
        </Row>
        {u.error && <p className="settings-error">{u.error}</p>}
      </div>

      {inDesktopApp && u.app && (
        <div className="settings-card">
          <h2>What is new in {u.app.version}</h2>
          {u.app.notes.trim() ? <ReleaseNotes markdown={u.app.notes} /> : <p className="muted settings-empty">This version came without release notes.</p>}
        </div>
      )}

      <div className="settings-card">
        <h2>Downloads</h2>
        {u.content.length === 0 && (
          <p className="muted settings-empty">{u.checkedAt ? 'Nothing is published for this device yet.' : 'Check for updates to see what is available.'}</p>
        )}
        {u.content.map((o) => (
          <Row key={o.id} title={o.name} hint={`${KINDS[o.kind]} · ${mb(o.size)} · ${o.version}${o.description ? ` · ${o.description}` : ''}`}>
            <button className="button" disabled={!!u.busy} onClick={() => void installContent(o).catch(() => undefined)}>
              {u.busy?.id === o.id ? `Downloading…${percent(o.id)}` : u.installed[o.id] === undefined ? 'Download' : due.has(o.id) ? 'Update' : 'Download again'}
            </button>
          </Row>
        ))}
      </div>
    </>
  );
}

function About({ shell }: { shell: Shell }) {
  const u = useUpdates();
  const info = shell.info;
  const version = info?.version ?? '';
  return (
    <>
      <div className="settings-card">
        <h2>About</h2>
        <Row title={`${info?.name ?? '4Knights'}${version ? ` ${version}` : ''}`} hint={`${inNativeApp ? (isMobile ? 'Mobile app' : 'Desktop app') : 'Browser preview'} · Your games, your prep, everywhere.`}>
          {inDesktopApp && (
            <button className="button" disabled={u.checking || !!u.busy} onClick={() => void checkForUpdates()}>
              {u.checking ? 'Checking…' : 'Check for updates'}
            </button>
          )}
        </Row>
        {inDesktopApp && (
          <Row title={u.app ? `4Knights ${u.app.version} is available` : 'Up to date'} hint={u.error ?? (u.checkedAt ? `Last checked ${new Date(u.checkedAt).toLocaleString()}.` : 'Not checked yet.')}>
            {u.app && (
              <button className="button primary" disabled={!!u.busy} onClick={() => void installAppUpdate().catch(() => undefined)}>
                {u.busy?.id === 'app' ? 'Downloading…' : 'Install and restart'}
              </button>
            )}
          </Row>
        )}
        <Row title="Chess engine" hint={info?.stockfish ? `${info.stockfish} is built in (GNU GPL v3), next to a small built-in engine for the bots.` : 'A small built-in engine. Add others under Engines.'}>
          <span className="muted">{info?.stockfish ?? 'Built-in'}</span>
        </Row>
        <Row title="Licence" hint="Free software under the GNU Affero General Public License, version 3 or later: you may use, study, change and share it.">
          <ExternalLink className="button" href="https://www.gnu.org/licenses/agpl-3.0.html">
            Read it
          </ExternalLink>
        </Row>
        <Row title="Source code" hint="Every release is built from the source at its tag.">
          <ExternalLink className="button" href="https://github.com/kalki-eshwar/4-knights">
            Open on GitHub
          </ExternalLink>
        </Row>
        <Row title="Credits" hint="Stockfish by the Stockfish developers; the Masters Chess Database games (CC BY-SA); the Host Grotesk font. The full list is in NOTICE.md in the source.">
          <span />
        </Row>
      </div>

      <div className="settings-card">
        <h2>Release notes</h2>
        {RELEASES.length === 0 && <p className="muted settings-empty">There are no release notes in this build.</p>}
        {RELEASES.map((r, i) => (
          <details key={r.version} className="release" open={r.version === version || (i === 0 && !RELEASES.some((x) => x.version === version))}>
            <summary>
              <strong>{r.version}</strong>
              {r.version === version && <span className="badge">Installed</span>}
            </summary>
            <ReleaseNotes markdown={r.notes} />
          </details>
        ))}
      </div>
    </>
  );
}
