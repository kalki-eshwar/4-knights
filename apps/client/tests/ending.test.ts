// How endings are read from Rust and the server, and put into words.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  type Ending,
  endingDetail,
  endingFromServer,
  endingFromStatus,
  endingText,
  endingTitle,
  isDraw,
  positionEnding,
  terminationOf,
  winnerOf,
} from '../src/game/ending';
import { resultText } from '../src/chess';

const end = (e: Partial<Ending> & Pick<Ending, 'result' | 'termination'>): Ending => ({
  winner: e.result === '1-0' ? 'w' : e.result === '0-1' ? 'b' : null,
  ...e,
});

describe('endingText for every termination', () => {
  const cases: [Ending, string, string, string][] = [
    [end({ result: '1-0', termination: 'checkmate' }), 'White wins by checkmate', 'White wins', 'by checkmate'],
    [end({ result: '0-1', termination: 'resignation' }), 'White resigned · Black wins', 'Black wins', 'by resignation'],
    [end({ result: '1-0', termination: 'timeout', flagged: 'b' }), 'White wins on time', 'White wins', 'on time'],
    [
      end({ result: '1/2-1/2', termination: 'timeout_vs_insufficient_material', flagged: 'w' }),
      'Draw: White ran out of time, but Black cannot checkmate',
      'Draw',
      'White ran out of time, but Black cannot checkmate',
    ],
    [end({ result: '1/2-1/2', termination: 'stalemate' }), 'Draw by stalemate', 'Draw', 'by stalemate'],
    [
      end({ result: '1/2-1/2', termination: 'insufficient_material' }),
      'Draw: insufficient material',
      'Draw',
      'insufficient material',
    ],
    [
      end({ result: '1/2-1/2', termination: 'threefold_repetition' }),
      'Draw by threefold repetition',
      'Draw',
      'by threefold repetition',
    ],
    [end({ result: '1/2-1/2', termination: 'fifty_moves' }), 'Draw by the fifty-move rule', 'Draw', 'by the fifty-move rule'],
    [end({ result: '1/2-1/2', termination: 'agreement' }), 'Draw by agreement', 'Draw', 'by agreement'],
    [end({ result: '*', termination: 'aborted' }), 'Game aborted', 'Game aborted', ''],
  ];
  for (const [e, text, title, detail] of cases) {
    test(e.termination, () => {
      assert.equal(endingText(e), text);
      assert.equal(endingTitle(e), title);
      assert.equal(endingDetail(e), detail);
    });
  }
  test('names replace White and Black; empty names do not', () => {
    const e = end({ result: '0-1', termination: 'resignation' });
    assert.equal(endingText(e, { w: 'ann', b: 'bob' }), 'ann resigned · bob wins');
    assert.equal(endingText(e, { w: '', b: 'bob' }), 'White resigned · bob wins');
  });
  test('a draw on time without knowing who flagged', () => {
    const e = end({ result: '1/2-1/2', termination: 'timeout_vs_insufficient_material' });
    assert.equal(endingText(e), 'Draw: out of time, but the other side cannot checkmate');
  });
  test('an unknown reason says only what the result says', () => {
    assert.equal(endingText(end({ result: '0-1', termination: 'unknown' })), 'Black wins');
    assert.equal(endingText(end({ result: '1/2-1/2', termination: 'unknown' })), 'Draw');
    assert.equal(endingText(end({ result: '*', termination: 'unknown' })), 'Game over');
  });
  test('a win by resignation with a drawn result falls back to the result', () => {
    assert.equal(endingText(end({ result: '1/2-1/2', termination: 'resignation' })), 'Draw');
  });
});

describe('endingFromServer', () => {
  test('null while the game is on', () => {
    assert.equal(endingFromServer(null, null), null);
    assert.equal(endingFromServer(undefined, undefined), null);
    assert.equal(endingFromServer('*', null), null);
    assert.equal(endingFromServer('garbage', 'checkmate'), null);
  });
  test('an abort, whatever the result says', () => {
    assert.deepEqual(endingFromServer('*', 'aborted'), { result: '*', termination: 'aborted', winner: null });
    assert.deepEqual(endingFromServer(null, 'aborted'), { result: '*', termination: 'aborted', winner: null });
  });
  test('who flagged in a loss on time', () => {
    assert.deepEqual(endingFromServer('1-0', 'timeout'), { result: '1-0', termination: 'timeout', winner: 'w', flagged: 'b' });
  });
  test('who flagged in a draw on time comes from the final position', () => {
    const e = endingFromServer('1/2-1/2', 'timeout_vs_insufficient_material', '8/8/8/8/8/8/k7/K7 b - - 0 60');
    assert.equal(e?.flagged, 'b');
    assert.equal(endingText(e!, { w: 'ann', b: 'bob' }), 'Draw: bob ran out of time, but ann cannot checkmate');
    assert.equal(endingFromServer('1/2-1/2', 'timeout_vs_insufficient_material')?.flagged, undefined);
  });
  test('older wording and spacing', () => {
    assert.equal(endingFromServer('1/2-1/2', 'threefold repetition')?.termination, 'threefold_repetition');
    assert.equal(endingFromServer('1/2-1/2', 'fifty-move rule')?.termination, 'fifty_moves');
    assert.equal(endingFromServer('1/2-1/2', 'Insufficient Material')?.termination, 'insufficient_material');
    assert.equal(
      endingFromServer('½-½', 'timeout vs insufficient material')?.termination,
      'timeout_vs_insufficient_material',
    );
  });
  test('an unknown reason keeps the result', () => {
    const e = endingFromServer('0-1', 'something new');
    assert.deepEqual(e, { result: '0-1', termination: 'unknown', winner: 'b' });
    assert.equal(endingText(e!), 'Black wins');
  });
  test('terminationOf ignores prototype keys and blanks', () => {
    assert.equal(terminationOf('__proto__'), null);
    assert.equal(terminationOf('constructor'), null);
    assert.equal(terminationOf(''), null);
    assert.equal(terminationOf(null), null);
  });
});

describe('positions and results', () => {
  test('status words from older backends', () => {
    assert.deepEqual(endingFromStatus('checkmate', 'b'), { result: '0-1', termination: 'checkmate', winner: 'b' });
    assert.equal(endingFromStatus('checkmate', null), null);
    assert.equal(endingFromStatus('playing', null), null);
    assert.equal(endingFromStatus('repetition', null)?.termination, 'threefold_repetition');
    assert.equal(endingFromStatus('toString', null), null);
  });
  test('positionEnding prefers `ending`', () => {
    const ending = { result: '1/2-1/2' as const, termination: 'stalemate' as const, winner: null };
    assert.equal(positionEnding({ ending, status: 'playing', winner: null }), ending);
    assert.equal(positionEnding({ ending: null, status: 'fifty', winner: null })?.termination, 'fifty_moves');
    assert.equal(positionEnding({ status: 'playing', winner: null }), null);
  });
  test('winnerOf and isDraw', () => {
    assert.equal(winnerOf({ result: '*', winner: 'w' }), 'w');
    assert.equal(winnerOf({ result: '1/2-1/2', winner: 'w' }), null);
    assert.equal(isDraw(end({ result: '*', termination: 'aborted' })), false);
    assert.equal(isDraw(end({ result: '1/2-1/2', termination: 'unknown' })), true);
    assert.equal(isDraw(end({ result: '1-0', termination: 'timeout' })), false);
  });
  test('resultText for Analysis and Tactics', () => {
    assert.equal(resultText('checkmate', 'w'), 'White wins by checkmate');
    assert.equal(resultText('stalemate', null), 'Draw by stalemate');
    assert.equal(resultText('playing', null), '');
  });
});
