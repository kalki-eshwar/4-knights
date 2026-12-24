// Sharing a copy of a database with a link, and opening what others shared.

import { useRef, useState, useSyncExternalStore } from 'react';
import type { Shell } from '../App';
import { call } from '../api';
import { accountServer, myServer, useAccount } from '../shell/cloud/account';
import { CloudServer, serviceOf } from '../shell/cloud/server';
import { linkOf, myShares, openShare, readLink, shareDatabase, stopSharing, subscribeShares, type Share } from '../shell/cloud/share';
import { nameOf, type KnownDb } from '../shell/databases';
import type { ImportReport } from '../types';
import { AccountForm } from './AccountForm';
import { Modal } from './Modal';

/** What the account that is signed in shares. */
export function useShares(): Share[] {
  const all = useSyncExternalStore(subscribeShares, myShares);
  const { session } = useAccount();
  return session ? all.filter((s) => s.by === session.name) : [];
}
const linkFor = (s: Share) => linkOf(serviceOf(accountServer()), s);
const gamesText = (n: number) => `${n.toLocaleString()} ${n === 1 ? 'game' : 'games'}`;
export const whenSent = (s: Share) => new Date(s.made).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

export async function copyLink(shell: Shell, s: Share) {
  try {
    await navigator.clipboard.writeText(linkFor(s));
    shell.notify('Copied. Send the link to whoever should have the games.', 'success');
  } catch {
    shell.notify('The link could not be copied. Select it and copy it yourself.', 'info');
  }
}

/** Runs one thing at a time, and shows what went wrong. */
function useBusy() {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const running = useRef(false);
  const run = async (what: string, job: () => Promise<void>) => {
    if (running.current) return;
    running.current = true;
    setBusy(what);
    setError(null);
    try {
      await job();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      running.current = false;
      setBusy(null);
    }
  };
  return { busy, error, run };
}

export function ShareDatabase({ shell, db, onClose }: { shell: Shell; db: KnownDb; onClose: () => void }) {
  const account = useAccount();
  const share = useShares().find((s) => s.path === db.path);
  const { busy, error, run } = useBusy();
  const [stopping, setStopping] = useState(false);
  const signedIn = !!account.session && !account.ended;
  const name = nameOf(db);

  const send = () =>
    run('Sending the games…', async () => {
      const server = myServer();
      if (!server) throw new Error('Sign in first.');
      await shareDatabase(server, { path: db.path, name, by: account.session!.name }, (path) => call('database_pgn', { path }));
    });
  const stop = () =>
    run('Ending it…', async () => {
      const server = myServer();
      if (!server) throw new Error('Sign in first.');
      await stopSharing(server, share!.id);
      setStopping(false);
    });

  return (
    <Modal title={`Share ${name}`} className="share-database" onClose={onClose}>
      {!signedIn ? (
        <>
          <p>The copy you share is kept with your account. {account.session ? 'Sign in again to go on.' : 'Sign in, or make a free account.'}</p>
          <AccountForm name={account.session?.name} only={!!account.session} start={account.session ? 'login' : 'register'} />
        </>
      ) : account.invited === false ? (
        <p>Sharing keeps a copy in the cloud, and cloud storage is by invitation for now. If you have an invitation, enter it under Settings → Account.</p>
      ) : !share ? (
        <>
          <p>
            This makes a link to a copy of <strong>{name}</strong>. Whoever has the link can open the copy, with the comments, labels and stars in it.
          </p>
          <p className="muted small">
            The copy is encrypted, and only the link can open it: the 4Knights server cannot read your games. It takes up room in your cloud storage. What you change
            later is not in it until you send it again.
          </p>
          <button className="button primary" onClick={() => void send()} disabled={!!busy}>
            {busy ?? 'Make a link'}
          </button>
        </>
      ) : (
        <>
          <p>Whoever has this link can open the copy:</p>
          <input className="share-link" readOnly value={linkFor(share)} aria-label="Link to the shared copy" onFocus={(e) => e.target.select()} />
          <div className="panel-actions">
            <button className="button primary" onClick={() => void copyLink(shell, share)}>
              Copy the link
            </button>
            <button className="button" onClick={() => void send()} disabled={!!busy} title="Replaces the copy with the games as they are now. The link stays the same.">
              {busy ?? 'Send the games again'}
            </button>
            {!stopping && (
              <button className="button ghost" onClick={() => setStopping(true)} disabled={!!busy}>
                Stop sharing…
              </button>
            )}
          </div>
          <p className="muted small">
            {gamesText(share.games)}, sent on {whenSent(share)}. What you changed since then is not in it.
          </p>
          {stopping && (
            <div className="settings-confirm" role="alertdialog" aria-label="Stop sharing">
              <p>The link stops working for everyone. Games that people have opened already stay with them.</p>
              <div className="panel-actions">
                <button className="button danger" onClick={() => void stop()} disabled={!!busy}>
                  Stop sharing
                </button>
                <button className="button" onClick={() => setStopping(false)}>
                  Keep sharing
                </button>
              </div>
            </div>
          )}
        </>
      )}
      {error && (
        <p className="account-error" role="alert">
          {error}
        </p>
      )}
    </Modal>
  );
}

/** Opens a database somebody shared. `link` is there when the page was opened with one. */
export function OpenShared({ shell, link, onClose }: { shell: Shell; link: string; onClose: () => void }) {
  const [text, setText] = useState(link);
  const { busy, error, run } = useBusy();

  const open = () =>
    run('Fetching the games…', async () => {
      const got = readLink(text);
      if (!got) throw new Error('That is not a link to a shared database, or a part of it is missing.');
      const here = serviceOf(accountServer());
      if (got.site && got.site !== here) throw new Error(`This link belongs to another server (${new URL(got.site).host}). It cannot be opened here.`);
      const shared = await openShare(new CloudServer(here), got);
      // The same link goes into the same database: only what is new is added.
      const path = await call<string>('own_database_path', { name: `shared-${got.id.slice(0, 16)}` });
      const r = await call<ImportReport>('import_pgn_text_into', { path, name: 'shared.pgn', text: shared.pgn, sync: true });
      shell.addKnownDatabase(r.database, { label: shared.name });
      onClose();
      shell.openDatabaseTab(r.database.path);
      shell.notify(r.games ? `Added ${gamesText(r.games)} from “${shared.name}”.` : 'You have all of these games already.', r.games ? 'success' : 'info');
    });

  return (
    <Modal title="Open a shared database" className="share-database" onClose={onClose}>
      <p>{link ? 'Somebody shared a database with you. Opening it puts a copy here, which is yours to change.' : 'Paste the link you were sent. You get a copy of the games, which is yours to change.'}</p>
      <form
        className="share-open"
        onSubmit={(e) => {
          e.preventDefault();
          void open();
        }}
      >
        <input className="share-link" value={text} onChange={(e) => setText(e.target.value)} placeholder="https://…/#share=…" aria-label="Link to a shared database" autoComplete="off" spellCheck={false} />
        <button className="button primary" type="submit" disabled={!!busy || !text.trim()}>
          {busy ?? 'Open it'}
        </button>
      </form>
      {error && (
        <p className="account-error" role="alert">
          {error}
        </p>
      )}
    </Modal>
  );
}

/** What this account shares, also when the database is not on this device. */
export function SharedByYou({ shell }: { shell: Shell }) {
  const shares = useShares();
  const { session, ended } = useAccount();
  const { busy, error, run } = useBusy();
  const [sure, setSure] = useState<string | null>(null);
  if (!shares.length || !session || ended) return null;
  return (
    <section className="shared-by-you">
      <h2>Shared by you</h2>
      <ul className="plain-list">
        {shares.map((s) => (
          <li key={s.id}>
            <span>
              <strong>{s.name}</strong>
              <span className="muted small block">
                {gamesText(s.games)} · sent {whenSent(s)}
              </span>
            </span>
            <span className="panel-actions">
              <button className="button" onClick={() => void copyLink(shell, s)}>
                Copy the link
              </button>
              <button
                className={`button ${sure === s.id ? 'danger' : 'ghost'}`}
                disabled={!!busy}
                onClick={() =>
                  sure !== s.id
                    ? setSure(s.id)
                    : void run('Ending it…', async () => {
                        await stopSharing(myServer()!, s.id);
                        setSure(null);
                      })
                }
                onBlur={() => setSure(null)}
              >
                {sure === s.id ? 'The link stops working. Stop?' : 'Stop sharing'}
              </button>
            </span>
          </li>
        ))}
      </ul>
      {error && (
        <p className="account-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
