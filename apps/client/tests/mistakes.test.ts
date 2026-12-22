import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { DRILLS, HOLD_MOVES, nextDrill, outcomeOf } from '../src/shell/endgames';
import { quietPly, THEMES, verdictOf } from '../src/shell/middlegames';
import { judgeAnswer, lessonsOf, MAX_LESSONS, merged, ownerOf, type Lesson } from '../src/shell/mistakes';
import { review } from '../src/shell/review';

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const mv = (uci: string, san = uci) => ({ uci, san, fen: `after-${uci} w - - 0 1` });
const lesson = (more: Partial<Lesson> = {}): Lesson => ({ id: 'x', fen: START, color: 'w', uci: 'f2f3', san: 'f3', bestUci: 'e2e4', line: ['e4'], before: 30, after: -200, number: 1, white: 'A', black: 'B', date: '', added: 1, tries: 0, correct: 0, ...more });

describe('exercises from a game', () => {
  const moves = [mv('f2f3', 'f3'), mv('e7e5', 'e5'), mv('g2g4', 'g4'), mv('d8h4', 'Qh4#')];
  // White gives away two pawns with the first move and the game with the second.
  const evals = [30, -230, -230, -1000, -1000];
  const rev = review(evals, moves, START);
  const lines = [[mv('e2e4', 'e4')], [mv('e7e5', 'e5')], [mv('g1h3', 'Nh3'), mv('d7d5', 'd5')], []];

  test('one for every mistake of the side asked for', () => {
    const w = lessonsOf({ startFen: START, moves, header: { white: 'Me', black: 'You', date: '2026.12.01' } }, rev, lines, 'w', 7);
    assert.deepEqual(w.map((l) => [l.san, l.bestUci, l.number, l.line]), [['f3', 'e2e4', 1, ['e4']], ['g4', 'g1h3', 2, ['Nh3', 'd5']]]);
    assert.equal(w[1].fen, moves[1].fen);
    assert.deepEqual(lessonsOf({ startFen: START, moves }, rev, lines, 'b'), []);
  });

  test('none where the engine has no better move', () => {
    assert.deepEqual(lessonsOf({ startFen: START, moves }, rev, [[mv('f2f3', 'f3')], [], []], 'w'), []);
  });
});

test('an answer is right when it is the best move or as good', () => {
  const l = lesson();
  assert.equal(judgeAnswer(l, 'e2e4', null), 'best');
  assert.equal(judgeAnswer(l, 'f2f3', null), 'same');
  assert.equal(judgeAnswer(l, 'd2d4', 10), 'good');
  assert.equal(judgeAnswer(l, 'h2h4', -80), 'poor');
  assert.equal(judgeAnswer({ ...l, color: 'b', before: -30 }, 'd7d5', -10), 'good');
  assert.equal(judgeAnswer({ ...l, color: 'b', before: -30 }, 'h7h5', 80), 'poor');
});

test('an exercise that is there keeps its progress, and the best known make room', () => {
  const had = lesson({ id: 'a', level: 3, tries: 4 });
  assert.deepEqual(merged([had], [lesson({ id: 'a' }), lesson({ id: 'b' }), lesson({ id: 'b' })]).map((l) => [l.id, l.tries]), [['a', 4], ['b', 0]]);
  const many = Array.from({ length: MAX_LESSONS }, (_, i) => lesson({ id: `n${i}`, level: i === 5 ? 4 : 0 }));
  const next = merged(many, [lesson({ id: 'new' })]);
  assert.equal(next.length, MAX_LESSONS);
  assert.ok(!next.some((l) => l.id === 'n5') && next.some((l) => l.id === 'new'));
});

test('the games belong to whoever is in most of them', () => {
  assert.equal(ownerOf([{ white: 'Me', black: 'X' }, { white: 'Y', black: 'Me' }, { white: 'Me', black: 'Y' }]), 'Me');
  assert.equal(ownerOf([{ white: 'A', black: 'B' }, { white: 'B', black: 'A' }]), null);
  assert.equal(ownerOf([]), null);
});

describe('endgames', () => {
  test('how a drill ends', () => {
    assert.equal(outcomeOf({ goal: 'win' }, 'w', { winner: 'w' }, 5), 'done');
    assert.equal(outcomeOf({ goal: 'win' }, 'w', { winner: null }, 5), 'failed');
    assert.equal(outcomeOf({ goal: 'draw' }, 'b', { winner: null }, 5), 'done');
    assert.equal(outcomeOf({ goal: 'draw' }, 'b', { winner: 'w' }, 5), 'failed');
    assert.equal(outcomeOf({ goal: 'draw' }, 'b', null, HOLD_MOVES), 'done');
    assert.equal(outcomeOf({ goal: 'win' }, 'w', null, 99), null);
  });
  test('the next one is one not done yet', () => {
    assert.equal(nextDrill(DRILLS[0].id, new Set([DRILLS[1].id])).id, DRILLS[2].id);
    assert.equal(nextDrill(DRILLS[0].id, new Set(DRILLS.map((d) => d.id))).id, DRILLS[1].id);
    assert.equal(new Set(DRILLS.map((d) => d.id)).size, DRILLS.length);
  });
});

test('a middlegame is judged for the side that was played', () => {
  assert.deepEqual([verdictOf(0, 200, 'w'), verdictOf(0, 200, 'b'), verdictOf(30, 20, 'w'), verdictOf(0, -500, 'w')], ['better', 'slipped', 'kept', 'lost']);
  for (const t of THEMES) assert.ok(t.white.length && t.black.length && (Object.keys(t.spec.squares).length || t.spec.features.length), t.id);
});

test('a middlegame starts at a quiet moment after the opening', () => {
  const sans = Array.from({ length: 60 }, () => 'Nf3');
  assert.equal(quietPly(sans, 10, 12), 20);
  assert.equal(quietPly(sans, 10, 6), null);
  sans[23] = 'Bxd2+';
  sans[24] = 'Nxd2';
  // 23 is followed by the capture, 24 and 25 are the captures themselves.
  assert.equal(quietPly(sans, 23, 6), 26);
  assert.equal(quietPly(sans, 55, 6), null);
  assert.equal(quietPly(Array.from({ length: 90 }, () => 'Nf3'), 62, 6), null);
});
