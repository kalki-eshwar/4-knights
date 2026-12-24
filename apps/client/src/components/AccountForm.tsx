// Signing in to a 4Knights account, making one, and getting back in with the
// recovery code. Shown in the settings, on the play screen and on the website.

import { useRef, useState } from 'react';
import { recover, signIn, signUp } from '../shell/cloud/account';
import { checkNewName, checkNewPassword, MIN_PASSWORD } from '../shell/cloud/signUp';
import { CloudError } from '../shell/cloud/server';

type Mode = 'login' | 'register' | 'recover';

interface Props {
  /** The name of an account whose sign-in ended. */
  name?: string;
  start?: Mode;
  /** Only this account: its data is in this browser. */
  only?: boolean;
  onDone?: () => void;
}

export function AccountForm({ name: known, start = 'login', only, onDone }: Props) {
  const [mode, setMode] = useState<Mode>(start);
  const [name, setName] = useState(known ?? '');
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  /** As `busy`, but known at once: a second tap can come before the button is drawn again. */
  const sending = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const making = mode !== 'login';
  /** The way on, where the answer shows that the other form was meant. */
  const [instead, setInstead] = useState<Mode | null>(null);
  /** What is wrong with the name is said once the field was left. */
  const [left, setLeft] = useState(false);
  const badName = mode === 'register' && left && name.trim() ? checkNewName(name) : null;

  const go = (m: Mode) => {
    setMode(m);
    setError(null);
    setInstead(null);
    setRepeat('');
  };

  async function submit() {
    if (sending.current) return;
    const wrong =
      (mode === 'register' ? checkNewName(name) : name.trim() ? null : 'Type your name.') ??
      (mode === 'recover' && !code.trim() ? 'Type your recovery code.' : null) ??
      (password ? null : making ? 'Choose a password.' : 'Type your password.') ??
      (making ? checkNewPassword(password, name) : null) ??
      (making && password !== repeat ? (repeat ? 'The two passwords are not the same.' : 'Type the password a second time.') : null);
    setInstead(null);
    setError(wrong);
    if (wrong) return;
    sending.current = true;
    setBusy(true);
    try {
      if (mode === 'login') await signIn(name, password);
      else if (mode === 'register') await signUp(name, password);
      else await recover(name, code, password);
      setPassword('');
      setRepeat('');
      setCode('');
      onDone?.();
    } catch (e) {
      setError((e as Error).message);
      if (e instanceof CloudError && mode === 'login' && e.status === 404 && !only) setInstead('register');
      if (e instanceof CloudError && mode === 'register' && e.message === 'That name is taken.') setInstead('login');
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  return (
    <div className="account-form">
      {mode === 'recover' ? (
        <p className="muted small">Your recovery code opens the account and lets you choose a new password.</p>
      ) : only ? null : (
        <div className="segmented" role="radiogroup" aria-label="Account">
          {(
            [
              ['login', 'Sign in'],
              ['register', 'New account'],
            ] as const
          ).map(([m, label]) => (
            <button key={m} type="button" role="radio" aria-checked={mode === m} className={mode === m ? 'active' : ''} onClick={() => go(m)}>
              {label}
            </button>
          ))}
        </div>
      )}
      <form
        className="auth-form"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <label className="field">
          Name
          <input value={name} readOnly={only} autoComplete="username" autoCapitalize="off" autoCorrect="off" spellCheck={false} aria-invalid={!!badName} onChange={(e) => setName(e.target.value)} onBlur={() => setLeft(true)} />
          {mode === 'register' && (
            <span className={`field-hint ${badName ? 'bad' : ''}`}>{badName ?? '3 to 20 letters and digits. Other players see it.'}</span>
          )}
        </label>
        {mode === 'recover' && (
          <label className="field">
            Recovery code
            <input value={code} autoComplete="off" autoCapitalize="characters" autoCorrect="off" spellCheck={false} placeholder="XXXX-XXXX-…" onChange={(e) => setCode(e.target.value)} />
          </label>
        )}
        <label className="field">
          {mode === 'login' ? 'Password' : `${mode === 'recover' ? 'New password' : 'Password'} (${MIN_PASSWORD} characters or more)`}
          <input type="password" value={password} autoComplete={making ? 'new-password' : 'current-password'} onChange={(e) => setPassword(e.target.value)} />
        </label>
        {making && (
          <label className="field">
            The password again
            <input type="password" value={repeat} autoComplete="new-password" onChange={(e) => setRepeat(e.target.value)} />
          </label>
        )}
        {mode === 'register' && (
          <p className="muted small">
            Nobody can look up or reset your password, us included: it is what locks your data. After signing up you get a recovery code. Without the
            password and the code, the account cannot be opened any more.
          </p>
        )}
        {error && (
          <p className="account-error" role="alert">
            {error}
          </p>
        )}
        {instead && (
          <button type="button" className="button" onClick={() => go(instead)}>
            {instead === 'register' ? 'Make a new account with this name' : 'It is mine: sign in'}
          </button>
        )}
        <button className="button primary" type="submit" disabled={busy}>
          {busy ? 'One moment…' : mode === 'login' ? 'Sign in' : mode === 'register' ? 'Create account' : 'Set the new password'}
        </button>
        {mode !== 'register' && (
          <button type="button" className="link" onClick={() => go(mode === 'recover' ? 'login' : 'recover')}>
            {mode === 'recover' ? 'Back to signing in' : 'Forgot the password?'}
          </button>
        )}
      </form>
    </div>
  );
}
