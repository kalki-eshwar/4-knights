// When a click on a game button or an answer counts.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { clickCounts, GUARD_MS } from '../src/components/tapGuard';

const base = { key: 'yes', shownAt: 1000, needPress: true };

describe('clickCounts', () => {
  test('nothing counts in the first moments', () => {
    assert.equal(clickCounts({ ...base, now: 1000 + GUARD_MS - 1, detail: 0, press: null }), false);
    assert.equal(
      clickCounts({ ...base, now: 1000 + GUARD_MS - 1, detail: 1, press: { key: 'yes', at: 1000 + GUARD_MS - 2 } }),
      false,
    );
  });
  test('the keyboard counts once settled', () => {
    assert.equal(clickCounts({ ...base, now: 1000 + GUARD_MS, detail: 0, press: null }), true);
  });
  test('a press on the same button after the pause counts', () => {
    assert.equal(clickCounts({ ...base, now: 1700, detail: 1, press: { key: 'yes', at: 1600 } }), true);
  });
  test('a press begun during the pause and released after it does not count', () => {
    // The second tap of a double tap: it resigned the game before.
    assert.equal(clickCounts({ ...base, now: 1650, detail: 1, press: { key: 'yes', at: 1300 } }), false);
  });
  test('a press that began on another button does not count', () => {
    assert.equal(clickCounts({ ...base, now: 2000, detail: 1, press: { key: 'cancel', at: 1800 } }), false);
  });
  test('a click with no press: answers refuse it, game buttons accept it', () => {
    assert.equal(clickCounts({ ...base, now: 2000, detail: 1, press: null }), false);
    assert.equal(clickCounts({ ...base, needPress: false, now: 2000, detail: 1, press: null }), true);
    assert.equal(
      clickCounts({ ...base, needPress: false, now: 2000, detail: 1, press: { key: 'takeback', at: 1900 } }),
      false,
    );
  });
});
