import { beforeEach, describe, test as it } from 'node:test';
import assert from 'node:assert/strict';
import { better, carry, forgetReadings, keepReading, readingOf, startingPoint, type Reading } from '../src/shell/readings';

const A = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const B = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
const line = (depth: number, pv: string[], mate: number | null = null) => ({ cp: mate == null ? 30 : null, mate, text: mate == null ? '+0.30' : `#${mate}`, depth, nodes: 1000, pv_uci: pv, pv_san: pv });
const reading = (fen: string, depth: number, pvs: string[][], more: Partial<Reading> = {}, mate: number | null = null): Reading => {
  const lines = pvs.map((p) => line(depth, p, mate));
  return { fen, lines: pvs.length, final: false, result: { ...lines[0], ms: 5, best_uci: pvs[0][0], best_san: pvs[0][0], lines }, ...more };
};

describe('readings', () => {
  beforeEach(forgetReadings);

  it('a move the engine thought of carries its line over', () => {
    keepReading('sf', 'x', reading(A, 24, [['d2d4', 'd7d5'], ['e2e4', 'e7e5', 'g1f3']]));
    const r = startingPoint('sf', 'x', B, A, 'e2e4')!;
    assert.deepEqual([r.fen, r.carried, r.result.depth, r.result.best_uci, r.result.pv_uci], [B, true, 23, 'e7e5', ['e7e5', 'g1f3']]);
    assert.equal(startingPoint('sf', 'x', B, A, 'a2a3'), null, 'no line with that move');
    assert.equal(startingPoint('sf', 'y', B, A, 'e2e4'), null, 'other settings');
    assert.equal(startingPoint('other', 'x', B, A, 'e2e4'), null, 'another engine');
    assert.equal(readingOf('sf', 'x', B), null, 'a carried line is not kept as a search');
  });

  it('mates are counted down for the side that mates only', () => {
    const mine = carry(reading(A, 20, [['e2e4', 'e7e5', 'g1f3']], {}, 3), 'e2e4', B)!;
    assert.deepEqual([mine.result.mate, mine.result.text], [2, '#2']);
    const theirs = carry(reading(A, 20, [['e2e4', 'e7e5']], {}, -3), 'e2e4', B)!;
    assert.deepEqual([theirs.result.mate, theirs.result.text], [-3, '-#3']);
    const black = carry(reading(B, 20, [['e7e5', 'g1f3', 'b8c6']], {}, -2), 'e7e5', A)!;
    assert.deepEqual([black.result.mate, black.result.text], [-1, '-#1']);
    assert.equal(carry(reading(A, 20, [['e2e4']], {}, 1), 'e2e4', B), null, 'mated: nothing goes on');
  });

  it('a position seen before is there at once, as deep as it was', () => {
    keepReading('sf', 'x', reading(B, 30, [['e7e5']]));
    keepReading('sf', 'x', reading(B, 12, [['c7c5']]));
    assert.equal(startingPoint('sf', 'x', B, A, 'e2e4')!.result.depth, 30);
  });

  it('what is on show stays until it is passed', () => {
    const deep = reading(B, 30, [['e7e5']]);
    assert.equal(better(deep, reading(B, 12, [['c7c5']])).result.depth, 30);
    assert.equal(better(deep, reading(B, 31, [['c7c5']])).result.best_uci, 'c7c5');
    assert.equal(better(deep, reading(A, 1, [['c7c5']])).fen, A, 'another position');
    assert.equal(better(deep, reading(B, 12, [['c7c5'], ['e7e5']])).lines, 2, 'more lines were asked for');
    const carried = { ...deep, carried: true };
    assert.equal(better(carried, reading(B, 20, [['c7c5']])).carried, true);
    assert.equal(better(carried, reading(B, 23, [['c7c5']])).carried, undefined);
    assert.equal(better(carried, reading(B, 9, [['c7c5']], { final: true })).carried, undefined, 'the search is over');
  });
});
