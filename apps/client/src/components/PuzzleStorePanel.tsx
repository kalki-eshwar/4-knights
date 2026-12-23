// The puzzles kept on this device: how many there are, and getting them.

import { useEffect, useState } from 'react';
import type { Shell } from '../App';
import { onWebsite, inDesktopApp, inNativeApp, isMobile, pickFile } from '../api';
import { setPref, usePref } from '../shell/prefs';
import { addPuzzleFile, COLLECTION_PAGE, fetchPuzzles, installPuzzles, puzzleSets, removePuzzles, SIZES, stopPuzzles, usePuzzleStore, type PuzzleSet } from '../shell/puzzleStore';
import { mb } from './BundledDatabases';
import { ExternalLink } from './ExternalLink';

export function PuzzleStorePanel({ shell }: { shell: Shell }) {
  const { puzzles, making } = usePuzzleStore();
  const [most, setMost] = useState(SIZES[0].puzzles);
  const [changing, setChanging] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The ready-made sets; null while they are looked for. */
  const [sets, setSets] = useState<PuzzleSet[] | null>(null);
  const [noSets, setNoSets] = useState<string | null>(null);
  const [chosen, setChosen] = useState('');
  const [tries, setTries] = useState(0);
  const live = usePref('livePuzzles');
  const choosing = puzzles !== null && !making && (puzzles === 0 || changing);
  useEffect(() => {
    if (!inNativeApp || !choosing) return;
    let gone = false;
    setNoSets(null);
    puzzleSets().then(
      (all) => {
        if (gone) return;
        setSets(all);
        if (!all.length) setNoSets('There are no ready-made sets yet.');
      },
      (e: unknown) => !gone && setNoSets(`The ready-made sets could not be reached. ${e instanceof Error ? e.message : String(e)}`),
    );
    return () => {
      gone = true;
    };
  }, [choosing, tries]);
  const set = sets?.find((x) => x.id === chosen) ?? sets?.[0];
  if (puzzles === null) return null;
  const have = puzzles > 0;
  const size = SIZES.find((s) => s.puzzles === most) ?? SIZES[0];

  async function get(how: () => Promise<number | null>) {
    setError(null);
    setStopping(false);
    try {
      const n = await how();
      if (n === null) return;
      setChanging(false);
      shell.notify(`${n.toLocaleString()} puzzles are on this device`, 'success');
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function useFile() {
    const path = await pickFile('Choose the puzzle file from Lichess', 'Puzzles (lichess_db_puzzle.csv.zst)', ['zst', 'csv']);
    if (path) await get(() => addPuzzleFile(path, most));
  }

  async function remove() {
    setRemoving(false);
    try {
      await removePuzzles();
      shell.notify('The puzzles were removed from this device', 'info');
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <section className="puzzle-store" aria-label="Puzzles on this device">
      <div>
        <strong>{have ? `${puzzles.toLocaleString()} puzzles on this device` : 'Practise without the internet'}</strong>
        <p className="muted small">
          {have
            ? 'They are used first and need no internet. Your rating and progress are kept apart from them.'
            : 'Keep a set on this device: every theme works anywhere, close to your rating.'}
        </p>
      </div>
      {making ? (
        <div className="puzzle-store-get" role="status">
          <progress value={making.done} max={making.of} aria-label="Getting puzzles" />
          <span className="small">
            {making.done.toLocaleString()} of {making.of.toLocaleString()}
          </span>
          <button
            className="button small"
            disabled={stopping}
            onClick={() => {
              setStopping(true);
              void stopPuzzles().catch(() => setStopping(false));
            }}
          >
            {stopping ? 'Stopping…' : 'Stop'}
          </button>
        </div>
      ) : have && !changing ? (
        <div className="puzzle-store-get">
          {removing ? (
            <>
              <span className="small">Remove them? You can get them again.</span>
              <button className="button small danger" onClick={() => void remove()}>
                Remove
              </button>
              <button className="button small" onClick={() => setRemoving(false)}>
                Keep
              </button>
            </>
          ) : (
            <>
              <button className="button small" onClick={() => setChanging(true)}>
                Change how many…
              </button>
              <button className="button small ghost" onClick={() => setRemoving(true)}>
                Remove
              </button>
            </>
          )}
        </div>
      ) : (
        <div className="puzzle-store-get">
          {inNativeApp &&
            (set ? (
              <>
                <select aria-label="Which set" value={set.id} onChange={(e) => setChosen(e.target.value)}>
                  {sets!.map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.puzzles.toLocaleString()} puzzles ({mb(x.size)})
                    </option>
                  ))}
                </select>
                <button className="button primary small" onClick={() => void get(() => installPuzzles(set))}>
                  Get puzzles
                </button>
              </>
            ) : noSets ? (
              <span className="small">
                {noSets}{' '}
                <button className="link" onClick={() => setTries((n) => n + 1)}>
                  Look again
                </button>
              </span>
            ) : (
              <span className="muted small" role="status">
                Looking for the sets…
              </span>
            ))}
          {changing && (
            <button className="button small ghost" onClick={() => setChanging(false)}>
              Cancel
            </button>
          )}
        </div>
      )}
      {choosing && !onWebsite && (inNativeApp || !isMobile) && (
        <details className="puzzle-source" open={!inNativeApp || !!noSets || undefined}>
          <summary className="small">Fetch from the source instead</summary>
          <p className="muted small">
            The puzzles come from the free collection of <ExternalLink href={COLLECTION_PAGE}>lichess.org</ExternalLink>.{' '}
            {inNativeApp ? 'Fetching them there gets the newest ones, but is slower for you and for Lichess.' : 'Download its file, then choose it here. The installed app gets the puzzles itself.'}
          </p>
          <div className="puzzle-store-get">
            <select aria-label="How many puzzles" value={most} onChange={(e) => setMost(Number(e.target.value))}>
              {SIZES.map((x) => (
                <option key={x.puzzles} value={x.puzzles}>
                  {x.label}
                  {inNativeApp ? ` (${x.download})` : ''}
                </option>
              ))}
            </select>
            {inNativeApp && (
              <button className="button small" onClick={() => void get(() => fetchPuzzles(most))} title={`Downloads ${size.download} from lichess.org`}>
                Fetch from Lichess
              </button>
            )}
            {(inDesktopApp || !isMobile) && (
              <button className="button small" onClick={() => void useFile()}>
                Use a file I have…
              </button>
            )}
          </div>
        </details>
      )}
      {inNativeApp && !making && (
        <label className="check small puzzle-live">
          <input type="checkbox" checked={live} onChange={(e) => setPref('livePuzzles', e.target.checked)} /> Ask Lichess for a puzzle when this device has none that fits
        </label>
      )}
      {error && (
        <p className="small puzzle-store-error" role="alert">
          {error}
          {have ? ' The puzzles you had are still there.' : ''}
        </p>
      )}
    </section>
  );
}
