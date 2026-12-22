import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { annotate, evalText, findNovelty, stillDecided } from '../src/shell/autoAnnotate';
import { fromMoves, mainline } from '../src/shell/gametree';
import { grade, judge } from '../src/shell/replay';
import { review } from '../src/shell/review';
import type { MoveJson } from '../src/types';

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const mv = (uci: string, san: string): MoveJson => ({ uci, san, fen: `after ${uci}` });
const moves = [mv('e2e4', 'e4'), mv('e7e5', 'e5'), mv('d1h5', 'Qh5'), mv('g7g6', 'g6')];
const rev = review([20, 30, 25, -60, 400], moves, START);

describe('annotating a game', () => {
  const better = [{ move: rev.moves[3], line: [mv('b8c6', 'Nc6'), mv('f1c4', 'Bc4')] }];

  test('a mistake gets a symbol, a comment and the better line', () => {
    const r = annotate(fromMoves(moves), {}, better, null);
    assert.equal(mainline(r.tree).length, 4);
    assert.equal(r.tree.nodes[3].children.length, 2);
    assert.deepEqual(r.notes['e2e4 e7e5 d1h5 g7g6'], { symbol: '??', comment: '−0.6 → +4.0. Better was Nc6.', shapes: [] });
    assert.equal(r.notes['e2e4 e7e5 d1h5 b8c6 f1c4'].comment, '−0.6');
  });

  test('what the user wrote stays, and doing it twice adds nothing', () => {
    const mine = { 'e2e4 e7e5 d1h5 g7g6': { symbol: '!?', comment: 'I was tired.', shapes: [] } };
    const once = annotate(fromMoves(moves), mine, better, { index: 2, before: 1200, database: 'Masters' });
    assert.equal(once.notes['e2e4 e7e5 d1h5 g7g6'].symbol, '!?');
    assert.equal(once.notes['e2e4 e7e5 d1h5 g7g6'].comment, 'I was tired. −0.6 → +4.0. Better was Nc6.');
    assert.deepEqual(once.notes['e2e4 e7e5 d1h5'], { symbol: 'N', comment: 'New in Masters (1,200 games to here).', shapes: [] });
    const twice = annotate(once.tree, once.notes, better, { index: 2, before: 1200, database: 'Masters' });
    assert.deepEqual(twice, once);
    assert.equal(mine['e2e4 e7e5 d1h5 g7g6'].comment, 'I was tired.');
  });

  test('a slip in a won position is left alone', () => {
    assert.ok(stillDecided({ before: 590, after: 660 }));
    assert.ok(!stillDecided({ before: 590, after: 300 }));
    assert.ok(!stillDecided({ before: 590, after: -660 }));
  });

  test('scores are written from White’s side', () => {
    assert.deepEqual([30, -30, 0, -3, 1000, -1000].map(evalText), ['+0.3', '−0.3', '0.0', '0.0', 'White is winning', 'Black is winning']);
  });
});

describe('the first new move', () => {
  const book: Record<string, [string, number][]> = {
    [START]: [['e2e4', 50], ['d2d4', 40]],
    'after e2e4': [['e7e5', 20], ['c7c5', 30]],
    'after e7e5': [['g1f3', 19], ['d1h5', 1]],
  };
  const known = async (fen: string) => new Map(book[fen] ?? []);
  test('is the first that no other game played', async () => {
    assert.equal(await findNovelty(START, moves, false, known), null);
    // The one game that played it is this one.
    assert.deepEqual(await findNovelty(START, moves, true, known), { index: 2, before: 19 });
    assert.deepEqual(await findNovelty(START, [mv('h2h4', 'h4')], false, known), { index: 0, before: 90 });
    assert.equal(await findNovelty('elsewhere', moves, false, known), null);
  });
});

test('a guess is weighed from the side that made it', () => {
  assert.equal(judge(50, 10, 'w'), 'better');
  assert.equal(judge(50, 10, 'b'), 'playable');
  assert.equal(judge(0, 10, 'w'), 'good');
  assert.equal(judge(-200, 10, 'w'), 'poor');
  assert.equal(judge(-1000, -1000, 'b'), 'good');
  assert.equal(grade(9, 3), 'Outstanding');
  assert.equal(grade(0, 0), '');
});
