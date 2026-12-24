// Keeping this device and the account's cloud storage the same.
//
// Three kinds of files are kept there, all locked (see crypto.ts):
//   - the list of databases;
//   - for each database, a list of its games by fingerprint, and packs with
//     the games' texts;
//   - the repertoire, training progress, books and settings, in one file.
//
// Nothing is ever simply overwritten. Each round compares what is here with
// what this device last knew the cloud to have, so a change here and a change
// there are told apart, and both are kept (merge.ts; `Database::sync_apply`
// for games). When the cloud's copy is older than it was, or gone, everything
// here counts as new and nothing is deleted.

import { inBackup } from '../backup';
import type { DbKind } from '../databases';
import type { DbInfo } from '../../types';
import type { Vault } from './crypto';
import type { Keep } from './keep';
import { mergeTexts, sameData } from './merge';
import { CloudError, type CloudServer, type FileInfo, type Listing } from './server';

type Texts = Record<string, string>;

export interface LocalDb {
  path: string;
  kind: DbKind;
  label: string;
  games: number;
}

/** What syncing needs from the app. */
export interface Device {
  call: <T>(cmd: string, args: object) => Promise<T>;
  /** The databases there are now. */
  databases: () => LocalDb[];
  /** A database was made or changed by syncing. */
  databaseReady: (db: DbInfo, label: string, kind: DbKind) => void;
  /** Gives a database the name it got on another device. Returns its folder, which may be another now; null when it could not. */
  rename: (path: string, label: string) => Promise<string | null>;
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>;
  keep: Keep;
  now: () => number;
}

/** Databases with more games are only kept in the cloud when the user says so. */
export const LARGE = 100_000;
/** The databases there is one of each on every device. */
const SINGLE: DbKind[] = ['mine', 'lichess', 'opponents'];
/** Collections anybody can download again. */
const COMMON: DbKind[] = ['masters', 'reference'];

/** Not those either that anybody can get again: big collections, and one's games on Lichess, which Lichess keeps. */
export const syncedByDefault = (d: Pick<LocalDb, 'kind' | 'games'>): boolean => !COMMON.includes(d.kind) && d.kind !== 'lichess' && d.games <= LARGE;

/** Whether a database is kept in the cloud: as the user chose, or else by default. Lichess games that are there already stay the same. */
export function keptInCloud(m: Memory, d: Pick<LocalDb, 'path' | 'kind' | 'games'>): boolean {
  const there = () => Object.entries(m.root.list.dbs).some(([uid, c]) => c.kind === 'lichess' && !m.away.includes(uid));
  return m.choice[d.path] ?? (syncedByDefault(d) || (d.kind === 'lichess' && d.games <= LARGE && there()));
}

/** Stored on this device about one database. */
interface DbMemory {
  path: string;
  /** The names it had here and in the cloud: a new one is taken over by the other. */
  here?: string;
  there?: string;
  /** The version of the list of games last seen, and the games it had. */
  version: number;
  base: string;
  /** What is in the cloud: read again only when its version changes. */
  list: GameList;
  /** Fingerprints here whose game the cloud knows by another. */
  alias: Record<string, string>;
  /** Games in the cloud that this version of the app cannot read. */
  unread: string[];
  /** The state of the database when all was the same. */
  stamp: string | null;
}

export interface Memory {
  v: 1;
  /** The user's choices by database folder, where not the default. */
  choice: Record<string, boolean>;
  root: { version: number; list: RootList };
  dbs: Record<string, DbMemory>;
  /** Databases in the cloud that the user does not want on this device. */
  away: string[];
  data: { version: number; cloud: Texts; base: Texts } | null;
  /** Databases that lost most of their games here: nothing is deleted in the cloud until the user says so. */
  asking: Record<string, number>;
}

interface RootList {
  dbs: Record<string, { label: string; kind: DbKind }>;
}
interface Pack {
  file: string;
  /** The games in it, one fingerprint after the other. */
  games: string;
}
interface GameList {
  packs: Pack[];
  /** Games in the packs that are no longer in the database. */
  gone: string;
}

const PRINT = 20;
const cut = (s: string): string[] => s.match(new RegExp(`.{${PRINT}}`, 'g')) ?? [];
const join = (prints: Iterable<string>): string => [...prints].join('');

export const emptyMemory = (): Memory => ({ v: 1, choice: {}, root: { version: 0, list: { dbs: {} } }, dbs: {}, away: [], data: null, asking: {} });

/** Settings that belong to one device: its windows, its engine, its folders. */
const DEVICE_ONLY = [/^sq\.panes$/, /^sq\.engine\./, /^sq\.save\.target$/, /^sq\.annotated$/, /^sq\.deep$/, /^sq\.eco$/, /^sq\.parts\./, /^sq\.account/];
/** Shares are left out of backups, which people may hand on, but the devices of one person all know them. */
export const inCloud = (key: string): boolean => (key === 'sq.shares' || inBackup(key)) && !DEVICE_ONLY.some((r) => r.test(key));

/** A pack is closed when it has this much text. */
const PACK_CHARS = 6_000_000;
/** A pack this small is packed again with new games. */
const SMALL = 500;
/** Games asked from the core, and handed to it, in one go. */
const TEXTS_AT_ONCE = 5000;
/** Files nobody refers to are deleted after this: another device may be about to. */
const ORPHAN_SECONDS = 2 * 24 * 3600;
const MARK = 'cloud-db:';

export interface Progress {
  what: string;
  done: number;
  of: number;
}

export interface Outcome {
  used: number;
  limit: number;
  /** Changes to settings and training from another device wait for a restart. */
  waiting: boolean;
  /** Something that needs the user, or could not be done. */
  problems: string[];
  /** Whether this account may keep files; without that nothing was synced. */
  invited: boolean;
  /** Whether it can invite others. */
  owner: boolean;
}

export class Syncer {
  private files = new Map<string, FileInfo>();
  private used = 0;

  constructor(
    private readonly device: Device,
    private readonly server: Pick<CloudServer, 'list' | 'get' | 'put' | 'remove'>,
    private readonly vault: Vault,
    private readonly key: string,
    private readonly progress: (p: Progress | null) => void = () => {},
  ) {}

  private memory!: Memory;
  /** What was stored last, to leave out storing the same again every few minutes. */
  private stored = '';

  async load(): Promise<Memory> {
    const kept = await this.device.keep.get<Memory>(this.key);
    this.memory = kept?.v === 1 ? { ...emptyMemory(), ...kept } : emptyMemory();
    this.stored = JSON.stringify(this.memory);
    return this.memory;
  }
  save = async (): Promise<void> => {
    const now = JSON.stringify(this.memory);
    if (now === this.stored) return;
    await this.device.keep.set(this.key, this.memory);
    this.stored = now;
  };

  // ---- Files ----

  /** Reads a file at its newest version; null when there is none. */
  private async read<T>(name: string): Promise<{ version: number; value: T } | null> {
    const id = await this.vault.nameOf(name);
    if (!this.files.has(id)) return null;
    const { version, bytes } = await this.server.get(id);
    return { version, value: await this.vault.unseal<T>(id, version, bytes) };
  }

  /** Stores a file over version `was`; throws a `CloudError` with a version when another device was first. */
  private async write(name: string, was: number, value: unknown): Promise<number> {
    const id = await this.vault.nameOf(name);
    const sealed = await this.vault.seal(id, was + 1, value);
    const r = await this.server.put(id, was, sealed);
    this.files.set(id, { id, version: r.version, size: sealed.length, changed: Math.floor(this.device.now() / 1000) });
    this.used = r.used;
    return r.version;
  }

  private async drop(name: string): Promise<void> {
    const id = await this.vault.nameOf(name);
    const f = this.files.get(id);
    if (!f) return;
    this.used = (await this.server.remove(id, f.version)).used;
    this.files.delete(id);
  }

  private async versionOf(name: string): Promise<number> {
    return this.files.get(await this.vault.nameOf(name))?.version ?? 0;
  }

  private async look(): Promise<Listing> {
    const l = await this.server.list();
    this.files = new Map(l.files.map((f) => [f.id, f]));
    this.used = l.used;
    return l;
  }

  /** Does `work` again, with what the cloud has now, when another device was faster. */
  private async settled<T>(work: () => Promise<T>): Promise<T> {
    for (let tries = 0; ; tries++) {
      try {
        return await work();
      } catch (e) {
        if (!(e instanceof CloudError) || e.status !== 409 || tries >= 5) throw e;
        await this.look();
      }
    }
  }

  // ---- A round ----

  async round(): Promise<Outcome> {
    await this.load();
    const { limit, invited = true, owner = false } = await this.look();
    const problems: string[] = [];
    // Nothing of theirs can be stored, so nothing is sent.
    if (!invited) return { used: this.used, limit: 0, waiting: false, problems, invited, owner };
    // Which database is which comes first: the rest is written in those terms.
    await this.settled(() => this.syncRoot());
    await this.save();
    // The small and precious next: it fits when a large database does not.
    const waiting = await this.settled(() => this.syncData());
    await this.save();
    for (const [uid, about] of Object.entries(this.memory.root.list.dbs)) {
      const known = this.memory.dbs[uid];
      if (!known || this.memory.away.includes(uid)) continue;
      try {
        await this.settled(() => this.syncDb(uid, about));
      } catch (e) {
        // Out of reach or signed out: nothing else will work either.
        if (e instanceof CloudError && (e.status === 0 || e.status === 401)) throw e;
        problems.push(`${about.label}: ${(e as Error).message}`);
      }
      await this.save();
    }
    this.progress(null);
    await this.tidy();
    return { used: this.used, limit, waiting, problems, invited, owner };
  }

  // ---- Repertoire, progress and settings ----

  /** Folders differ from device to device: a database in the cloud is written by its name there. */
  private carry(text: string, out: boolean): string {
    for (const [uid, d] of Object.entries(this.memory.dbs)) {
      const [here, there] = [JSON.stringify(d.path), JSON.stringify(MARK + uid)];
      text = out ? text.replaceAll(here, there) : text.replaceAll(there, here);
    }
    return text;
  }

  private localData(): Texts {
    const out: Texts = {};
    const s = this.device.storage;
    for (let i = 0; i < s.length; i++) {
      const k = s.key(i);
      if (k && inCloud(k)) out[k] = this.carry(s.getItem(k)!, true);
    }
    return out;
  }

  /** Returns whether the cloud has something for here. */
  async syncData(): Promise<boolean> {
    const mine = this.localData();
    const known = this.memory.data;
    const version = await this.versionOf('data');
    let theirs: Texts = known?.cloud ?? {};
    let base: Texts = known?.base ?? {};
    let at = known?.version ?? 0;
    if (version !== at) {
      const read = await this.read<{ data: Texts }>('data');
      theirs = Object.fromEntries(Object.entries(read?.value.data ?? {}).filter(([k, v]) => inCloud(k) && typeof v === 'string'));
      // Older than it was, or gone: what is here is all new to it.
      if ((read?.version ?? 0) < at) base = {};
      at = read?.version ?? 0;
    }
    const merged = mergeTexts(base, mine, theirs);
    if (!sameTexts(merged, theirs) || at === 0) at = await this.write('data', at, { data: merged });
    const done = sameData(merged, mine);
    // Until the merged data is put in place here, what counts as changed is
    // counted from what is here now.
    this.memory.data = { version: at, cloud: merged, base: done ? merged : mine };
    return !done;
  }

  /**
   * Puts data from other devices in place. Only before the screens have read
   * theirs: what they hold would be written over it.
   */
  async applyData(): Promise<boolean> {
    const known = this.memory.data;
    if (!known) return false;
    const mine = this.localData();
    const merged = mergeTexts(known.base, mine, known.cloud);
    const s = this.device.storage;
    const change = (from: Texts, to: Texts) => {
      for (const k of Object.keys(from)) if (!(k in to)) s.removeItem(k);
      for (const [k, v] of Object.entries(to)) if (from[k] !== v) s.setItem(k, this.carry(v, false));
    };
    // What came before its database did is given the folder now.
    const stale = Object.keys(mine).filter((k) => s.getItem(k)!.includes(MARK));
    if (sameData(merged, mine) && !stale.length) return false;
    try {
      change(mine, merged);
      for (const k of stale) if (k in merged) s.setItem(k, this.carry(merged[k], false));
    } catch {
      change({ ...mine, ...merged }, mine);
      throw new Error('There is not enough room on this device for the settings and training data in the cloud.');
    }
    this.memory.data = { ...known, base: known.cloud };
    await this.save();
    return true;
  }

  // ---- The list of databases ----

  private wanted = (d: LocalDb): boolean => keptInCloud(this.memory, d);

  private async syncRoot(): Promise<void> {
    const m = this.memory;
    const version = await this.versionOf('databases');
    if (version !== m.root.version) {
      const read = await this.read<RootList>('databases');
      m.root = { version: read?.version ?? 0, list: { dbs: { ...(read?.value.dbs ?? {}) } } };
    }
    const cloud = m.root.list.dbs;
    const local = this.device.databases();
    const here = new Map(local.map((d) => [d.path, d]));

    let changed = false;
    for (const [uid, known] of Object.entries(m.dbs)) {
      if (!here.has(known.path) && known.base === '') {
        // Still to be fetched for the first time.
        if (!cloud[uid]) delete m.dbs[uid];
      } else if (!here.has(known.path)) {
        // The user took it off this device; it stays in the cloud.
        delete m.dbs[uid];
        if (cloud[uid] && !m.away.includes(uid)) m.away.push(uid);
      } else if (!cloud[uid]) {
        // Taken out of the cloud on another device, or the cloud lost it.
        delete m.dbs[uid];
        if (version > 0 && known.version > 0) m.choice[known.path] = false;
      } else if (!this.wanted(here.get(known.path)!)) {
        delete m.dbs[uid];
        if (!m.away.includes(uid)) m.away.push(uid);
      }
    }
    m.away = m.away.filter((uid) => cloud[uid]);
    for (const [uid, known] of Object.entries(m.dbs)) {
      const [d, c] = [here.get(known.path), cloud[uid]];
      if (!d) continue;
      if (known.there !== undefined && c.label !== known.there && c.label !== d.label) {
        const path = await this.device.rename(known.path, c.label);
        if (path) {
          this.follow(known.path, path);
          here.set(path, { ...d, path, label: c.label });
          known.here = c.label;
        }
      } else if (known.here !== undefined && d.label !== known.here && c.label !== d.label) {
        cloud[uid] = { ...c, label: d.label };
        changed = true;
        known.here = d.label;
      }
      known.here ??= d.label;
      known.there = cloud[uid].label;
    }

    const taken = new Set(Object.keys(m.dbs));
    const mapped = new Set(Object.values(m.dbs).map((d) => d.path));
    for (const d of here.values()) {
      // The one that was renamed just now is known by its new folder.
      if (this.moved.has(d.path)) continue;
      if (mapped.has(d.path) || !this.wanted(d)) continue;
      const match = Object.entries(cloud).find(([uid, c]) => !taken.has(uid) && c.kind === d.kind && (SINGLE.includes(d.kind) || c.label === d.label));
      const uid = match?.[0] ?? newUid();
      if (!match) {
        cloud[uid] = { label: d.label, kind: d.kind };
        changed = true;
      }
      m.away = m.away.filter((x) => x !== uid);
      m.dbs[uid] = freshDb(d.path, d.label, cloud[uid].label);
      taken.add(uid);
    }
    for (const [uid, c] of Object.entries(cloud)) {
      if (taken.has(uid) || m.away.includes(uid)) continue;
      m.dbs[uid] = freshDb(await this.freePath(uid, c.label, c.kind, new Set(local.map((d) => d.path))), c.label, c.label);
    }
    if (changed) m.root.version = await this.write('databases', m.root.version, m.root.list);
  }

  private async freePath(uid: string, label: string, kind: DbKind, used: Set<string>): Promise<string> {
    const plain = { mine: 'my-games', lichess: 'lichess', opponents: 'opponents' } as Partial<Record<DbKind, string>>;
    const name = plain[kind] ?? (label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) || 'games');
    const path = await this.device.call<string>('own_database_path', { name });
    const taken = used.has(path) || Object.values(this.memory.dbs).some((d) => d.path === path);
    return taken ? this.device.call<string>('own_database_path', { name: `${name}-${uid.slice(0, 6)}` }) : path;
  }

  // ---- One database ----

  private async syncDb(uid: string, about: { label: string; kind: DbKind }): Promise<void> {
    const m = this.memory;
    const db = m.dbs[uid];
    const name = `games:${uid}`;
    const { call } = this.device;
    const exists = this.device.databases().some((d) => d.path === db.path);

    const version = await this.versionOf(name);
    const cloudChanged = version !== db.version;
    if (cloudChanged) {
      const read = await this.read<GameList>(name);
      if ((read?.version ?? 0) < db.version) db.base = '';
      db.version = read?.version ?? 0;
      db.list = read ? { packs: read.value.packs, gone: read.value.gone } : { packs: [], gone: '' };
    }
    const cloud = gamesOf(db.list);

    let local = new Map<string, number>();
    let stamp: string | null = null;
    const list = async () => {
      const r = await call<{ stamp: string; games: [number, string][] | null }>('sync_list', { path: db.path, stamp: cloudChanged ? null : db.stamp });
      stamp = r.stamp;
      if (r.games) local = new Map(r.games.map(([id, print]) => [db.alias[print] ?? print, id]));
      return r.games !== null;
    };
    if (exists) {
      // Nothing new here or there.
      if (!(await list()) && !cloudChanged) return;
    } else if (cloud.size === 0) {
      return;
    }

    // What the cloud has that is not here, and what another device deleted.
    const base = new Set(cut(db.base));
    const unread = new Set(db.unread);
    const add = [...cloud].filter((p) => !base.has(p) && !local.has(p) && !unread.has(p));
    const remove = [...base].filter((p) => !cloud.has(p) && local.has(p));
    /** Left out here for a fuller version of the same game. */
    const covered = new Set<string>();
    if (add.length || remove.length || !exists) {
      const back = new Map(Object.entries(db.alias).map(([here, there]) => [there, here]));
      let gone = remove.map((p) => back.get(p) ?? p);
      const wanted = new Set(add);
      let done = 0;
      let info: DbInfo | null = null;
      const apply = async (texts: [string, string][]) => {
        const r = await call<{ added: [number, string][]; failed: number[]; covered: number[]; database: DbInfo }>('sync_apply', {
          path: db.path,
          create: true,
          remove: gone,
          add: texts.map(([, pgn]) => pgn),
        });
        gone = [];
        for (const [i, print] of r.added) if (print !== texts[i][0]) db.alias[print] = texts[i][0];
        for (const i of r.failed) unread.add(texts[i][0]);
        for (const i of r.covered) covered.add(texts[i][0]);
        info = r.database;
        done += texts.length;
        this.progress({ what: `Fetching ${about.label}`, done, of: add.length });
      };
      for (const pack of db.list.packs) {
        if (!cut(pack.games).some((p) => wanted.has(p))) continue;
        const read = await this.read<{ games: [string, string][] }>(`pack:${pack.file}`);
        if (!read) throw new Error('Some of its games are missing from the cloud.');
        const texts = read.value.games.filter(([p]) => wanted.delete(p));
        for (let i = 0; i < texts.length; i += TEXTS_AT_ONCE) await apply(texts.slice(i, i + TEXTS_AT_ONCE));
      }
      if (gone.length || !info) await apply([]);
      this.device.databaseReady(info!, about.label, about.kind);
      // From here on the cloud as it was read is what changes are counted from.
      db.unread = [...unread].filter((p) => cloud.has(p));
      db.base = join(cloud);
      db.stamp = null;
      await list();
      await this.save();
    }

    const target = new Set([...local.keys(), ...db.unread]);
    const lost = [...cloud].filter((p) => !target.has(p));
    const gained = [...target].filter((p) => !cloud.has(p));
    // Most of a database vanishing at once is more often an accident.
    const vanished = lost.filter((p) => !covered.has(p)).length;
    if (vanished > 20 && vanished > cloud.size / 2 && m.asking[uid] !== -1) {
      m.asking[uid] = vanished;
      throw new Error(`${vanished.toLocaleString()} of its games are gone on this device.`);
    }
    delete m.asking[uid];
    if (lost.length || gained.length || db.version === 0) await this.store(name, db, about.label, target, gained, local);
    db.base = join(target);
    db.stamp = stamp;
    const here = new Set(local.keys());
    db.alias = Object.fromEntries(Object.entries(db.alias).filter(([, there]) => here.has(there)));
  }

  /** Brings the cloud's list of games to `target`: packs first, then the list that names them. */
  private async store(name: string, db: DbMemory, label: string, target: Set<string>, gained: string[], local: Map<string, number>): Promise<void> {
    const keep: Pack[] = [];
    const again: Pack[] = [];
    let small = false;
    for (const p of db.list.packs) {
      const games = cut(p.games);
      const left = games.filter((g) => target.has(g)).length;
      if (left === 0) again.push(p);
      // Half empty, or a small one while there is something new to add to it.
      else if (left < games.length / 2 || (gained.length && !small && games.length < SMALL)) {
        again.push(p);
        if (games.length < SMALL) small = true;
      } else keep.push(p);
    }
    const waiting: [string, string][] = [];
    for (const p of again) {
      const left = cut(p.games).filter((g) => target.has(g));
      if (!left.length) continue;
      const read = await this.read<{ games: [string, string][] }>(`pack:${p.file}`);
      if (!read) throw new Error('Some of its games are missing from the cloud.');
      const want = new Set(left);
      waiting.push(...read.value.games.filter(([g]) => want.has(g)));
    }
    const packs = [...keep];
    const flush = async (all: boolean) => {
      while (waiting.length) {
        let [n, size] = [0, 0];
        while (n < waiting.length && (n === 0 || size + waiting[n][1].length <= PACK_CHARS)) size += waiting[n++][1].length;
        if (!all && n === waiting.length) return;
        const games = waiting.splice(0, n);
        const file = newUid();
        await this.write(`pack:${file}`, 0, { games });
        packs.push({ file, games: join(games.map(([p]) => p)) });
      }
    };
    for (let i = 0; i < gained.length; i += TEXTS_AT_ONCE) {
      const some = gained.slice(i, i + TEXTS_AT_ONCE);
      const texts = await this.device.call<string[]>('sync_texts', { path: db.path, ids: some.map((p) => local.get(p)!) });
      waiting.push(...some.map((p, k): [string, string] => [p, texts[k]]));
      await flush(false);
      this.progress({ what: `Storing ${label}`, done: Math.min(gained.length, i + TEXTS_AT_ONCE), of: gained.length });
    }
    await flush(true);
    const inPacks = packs.flatMap((p) => cut(p.games));
    const list: GameList = { packs, gone: join(inPacks.filter((p) => !target.has(p))) };
    db.version = await this.write(name, db.version, list);
    db.list = list;
    for (const p of again) await this.drop(`pack:${p.file}`).catch(() => undefined);
  }

  private moved = new Set<string>();
  /** A database is in another folder now. */
  follow(from: string, to: string) {
    if (from === to) return;
    const m = this.memory;
    for (const d of Object.values(m.dbs)) if (d.path === from) d.path = to;
    if (from in m.choice) {
      m.choice[to] = m.choice[from];
      delete m.choice[from];
    }
    this.moved.add(from);
  }

  // ---- What the user decides ----

  /** Whether a database here is kept in the cloud. */
  async choose(path: string, on: boolean): Promise<void> {
    await this.load();
    this.memory.choice[path] = on;
    await this.save();
  }

  /** Fetches a database that is only in the cloud. */
  async bringHere(uid: string): Promise<void> {
    await this.load();
    const m = this.memory;
    const c = m.root.list.dbs[uid];
    if (!c) return;
    // Taken off this device just now, which no round has seen yet: else the next one would leave it out.
    const had = m.dbs[uid];
    if (had && had.base !== '' && !this.device.databases().some((d) => d.path === had.path)) delete m.dbs[uid];
    // The one it was kept the same with, when that is still here.
    const taken = new Set(Object.values(m.dbs).map((d) => d.path));
    const same = this.device.databases().find((d) => !taken.has(d.path) && d.kind === c.kind && (SINGLE.includes(d.kind) || d.label === c.label));
    if (same) m.choice[same.path] = true;
    else m.away = m.away.filter((x) => x !== uid);
    await this.save();
  }

  async answerLoss(uid: string, back: boolean): Promise<void> {
    await this.load();
    const db = this.memory.dbs[uid];
    if (!db) return;
    if (back) {
      // As if it had never been the same: what is in the cloud is added here again.
      [db.base, db.stamp] = ['', null];
      delete this.memory.asking[uid];
    } else {
      this.memory.asking[uid] = -1;
      db.stamp = null;
    }
    await this.save();
  }

  /** Deletes a database from the cloud; it stays on the devices that have it. */
  async deleteFromCloud(uid: string): Promise<void> {
    await this.load();
    await this.look();
    await this.settled(async () => {
      const read = await this.read<RootList>('databases');
      const list = read?.value ?? { dbs: {} };
      delete list.dbs[uid];
      this.memory.root = { version: await this.write('databases', read?.version ?? 0, list), list };
    });
    const games = await this.read<GameList>(`games:${uid}`);
    const known = this.memory.dbs[uid];
    if (known) this.memory.choice[known.path] = false;
    delete this.memory.dbs[uid];
    this.memory.away = this.memory.away.filter((x) => x !== uid);
    await this.save();
    await this.drop(`games:${uid}`);
    for (const p of games?.value.packs ?? []) await this.drop(`pack:${p.file}`);
  }

  /** Deletes files nothing refers to: left by an upload that was cut off. */
  private async tidy(): Promise<void> {
    const old = this.device.now() / 1000 - ORPHAN_SECONDS;
    const stale = [...this.files.values()].filter((f) => f.changed < old);
    if (!stale.length) return;
    const used = new Set<string>();
    for (const name of ['data', 'databases']) used.add(await this.vault.nameOf(name));
    for (const uid of Object.keys(this.memory.root.list.dbs)) {
      used.add(await this.vault.nameOf(`games:${uid}`));
      const known = this.memory.dbs[uid];
      // Only this database's list says which packs are its own.
      if (!known || known.version !== (await this.versionOf(`games:${uid}`))) return;
      for (const p of known.list.packs) used.add(await this.vault.nameOf(`pack:${p.file}`));
    }
    for (const f of stale) {
      if (used.has(f.id)) continue;
      this.used = (await this.server.remove(f.id, f.version).catch(() => ({ used: this.used }))).used;
      this.files.delete(f.id);
    }
  }
}

/** The user renamed a database, and its folder with it. Needs neither the server nor the key. */
export async function databaseMoved(keep: Keep, key: string, from: string, to: string): Promise<void> {
  const x = new Syncer({ keep } as Device, null as never, null as never, key);
  await x.load();
  x.follow(from, to);
  await x.save();
}

/** `Syncer.applyData` on its own, which needs neither the server nor the key. */
export async function applyIncoming(device: Pick<Device, 'keep' | 'storage'>, key: string): Promise<boolean> {
  const x = new Syncer({ ...device, call: () => Promise.reject(new Error()), databases: () => [], databaseReady: () => {}, rename: () => Promise.resolve(null), now: () => 0 }, null as never, null as never, key);
  await x.load();
  return x.applyData();
}

function gamesOf(list: GameList): Set<string> {
  const all = new Set(list.packs.flatMap((p) => cut(p.games)));
  for (const p of cut(list.gone)) all.delete(p);
  return all;
}

const freshDb = (path: string, here: string, there: string): DbMemory => ({ path, here, there, version: 0, base: '', list: { packs: [], gone: '' }, alias: {}, unread: [], stamp: null });

const newUid = (): string => Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('');

function sameTexts(a: Texts, b: Texts): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => a[k] === b[k]);
}
