// Weekly games: the latest tournament games from The Week in Chess, kept in
// a database of their own.

import { useRef, useState } from 'react';
import type { Shell } from '../App';
import { inNativeApp } from '../api';
import { ExternalLink } from '../components/ExternalLink';
import { expectedIssue, getWeekly, HOW_FAR, issueDate, lastIssue, WEEKLY, WEEKLY_SITE } from '../shell/weekly';

const day = (n: number) => issueDate(n).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

export function Weekly({ shell }: { shell: Shell }) {
  const [last, setLast] = useState(lastIssue);
  const [back, setBack] = useState(HOW_FAR[1].issues);
  const [busy, setBusy] = useState<{ text: string; done: number; of: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [path, setPath] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);
  const stop = useRef(false);
  const waiting = last === null ? 0 : Math.max(0, expectedIssue() - last);
  const mine = shell.known.find((d) => d.path === path) ?? shell.known.find((d) => d.name === WEEKLY.label || d.label === WEEKLY.label) ?? null;

  async function get() {
    if (busy) return;
    stop.current = false;
    setStopping(false);
    setError(null);
    setBusy({ text: 'Looking for new issues…', done: 0, of: 0 });
    try {
      const r = await getWeekly(
        back,
        (text, done, of) => setBusy({ text, done, of }),
        () => stop.current,
        (d) => {
          setLast(lastIssue());
          setPath(d.path);
          shell.addKnownDatabase(d, { label: WEEKLY.label, kind: WEEKLY.kind });
          shell.databaseChanged(d);
        },
      );
      if (r.issues) shell.notify(`${r.games.toLocaleString()} new games from ${r.issues === 1 ? 'one issue' : `${r.issues} issues`}`, 'success');
      else if (!stop.current) shell.notify('You have every issue there is', 'info');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="page narrow">
      <h1>Weekly games</h1>
      <p className="lead">
        The newest tournament games from around the world, every Monday, from <ExternalLink href={WEEKLY_SITE}>The Week in Chess</ExternalLink>. They go into a database of their own, so your preparation stays current.
      </p>
      {last !== null && (
        <p>
          You have the games up to <strong>{day(last)}</strong> (issue {last}).{' '}
          {waiting === 0 ? 'The next issue comes out on Monday.' : waiting === 1 ? 'A new issue should be out.' : `About ${waiting} new issues should be out.`}
        </p>
      )}
      {!inNativeApp ? (
        <p className="banner info">The installed app can fetch these for you. In a browser, download an issue from the site, unzip it and import the PGN file.</p>
      ) : (
        <div className="weekly-get">
          {last === null && (
            <label className="trainer-field">
              Start with
              <select value={back} onChange={(e) => setBack(Number(e.target.value))} disabled={!!busy}>
                {HOW_FAR.map((h) => (
                  <option key={h.issues} value={h.issues}>
                    {h.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          <button className="button primary" onClick={() => void get()} disabled={!!busy}>
            {busy ? 'Working…' : last === null ? 'Get the games' : 'Get new issues'}
          </button>
          {busy && busy.of > 0 && (
            <button
              className="button"
              disabled={stopping}
              onClick={() => {
                stop.current = true;
                setStopping(true);
              }}
            >
              {stopping ? 'Stopping…' : 'Stop'}
            </button>
          )}
          {mine && !busy && (
            <button className="button" onClick={() => shell.openDatabaseTab(mine.path)}>
              Open {mine.label ?? mine.name} ({mine.games.toLocaleString()})
            </button>
          )}
        </div>
      )}
      <div role="status">
        {busy && (
          <div className="import-progress">
            <span>
              {busy.text}
              {busy.of > 1 ? ` (${busy.done + 1} of ${busy.of})` : ''}
            </span>
            {busy.of > 0 ? <progress value={busy.done} max={busy.of} /> : <progress />}
          </div>
        )}
        {error && <p className="banner error">{error} What was fetched before is kept.</p>}
      </div>
      <p className="muted small">
        An issue is about 4 MB. The Week in Chess is made by Mark Crowther and is free for personal use only, so please do not pass the games on. If you find it useful, the site takes donations.
      </p>
    </div>
  );
}
