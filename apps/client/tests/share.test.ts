import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { webcrypto } from 'node:crypto';
import { linkOf, myShares, openShare, readLink, shareDatabase, shareMoved, stopSharing } from '../src/shell/cloud/share';
import { CloudError, type FileInfo } from '../src/shell/cloud/server';
import { inBackup } from '../src/shell/backup';
import { inCloud } from '../src/shell/cloud/sync';

const store = new Map<string, string>();
Object.assign(globalThis, { localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) } });

/** Does what the server does with shared files. */
class Fake {
  files = new Map<string, { version: number; bytes: Uint8Array }>();
  names = new Map<string, string>();
  async put(id: string, was: number, bytes: Uint8Array) {
    const version = this.files.get(id)?.version ?? 0;
    if (version !== was) throw new CloudError('Another device changed this file.', 409, version);
    this.files.set(id, { version: was + 1, bytes });
    return { version: was + 1, used: 0 };
  }
  async share(file: string) {
    const has = [...this.names].find(([, f]) => f === file)?.[0];
    const id = has ?? String(this.names.size).padStart(24, 'a');
    this.names.set(id, file);
    return id;
  }
  async shares(): Promise<{ id: string; file: FileInfo }[]> {
    return [...this.names].filter(([, f]) => this.files.has(f)).map(([id, f]) => ({ id, file: { id: f, version: this.files.get(f)!.version, size: 1, changed: 1 } }));
  }
  async shared(id: string) {
    const f = this.files.get(this.names.get(id) ?? '');
    if (!f) throw new CloudError('This is no longer shared, or the link is not complete.', 404);
    return f.bytes;
  }
  async remove(id: string, was: number) {
    if (this.files.get(id)?.version !== was) throw new CloudError('', 409);
    this.files.delete(id);
    return { used: 0 };
  }
}
const PGN = '[White "Anna"]\n\n1. e4 e5 *\n';
const pgnOf = (pgn: string | null, games = 1) => async () => ({ games, pgn });
beforeEach(() => {
  for (const s of myShares()) shareMoved(s.path, `gone ${s.id}`);
});

test('what is shared can be opened with the link, and with nothing less', async () => {
  const server = new Fake();
  const s = await shareDatabase(server, { path: '/a', name: 'Club games', by: 'anna' }, pgnOf(PGN, 3));
  const link = linkOf('https://chess.example', s);
  const got = readLink(`Have a look: ${link}\nBye`)!;
  assert.equal(got.site, 'https://chess.example');
  assert.deepEqual(await openShare(server, got), { name: 'Club games', games: 3, pgn: PGN });
  // The server has neither the name nor the games.
  const kept = new TextDecoder('latin1').decode(server.files.get(s.file)!.bytes);
  assert.ok(!kept.includes('Club') && !kept.includes('Anna'));
  assert.ok(![...server.names.keys(), ...server.files.keys()].some((x) => s.key.includes(x)));
  await assert.rejects(openShare(server, { ...got, key: 'A'.repeat(43) }), /not complete, or the shared file is damaged/);
  server.files.get(s.file)!.bytes[40] ^= 1;
  await assert.rejects(openShare(server, got), /damaged/);
});

test('sharing again keeps the link and gives the new games; stopping ends it', async () => {
  const server = new Fake();
  const first = await shareDatabase(server, { path: '/b', name: 'Mine', by: 'anna' }, pgnOf(PGN));
  shareMoved('/b', '/c');
  const again = await shareDatabase(server, { path: '/c', name: 'Mine too', by: 'anna' }, pgnOf(`${PGN}\n${PGN}`, 2));
  assert.equal(linkOf('x', again), linkOf('x', first));
  assert.equal((await openShare(server, first)).games, 2);
  assert.equal(myShares().filter((s) => s.path === '/c').length, 1);
  await stopSharing(server, first.id);
  assert.equal(myShares().filter((s) => s.path === '/c').length, 0);
  await assert.rejects(openShare(server, first), /no longer shared/);
  // Somebody else on this computer gets a link of their own.
  const mine = await shareDatabase(server, { path: '/c', name: 'Mine', by: 'anna' }, pgnOf(PGN));
  const theirs = await shareDatabase(server, { path: '/c', name: 'Mine', by: 'ben' }, pgnOf(PGN));
  assert.notEqual(mine.id, theirs.id);
  await stopSharing(server, mine.id);
  await stopSharing(server, theirs.id);
  // Stopped on another device: a new link, with a new key.
  const one = await shareDatabase(server, { path: '/c', name: 'Mine', by: 'anna' }, pgnOf(PGN));
  server.files.delete(one.file);
  const two = await shareDatabase(server, { path: '/c', name: 'Mine', by: 'anna' }, pgnOf(PGN));
  assert.notEqual(two.key, one.key);
  assert.equal(myShares().filter((s) => s.path === '/c').length, 1);
});

test('nothing is sent of an empty or too large database', async () => {
  const server = new Fake();
  await assert.rejects(shareDatabase(server, { path: '/d', name: 'x', by: 'anna' }, pgnOf('', 0)), /no games/);
  await assert.rejects(shareDatabase(server, { path: '/d', name: 'x', by: 'anna' }, pgnOf(null, 9)), /too large to share/);
  assert.equal(server.files.size, 0);
});

test('links that are cut off or changed are no links', () => {
  const s = { id: 'a'.repeat(24), key: 'b'.repeat(43) };
  const link = linkOf('http://localhost:8270', s);
  assert.deepEqual(readLink(link), { ...s, site: 'http://localhost:8270' });
  assert.deepEqual(readLink(link.slice(link.indexOf('#'))), { ...s, site: null });
  for (const bad of ['', 'https://chess.example/', link.slice(0, -1), `${link}c`, link.replace('.', '')]) assert.equal(readLink(bad), null, bad);
});

/** Locks bytes as the app does, but with whatever inside. */
async function sealed(inside: Uint8Array, squeezed = 1) {
  const raw = new Uint8Array(32);
  const key = await webcrypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt']);
  const plain = new Uint8Array(5 + inside.length);
  plain[0] = squeezed;
  new DataView(plain.buffer).setUint32(1, inside.length);
  plain.set(inside, 5);
  const iv = new Uint8Array(12);
  const locked = new Uint8Array(await webcrypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode('4knights share v1') }, key, plain));
  return { shared: async () => new Uint8Array([...iv, ...locked]) };
}
const KEY = { id: 'x', key: 'A'.repeat(43) };

test('a file made to do harm is refused', async () => {
  // 300 MB of zeros squeeze into 300 KB.
  await assert.rejects(openShare(await sealed(gzipSync(new Uint8Array(300_000_000))), KEY), /too large/);
  const json = (x: unknown) => sealed(gzipSync(JSON.stringify(x)));
  for (const bad of [null, 5, [], {}, { v: 1 }, { v: 1, pgn: 7 }, { v: 1, pgn: '  ' }]) await assert.rejects(openShare(await json(bad), KEY), /damaged/);
  await assert.rejects(openShare(await json({ v: 2 }), KEY), /newer version/);
  const odd = await openShare(await json({ v: 1, name: `  a\u0000\n${'b'.repeat(500)}`, games: -4, pgn: PGN }), KEY);
  assert.ok(odd.name.startsWith('a b') && odd.name.length <= 60 && odd.games === 0);
  assert.equal((await openShare(await json({ v: 1, name: {}, games: 'x', pgn: PGN }), KEY)).name, 'Shared games');
});

test('the keys of shares go to one’s own devices, not into backups', () => {
  assert.ok(inCloud('sq.shares'));
  assert.ok(!inBackup('sq.shares'));
  assert.ok(!inCloud('sq.account'));
});
