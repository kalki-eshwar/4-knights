// The website: signing in first, then the core, then the app itself.

import { StrictMode, useEffect, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { AccountForm } from '../components/AccountForm';
import { Logo } from '../components/Logo';
import { useCore } from '../api';
import { TAGLINE } from '../logo';
import { edit, kindOf, loadKnown, nameOf, remember, type DbKind } from '../shell/databases';
import type { DbInfo } from '../types';
import { accountNow, accountServer, applyBeforeStart, sessionEnded, signOut, stretchWith, syncBefore, useAccount, wipeWith } from '../shell/cloud/account';
import { CLOUD_STORE } from '../shell/cloud/keep';
import { CloudError, CloudServer, serviceOf } from '../shell/cloud/server';
import { FILES, startCores } from './core';
import { readLink } from '../shell/cloud/share';
import { readLinked } from '../shell/links';
import { takeLichessAnswer } from './lichess';

function stretchInWorker(password: string, salt: string): Promise<string> {
  const worker = new Worker(new URL('./keys.worker.ts', import.meta.url), { type: 'module' });
  return new Promise<string>((resolve, reject) => {
    worker.onmessage = (e: MessageEvent<{ key: string } | { error: string }>) => ('key' in e.data ? resolve(e.data.key) : reject(new Error(e.data.error)));
    worker.onerror = () => reject(new Error('This browser is too old for the website.'));
    worker.postMessage({ password, salt });
  }).finally(() => worker.terminate());
}

/** Set where somebody was signed in once: they come to sign in, others to make an account. */
const BEEN_HERE = 'sq.website.visited';
let endCore = () => {};
let shown: Root;

/** Takes everything of the person out of this browser. */
async function wipe() {
  endCore();
  // The app goes first: it stores its open boards once more when the page closes.
  shown.unmount();
  await new Promise((resolve) => setTimeout(resolve, 50));
  localStorage.clear();
  localStorage.setItem(BEEN_HERE, '1');
  sessionStorage.clear();
  const gone = (name: string) =>
    new Promise<void>((resolve) => {
      const r = indexedDB.deleteDatabase(name);
      r.onsuccess = r.onerror = () => resolve();
      // Another tab still has it open; it is told, and lets go.
      setTimeout(resolve, 3000);
    });
  await Promise.all([gone(FILES), gone(CLOUD_STORE)]);
  location.replace('/');
}

function Frame({ children }: { children: React.ReactNode }) {
  return (
    <main className="gate">
      <div className="gate-card">
        <div className="gate-head">
          <Logo size={56} />
          <div>
            <h1>4Knights</h1>
            <p className="tagline">{TAGLINE}</p>
          </div>
        </div>
        {children}
        <p className="muted small gate-foot">
          Free and open source.{' '}
          <a href="https://github.com/kalki-eshwar/4-knights/releases/latest" target="_blank" rel="noopener noreferrer">
            Get the app
          </a>
          : it works without an account and without the internet.
        </p>
      </div>
    </main>
  );
}

function Gate({ onIn }: { onIn: () => void }) {
  const { session } = useAccount();
  const [out, setOut] = useState(false);
  const shared = !!readLink(location.hash);
  if (session) {
    return (
      <Frame>
        <p>
          Sign in again as <strong>{session.name}</strong>. What you did here since the last sync is still in this browser.
        </p>
        <AccountForm name={session.name} only onDone={onIn} />
        <button className="link" disabled={out} onClick={() => (setOut(true), void signOut())}>
          Use another account (takes the data of {session.name} out of this browser)
        </button>
      </Frame>
    );
  }
  return (
    <Frame>
      {readLinked(location.hash) && (
        <p>
          <strong>Sign in or make a free account</strong>, and what you were sent opens on your own board, with an engine and your databases.
        </p>
      )}
      {shared && (
        <p>
          <strong>Somebody shared a chess database with you.</strong> Sign in or make a free account, and it opens here.
        </p>
      )}
      <p>With a free account you can use 4Knights here and play rated games. What you do stays in this browser. With an invitation to cloud storage your games, repertoire and progress are the same on all your devices, encrypted so that nobody else can read them.</p>
      <AccountForm start={localStorage.getItem(BEEN_HERE) ? 'login' : 'register'} onDone={onIn} />
    </Frame>
  );
}

function Problem({ text, retry }: { text: string; retry: string }) {
  return (
    <Frame>
      <p role="alert">{text}</p>
      <button className="button primary" onClick={() => location.reload()}>
        {retry}
      </button>
    </Frame>
  );
}

/** The databases as the app will find them, before its screens are there. */
const headless = {
  databases: () => loadKnown().map((d) => ({ path: d.path, kind: kindOf(d), label: nameOf(d), games: d.games })),
  databaseReady: (info: DbInfo, label: string, kind: DbKind) => void edit(remember(loadKnown(), info), info.path, { label, kind }),
  rename: () => Promise.resolve(null),
};

function Loading() {
  const { syncing, progress: p } = useAccount();
  // Said only when it takes a while.
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const t = window.setTimeout(() => setSlow(true), 400);
    return () => window.clearTimeout(t);
  }, []);
  return slow ? (
    <Frame>
      <p className="muted" role="status">
        {p ? `${p.what}: ${p.done.toLocaleString()} of ${p.of.toLocaleString()} games…` : syncing ? 'Fetching what you have in the cloud…' : 'Setting up the board…'}
      </p>
    </Frame>
  ) : null;
}

const LOCK = 'sq-website';
/**
 * The databases are in the memory of one tab, so only one tab has the app.
 * The one opened last takes over; the other says so.
 */
async function onlyHere(lost: () => void): Promise<void> {
  if (!('locks' in navigator)) return;
  await new Promise<void>((resolve) => {
    navigator.locks
      .request(LOCK, { steal: true }, () => {
        resolve();
        return new Promise<never>(() => {});
      })
      .catch(lost);
  });
}

async function openApp(root: Root) {
  root.render(<Loading />);
  const session = accountNow().session!;
  let bytes: ArrayBuffer;
  try {
    bytes = await (await new CloudServer(serviceOf(accountServer()), session.token).request('GET', '/core.wasm', undefined, 5 * 60_000)).arrayBuffer();
  } catch (e) {
    if (e instanceof CloudError && e.status === 401) {
      sessionEnded(session.token);
      root.render(<Gate onIn={() => void openApp(root)} />);
    } else root.render(<Problem text={(e as Error).message} retry="Try again" />);
    return;
  }
  await onlyHere(() => {
    endCore();
    // The app's screens are gone with their root, and with them what they would still store.
    shown.unmount();
    shown = createRoot(document.getElementById('root')!);
    shown.render(<Problem text="4Knights is open in another tab now." retry="Use it here" />);
  });
  try {
    const core = await startCores(bytes);
    endCore = core.end;
    useCore(core.call);
    await syncBefore(headless);
    await applyBeforeStart().catch((e: unknown) => console.warn('Changes from the cloud were not put in place:', e));
    const [{ default: App }] = await Promise.all([import('../App'), import('../data/builtinBooks')]);
    root.render(
      <StrictMode>
        <App />
      </StrictMode>,
    );
  } catch (e) {
    root.render(<Problem text={(e as Error).message} retry="Try again" />);
  }
}

export function startWebsite() {
  if (takeLichessAnswer()) return;
  stretchWith(stretchInWorker);
  wipeWith(wipe);
  const root = (shown = createRoot(document.getElementById('root')!));
  const { session, ended } = accountNow();
  if (session && !ended) void openApp(root);
  else {
    const gate = () => root.render(<Gate onIn={() => void openApp(root)} />);
    const link = session ? null : readLinked(location.hash);
    if (!link) return gate();
    root.render(<Loading />);
    void import('./SharedView').then(
      ({ SharedView }) => root.render(<SharedView link={link} server={new CloudServer(serviceOf(accountServer()))} onSignIn={gate} />),
      () => root.render(<Problem text="The page could not be loaded. Check the internet connection." retry="Try again" />),
    );
    // Another link opened in this tab.
    window.addEventListener('hashchange', () => readLinked(location.hash) && !accountNow().session && location.reload());
  }
}
