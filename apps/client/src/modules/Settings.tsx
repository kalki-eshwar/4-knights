// Settings: how the app looks, which engine it uses, how it keeps itself up
// to date, and its keyboard shortcuts. One group at a time, so a screen
// never turns into a long scroll.

import type { Shell, Theme } from '../App';
import { useEffect, useRef, useState } from 'react';
import { call, inDesktopApp, inNativeApp, isMobile, pickFolder, readTextFiles, saveText } from '../api';
import { choiceOf, loadChoices, makeBackup, readBackup, restoreBackup, saveChoices, summary, type Backup, type Choice } from '../shell/backup';
import { kindInfo, kindOf, nameOf, type KnownDb } from '../shell/databases';
import type { LabelUse } from '../shell/marks';
import { WhereOf } from '../components/Where';
import { storageGet, storageSet } from '../chess';
import { setPref, usePref } from '../shell/prefs';
import { DEFAULT_LAYOUT, setLayout, usePaneLayout } from '../shell/paneLayout';
import { syzygyPath } from '../engines';
import { RIcon } from '../components/Art';
import { Icon } from '../components/Icon';
import { SoundSettings } from '../components/SoundSettings';
import { Switch } from '../components/Switch';
import { usePhone } from '../shell/usePhone';
import { ShortcutSettings } from '../components/ShortcutSettings';
import { checkForUpdates, contentDue, installAppUpdate, installContent, restartApp, setAutoInstall, useUpdates, type Offer } from '../updates';
import { ExternalLink } from '../components/ExternalLink';
import { Parts } from '../components/Parts';
import { EngineList } from './Engines';
import { Markdown } from '../components/Markdown';
import { needsYou, useAccount } from '../shell/cloud/account';
import { Account } from './Account';

const THEMES: { id: Theme; label: string }[] = [
  { id: 'system', label: 'Automatic' },
  { id: 'light', label: 'Light' },
  { id: 'dark', label: 'Dark' },
];

type Group = 'appearance' | 'account' | 'engines' | 'lichess' | 'extras' | 'backup' | 'updates' | 'about';

export function Settings({ shell }: { shell: Shell }) {
  const [group, setGroup] = useState<Group>('appearance');
  const wanted = shell.settingsRequest;
  useEffect(() => {
    if (wanted) setGroup(wanted.group);
  }, [wanted]);
  const account = useAccount();
  const updates = useUpdates();
  const waiting = (updates.app || updates.ready ? 1 : 0) + contentDue(updates).length;
  const groups: { id: Group; label: string; badge?: number; hidden?: boolean }[] = [
    { id: 'appearance', label: 'General' },
    { id: 'account', label: 'Account', badge: needsYou(account) ? 1 : 0 },
    { id: 'engines', label: 'Engines' },
    { id: 'lichess', label: 'Lichess' },
    { id: 'extras', label: 'Extras' },
    { id: 'backup', label: 'Backup' },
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
          {group === 'account' && <Account shell={shell} />}
          {group === 'engines' && <Engines shell={shell} />}
          {group === 'lichess' && <LichessSettings shell={shell} />}
          {group === 'extras' && <Extras shell={shell} />}
          {group === 'backup' && <BackupSettings shell={shell} />}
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

function Extras({ shell }: { shell: Shell }) {
  return (
    <div className="settings-card">
      <h2>Extras</h2>
      <p className="muted settings-empty">What is on this device is up to you. Add a part when you want it, and remove it to get the room back.</p>
      <Parts shell={shell} />
    </div>
  );
}

function LichessSettings({ shell }: { shell: Shell }) {
  const sync = usePref('lichessSync');
  const mine = shell.known.find((d) => d.kind === 'lichess');
  return (
    <div className="settings-card">
      <h2>Lichess</h2>
      <Row title="Lichess sync" hint="Keep the games you play on Lichess in a database called Lichess: the ones you play here are saved when they end, and the others come in each time you open the Lichess screen. Off, nothing is saved.">
        <Switch on={sync} onChange={(on) => setPref('lichessSync', on)} label="Lichess sync" />
      </Row>
      <Row title="Where they go" hint={mine ? `${mine.games.toLocaleString()} games so far. You can rename it or change its icon on the Databases screen.` : 'The database is made when the first game is saved.'}>
        {mine ? (
          <button className="button" onClick={() => shell.openDatabaseTab(mine.path)}>
            <RIcon name="database" size={18} /> Open it
          </button>
        ) : (
          <span className="muted small">Not made yet</span>
        )}
      </Row>
      <Row title="Sign-in" hint="Sign in on the Lichess screen, in a click. Signing out there takes the permission back at Lichess.">
        <button className="button" onClick={() => shell.go('lichess')}>
          Open Lichess
        </button>
      </Row>
    </div>
  );
}

function BackupSettings({ shell }: { shell: Shell }) {
  const [busy, setBusy] = useState<'save' | 'restore' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [found, setFound] = useState<{ name: string; backup: Backup } | null>(null);
  const has = found && summary(found.backup);
  const [choices, setChoices] = useState(loadChoices);
  const chosen = shell.known.filter((d) => choiceOf(d, choices).on).length;
  const choose1 = (d: KnownDb, c: Choice) => {
    const next = { ...choices, [d.path]: c };
    setChoices(next);
    saveChoices(next);
  };
  const count = (n: number, one: string, many: string) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

  async function save() {
    setBusy('save');
    setError(null);
    try {
      const { backup, skipped } = await makeBackup(shell.known, choices);
      if (await saveText(`4knights-backup-${backup.made.slice(0, 10)}.json`, JSON.stringify(backup))) {
        if (skipped.length) shell.notify(`Backup saved, without ${skipped.join(' and ')}: too many games for one file. Export ${skipped.length === 1 ? 'it' : 'them'} as PGN.`, 'info');
        else shell.notify('Backup saved', 'success');
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function choose() {
    setError(null);
    setFound(null);
    try {
      const [file] = await readTextFiles('.json,application/json', false);
      if (file) setFound({ name: file.name, backup: readBackup(file.text) });
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function restore() {
    if (!found) return;
    setBusy('restore');
    setError(null);
    try {
      await restoreBackup(found.backup, shell);
      // Every screen reads what was put in place when it starts.
      window.location.reload();
    } catch (e) {
      setError((e as Error).message);
      setBusy(null);
    }
  }

  return (
    <div className="settings-card">
      <h2>Backup</h2>
      <Row title="Save a backup" hint={`One file on this device with your repertoire, training progress, opponents, books and settings, and the games of ${chosen === 0 ? 'no database' : chosen === 1 ? 'the database' : `the ${chosen} databases`} ticked below. Your sign-ins are never in it.`}>
        <button className="button" onClick={() => void save()} disabled={busy !== null}>
          {busy === 'save' ? 'Saving…' : 'Save a backup…'}
        </button>
      </Row>
      {shell.known.length > 0 && (
        <fieldset className="backup-choice" disabled={busy !== null}>
          <legend>Games to back up</legend>
          {shell.known.map((d) => (
            <BackupRow key={d.path} db={d} choice={choiceOf(d, choices)} onChange={(c) => choose1(d, c)} />
          ))}
          <p className="muted small">To back up single games, give them a star or a tag on the Database screen, and choose that here. Your Lichess games are left out unless you tick them, as Lichess keeps them.</p>
        </fieldset>
      )}
      <Row title="Bring a backup back" hint="On this computer or another one. You see what is in the file before anything changes.">
        <button className="button" onClick={() => void choose()} disabled={busy !== null}>
          Choose a file…
        </button>
      </Row>
      {has && found && (
        <div className="settings-confirm" role="group" aria-label="Bring back this backup">
          <p>
            <strong>{found.name}</strong>
            {found.backup.made && ` from ${new Date(found.backup.made).toLocaleDateString()}`}: {count(has.lines, 'repertoire line', 'repertoire lines')}, {count(has.opponents, 'opponent', 'opponents')} and{' '}
            {count(has.games, 'game', 'games')}.
          </p>
          <p className="muted small">
            The repertoire, progress and settings in it take the place of the ones here. Games are added to your databases; none is deleted. If you may want what is here now, save a backup of it first.
          </p>
          <div className="panel-actions">
            <button className="button primary" onClick={() => void restore()} disabled={busy !== null}>
              {busy === 'restore' ? 'Bringing it back…' : 'Replace and restart'}
            </button>
            <button className="button ghost" onClick={() => setFound(null)} disabled={busy !== null}>
              Cancel
            </button>
          </div>
        </div>
      )}
      {error && (
        <p className="settings-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/** One database, whether it is backed up, and which of its games. */
function BackupRow({ db, choice, onChange }: { db: KnownDb; choice: Choice; onChange: (c: Choice) => void }) {
  const [labels, setLabels] = useState<LabelUse[]>([]);
  useEffect(() => {
    if (!choice.on) return;
    let on = true;
    call<LabelUse[]>('list_labels', { path: db.path }).then(
      (l) => on && setLabels(l),
      () => undefined,
    );
    return () => void (on = false);
  }, [db.path, choice.on]);
  const name = nameOf(db);
  return (
    <div className="backup-row">
      <label>
        <input type="checkbox" checked={choice.on} onChange={(e) => onChange({ ...choice, on: e.target.checked })} />
        <RIcon name={kindInfo(kindOf(db)).icon} size={18} />
        <span>
          <strong>{name}</strong> <span className="muted small">{db.games.toLocaleString()} {db.games === 1 ? 'game' : 'games'}</span> <WhereOf db={db} />
        </span>
      </label>
      {choice.on && (
        <select
          aria-label={`Which games of ${name}`}
          value={choice.label ? `tag:${choice.label}` : choice.starred ? 'stars' : ''}
          onChange={(e) => {
            const v = e.target.value;
            onChange({ on: true, ...(v === 'stars' ? { starred: true } : v ? { label: v.slice(4) } : {}) });
          }}
        >
          <option value="">All games</option>
          <option value="stars">Only games with stars</option>
          {choice.label && !labels.some((l) => l.label === choice.label) && <option value={`tag:${choice.label}`}>Only the tag “{choice.label}”</option>}
          {labels.map((l) => (
            <option key={l.label} value={`tag:${l.label}`}>
              Only the tag “{l.label}” ({l.games.toLocaleString()})
            </option>
          ))}
        </select>
      )}
    </div>
  );
}

function Appearance({ shell }: { shell: Shell }) {
  const [shortcuts, setShortcuts] = useState(false);
  const [restore, setRestore] = useState(() => storageGet<boolean>('sq.tabs.restore', true));
  const turnDot = usePref('turnDot');
  const newTabs = usePref('newTabs');
  const askToSave = usePref('askToSave');
  const feel = usePref('feel');
  const phone = usePhone();
  const panes = usePaneLayout();
  const notationView = usePref('notationView');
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
      <Row title="Feel" hint="Only how the app looks and moves; both do the same things. Light: flat, and pages change at once. Weighty: buttons have an edge and press in, and pages, menus and the evaluation bar glide into place. It changes at once, so try both.">
        <div className="segmented small" role="radiogroup" aria-label="Feel">
          {(
            [
              ['light', 'Light'],
              ['weighty', 'Weighty'],
            ] as const
          ).map(([f, text]) => (
            <button key={f} role="radio" aria-checked={feel === f} className={feel === f ? 'active' : ''} onClick={() => setPref('feel', f)}>
              {text}
            </button>
          ))}
        </div>
      </Row>
      <Row title="Board and pieces" hint="Square colours, piece style, coordinates and blindfold.">
        <button className="button" onClick={shell.openBoardSettings}>
          <RIcon name="palette" size={18} /> Change
        </button>
      </Row>
      <Row title="Sounds" hint="Real wooden pieces, recorded: moves, captures, castling and promotion.">
        <SoundSettings />
      </Row>
      <Row title="Show whose turn it is" hint="A white or black circle above the board.">
        <Switch on={turnDot} onChange={(on) => setPref('turnDot', on)} label="Show whose turn it is" />
      </Row>
      <Row title="Panes next to the board" hint="Notation, engine, book and database: all at once one above the other, or one at a time as tabs. Drag a pane by its title to move it, and drag the edges to resize.">
        <div className="segmented small" role="radiogroup" aria-label="Panes next to the board">
          {(
            [
              ['stack', 'Stacked'],
              ['tabs', 'Tabs'],
            ] as const
          ).map(([m, text]) => (
            <button key={m} role="radio" aria-checked={panes.mode === m} className={panes.mode === m ? 'active' : ''} onClick={() => setLayout({ ...panes, mode: m })}>
              {text}
            </button>
          ))}
        </div>
      </Row>
      <Row title="Reset the pane layout" hint="Puts the panes back in their usual order, sizes and places.">
        <button className="button" onClick={() => setLayout(DEFAULT_LAYOUT)}>
          Reset
        </button>
      </Row>
      <Row title="Notation view" hint="How the moves of a game are written: as running text, or as a scoresheet with a line for each move.">
        <div className="segmented small" role="radiogroup" aria-label="Notation view">
          {(['moves', 'sheet'] as const).map((v) => (
            <button key={v} role="radio" aria-checked={notationView === v} className={notationView === v ? 'active' : ''} onClick={() => setPref('notationView', v)}>
              {v === 'moves' ? 'Notation' : 'Scoresheet'}
            </button>
          ))}
        </div>
      </Row>
    </div>
    <div className="settings-card">
      <h2>Tabs</h2>
      {!phone && (
        <Row
          title="Open things in new tabs"
          hint={`Off, a screen or a game opens in place of the one you were on, and Back takes you there again. A board with your own moves or notes is never replaced. Hold ${/Mac/.test(navigator.userAgent) ? '⌘' : 'Ctrl'} while you click to open just that in a new tab.`}
        >
          <Switch on={newTabs} onChange={(on) => setPref('newTabs', on)} label="Open things in new tabs" />
        </Row>
      )}
      <Row title="Ask to save when I close a board" hint="When a board has moves, notes or changes that are not saved, 4Knights asks what to do with them before it closes.">
        <Switch on={askToSave} onChange={(on) => setPref('askToSave', on)} label="Ask to save when I close a board" />
      </Row>
      <Row title="Reopen my tabs when 4Knights starts" hint="The games and screens that were open come back as they were, with their variations and notes. After an update restart they always come back.">
        <Switch
          on={restore}
          onChange={(on) => {
            setRestore(on);
            storageSet('sq.tabs.restore', on);
          }}
          label="Reopen my tabs when 4Knights starts"
        />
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
      <p className="muted small">Switch on the ones to use on the analysis board. With more than one, they analyse side by side.</p>
      <EngineList shell={shell} />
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
const KINDS: Record<Offer['kind'], string> = { games: 'Games', database: 'Database', book: 'Opening book', engine: 'Engine' };

function Updates() {
  const u = useUpdates();
  const due = new Set(contentDue(u).map((o) => o.id));
  const percent = (id: string) => (u.busy?.id === id && u.busy.progress !== null ? ` ${Math.round(u.busy.progress * 100)}%` : '');
  return (
    <>
      <div className="settings-card">
        <h2>Updates</h2>
        <Row
          title="Install updates automatically"
          hint={
            inDesktopApp
              ? '4Knights looks for updates when it starts and every hour. Switched on, a new version of the app installs in the background, and the books and engines you have downloaded stay up to date. You choose when to restart; the tabs come back. Game collections always wait for you.'
              : '4Knights looks for updates when it starts and every hour. Switched on, the books and engines you have downloaded stay up to date. Game collections always wait for you.'
          }
        >
          <Switch on={u.autoInstall} onChange={setAutoInstall} label="Install updates automatically" />
        </Row>
        <Row
          title={
            inDesktopApp
              ? u.ready
                ? `4Knights ${u.ready.version} is installed`
                : u.app
                  ? `4Knights ${u.app.version} is available`
                  : 'The app is up to date'
              : 'The app'
          }
          hint={
            inDesktopApp
              ? u.ready
                ? 'Restart to start using it. Your tabs reopen as they are.'
                : u.checkedAt
                  ? `Last checked ${new Date(u.checkedAt).toLocaleString()}.`
                  : 'Not checked yet.'
              : 'This app updates through the store.'
          }
        >
          {inDesktopApp && u.ready && (
            <button className="button primary" onClick={() => void restartApp().catch(() => undefined)}>
              Restart now
            </button>
          )}
          {inDesktopApp && !u.ready && u.app && (
            <button className="button primary" disabled={!!u.busy} onClick={() => void installAppUpdate().catch(() => undefined)}>
              {u.busy?.id === 'app' ? `Downloading…${percent('app')}` : 'Install'}
            </button>
          )}
          <button className="button" disabled={u.checking || !!u.busy} onClick={() => void checkForUpdates()}>
            {u.checking ? 'Checking…' : 'Check for updates'}
          </button>
        </Row>
        {u.error && <p className="settings-error">{u.error}</p>}
      </div>

      {inDesktopApp && (u.ready ?? u.app) && (
        <div className="settings-card">
          <h2>What is new in {(u.ready ?? u.app)!.version}</h2>
          {(u.ready ?? u.app)!.notes.trim() ? <Markdown text={(u.ready ?? u.app)!.notes} /> : <p className="muted settings-empty">This version came without release notes.</p>}
        </div>
      )}

      {due.size > 0 && (
        <div className="settings-card">
          <h2>Newer versions of your extras</h2>
          {u.content
            .filter((o) => due.has(o.id))
            .map((o) => (
              <Row key={o.id} title={o.name} hint={`${KINDS[o.kind]} · ${mb(o.size)} · ${o.version}${o.description ? ` · ${o.description}` : ''}`}>
                <button className="button" disabled={!!u.busy} onClick={() => void installContent(o).catch(() => undefined)}>
                  {u.busy?.id === o.id ? `Downloading…${percent(o.id)}` : 'Update'}
                </button>
              </Row>
            ))}
        </div>
      )}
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
        <Row title="Changelog" hint="What changed in every version.">
          <button className="button" onClick={shell.openChangelog}>
            View changelog
          </button>
        </Row>
        {inDesktopApp && (
          <Row
            title={u.ready ? `4Knights ${u.ready.version} is installed` : u.app ? `4Knights ${u.app.version} is available` : 'Up to date'}
            hint={u.error ?? (u.ready ? 'Restart to start using it. Your tabs reopen as they are.' : u.checkedAt ? `Last checked ${new Date(u.checkedAt).toLocaleString()}.` : 'Not checked yet.')}
          >
            {u.ready ? (
              <button className="button primary" onClick={() => void restartApp().catch(() => undefined)}>
                Restart now
              </button>
            ) : (
              u.app && (
                <button className="button primary" disabled={!!u.busy} onClick={() => void installAppUpdate().catch(() => undefined)}>
                  {u.busy?.id === 'app' ? 'Downloading…' : 'Install'}
                </button>
              )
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

    </>
  );
}
