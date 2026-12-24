// Choosing which parts of 4Knights to have on this device: a list to tick,
// what it comes to, and what is there already.

import { useEffect, useState } from 'react';
import type { Shell } from '../App';
import { call, inNativeApp } from '../api';
import { storageGet, storageSet } from '../chess';
import { loadBoardPrefs } from '../boardTheme';
import { partsOf, pick, shouldAsk, SOLID, type Part } from '../shell/parts';
import { set3D, useHas3D } from '../shell/solid';
import { installPuzzles, puzzleSets, removePuzzles, stopPuzzles, usePuzzleStore, type PuzzleSet } from '../shell/puzzleStore';
import { checkForUpdates, forgetContent, installContent, useUpdates } from '../updates';
import { mb, useCatalog } from './BundledDatabases';
import { Modal } from './Modal';

/** The parts, as far as they are known: published ones are only seen online. */
export function useParts(): { parts: Part[]; ready: boolean; error: string | null; reload: () => void } {
  const u = useUpdates();
  const catalog = useCatalog();
  const { puzzles } = usePuzzleStore();
  const solid = useHas3D();
  const [sets, setSets] = useState<PuzzleSet[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  useEffect(() => {
    if (!inNativeApp) return;
    if (!u.checking && (!u.content.length || tries)) void checkForUpdates();
    let on = true;
    setError(null);
    puzzleSets().then(
      (s) => on && setSets(s),
      (e: unknown) => on && (setSets([]), setError(e instanceof Error ? e.message : String(e))),
    );
    return () => void (on = false);
  }, [tries]); // eslint-disable-line react-hooks/exhaustive-deps
  return {
    parts: partsOf({ offers: u.content, versions: u.installed, databases: catalog.list, sets: sets ?? [], puzzles, solid }),
    ready: sets !== null && !u.checking && catalog.ready,
    error,
    reload: () => setTries((n) => n + 1),
  };
}

export function Parts({ shell, first = false, onDone }: { shell: Shell; first?: boolean; onDone?: () => void }) {
  const { parts, ready, error, reload } = useParts();
  const u = useUpdates();
  const { making } = usePuzzleStore();
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const [working, setWorking] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);

  // The first time, what most people want is ticked already.
  const ticked = picked ?? new Set(first ? parts.filter((p) => p.suggested && !p.installed).map((p) => p.id) : []);
  const chosen = parts.filter((p) => ticked.has(p.id) && (!p.installed || p.update));
  const total = chosen.reduce((n, p) => n + p.size, 0);
  // Also what was begun before this list was opened again.
  const busy = working !== null || u.busy !== null || making !== null;

  async function install() {
    setFailed(null);
    setPicked(ticked);
    const got: string[] = [];
    try {
      for (const p of chosen) {
        setWorking(p.id);
        if (p.id === SOLID) set3D(true);
        else if (p.set) {
          if ((await installPuzzles(p.set)) === null) break;
        } else if (p.offer) await installContent(p.offer);
        got.push(p.name);
        setPicked((s) => new Set([...(s ?? [])].filter((id) => id !== p.id)));
      }
      if (got.length) shell.notify(`Installed: ${got.join(', ')}`, 'info');
      onDone?.();
    } catch (e) {
      setFailed(e instanceof Error ? e.message : String(e));
    } finally {
      setWorking(null);
    }
  }

  async function remove(p: Part) {
    setRemoving(null);
    setFailed(null);
    try {
      if (p.id === SOLID) {
        set3D(false);
        shell.setBoardPrefs({ ...loadBoardPrefs(), view: '2d' });
      } else if (p.group === 'Puzzles') await removePuzzles();
      else {
        const id = p.offer?.database ?? p.id;
        await call('catalog_remove', { id });
        forgetContent(p.offer ? p.id : id);
      }
      shell.notify(`${p.name}: removed from this device`, 'info');
    } catch (e) {
      setFailed(e instanceof Error ? e.message : String(e));
    }
  }

  const doing = (p: Part): string | null => {
    if (working !== p.id && u.busy?.id !== p.id && !(p.set && making?.of === p.set.puzzles)) return null;
    if (p.set) return making?.of ? `${Math.round((making.done / making.of) * 100)}%` : 'Starting…';
    const at = u.busy?.id === p.id ? u.busy.progress : null;
    return at === null ? 'Downloading…' : at < 1 ? `Downloading… ${Math.round(at * 100)}%` : 'Setting it up…';
  };

  if (!inNativeApp) return <p className="muted">The installed app has more to download: databases, puzzles and engines.</p>;
  const groups = [...new Set(parts.map((p) => p.group))];
  return (
    <div className="parts">
      {groups.map((g) => (
        <section key={g} aria-label={g}>
          <h3>{g}</h3>
          <ul className="pack-list">
            {parts
              .filter((p) => p.group === g)
              .map((p) => (
                <li key={p.id} className="part">
                  <label>
                    <input
                      type="checkbox"
                      checked={(p.installed && !p.update) || ticked.has(p.id)}
                      disabled={(p.installed && !p.update) || busy}
                      onChange={() => setPicked(pick(parts, ticked, p.id))}
                    />
                    <span>
                      <strong>{p.name}</strong> {p.size > 0 && (!p.installed || p.update) && <span className="muted small">{mb(p.size)}</span>}
                      {p.installed && <span className="badge">{p.update ? 'New version' : 'Installed'}</span>}
                      {p.about && <span className="muted small block">{p.about}</span>}
                    </span>
                  </label>
                  {doing(p) ? (
                    <span className="small part-state" role="status">
                      {doing(p)}{' '}
                      {p.set && (
                        <button className="link" onClick={() => void stopPuzzles().catch(() => undefined)}>
                          Stop
                        </button>
                      )}
                    </span>
                  ) : p.removable && removing === p.id ? (
                    <span className="part-state small">
                      {p.group === 'Databases' ? 'Games and tags you added to it go too.' : p.id === SOLID ? 'Boards are flat again.' : 'You can get them again.'}{' '}
                      <button className="button small danger" onClick={() => void remove(p)}>
                        Remove
                      </button>{' '}
                      <button className="button small ghost" onClick={() => setRemoving(null)}>
                        Keep
                      </button>
                    </span>
                  ) : (
                    p.removable && (
                      <button className="button small ghost part-state" disabled={busy} onClick={() => setRemoving(p.id)}>
                        Remove…
                      </button>
                    )
                  )}
                </li>
              ))}
          </ul>
        </section>
      ))}
      {!ready && (
        <p className="muted small" role="status">
          Looking for what there is…
        </p>
      )}
      {ready && (error || u.error) && !working && (
        <p className="small">
          The list could not be reached.{' '}
          <button className="link" onClick={reload}>
            Look again
          </button>
        </p>
      )}
      {failed && (
        <p className="small puzzle-store-error" role="alert">
          {failed}
        </p>
      )}
      <div className="pack-foot">
        <span className="muted small">{chosen.length ? `${chosen.length} chosen${total ? ` · ${mb(total)} to download` : ''}` : 'Tick what you want on this device.'}</span>
        <div className="trainer-buttons">
          {first && (
            <button className="button ghost" onClick={onDone} disabled={busy}>
              Not now
            </button>
          )}
          <button className="button primary" disabled={!chosen.length || busy} onClick={() => void install()}>
            {working ? 'Installing…' : 'Install'}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Asks what to install the first time, once the list is known. A device that has some of it already is left alone. */
export function AskParts({ shell }: { shell: Shell }) {
  const { parts, ready } = useParts();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!ready || open) return;
    if (shouldAsk(askedParts(), parts)) setOpen(true);
    else if (parts.some((p) => p.installed)) storageSet(ASKED, true);
  }, [ready, parts, open]);
  if (!open) return null;
  return (
    <ChooseParts
      shell={shell}
      onClose={() => {
        storageSet(ASKED, true);
        setOpen(false);
      }}
    />
  );
}

const ASKED = 'sq.parts.asked';
export const askedParts = (): boolean => storageGet<unknown>(ASKED, false) === true;

/** Asked once, on a device that has none of it. */
export function ChooseParts({ shell, onClose }: { shell: Shell; onClose: () => void }) {
  return (
    <Modal title="Choose what to install" onClose={onClose}>
      <p className="muted">4Knights is ready to use. These extras are up to you, and you can add or remove them later in Settings → Extras.</p>
      <Parts shell={shell} first onDone={onClose} />
    </Modal>
  );
}
