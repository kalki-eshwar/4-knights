// Making an account. The answer can be lost on its way back: the account is
// there, and the person is told that it did not work. Trying again must then
// not say that the name is taken, but go on with the account just made.

import type { NewKeys } from './crypto';
import { CloudError, offline, type CloudServer } from './server';

export const MIN_PASSWORD = 10;

/** What is wrong with a new account's name; the server has the same rules. */
export function checkNewName(name: string): string | null {
  const n = name.trim();
  if (!n) return 'Choose a name.';
  if (n.includes('@')) return 'Choose a name, not an email address: other players see it.';
  if (/\s/.test(n)) return 'A name has no spaces. You can use - or _ instead.';
  if (!/^[0-9a-z_-]+$/i.test(n)) return 'A name has only the letters A to Z, digits, - and _.';
  if (!/^[a-z]/i.test(n)) return 'A name starts with a letter.';
  if (n.length < 3) return 'A name has at least 3 letters.';
  if (n.length > 20) return 'A name has at most 20 letters.';
  if (/^guest/i.test(n)) return 'Names that start with “Guest” are kept for guests.';
  return null;
}

export function checkNewPassword(password: string, name: string): string | null {
  if ([...password].length < MIN_PASSWORD) return `Use a password of at least ${MIN_PASSWORD} characters.`;
  if (password.length > 256) return 'That password is too long.';
  if (name && password.toLowerCase().includes(name.toLowerCase()) && password.length < name.length + 6) return 'Use a password that is not your name.';
  if (new Set(password).size < 4) return 'Use a password that is harder to guess.';
  return null;
}

/** An account's keys as made here, before the server has them. */
export interface Attempt {
  master: Uint8Array;
  keys: NewKeys;
  code: string;
}
type Server = Pick<CloudServer, 'register' | 'login'>;
type Answer = { name: string; token: string };

export class SignUp {
  /** What was sent without an answer. */
  private open: { at: string; name: string; password: string; attempt: Attempt } | null = null;

  constructor(private readonly make: (password: string) => Promise<Attempt>) {}

  async go(server: Server, at: string, name: string, password: string): Promise<{ answer: Answer; attempt: Attempt }> {
    const again = this.open && this.open.at === at && this.open.name === name && this.open.password === password ? this.open : null;
    const attempt = again?.attempt ?? (await this.make(password));
    this.open = { at, name, password, attempt };
    let answer: Answer;
    try {
      answer = await server.register(name, attempt.keys);
    } catch (e) {
      // Not known whether it arrived: kept for the next try.
      if (offline(e) || (e instanceof CloudError && e.status >= 500)) throw e;
      const mine = again && (await server.login(name, attempt.keys.auth).catch((e2) => {
        if (offline(e2)) throw e2;
        return null;
      }));
      if (!mine) {
        this.open = null;
        throw e;
      }
      answer = mine;
    }
    this.open = null;
    return { answer, attempt };
  }
}
