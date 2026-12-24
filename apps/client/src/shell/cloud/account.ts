// The 4Knights account on this device: signing up and in, the recovery code,
// and syncing by itself. The app works without one; everything here only
// starts once someone signs in.

import { useSyncExternalStore } from 'react';
import { call, onWebsite } from '../../api';
import { PRESET_SERVER, saveToken } from '../../online';
import { serverToUse } from '../server';
import { storageGet, storageSet } from '../../chess';
import { every } from '../every';
import { checkNewName, checkNewPassword, SignUp, type Attempt } from './signUp';
import { importMaster, makeKeys, passwordProof, random, recoveryProof, unlockMaster, Vault, type Stretch } from './crypto';
import { browserKeep as keep } from './keep';
import { CloudError, CloudServer, offline, serviceOf, type Invitation } from './server';
import { applyIncoming, databaseMoved, Syncer, type Device, type Memory, type Outcome, type Progress } from './sync';


export interface Session {
  /** The play server's address, which the account belongs to. */
  server: string;
  name: string;
  token: string;
  /** The recovery code was made and nobody has said yet that it is written down. */
  codeOpen?: boolean;
}

export interface AccountState {
  session: Session | null;
  /** The server no longer knows this sign-in: the password is needed again. */
  ended: boolean;
  syncing: boolean;
  progress: Progress | null;
  /** When the last sync was done (ms since 1970), and what it said. */
  synced: number | null;
  used: number | null;
  limit: number | null;
  /** Whether this account may keep files in the cloud; null until the server said. */
  invited: boolean | null;
  /** Whether it can invite others. */
  owner: boolean;
  /** Repertoire, progress or settings from another device wait for a restart. */
  waiting: boolean;
  problems: string[];
  /** Why the last sync did not work. */
  error: string | null;
  /** It could not reach the server, which mends itself. */
  offline: boolean;
  /** A recovery code just made, on show until it is noted. Only in memory. */
  code: string | null;
  /** Grows whenever what syncing remembers about the databases has changed. */
  round: number;
}

const SESSION = 'sq.account';
const LAST = 'sq.account.last';
const EVERY = 2 * 60_000;
/** After a change, others may follow at once. */
const SETTLE = 12_000;

type Last = Pick<AccountState, 'synced' | 'used' | 'limit' | 'invited' | 'owner'>;

function readSession(): Session | null {
  const s = storageGet<Partial<Session> | null>(SESSION, null);
  return s && typeof s.server === 'string' && typeof s.name === 'string' && typeof s.token === 'string' ? (s as Session) : null;
}

const fresh = { ended: false, syncing: false, progress: null, synced: null, used: null, limit: null, invited: null, owner: false, waiting: false, problems: [], error: null, offline: false, code: null };
let state: AccountState = { session: null, ...fresh, round: 0 };
if (typeof localStorage !== 'undefined') {
  const session = readSession();
  if (session) state = { ...state, session, ended: !session.token, ...storageGet<Partial<Last>>(LAST, {}) };
}
const listeners = new Set<() => void>();
function set(change: Partial<AccountState>) {
  state = { ...state, ...change };
  for (const l of listeners) l();
}
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
export const accountNow = (): AccountState => state;
export const useAccount = (): AccountState => useSyncExternalStore(subscribe, () => state);

/** Whether something about the account waits for the user. */
export const needsYou = (a: AccountState): boolean => !!a.session && (a.ended || a.problems.length > 0 || (!!a.session.codeOpen && !a.code) || (!!a.error && !a.offline));

/** Sent when someone signed in or out, for the play connection. */
export const ACCOUNT_CHANGED = 'sq-account-changed';

const idOf = (s: Pick<Session, 'server' | 'name'>) => `${s.server}|${s.name}`;
const keyName = (s: Pick<Session, 'server' | 'name'>) => `key|${idOf(s)}`;
const memoryName = (s: Pick<Session, 'server' | 'name'>) => `sync|${idOf(s)}`;

/** The server accounts are made on: the one for online play. */
export const accountServer = (): string => serverToUse(storageGet<string | null>('sq.online.server', null), PRESET_SERVER);

let stretch: Stretch = (password, salt) => call<string>('stretch_password', { password, salt });
/** The website stretches passwords by itself: the core is only given to people who are signed in. */
export function stretchWith(f: Stretch) {
  stretch = f;
}

/** The server of the account that is signed in; null when nobody is. */
export const myServer = (): CloudServer | null => (state.session?.token && !state.ended ? service(state.session) : null);

const service = (s: Session) => new CloudServer(serviceOf(s.server), s.token);

// ---- The key on this device ----

/**
 * The app keeps the master key's bytes in its own storage, as it does the
 * games. A browser keeps a key object whose bytes no script can read.
 */
async function keepMaster(s: Pick<Session, 'server' | 'name'>, master: Uint8Array): Promise<void> {
  const key = onWebsite ? await importMaster(master) : master;
  try {
    await keep.set(keyName(s), key);
    unkept.delete(keyName(s));
  } catch {
    unkept.set(keyName(s), key);
  }
}

/**
 * Keys this browser would not store, as some do not in a private window. They
 * last until the page is closed; after that the password is asked for again.
 */
const unkept = new Map<string, Uint8Array | CryptoKey>();

/**
 * Tries out storing a key. Safari asks the person first in some cases, and all
 * stands still until they answer: that must not be after an account was made,
 * with its recovery code not shown yet.
 */
async function tryKeeping(master: Uint8Array): Promise<void> {
  const trial = { server: '', name: 'trial' };
  await keepMaster(trial, master);
  unkept.delete(keyName(trial));
  await keep.remove(keyName(trial)).catch(() => undefined);
}

async function vaultOf(s: Session): Promise<Vault | null> {
  const kept = unkept.get(keyName(s)) ?? (await keep.get<Uint8Array | CryptoKey>(keyName(s)));
  if (!kept) return null;
  return Vault.open(kept instanceof Uint8Array ? await importMaster(kept) : kept);
}

// ---- Signing up and in ----

function begin(session: Session, code: string | null = null) {
  storageSet(SESSION, session);
  saveToken(session.server, session.token);
  const same = state.session && idOf(state.session) === idOf(session);
  set({ ...fresh, ...(same ? { synced: state.synced, used: state.used, limit: state.limit, invited: state.invited, owner: state.owner } : {}), session, code });
  window.dispatchEvent(new Event(ACCOUNT_CHANGED));
  void syncNow();
}

/** Makes an account and signs in. The recovery code is shown once (`state.code`). */
export async function signUp(name: string, password: string): Promise<void> {
  const bad = checkNewName(name) ?? checkNewPassword(password, name);
  if (bad) throw new Error(bad);
  const at = accountServer();
  const { answer, attempt } = await signUps.go(new CloudServer(serviceOf(at)), at, name.trim(), password);
  const session: Session = { server: at, name: answer.name, token: answer.token, codeOpen: true };
  await keepMaster(session, attempt.master);
  begin(session, attempt.code);
}

const signUps = new SignUp(async (password): Promise<Attempt> => {
  const master = random(32);
  const made = await makeKeys(master, password, stretch);
  await tryKeeping(master);
  return { master, ...made };
});

export async function signIn(name: string, password: string): Promise<void> {
  const at = accountServer();
  const server = new CloudServer(serviceOf(at));
  const { salt } = await server.salt(name.trim());
  if (!salt) return signInOld(at, server, name.trim(), password);
  const proof = await passwordProof(password, salt, stretch);
  const r = await server.login(name.trim(), proof.auth);
  if (!r.wrapped) throw new Error('This account’s keys are missing on the server.');
  const session: Session = { server: at, name: r.name, token: r.token };
  await keepMaster(session, await unlockMaster(r.wrapped, proof));
  begin(session);
}

/** An account from before there were keys, on a server of the user's choice. */
async function signInOld(at: string, server: CloudServer, name: string, password: string): Promise<void> {
  // These took the password itself. The 4Knights server never had any, so
  // it asking for one would be a trick.
  if (at === PRESET_SERVER) throw new Error('This account cannot be used with this version of 4Knights.');
  const r = await server.login(name, password);
  const master = random(32);
  const { keys, code } = await makeKeys(master, password, stretch);
  await server.as(r.token).changePassword(password, keys);
  const session: Session = { server: at, name: r.name, token: r.token, codeOpen: true };
  await keepMaster(session, master);
  begin(session, code);
}

/** Sets a new password with the recovery code, which is used up: the next one is shown. */
export async function recover(name: string, code: string, password: string): Promise<void> {
  const bad = checkNewPassword(password, name);
  if (bad) throw new Error(bad);
  const at = accountServer();
  const server = new CloudServer(serviceOf(at));
  const proof = await recoveryProof(code);
  const found = await server.recover(name.trim(), proof.auth);
  if (!found.recovery_wrapped) throw new Error('This account has no recovery code.');
  const master = await unlockMaster(found.recovery_wrapped, proof);
  const next = await makeKeys(master, password, stretch);
  const r = await server.reset(found.name, proof.auth, next.keys);
  const session: Session = { server: at, name: r.name, token: r.token, codeOpen: true };
  await keepMaster(session, master);
  begin(session, next.code);
}

/** The account's keys, opened with its password as it is now. */
async function unlock(s: Session, password: string) {
  const server = service(s);
  const a = await server.account();
  if (!a.salt || !a.wrapped) throw new Error('This account’s keys are missing on the server.');
  const proof = await passwordProof(password, a.salt, stretch);
  const master = await unlockMaster(a.wrapped, proof).catch(() => {
    throw new Error('That is not the password of this account.');
  });
  return { server, proof, master };
}

/** Changes the password, or with the same one only the recovery code, which is new either way. */
export async function changePassword(password: string, next = password): Promise<void> {
  const s = state.session;
  if (!s) throw new Error('You are not signed in.');
  if (next !== password) {
    const bad = checkNewPassword(next, s.name);
    if (bad) throw new Error(bad);
  }
  const { server, proof, master } = await unlock(s, password);
  const { keys, code } = await makeKeys(master, next, stretch);
  await server.changePassword(proof.auth, keys);
  remember({ ...s, codeOpen: true });
  set({ code });
}

function remember(session: Session) {
  storageSet(SESSION, session);
  set({ session });
}

/** The user has the recovery code somewhere safe. */
export function codeNoted() {
  if (state.session?.codeOpen) remember({ ...state.session, codeOpen: undefined });
  set({ code: null });
}

// ---- Signing out ----

/** Run on the website after signing out: nothing of the person stays in the browser. */
let afterLeaving: (() => Promise<void>) | null = null;
export function wipeWith(f: () => Promise<void>) {
  afterLeaving = f;
}

async function leave(s: Session, forgetSync: boolean) {
  generation++;
  localStorage.removeItem(SESSION);
  localStorage.removeItem(LAST);
  saveToken(s.server, null);
  set({ session: null, ...fresh });
  await running?.catch(() => undefined);
  unkept.delete(keyName(s));
  await keep.remove(keyName(s)).catch(() => undefined);
  if (forgetSync) await keep.remove(memoryName(s)).catch(() => undefined);
  window.dispatchEvent(new Event(ACCOUNT_CHANGED));
  await afterLeaving?.();
}

export async function signOut(): Promise<void> {
  const s = state.session;
  if (!s) return;
  // The server forgets the sign-in when it can be reached; this device does either way.
  await service(s)
    .logout()
    .catch(() => undefined);
  await leave(s, false);
}

/** Deletes the account and everything of it on the server. What is on this device stays. */
export async function deleteAccount(password: string): Promise<void> {
  const s = state.session;
  if (!s) throw new Error('You are not signed in.');
  const { server, proof } = await unlock(s, password);
  await server.deleteAccount(proof.auth);
  await leave(s, true);
}

/** The server said that the sign-in is over. */
export function sessionEnded(token: string) {
  const s = state.session;
  if (!s || s.token !== token || !token) return;
  saveToken(s.server, null);
  remember({ ...s, token: '' });
  set({ ended: true, syncing: false, progress: null });
  window.dispatchEvent(new Event(ACCOUNT_CHANGED));
}

// ---- Syncing ----

let device: Omit<Device, 'keep' | 'now' | 'storage' | 'call'> | null = null;
let running: Promise<void> | null = null;
let again = false;
let soon: ReturnType<typeof setTimeout> | undefined;
/** Changes when someone signs out: what was under way for them no longer counts. */
let generation = 0;

const wholeDevice = (): Device => ({ ...device!, call, storage: localStorage, keep, now: () => Date.now() });

const LOCK = 'sq-cloud-sync';
/** Only one window at a time. */
async function alone(work: () => Promise<void>): Promise<void> {
  if (!('locks' in navigator)) return work();
  await navigator.locks.request(LOCK, { ifAvailable: true }, (lock) => (lock ? work() : undefined));
}

async function withSyncer<T>(s: Session, use: (x: Syncer) => Promise<T>): Promise<T> {
  const vault = await vaultOf(s);
  if (!vault) {
    // The key is gone from this device: signing in brings it back.
    sessionEnded(s.token);
    throw new Error('Sign in again to go on syncing.');
  }
  const mine = generation;
  return use(new Syncer(wholeDevice(), service(s), vault, memoryName(s), (progress) => mine === generation && set({ progress })));
}

export function syncNow(): Promise<void> {
  const s = state.session;
  if (!s || !s.token || !device || !vaultReady()) return Promise.resolve();
  if (running) {
    again = true;
    return running;
  }
  clearTimeout(soon);
  const mine = generation;
  const work = async () => {
    set({ syncing: true });
    try {
      const r: Outcome = await withSyncer(s, (x) => x.round());
      if (mine !== generation) return;
      const last: Last = { synced: r.invited ? Date.now() : null, used: r.used, limit: r.limit, invited: r.invited, owner: r.owner };
      storageSet(LAST, last);
      set({ ...last, waiting: r.waiting, problems: r.problems, error: null, offline: false, round: state.round + 1 });
    } catch (e) {
      if (mine !== generation) return;
      if (e instanceof CloudError && e.status === 401) sessionEnded(s.token);
      else set({ error: (e as Error).message, offline: offline(e), round: state.round + 1 });
    } finally {
      if (mine === generation) set({ syncing: false, progress: null });
    }
  };
  running = alone(work).finally(() => {
    running = null;
    if (again) {
      again = false;
      void syncNow();
    }
  });
  return running;
}

const vaultReady = () => typeof crypto !== 'undefined' && !!crypto.subtle;

/** Something was changed that belongs in the cloud. */
export function changed() {
  if (!state.session || state.ended) return;
  clearTimeout(soon);
  soon = setTimeout(() => void syncNow(), SETTLE);
}

/** Starts keeping the account's data the same while the app runs. Returns how to stop. */
export function startSyncing(d: NonNullable<typeof device>): () => void {
  device = d;
  const stop = every(EVERY, () => syncNow(), 0);
  return () => {
    stop();
    clearTimeout(soon);
    device = null;
  };
}

/** One round before the app is there: a browser that was just signed in starts with everything in place. */
export async function syncBefore(d: NonNullable<typeof device>): Promise<void> {
  if (await cloudMemory()) return;
  device = d;
  await syncNow();
  device = null;
}

/** Puts data from other devices in place. Before the app starts: see `Syncer.applyData`. */
export async function applyBeforeStart(): Promise<void> {
  const s = state.session;
  if (!s) return;
  await applyIncoming({ keep, storage: localStorage }, memoryName(s));
}

// ---- Invitations to cloud storage ----

function here(): CloudServer {
  const server = myServer();
  if (!server) throw new Error('Sign in first.');
  return server;
}

/** Uses an invitation, and starts syncing. */
export async function acceptInvitation(code: string): Promise<void> {
  if (!code.replace(/[^0-9a-z]/gi, '')) throw new Error('Type the code of your invitation.');
  await here().useInvitation(code);
  set({ invited: true });
  await syncNow();
}
export const invitations = (): Promise<Invitation[]> => here().invitations();
export const invite = (note: string): Promise<string> => here().invite(note);
export const uninvite = (id: number): Promise<void> => here().uninvite(id);

// ---- The databases in the cloud, for the settings ----

export async function cloudMemory(): Promise<Memory | null> {
  const s = state.session;
  return s ? ((await keep.get<Memory>(memoryName(s))) ?? null) : null;
}

/** Runs `use` between two rounds of syncing, then syncs. */
async function between(use: (x: Syncer) => Promise<unknown>): Promise<void> {
  const s = state.session;
  if (!s || !device) throw new Error('You are not signed in.');
  while (running) await running.catch(() => undefined);
  const work = () => withSyncer(s, use).then(() => undefined);
  // Another window may be syncing: this waits for it, as it must not be left out.
  const mine: Promise<void> = 'locks' in navigator ? navigator.locks.request(LOCK, work) : work();
  running = mine.finally(() => {
    running = null;
  });
  await running;
  set({ round: state.round + 1 });
  again = false;
  await syncNow();
}

/** The user renamed a database here, and its folder with it. */
export async function moved(from: string, to: string): Promise<void> {
  const s = state.session;
  if (!s || from === to) return;
  while (running) await running.catch(() => undefined);
  const work = () => databaseMoved(keep, memoryName(s), from, to);
  running = 'locks' in navigator ? navigator.locks.request(LOCK, work) : work();
  await running!.catch(() => undefined);
  running = null;
  changed();
}

export const setInCloud = (path: string, on: boolean) => between((x) => x.choose(path, on));
export const bringHere = (uid: string) => between((x) => x.bringHere(uid));
export const deleteFromCloud = (uid: string) => between((x) => x.deleteFromCloud(uid));
/** Most games of a database are gone here: fetch them again, or delete them in the cloud too. */
export const answerLoss = (uid: string, back: boolean) => between((x) => x.answerLoss(uid, back));
