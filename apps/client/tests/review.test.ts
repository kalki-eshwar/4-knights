import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { START_FEN } from '../src/chess';
import { buildPgn } from '../src/shell/pgn';
import { classifyLoss, review, scoreCp, winPercent } from '../src/shell/review';

describe('review', () => {
  test('scores are clamped and mates become the clamp', () => {
    assert.equal(scoreCp(5000, null, START_FEN), 1000);
    assert.equal(scoreCp(null, 3, START_FEN), 1000);
    assert.equal(scoreCp(null, -2, START_FEN), -1000);
    assert.equal(scoreCp(null, 0, START_FEN), -1000); // White to move and mated
  });

  test('win percent is 50 at equality and rises with the score', () => {
    assert.equal(winPercent(0), 50);
    assert.ok(winPercent(300) > 70 && winPercent(300) < 80);
    assert.ok(winPercent(-300) < 30);
  });

  test('losses are classed by size', () => {
    assert.equal(classifyLoss(10), 'ok');
    assert.equal(classifyLoss(60), 'inaccuracy');
    assert.equal(classifyLoss(150), 'mistake');
    assert.equal(classifyLoss(400), 'blunder');
  });

  test('a blunder by Black counts against Black, not White', () => {
    // 1. e4 (+30) e5 (+20) 2. Nf3 (+30) Qh4?? (+500 for White)
    const r = review([20, 30, 20, 30, 500], [{ san: 'e4' }, { san: 'e5' }, { san: 'Nf3' }, { san: 'Qh4' }], START_FEN);
    assert.equal(r.moves[3].color, 'b');
    assert.equal(r.moves[3].cls, 'blunder');
    assert.equal(r.counts.b.blunder, 1);
    assert.equal(r.counts.w.blunder, 0);
    assert.equal(r.moves[3].number, 2);
    assert.ok((r.accuracy.b ?? 100) < (r.accuracy.w ?? 0));
    assert.equal(r.critical[0].san, 'Qh4');
  });
});

describe('buildPgn', () => {
  test('writes tags, numbered moves and the result', () => {
    const pgn = buildPgn({
      header: { white: 'A', black: 'B', result: '1-0' },
      startFen: START_FEN,
      moves: [{ san: 'e4' }, { san: 'e5' }, { san: 'Nf3' }],
    });
    assert.ok(/\[White "A"\]/.test(pgn));
    assert.ok(/1\. e4 e5 2\. Nf3 1-0\n$/.test(pgn));
  });

  test('a tag with a line break stays on one line', () => {
    const pgn = buildPgn({
      header: { event: 'Club\nchampionship', white: 'A "the\\B"', result: '*' },
      startFen: START_FEN,
      moves: [{ san: 'e4' }],
    });
    assert.ok(pgn.includes('[Event "Club championship"]\n'), pgn);
    assert.ok(pgn.includes('[White "A \\"the\\\\B\\""]\n'), pgn);
    // Seven tags, a blank line, the moves.
    assert.equal(pgn.split('\n').filter((l) => l.startsWith('[')).length, 7);
  });

  test('a game from a black-to-move position starts with 1...', () => {
    const fen = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
    const pgn = buildPgn({ startFen: fen, moves: [{ san: 'e5' }, { san: 'Nf3' }] });
    assert.ok(/\[FEN "/.test(pgn));
    assert.ok(/1\.\.\. e5 2\. Nf3 \*/.test(pgn));
  });
});
