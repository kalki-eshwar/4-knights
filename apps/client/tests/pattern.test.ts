import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { ENDINGS, HAPPENINGS, isEmpty, materialOf, NOTHING, readRange, showRange, STRUCTURES, structureOf, withPreset } from '../src/shell/pattern';

const FEN = 'r2q1rk1/pp2bppp/2p2n2/3p4/3P4/2NBP3/PP3PPP/R2Q1RK1 w - - 0 12';

describe('advanced search', () => {
  test('ranges are read as people write them', () => {
    for (const [text, want] of [
      ['', undefined],
      [' 2 ', [2, 2]],
      ['1-3', [1, 3]],
      ['1 – 3', [1, 3]],
      ['2+', [2, 10]],
      ['3-1', null],
      ['two', null],
    ] as const) {
      assert.deepEqual(readRange(text), want, text);
    }
    for (const r of [[0, 0], [1, 3], [2, 10]] as [number, number][]) assert.deepEqual(readRange(showRange(r)), r);
  });

  test('the structure of a position is its pawns, all of them', () => {
    const s = structureOf(FEN);
    assert.equal(s.squares.d4, 'P');
    assert.equal(s.squares.c6, 'p');
    assert.equal(Object.keys(s.squares).length, 14);
    assert.deepEqual([s.material.P, s.material.p], [[7, 7], [7, 7]]);
    assert.ok(!('e7' in s.squares));
  });

  test('the material of a position is counted for both sides', () => {
    const m = materialOf(FEN).material;
    assert.deepEqual([m.Q, m.R, m.B, m.N, m.b, m.n], [[1, 1], [2, 2], [1, 1], [1, 1], [1, 1], [1, 1]]);
  });

  test('every theme asks for something', () => {
    assert.ok(isEmpty(NOTHING));
    for (const p of [...STRUCTURES, ...ENDINGS, ...HAPPENINGS]) assert.ok(!isEmpty(withPreset(p)), p.name);
  });
});
