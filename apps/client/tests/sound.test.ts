// The sounds of the board: which one a move has, and that each is what it should be.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { cleanPref } from '../src/shell/prefs';
import { CLACK, CLIPS, hitsOf, inTurn, knocker, KNOCKS, readWav, SOUND_SETS, type SoundName } from '../src/sound/knocks';
import { soundOfStep } from '../src/sound/moves';
import { START_FEN } from '../src/chess';

const E4 = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
const said = soundOfStep;

describe('the sound of a move', () => {
  test('a move, and taking it back', () => {
    assert.equal(said(START_FEN, E4), 'move');
    assert.equal(said(E4, START_FEN), 'move');
    assert.equal(said(E4, E4), null);
  });

  test('captures, also in passing', () => {
    assert.equal(said('4k3/8/8/3p4/4P3/8/8/4K3 w - - 0 1', '4k3/8/8/3P4/8/8/8/4K3 b - - 0 1'), 'capture');
    assert.equal(said('4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1', '4k3/8/3P4/8/8/8/8/4K3 b - - 0 1'), 'capture');
    // Taken back, nothing is captured.
    assert.equal(said('4k3/8/8/3P4/8/8/8/4K3 b - - 0 1', '4k3/8/8/3p4/4P3/8/8/4K3 w - - 0 1'), 'move');
  });

  test('castling, also when king and rook change places', () => {
    assert.equal(said('4k3/8/8/8/8/8/8/4K2R w K - 0 1', '4k3/8/8/8/8/8/8/5RK1 b - - 1 1'), 'castle');
    assert.equal(said('r3k3/8/8/8/8/8/8/4K3 b q - 0 1', '2kr4/8/8/8/8/8/8/4K3 w - - 1 2'), 'castle');
    assert.equal(said('4k3/8/8/8/8/8/8/5KR1 w G - 0 1', '4k3/8/8/8/8/8/8/5RK1 b - - 1 1'), 'castle');
    assert.equal(said('4k3/8/8/8/8/8/8/4K2R w - - 0 1', '4k3/8/8/8/8/8/8/5K1R b - - 1 1'), 'move');
  });

  test('promotion', () => {
    assert.equal(said('8/P7/8/8/8/8/8/k1K5 w - - 0 1', 'Q7/8/8/8/8/8/8/k1K5 b - - 0 1'), 'promote');
  });

  test('two moves at once have one sound, and a new position has none', () => {
    assert.equal(said(START_FEN, 'rnbqkbnr/ppp1pppp/8/3p4/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2'), 'move');
    assert.equal(said('4k3/8/8/3p4/4P3/8/8/4K3 w - - 0 1', '8/3k4/8/3P4/8/8/8/4K3 w - - 1 2'), 'capture');
    assert.equal(said(START_FEN, '4k3/8/8/8/8/8/8/R3K3 b - - 0 1'), null);
    assert.equal(said(START_FEN, '4k3/8/8/8/8/8/8/R3K3 w - - 0 30'), null);
    assert.equal(said(START_FEN, 'nonsense'), null);
  });
});

describe('the knocks', () => {
  test('never the same one twice in a row, and all of them come up', () => {
    const next = knocker();
    let before = -1;
    const seen = new Set<number>();
    for (let i = 0; i < 400; i++) {
      const n = next();
      assert.ok(n >= 0 && n < KNOCKS && n !== before);
      seen.add((before = n));
    }
    assert.equal(seen.size, KNOCKS);
  });

  test('a reply at once is heard after the move, and quick steps are not a drum roll', () => {
    assert.equal(inTurn(5, -Infinity), 5);
    assert.equal(inTurn(5, 4), 5);
    assert.equal(inTurn(5, 5), 5.22);
    assert.equal(inTurn(5.01, 5.22), null);
    // Thirty steps a second for two seconds.
    let last = -Infinity;
    let n = 0;
    for (let i = 0; i < 60; i++) {
      const at = inTurn(i / 30, last);
      if (at !== null) (last = at), n++;
    }
    assert.ok(n <= 10, String(n));
  });

  test('a capture is a clack and a knock; castling and promotion are two knocks', () => {
    const clips = (n: SoundName) => hitsOf(n, () => 2, () => 0.5).map((h) => h.clip);
    assert.deepEqual([clips('move'), clips('capture'), clips('castle'), clips('promote')], [[2], [CLACK, 2], [2, 2], [2, 2]]);
    for (const n of ['move', 'capture', 'castle', 'promote'] as const) for (const h of hitsOf(n, () => 0)) assert.ok(h.loud > 0.3 && h.loud <= 1 && h.at >= 0 && h.at < 0.3);
  });

  test('every set has its six sounds: heard at once, not too loud, and over by the end', () => {
    for (const set of SOUND_SETS) {
      const b = readFileSync(`src/assets/sounds/${set}.wav`);
      const { rate, samples } = readWav(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer);
      const n = samples.length / CLIPS;
      assert.ok(Number.isInteger(n) && n / rate > 0.15 && n / rate < 0.4, set);
      for (let k = 0; k < CLIPS; k++) {
        const x = samples.subarray(k * n, (k + 1) * n);
        const peak = x.reduce((m, y) => Math.max(m, Math.abs(y)), 0);
        assert.ok(peak > 0.7 && peak < 0.9, `${set} ${k} ${peak}`);
        assert.ok(x.findIndex((y) => Math.abs(y) > peak * 0.2) < rate * 0.003, `${set} ${k}`);
        assert.ok(x.slice(-Math.round(rate * 0.01)).every((y) => Math.abs(y) < 0.002), `${set} ${k}`);
      }
    }
    assert.throws(() => readWav(new ArrayBuffer(80)), /not a sound file/);
  });

  test('what was stored is only used if it makes sense', () => {
    assert.deepEqual(['off', 'club', 'tin', null].map((x) => cleanPref('sound', x)), ['off', 'club', 'wood', 'wood']);
    assert.deepEqual([0, 55, 400, 'loud', NaN].map((x) => cleanPref('volume', x)), [0, 55, 100, 70, 70]);
  });
});
