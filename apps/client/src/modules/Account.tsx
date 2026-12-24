// The 4Knights account in the settings: who is signed in, how much of the
// cloud storage is used, which databases are kept there, and the password.

import { useCallback, useEffect, useState } from 'react';
import type { Shell } from '../App';
import { onWebsite } from '../api';
import { AccountForm } from '../components/AccountForm';
import { RIcon } from '../components/Art';
import { Modal } from '../components/Modal';
import { Switch } from '../components/Switch';
import {
  acceptInvitation, answerLoss, bringHere, changePassword, cloudMemory, deleteAccount, deleteFromCloud, invitations, invite, setInCloud, signOut, syncNow, uninvite, useAccount,
} from '../shell/cloud/account';
import { MIN_PASSWORD } from '../shell/cloud/signUp';
import type { Invitation } from '../shell/cloud/server';
import { keptInCloud, LARGE, syncedByDefault, type Memory } from '../shell/cloud/sync';
import { WHERE, whereIs } from '../shell/cloud/where';
import { kindInfo, kindOf, nameOf } from '../shell/databases';
import { bytes } from '../shell/cloud/words';

type Asking = 'password' | 'code' | 'delete' | 'out' | { cloud: string; label: string } | null;

function ago(then: number, now: number): string {
  const m = Math.floor((now - then) / 60_000);
  if (m < 1) return 'just now';
  if (m < 60) return m === 1 ? 'a minute ago' : `${m} minutes ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return h === 1 ? 'an hour ago' : `${h} hours ago`;
  return new Date(then).toLocaleDateString(undefined, { day: 'numeric', month: 'long' });
}

export function StorageBar({ used, limit }: { used: number; limit: number }) {
  const part = Math.min(1, used / limit);
  return (
    <div className="storage">
      <div className={`storage-bar ${part > 0.9 ? 'full' : ''}`} role="meter" aria-label="Cloud storage used" aria-valuemin={0} aria-valuemax={limit} aria-valuenow={used} aria-valuetext={`${bytes(used)} of ${bytes(limit)}`}>
        <span style={{ width: `${Math.max(used > 0 ? 0.6 : 0, part * 100)}%` }} />
      </div>
      <div className="storage-text">
        <span>
          <strong>{bytes(used)}</strong> of {bytes(limit)} used
        </span>
        <span className="muted">{bytes(Math.max(0, limit - used))} free</span>
      </div>
    </div>
  );
}

export function Account({ shell }: { shell: Shell }) {
  const account = useAccount();
  const { session } = account;
  if (!session) {
    return (
      <div className="settings-card">
        <h2>4Knights account</h2>
        <p className="settings-empty">
          You don’t need one: everything in the app works without it. With a free account you can play rated games and use 4Knights on its
          website. With an invitation to cloud storage, your games, repertoire and progress are the same on all your devices too.
        </p>
        <ul className="account-points muted">
          <li>Anyone can make an account. Cloud storage is by invitation for now, with 10 GB for each person.</li>
          <li>What goes to the cloud is encrypted on your device first. Nobody else can read it, us included.</li>
          <li>With cloud storage, what is on this device now is added to the account you sign in to.</li>
        </ul>
        <AccountForm start="register" />
      </div>
    );
  }
  if (account.ended) {
    return (
      <div className="settings-card">
        <h2>Sign in again</h2>
        <p className="settings-empty">
          The sign-in of <strong>{session.name}</strong> on this device has ended, so nothing is being synced. Everything is still here.
        </p>
        <AccountForm name={session.name} />
        <p>
          <button className="link" onClick={() => void signOut()}>
            Use this device without the account
          </button>
        </p>
      </div>
    );
  }
  return <SignedIn shell={shell} />;
}

function SignedIn({ shell }: { shell: Shell }) {
  const account = useAccount();
  const session = account.session!;
  const [asking, setAsking] = useState<Asking>(null);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(t);
  }, []);

  const p = account.progress;
  const sync = account.syncing
    ? p
      ? `${p.what}: ${p.done.toLocaleString()} of ${p.of.toLocaleString()} games`
      : 'Syncing…'
    : account.error
      ? `${account.error}${account.offline ? ' It goes on by itself.' : ''}`
      : account.synced
        ? `Up to date, ${ago(account.synced, Math.max(now, account.synced))}.`
        : 'Not synced yet.';

  return (
    <>
      <div className="settings-card">
        <h2>4Knights account</h2>
        <div className="settings-row">
          <div className="settings-row-text">
            <div className="settings-row-title">{session.name}</div>
            <div className="settings-row-hint">The same account is used for online play.</div>
          </div>
          <div className="settings-row-control">
            <button className="button" onClick={() => (onWebsite ? (setAsking('out'), void syncNow()) : void signOut())}>
              Sign out
            </button>
          </div>
        </div>
        {account.invited === false ? (
          <UseInvitation />
        ) : (
          <>
        <div className="account-storage">
          <div className="settings-row-title">Cloud storage</div>
          {account.used !== null && account.limit ? <StorageBar used={account.used} limit={account.limit} /> : <p className="muted small">Shown after the first sync.</p>}
        </div>
        <div className="settings-row">
          <div className="settings-row-text">
            <div className="settings-row-title">Sync</div>
            <div className={`settings-row-hint ${account.error && !account.offline && !account.syncing ? 'bad' : ''}`} role="status">
              {sync}
            </div>
          </div>
          <div className="settings-row-control">
            <button className="button" disabled={account.syncing} onClick={() => void syncNow()}>
              Sync now
            </button>
          </div>
        </div>
          </>
        )}
        {account.invited === false && account.error && !account.syncing && (
          <p className="account-error" role="alert">
            {account.error}
          </p>
        )}
        {account.problems.length > 0 && !account.syncing && (
          <ul className="account-problems" role="alert">
            {account.problems.map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
        )}
        {account.waiting && (
          <div className="settings-row">
            <div className="settings-row-text">
              <div className="settings-row-title">Changes from another device</div>
              <div className="settings-row-hint">Your repertoire, progress or settings changed there. They are put in place when 4Knights starts.</div>
            </div>
            <div className="settings-row-control">
              <button className="button primary" onClick={() => location.reload()}>
                Load them now
              </button>
            </div>
          </div>
        )}
        {session.codeOpen && !account.code && (
          <div className="settings-row">
            <div className="settings-row-text">
              <div className="settings-row-title">Your recovery code is not written down</div>
              <div className="settings-row-hint">Without it, a forgotten password means that the account is lost, with all it has in the cloud. Make a new one and keep it safe.</div>
            </div>
            <div className="settings-row-control">
              <button className="button primary" onClick={() => setAsking('code')}>
                New code
              </button>
            </div>
          </div>
        )}
      </div>

      {account.owner && <Invitations shell={shell} />}

      {account.invited !== false && <CloudDatabases shell={shell} onDelete={(cloud, label) => setAsking({ cloud, label })} />}

      <div className="settings-card">
        <h2>Security</h2>
        <p className="muted settings-empty">
          Your data is locked with a key that only your password and your recovery code open. The server stores it without being able to read it.
        </p>
        <Action title="Password" hint="Your other devices are signed out, and you get a new recovery code." label="Change it" onClick={() => setAsking('password')} />
        <Action title="Recovery code" hint="For when you forget the password. A new one replaces the one you have." label="New code" onClick={() => setAsking('code')} />
        <Action title="Delete the account" hint="Deletes everything in the cloud and your name on the server. What the app has on your devices stays there." label="Delete…" danger onClick={() => setAsking('delete')} />
      </div>

      {(asking === 'password' || asking === 'code' || asking === 'delete') && <PasswordDialog what={asking} name={session.name} shell={shell} onClose={() => setAsking(null)} />}
      {asking === 'out' && (
        <Confirm title="Sign out?" yes="Sign out" wait={account.syncing} onYes={signOut} onClose={() => setAsking(null)}>
          Your games and settings are taken out of this browser.{' '}
          {account.invited === false
            ? 'They are not in the cloud, so they would be lost: export the databases you want to keep first.'
            : account.syncing
            ? 'What is new is being stored in the cloud first…'
            : account.error || !account.synced
              ? 'What you did since the last sync could not be stored in the cloud, and would be lost.'
              : 'They are all in the cloud.'}{' '}
          Boards you have not saved are not kept.
        </Confirm>
      )}
      {asking && typeof asking === 'object' && (
        <Confirm title={`Delete ${asking.label} from the cloud?`} yes="Delete from the cloud" danger onYes={() => deleteFromCloud(asking.cloud)} onClose={() => setAsking(null)}>
          It stays on the devices that have it, and is no longer kept the same on them. This cannot be undone.
        </Confirm>
      )}
    </>
  );
}

/** Where somebody without cloud storage enters the code they were given. */
function UseInvitation() {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function use() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await acceptInvitation(code);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }
  return (
    <div className="account-storage">
      <div className="settings-row-title">Cloud storage is by invitation</div>
      <p className="muted small">
        Your account works for everything else.{' '}
        {onWebsite ? 'Your games and progress are in this browser only: signing out removes them.' : 'Your games and progress are on this device.'} Do you have an invitation? Then they are
        kept the same on all your devices.
      </p>
      <form
        className="invitation-form"
        onSubmit={(e) => {
          e.preventDefault();
          void use();
        }}
      >
        <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="XXXX-XXXX-XXXX" aria-label="Code of your invitation" autoCapitalize="characters" autoComplete="off" autoCorrect="off" spellCheck={false} />
        <button className="button primary" type="submit" disabled={busy || !code.trim()}>
          {busy ? 'One moment…' : 'Use the invitation'}
        </button>
      </form>
      {error && (
        <p className="account-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/** The owner's: who has cloud storage, new invitations, and taking them back. */
function Invitations({ shell }: { shell: Shell }) {
  const [all, setAll] = useState<Invitation[] | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ending, setEnding] = useState<Invitation | null>(null);

  const run = useCallback(async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      setAll(await invitations());
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }, []);
  useEffect(() => void run(() => Promise.resolve()), [run]);

  const copy = (i: Invitation) =>
    navigator.clipboard.writeText(i.code).then(
      () => shell.notify('Copied. Whoever gets it enters it under Settings → Account.', 'success'),
      () => shell.notify('It could not be copied. Select the code and copy it yourself.', 'info'),
    );

  return (
    <div className="settings-card invitations">
      <h2>Invitations</h2>
      <p className="muted settings-empty">Cloud storage takes an invitation. Each is good for one account. Only you see this list.</p>
      <form
        className="invitation-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy) void run(() => invite(note)).then((ok) => ok && setNote(''));
        }}
      >
        <input value={note} maxLength={60} onChange={(e) => setNote(e.target.value)} placeholder="Whom is it for? (only you see this)" aria-label="Whom the invitation is for" />
        <button className="button primary" type="submit" disabled={busy}>
          New invitation
        </button>
      </form>
      {error && (
        <p className="account-error" role="alert">
          {error}
        </p>
      )}
      {all?.length === 0 && <p className="muted small">Nobody is invited yet.</p>}
      {all?.map((i) => (
        <div className="settings-row" key={i.id}>
          <div className="settings-row-text">
            <div className="settings-row-title">{i.note || 'Invitation'}</div>
            <div className="settings-row-hint">
              {i.used_by ? (
                <>
                  Used by <strong>{i.used_by}</strong>, {bytes(i.stored)} stored
                </>
              ) : (
                <>
                  <code>{i.code}</code>, not used yet
                </>
              )}
            </div>
          </div>
          <div className="settings-row-control">
            {!i.used_by && (
              <button className="button" onClick={() => void copy(i)}>
                Copy
              </button>
            )}
            <button className="button ghost" disabled={busy} onClick={() => (i.used_by ? setEnding(i) : void run(() => uninvite(i.id)))}>
              Take back
            </button>
          </div>
        </div>
      ))}
      {ending && (
        <Confirm
          title={`Take back the invitation of ${ending.used_by}?`}
          yes="Take it back"
          danger
          onYes={() => run(() => uninvite(ending.id)).then(() => setEnding(null))}
          onClose={() => setEnding(null)}
        >
          Their devices stop syncing, and the links they shared stop working. What they stored is not deleted: it is there again if you invite them again.
        </Confirm>
      )}
    </div>
  );
}

function Action({ title, hint, label, danger, onClick }: { title: string; hint: string; label: string; danger?: boolean; onClick: () => void }) {
  return (
    <div className="settings-row">
      <div className="settings-row-text">
        <div className="settings-row-title">{title}</div>
        <div className="settings-row-hint">{hint}</div>
      </div>
      <div className="settings-row-control">
        <button className={`button ${danger ? 'danger' : ''}`} onClick={onClick}>
          {label}
        </button>
      </div>
    </div>
  );
}

function CloudDatabases({ shell, onDelete }: { shell: Shell; onDelete: (uid: string, label: string) => void }) {
  const { round } = useAccount();
  const [memory, setMemory] = useState<Memory | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let on = true;
    cloudMemory().then(
      (m) => on && setMemory(m),
      () => undefined,
    );
    return () => void (on = false);
  }, [round]);

  const run = (work: Promise<void>) => {
    setBusy(true);
    work.catch((e: Error) => shell.notify(e.message, 'error')).finally(() => setBusy(false));
  };
  const cloud = memory?.root.list.dbs ?? {};
  const kept = new Map(Object.entries(memory?.dbs ?? {}).map(([uid, d]) => [d.path, uid]));
  const elsewhere = Object.entries(cloud).filter(([uid]) => !memory?.dbs[uid]);

  return (
    <div className="settings-card">
      <h2>Databases in the cloud</h2>
      <p className="muted settings-empty">
        Your repertoire, training, opponents and settings are always synced. Choose which databases are too. Large ones ({LARGE.toLocaleString()} games
        or more), collections anyone can download and your Lichess games, which Lichess keeps, are left out unless you turn them on.
      </p>
      {shell.known.map((d) => {
        const kind = kindOf(d);
        const on = memory ? keptInCloud(memory, { path: d.path, kind, games: d.games }) : syncedByDefault({ kind, games: d.games });
        const uid = kept.get(d.path);
        const lost = uid ? (memory?.asking[uid] ?? 0) : 0;
        return (
          <div className="settings-row" key={d.path}>
            <div className="settings-row-text account-db">
              <RIcon name={kindInfo(kind).icon} size={20} />
              <div>
                <div className="settings-row-title">{nameOf(d)}</div>
                <div className="settings-row-hint">
                  {d.games.toLocaleString()} {d.games === 1 ? 'game' : 'games'} · {WHERE[whereIs(d, memory)].label}
                </div>
                {lost > 0 && (
                  <div className="settings-row-hint bad">
                    {lost.toLocaleString()} games are gone from it here, and still in the cloud.{' '}
                    <button className="link" disabled={busy} onClick={() => run(answerLoss(uid!, true))}>
                      Bring them back
                    </button>{' '}
                    <button className="link" disabled={busy} onClick={() => run(answerLoss(uid!, false))}>
                      Delete them everywhere
                    </button>
                  </div>
                )}
              </div>
            </div>
            <div className="settings-row-control">
              <Switch on={on} disabled={busy} label={`Keep ${nameOf(d)} in the cloud`} onChange={(v) => run(setInCloud(d.path, v))} />
            </div>
          </div>
        );
      })}
      {shell.known.length === 0 && elsewhere.length === 0 && <p className="muted small settings-empty">No databases yet.</p>}
      {elsewhere.map(([uid, c]) => (
        <div className="settings-row" key={uid}>
          <div className="settings-row-text account-db">
            <RIcon name={kindInfo(c.kind).icon} size={20} />
            <div>
              <div className="settings-row-title">{c.label}</div>
              <div className="settings-row-hint">Only in the cloud: this device has no copy</div>
            </div>
          </div>
          <div className="settings-row-control">
            <button className="button" disabled={busy} onClick={() => run(bringHere(uid))}>
              Fetch it
            </button>
            <button className="button danger" disabled={busy} onClick={() => onDelete(uid, c.label)}>
              Delete…
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}

function Confirm({ title, yes, danger, wait, onYes, onClose, children }: { title: string; yes: string; danger?: boolean; wait?: boolean; onYes: () => Promise<void>; onClose: () => void; children: React.ReactNode }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Modal
      title={title}
      onClose={() => !busy && onClose()}
      footer={
        <>
          <button className="button ghost" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button
            className={`button ${danger ? 'danger' : 'primary'}`}
            disabled={busy || wait}
            onClick={() => {
              setBusy(true);
              onYes().then(onClose, (e: Error) => {
                setError(e.message);
                setBusy(false);
              });
            }}
          >
            {busy ? 'One moment…' : yes}
          </button>
        </>
      }
    >
      <p>{children}</p>
      {error && (
        <p className="account-error" role="alert">
          {error}
        </p>
      )}
    </Modal>
  );
}

const DIALOG = {
  password: { title: 'Change the password', yes: 'Change it', text: 'Your other devices have to sign in again with the new password.' },
  code: { title: 'New recovery code', yes: 'Make a new code', text: 'The code you have now stops working, and your other devices have to sign in again.' },
  delete: {
    title: 'Delete the account?',
    yes: 'Delete the account',
    text: 'Everything in the cloud is deleted, for all your devices, along with your ratings for online play. It cannot be undone. ' +
      (onWebsite ? 'This browser is emptied too: save the games you want to keep first. What the app has on your devices stays there.' : 'What is on your devices stays there.'),
  },
};

function PasswordDialog({ what, name, shell, onClose }: { what: keyof typeof DIALOG; name: string; shell: Shell; onClose: () => void }) {
  const [password, setPassword] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const d = DIALOG[what];

  async function submit() {
    if (what === 'password' && next !== repeat) {
      setError('The two new passwords are not the same.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (what === 'delete') {
        await deleteAccount(password);
        shell.notify('The account was deleted.', 'success');
      } else await changePassword(password, what === 'password' ? next : password);
      onClose();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <Modal title={d.title} onClose={() => !busy && onClose()}>
      <form
        className="auth-form"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <p>{d.text}</p>
        <input type="text" value={name} autoComplete="username" readOnly hidden />
        <label className="field">
          {what === 'password' ? 'Password now' : 'Password'}
          <input type="password" value={password} autoComplete="current-password" onChange={(e) => setPassword(e.target.value)} />
        </label>
        {what === 'password' && (
          <>
            <label className="field">
              New password ({MIN_PASSWORD} characters or more)
              <input type="password" value={next} autoComplete="new-password" onChange={(e) => setNext(e.target.value)} />
            </label>
            <label className="field">
              The new password again
              <input type="password" value={repeat} autoComplete="new-password" onChange={(e) => setRepeat(e.target.value)} />
            </label>
          </>
        )}
        {error && (
          <p className="account-error" role="alert">
            {error}
          </p>
        )}
        <button className={`button ${what === 'delete' ? 'danger' : 'primary'}`} type="submit" disabled={busy || !password || (what === 'password' && (!next || !repeat))}>
          {busy ? 'One moment…' : d.yes}
        </button>
      </form>
    </Modal>
  );
}
