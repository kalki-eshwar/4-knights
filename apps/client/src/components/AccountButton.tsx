// The way to the account from anywhere: who is signed in, and whether all is synced.

import type { Shell } from '../App';
import { needsYou, useAccount } from '../shell/cloud/account';
import { bytes } from '../shell/cloud/words';
import { RIcon } from './Art';

export function AccountButton({ shell, className, size }: { shell: Shell; className: string; size: number }) {
  const a = useAccount();
  const room = a.used !== null && a.limit ? `, ${bytes(a.used)} of ${bytes(a.limit)} used` : '';
  const title = !a.session
    ? 'Sign in to your 4Knights account'
    : needsYou(a)
      ? `${a.session.name}: something needs you`
      : a.syncing
        ? `${a.session.name}: syncing…`
        : `${a.session.name}${room}`;
  return (
    <button className={`${className} account-button`} onClick={() => shell.openSettings('account')} title={title} aria-label={title}>
      <RIcon name="user" size={size} />
      {a.session && <span className={`account-dot ${needsYou(a) ? 'bad' : a.syncing ? 'busy' : a.error ? 'off' : ''}`} aria-hidden />}
    </button>
  );
}
