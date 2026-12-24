import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { broadcastLink, gameLink, mainLine, onlineLink, positionLink, readLinked, unpack } from '../src/shell/links';

const SITE = 'https://4knights.example';
const PGN = '[White "Ann \\"A\\""]\n[Black "Bö"]\n[Result "1-0"]\n\n1. e4 {[%clk 0:03:00] best by test} e5 (1... c5 2. Nf3 (2. c3)) 2. Nf3!? $14 Nc6 3.Bb5 1-0\n\n[White "Next"]\n\n1. d4 *\n';

describe('links to games and positions', () => {
  test('a game comes back as it was, at its move', async () => {
    const { link, whole } = await gameLink(SITE, PGN, 'x', 3);
    assert.ok(whole && link.startsWith(`${SITE}/#game=1`), link);
    const l = readLinked(` ${link}\n`);
    assert.ok(l?.kind === 'game' && l.at === 3);
    assert.equal(await unpack(l.packed), PGN);
  });

  test('one that is too long goes without its comments, or not at all', async () => {
    const noise = Array.from({ length: 12_000 }, (_, i) => String.fromCharCode(33 + ((i * 7919 + ((i * i) % 97)) % 90))).join('') + Array.from({ length: 20_000 }, () => Math.random().toString(36)[3]).join('');
    const { link, whole } = await gameLink(SITE, noise, PGN, null);
    assert.equal(whole, false);
    const l = readLinked(link);
    assert.equal(l?.kind === 'game' && (await unpack(l.packed)), PGN);
    await assert.rejects(gameLink(SITE, noise, noise, null), /too long/);
  });

  test('damaged and hostile links are refused', async () => {
    const { link } = await gameLink(SITE, PGN, PGN, null);
    const cut = readLinked(link.slice(0, -20));
    assert.ok(cut?.kind === 'game');
    await assert.rejects(unpack(cut.packed), /not complete/);
    await assert.rejects(unpack('9abcd'), /not complete/);
    // A small link that unpacks to far more than a game.
    const bomb = await new Response(new Blob(['a'.repeat(5_000_000)]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
    await assert.rejects(unpack(`1${btoa(String.fromCharCode(...new Uint8Array(bomb))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`), /not complete/);
    for (const bad of ['#online=../../x', '#online=<b>', '#broadcast=a.b.c', '#broadcast=AAAAAAAA.BBBBBBBB.CCCCCCCC.DDDDDDDD', `look ${SITE}/#online=abcdef12`, '#game=1ab"c', '#other=1']) assert.equal(readLinked(bad), null, bad);
  });

  test('positions, online games and broadcasts', () => {
    const fen = 'r3k2r/8/8/8/8/8/8/R3K2R b KQkq - 3 20';
    assert.deepEqual(readLinked(positionLink(SITE, fen)), { kind: 'position', fen });
    assert.deepEqual(readLinked(positionLink(SITE, fen).replace(/\/(?=[^/#]*_)/g, '%2F')), { kind: 'position', fen });
    assert.deepEqual(readLinked(onlineLink(SITE, 'abCD1234')), { kind: 'online', id: 'abCD1234', site: SITE });
    assert.deepEqual(readLinked('#online=abCD1234'), { kind: 'online', id: 'abCD1234', site: null });
    const b = broadcastLink(SITE, 'AAAAAAAA', 'BBBBBBBB', 'https://lichess.org/broadcast/a-b/round-1/BBBBBBBB/CCCCCCCC');
    assert.deepEqual(readLinked(b!), { kind: 'broadcast', tour: 'AAAAAAAA', round: 'BBBBBBBB', game: 'CCCCCCCC' });
    assert.equal(broadcastLink(SITE, 'AAAAAAAA', 'BBBBBBBB', 'Ann|Bob|3'), null);
  });

  test('the moves of a game without its comments and variations', () => {
    const m = mainLine(PGN);
    assert.deepEqual(m.sans, ['e4', 'e5', 'Nf3', 'Nc6', 'Bb5']);
    assert.deepEqual([m.tags.White, m.tags.Black, m.more], ['Ann "A"', 'Bö', true]);
    assert.deepEqual([mainLine('1. e4 {[%clk 0:03:00]} e5 *').more, mainLine('1... Nf6 2. O-O-O# {end').sans], [false, ['Nf6', 'O-O-O#']]);
    assert.deepEqual(mainLine('').sans, []);
  });
});
