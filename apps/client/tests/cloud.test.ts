// Accounts' encryption, merging, and whole devices kept the same through a
// make-believe server and core.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { webcrypto } from 'node:crypto';
import {
  importMaster, lockMaster, makeKeys, newRecoveryCode, paddedLength, passwordProof, random, readRecoveryCode, recoveryProof, toHex, unlockMaster, Vault,
} from '../src/shell/cloud/crypto';
import { merge, mergeTexts, type Json } from '../src/shell/cloud/merge';
import { CloudError, serviceOf } from '../src/shell/cloud/server';
import type { Keep } from '../src/shell/cloud/keep';
import { databaseMoved, inCloud, Syncer, type Device, type LocalDb } from '../src/shell/cloud/sync';

if (!('crypto' in globalThis)) Object.defineProperty(globalThis, 'crypto', { value: webcrypto });

/** Stands in for Argon2, which is tested in Rust. */
const stretch = async (password: string, salt: string) =>
  toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(salt + password))));

describe('keys', () => {
  test('the master key opens with the password or the recovery code, and nothing else', async () => {
    const master = random(32);
    const { keys, code } = await makeKeys(master, 'correct horse', stretch);
    const pass = await passwordProof('correct horse', keys.salt, stretch);
    assert.equal(pass.auth, keys.auth);
    assert.deepEqual(await unlockMaster(keys.wrapped, pass), master);
    // As someone may type it.
    const typed = await recoveryProof(` ${code.toLowerCase().replace(/-/g, ' ')} `);
    assert.equal(typed.auth, keys.recovery_auth);
    assert.deepEqual(await unlockMaster(keys.recovery_wrapped, typed), master);
    await assert.rejects(async () => unlockMaster(keys.wrapped, await passwordProof('correct house', keys.salt, stretch)));
    await assert.rejects(async () => unlockMaster(keys.wrapped, typed));
    // Nothing sent holds the password, the code or the key.
    const sent = JSON.stringify(keys);
    for (const secret of ['correct horse', code, code.replace(/-/g, ''), toHex(master)]) assert.ok(!sent.includes(secret));
    assert.notEqual(keys.auth, await stretch('correct horse', keys.salt));
  });

  test('a password typed on another keyboard is the same one', async () => {
    const salt = toHex(random(16));
    assert.equal((await passwordProof('caf\u00e9-long', salt, stretch)).auth, (await passwordProof('cafe\u0301-long', salt, stretch)).auth);
  });

  test('recovery codes are random and read back', () => {
    const codes = new Set(Array.from({ length: 200 }, newRecoveryCode));
    assert.equal(codes.size, 200);
    const used = new Set([...codes].join('').replace(/-/g, ''));
    assert.equal(used.size, 32);
    for (const c of codes) assert.equal(readRecoveryCode(c), c.replace(/-/g, ''));
    assert.equal(readRecoveryCode('O0IL-1111-2222-3333-4444-5555-6666-7777'), '00111111222233334444555566667777');
    assert.equal(readRecoveryCode('too short'), null);
  });

  test('a file opens only under its own name and version, with its own key', async () => {
    const [a, b] = await Promise.all([random(32), random(32)].map(async (m) => Vault.open(await importMaster(m))));
    const id = await a.nameOf('data');
    assert.match(id, /^[0-9a-f]{32}$/);
    assert.notEqual(id, await b.nameOf('data'));
    const value = { hello: 'é'.repeat(3000) };
    const sealed = await a.seal(id, 3, value);
    assert.deepEqual(await a.unseal(id, 3, sealed), value);
    const other = await a.nameOf('databases');
    for (const wrong of [
      () => a.unseal(id, 4, sealed),
      () => a.unseal(other, 3, sealed),
      () => b.unseal(id, 3, sealed),
      () => a.unseal(id, 3, Uint8Array.from(sealed, (x, i) => (i === 40 ? x ^ 1 : x))),
    ]) {
      await assert.rejects(wrong, /damaged/);
    }
    // The same twice does not look the same.
    assert.notDeepEqual(await a.seal(id, 3, value), sealed);
  });

  test('sizes are rounded up', () => {
    assert.equal(paddedLength(1), 1024);
    assert.equal(paddedLength(1025), 2048);
    for (const n of [5000, 99_999, 3_000_000]) assert.ok(paddedLength(n) >= n && paddedLength(n) <= n * 1.07 + 1024);
  });
});

describe('merging', () => {
  const m = (b: Json | undefined, x: Json | undefined, y: Json | undefined) => merge(b, x, y);
  test('a change on one side is taken over, a deletion too', () => {
    assert.equal(m(1, 1, 2), 2);
    assert.equal(m(1, 2, 1), 2);
    assert.equal(m('a', undefined, 'a'), undefined);
    assert.equal(m('a', 'a', undefined), undefined);
    assert.equal(m('a', undefined, 'b'), 'b');
  });

  test('lines added, practised and deleted on two devices', () => {
    const line = (id: string, tries = 0) => ({ id, name: id, tries });
    const base = [line('a'), line('b'), line('c')];
    const mine = [line('a', 2), line('c'), line('mine')];
    const theirs = [line('a', 1), line('b'), line('theirs')];
    assert.deepEqual(m(base, mine, theirs), [line('a', 2), line('mine'), line('theirs')]);
  });

  test('plain lists are brought together; lists in an order are not mixed', () => {
    assert.deepEqual(m(['a'], ['a', 'b'], ['a', 'c']), ['a', 'b', 'c']);
    assert.deepEqual(m([], [1, 1], [2]), [1, 1]);
  });

  test('two devices come to the same, and stop', () => {
    const base = { 'sq.x': '{"n":1,"k":"a"}' };
    const a = { 'sq.x': '{"n":5,"k":"a"}', 'sq.a': '1' };
    const b = { 'sq.x': '{"k":"b","n":2}', 'sq.b': 'not json' };
    const cloud = mergeTexts(base, a, base);
    const second = mergeTexts(base, b, cloud);
    assert.deepEqual(JSON.parse(second['sq.x']), { n: 5, k: 'b' });
    assert.deepEqual(mergeTexts(a, a, second), second);
    assert.deepEqual(mergeTexts(second, second, second), second);
    // The same value spelled otherwise is no change.
    assert.deepEqual(mergeTexts({}, { k: '{"a":1,"b":2}' }, { k: '{"b":2,"a":1}' }), { k: '{"b":2,"a":1}' });
  });

  test('a key cannot reach into every object', () => {
    const out = m({}, JSON.parse('{"__proto__":{"bad":1}}') as Json, { x: 1 }) as object;
    assert.equal(({} as { bad?: number }).bad, undefined);
    assert.deepEqual(Object.keys(out).sort(), ['__proto__', 'x']);
  });
});

test('sign-ins, folders and windows stay on the device', () => {
  for (const k of ['sq.account', 'sq.lichess.token', 'sq.online.tokens', 'sq.databases', 'sq.tabs', 'sq.play.game', 'sq.panes', 'sq.engine.opts', 'other']) assert.equal(inCloud(k), false, k);
  for (const k of ['sq.repertoire', 'sq.opponents', 'sq.mistakes', 'sq.board', 'sq.theme']) assert.equal(inCloud(k), true, k);
});

test('the account service is where the play server is', () => {
  assert.equal(serviceOf('wss://play.example.com/ws'), 'https://play.example.com');
  assert.equal(serviceOf('ws://localhost:8165/ws'), 'http://localhost:8165');
});

// ---- Whole devices ----

class FakeServer {
  files = new Map<string, { version: number; bytes: Uint8Array }>();
  /** Runs once, just before the next upload arrives. */
  before: (() => Promise<void>) | null = null;
  down = false;
  uploads = 0;
  invited: boolean | undefined = undefined;
  private reach() {
    if (this.down) throw new CloudError('Could not reach the server.', 0);
  }
  list = async () => {
    this.reach();
    const files = [...this.files].map(([id, f]) => ({ id, version: f.version, size: f.bytes.length, changed: Date.now() / 1000 }));
    return { files, used: files.reduce((n, f) => n + f.size, 0), limit: 1e10, invited: this.invited };
  };
  get = async (id: string) => {
    this.reach();
    const f = this.files.get(id);
    if (!f) throw new CloudError('There is no such file.', 404);
    return f;
  };
  put = async (id: string, was: number, bytes: Uint8Array) => {
    const first = this.before;
    this.before = null;
    await first?.();
    this.reach();
    const at = this.files.get(id)?.version ?? 0;
    if (at !== was) throw new CloudError('Another device changed this file.', 409, at);
    this.uploads++;
    this.files.set(id, { version: was + 1, bytes });
    return { version: was + 1, used: 0 };
  };
  remove = async (id: string) => {
    this.reach();
    this.files.delete(id);
    return { used: 0 };
  };
}

/** A device whose databases are lists of texts; a game's fingerprint is made of its text. */
class FakeDevice implements Device {
  dbs = new Map<string, { label: string; kind: LocalDb['kind']; games: Map<number, string>; next: number }>();
  store = new Map<string, string>();
  kept = new Map<string, string>();
  now = () => Date.now();
  constructor(readonly folder: string) {}
  static print = (t: string) => Array.from(new TextEncoder().encode(t)).reduce((h, c) => (h * 131n + BigInt(c)) % (1n << 80n), 7n).toString(16).padStart(20, '0');
  storage = ((d: FakeDevice) => ({
    getItem: (k: string) => d.store.get(k) ?? null,
    setItem: (k: string, v: string) => void d.store.set(k, v),
    removeItem: (k: string) => void d.store.delete(k),
    key: (i: number) => [...d.store.keys()][i] ?? null,
    get length() {
      return d.store.size;
    },
  }))(this);
  keep: Keep = {
    get: async <T,>(k: string) => (this.kept.has(k) ? (JSON.parse(this.kept.get(k)!) as T) : undefined),
    set: async (k, v) => void this.kept.set(k, JSON.stringify(v)),
    remove: async (k) => void this.kept.delete(k),
  };
  make(name: string, label: string, kind: LocalDb['kind'], ...games: string[]) {
    this.dbs.set(`${this.folder}/${name}`, { label, kind, games: new Map(games.map((g, i) => [i + 1, g])), next: games.length + 1 });
    return `${this.folder}/${name}`;
  }
  games = (path: string) => [...this.dbs.get(path)!.games.values()].sort();
  add(path: string, game: string) {
    const d = this.dbs.get(path)!;
    d.games.set(d.next++, game);
  }
  del(path: string, game: string) {
    const d = this.dbs.get(path)!;
    for (const [id, g] of d.games) if (g === game) d.games.delete(id);
  }
  databases = () => [...this.dbs].filter(([, d]) => d.label).map(([path, d]) => ({ path, kind: d.kind, label: d.label, games: d.games.size }));
  databaseReady: Device['databaseReady'] = (db, label, kind) => {
    const d = this.dbs.get(db.path)!;
    [d.label, d.kind] = [d.label || label, kind];
  };
  rename = async (path: string, label: string) => {
    const d = this.dbs.get(path)!;
    const to = `${this.folder}/${label.toLowerCase().replace(/ /g, '-')}`;
    this.dbs.delete(path);
    this.dbs.set(to, { ...d, label });
    return to;
  };
  call = async <T,>(cmd: string, args: object): Promise<T> => {
    const a = args as { path: string; name: string; stamp: string | null; ids: number[]; remove: string[]; add: string[] };
    if (cmd === 'own_database_path') return `${this.folder}/${a.name}` as T;
    let d = this.dbs.get(a.path);
    if (!d && cmd === 'sync_apply') this.dbs.set(a.path, (d = { label: '', kind: 'general', games: new Map(), next: 1 }));
    if (!d) throw new Error('no such database');
    const stamp = () => JSON.stringify([d!.next, d!.games.size]);
    if (cmd === 'sync_list') {
      return { stamp: stamp(), games: a.stamp === stamp() ? null : [...d.games].map(([id, g]) => [id, FakeDevice.print(g)]) } as T;
    }
    if (cmd === 'sync_texts') return a.ids.map((id) => d!.games.get(id)) as T;
    assert.equal(cmd, 'sync_apply');
    for (const [id, g] of d.games) if (a.remove.includes(FakeDevice.print(g))) d.games.delete(id);
    const [added, covered, failed]: [[number, string][], number[], number[]] = [[], [], []];
    a.add.forEach((g, i) => {
      if (g === 'unreadable') return void failed.push(i);
      // This one is written differently once stored.
      const stored = g.startsWith('odd') ? g.toUpperCase() : g;
      if ([...d!.games.values()].includes(stored)) return;
      d!.games.set(d!.next++, stored);
      added.push([i, FakeDevice.print(stored)]);
    });
    return { added, covered, failed, removed: 0, database: { path: a.path } } as T;
  };
}

const account = async () => Vault.open(await importMaster(random(32)));
const syncer = (d: Device, s: FakeServer, v: Vault) => new Syncer(d, s, v, 'sync');
const round = (d: Device, s: FakeServer, v: Vault) => syncer(d, s, v).round();
const restart = async (d: Device, s: FakeServer, v: Vault) => {
  const x = syncer(d, s, v);
  await x.load();
  return x.applyData();
};

describe('syncing', () => {
  test('games made, changed and deleted on two devices end up the same on both', async () => {
    const [v, s, a, b] = [await account(), new FakeServer(), new FakeDevice('/a'), new FakeDevice('C:\\b')];
    const pa = a.make('my-games', 'My games', 'mine', 'g1', 'g2', 'g3');
    const pb = b.make('own', 'Mine', 'mine', 'g2', 'g4');
    await round(a, s, v);
    await round(b, s, v);
    assert.deepEqual(b.games(pb), ['g1', 'g2', 'g3', 'g4']);
    await round(a, s, v);
    assert.deepEqual(a.games(pa), b.games(pb));
    // Nothing changed: nothing is sent.
    const sent = s.uploads;
    await round(a, s, v);
    await round(b, s, v);
    assert.equal(s.uploads, sent);
    // Deleted here, added there, changed on both.
    a.del(pa, 'g1');
    a.del(pa, 'g2');
    a.add(pa, 'g2 with a note');
    b.add(pb, 'g5');
    await round(a, s, v);
    await round(b, s, v);
    await round(a, s, v);
    assert.deepEqual(a.games(pa), ['g2 with a note', 'g3', 'g4', 'g5']);
    assert.deepEqual(b.games(pb), a.games(pa));
    // What the server has shows nothing of it.
    for (const f of s.files.values()) assert.ok(!new TextDecoder('latin1').decode(f.bytes).includes('note'));
  });

  test('a database and what refers to it reach a new device, in its own folder', async () => {
    const [v, s, a, b] = [await account(), new FakeServer(), new FakeDevice('/a'), new FakeDevice('/b')];
    const pa = a.make('x', 'Club nights', 'general', 'g1', 'odd one', 'unreadable');
    a.make('masters', 'Masters', 'masters', 'm1');
    a.store.set('sq.opponents', JSON.stringify([{ id: '1', dbPath: pa }]));
    a.store.set('sq.lichess.token', '"secret"');
    await round(a, s, v);
    const r = await round(b, s, v);
    assert.equal(r.waiting, true);
    assert.deepEqual(r.problems, []);
    assert.deepEqual([...b.dbs.keys()], ['/b/club-nights']);
    assert.deepEqual(b.games('/b/club-nights'), ['ODD ONE', 'g1']);
    // Not put in place while the app runs.
    assert.equal(b.store.has('sq.opponents'), false);
    assert.equal(await restart(b, s, v), true);
    assert.deepEqual(JSON.parse(b.store.get('sq.opponents')!), [{ id: '1', dbPath: '/b/club-nights' }]);
    assert.equal(b.store.has('sq.lichess.token'), false);
    // The game written differently and the one it cannot read come to no harm, on either side.
    for (let i = 0; i < 2; i++) {
      await round(b, s, v);
      await round(a, s, v);
    }
    assert.deepEqual(a.games(pa), ['g1', 'odd one', 'unreadable']);
    assert.equal(await restart(b, s, v), false);
  });

  test('two devices at the same moment', async () => {
    const [v, s, a, b] = [await account(), new FakeServer(), new FakeDevice('/a'), new FakeDevice('/b')];
    const [pa, pb] = [a.make('m', 'My games', 'mine', 'g1'), b.make('m', 'My games', 'mine', 'g2')];
    a.store.set('sq.repertoire', '[{"id":"a"}]');
    b.store.set('sq.repertoire', '[{"id":"b"}]');
    s.before = async () => void (await round(b, s, v));
    await round(a, s, v);
    await round(b, s, v);
    await round(a, s, v);
    assert.deepEqual(a.games(pa), ['g1', 'g2']);
    assert.deepEqual(b.games(pb), ['g1', 'g2']);
    // And in the middle of a later round.
    a.add(pa, 'g3');
    b.add(pb, 'g4');
    s.before = async () => void (await round(b, s, v));
    await round(a, s, v);
    await round(b, s, v);
    assert.deepEqual(b.games(pb), ['g1', 'g2', 'g3', 'g4']);
    await restart(a, s, v);
    await restart(b, s, v);
    const ids = (d: FakeDevice) => (JSON.parse(d.store.get('sq.repertoire')!) as { id: string }[]).map((x) => x.id).sort();
    assert.deepEqual(ids(a), ['a', 'b']);
    assert.deepEqual(ids(b), ['a', 'b']);
  });

  test('work done while changes wait is kept', async () => {
    const [v, s, a, b] = [await account(), new FakeServer(), new FakeDevice('/a'), new FakeDevice('/b')];
    a.store.set('sq.tactics', '{"solved":3,"rating":1500}');
    await round(a, s, v);
    b.store.set('sq.board', '"blue"');
    assert.equal((await round(b, s, v)).waiting, true);
    b.store.set('sq.board', '"green"');
    b.store.set('sq.books', '[{"name":"x"}]');
    await round(b, s, v);
    await restart(b, s, v);
    assert.equal(b.store.get('sq.board'), '"green"');
    assert.equal(b.store.get('sq.tactics'), '{"solved":3,"rating":1500}');
    await round(a, s, v);
    await restart(a, s, v);
    assert.equal(a.store.get('sq.books'), '[{"name":"x"}]');
  });

  test('a cloud that lost its files deletes nothing here, and is filled again', async () => {
    const [v, s, a] = [await account(), new FakeServer(), new FakeDevice('/a')];
    const pa = a.make('m', 'My games', 'mine', 'g1', 'g2');
    a.store.set('sq.repertoire', '[{"id":"a"}]');
    await round(a, s, v);
    s.files.clear();
    await round(a, s, v);
    await restart(a, s, v);
    assert.deepEqual(a.games(pa), ['g1', 'g2']);
    assert.equal(a.store.get('sq.repertoire'), '[{"id":"a"}]');
    const b = new FakeDevice('/b');
    await round(b, s, v);
    assert.deepEqual(b.games('/b/my-games'), ['g1', 'g2']);
  });

  test('losing most of a database here asks before the cloud follows', async () => {
    const [v, s, a] = [await account(), new FakeServer(), new FakeDevice('/a')];
    const many = Array.from({ length: 50 }, (_, i) => `game ${i}`);
    const pa = a.make('m', 'My games', 'mine', ...many);
    await round(a, s, v);
    for (const g of many.slice(0, 40)) a.del(pa, g);
    const r = await round(a, s, v);
    assert.match(r.problems[0], /40 of its games are gone/);
    const b = new FakeDevice('/b');
    await round(b, s, v);
    assert.equal(b.games('/b/my-games').length, 50);
    // "Bring them back".
    const x = syncer(a, s, v);
    const m = await x.load();
    const uid = Object.keys(m.asking)[0];
    await x.answerLoss(uid, true);
    await round(a, s, v);
    assert.equal(a.games(pa).length, 50);
    // Or on purpose: then the other device follows.
    for (const g of many.slice(0, 40)) a.del(pa, g);
    await round(a, s, v);
    await x.answerLoss(uid, false);
    await round(a, s, v);
    await round(b, s, v);
    assert.equal(b.games('/b/my-games').length, 10);
  });

  test('a database taken off one device stays in the cloud; one deleted there stays on the devices', async () => {
    const [v, s, a, b] = [await account(), new FakeServer(), new FakeDevice('/a'), new FakeDevice('/b')];
    a.make('c', 'Club', 'general', 'g1');
    await round(a, s, v);
    await round(b, s, v);
    b.dbs.delete('/b/club');
    await round(b, s, v);
    await round(b, s, v);
    assert.equal(b.dbs.size, 0);
    await round(a, s, v);
    assert.deepEqual(a.games('/a/c'), ['g1']);
    const x = syncer(a, s, v);
    const uid = Object.keys((await x.load()).dbs)[0];
    await x.deleteFromCloud(uid);
    await round(a, s, v);
    assert.deepEqual(a.games('/a/c'), ['g1']);
    const c = new FakeDevice('/c');
    await round(c, s, v);
    assert.equal(c.dbs.size, 0);
  });

  test('a database taken off a device and wanted back before the next sync comes back', async () => {
    const [v, s, a] = [await account(), new FakeServer(), new FakeDevice('/a')];
    a.make('c', 'Club', 'general', 'g1', 'g2');
    await round(a, s, v);
    a.dbs.delete('/a/c');
    const x = syncer(a, s, v);
    const uid = Object.keys((await x.load()).dbs)[0];
    await x.bringHere(uid);
    await round(a, s, v);
    assert.equal(a.dbs.size, 1);
    assert.deepEqual(a.games([...a.dbs.keys()][0]), ['g1', 'g2']);
  });

  test('a database renamed on one device is renamed on the other, and is still the same one', async () => {
    const [v, s, a, b] = [await account(), new FakeServer(), new FakeDevice('/a'), new FakeDevice('/b')];
    a.make('c', 'Club', 'general', 'g1');
    // One of each kind may have names of their own.
    a.make('m', 'My games', 'mine', 'x');
    b.make('m', 'Mine', 'mine', 'x');
    await round(a, s, v);
    await round(b, s, v);
    const to = await a.rename('/a/c', 'Club nights');
    await databaseMoved(a.keep, 'sync', '/a/c', to);
    a.add(to, 'g2');
    await round(a, s, v);
    await round(b, s, v);
    await round(a, s, v);
    assert.deepEqual([...b.dbs.keys()].sort(), ['/b/club-nights', '/b/m']);
    assert.deepEqual(b.games('/b/club-nights'), ['g1', 'g2']);
    assert.deepEqual(a.databases().map((d) => d.label).sort(), ['Club nights', 'My games']);
    assert.deepEqual(b.databases().map((d) => d.label).sort(), ['Club nights', 'Mine']);
    b.add('/b/club-nights', 'g3');
    await round(b, s, v);
    await round(a, s, v);
    assert.deepEqual(a.games(to), ['g1', 'g2', 'g3']);
  });

  test('a round cut off half way goes on the next time', async () => {
    const [v, s, a, b] = [await account(), new FakeServer(), new FakeDevice('/a'), new FakeDevice('/b')];
    a.make('m', 'My games', 'mine', 'g1', 'g2');
    for (let cutAt = 1; cutAt <= 4; cutAt++) {
      let n = 0;
      const put = s.put;
      s.put = async (...x) => {
        if (++n === cutAt) throw new CloudError('Could not reach the server.', 0);
        return put(...x);
      };
      await round(a, s, v).catch((e) => assert.equal((e as CloudError).status, 0));
      s.put = put;
    }
    await round(a, s, v);
    const get = s.get;
    let n = 0;
    s.get = async (id) => {
      if (++n === 3) throw new CloudError('Could not reach the server.', 0);
      return get(id);
    };
    await round(b, s, v).catch(() => undefined);
    s.get = get;
    await round(b, s, v);
    assert.deepEqual(b.games('/b/my-games'), ['g1', 'g2']);
    assert.deepEqual(a.games('/a/m'), ['g1', 'g2']);
  });
});

test('without an invitation nothing is sent, and with one it all goes', async () => {
  const s = new FakeServer();
  const v = await Vault.open(await importMaster(random(32)));
  const d = new FakeDevice('/a');
  d.store.set('sq.shares', '{}');
  s.invited = false;
  const without = await round(d, s, v);
  assert.equal(without.invited, false);
  assert.deepEqual([s.uploads, without.limit, without.problems.length], [0, 0, 0]);
  s.invited = true;
  const withOne = await round(d, s, v);
  assert.equal(withOne.invited, true);
  assert.ok(s.uploads > 0);
  // A server from before invitations.
  s.invited = undefined;
  assert.equal((await round(d, s, v)).invited, true);
});
