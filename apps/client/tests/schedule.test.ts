import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dayStart, dueLines, INTERVALS, isDue, nextDue, nextTime, practised, whenText } from '../src/shell/schedule';

const NOW = new Date(2026, 11, 22, 15, 30).getTime();
const fresh = { id: 'a', tries: 0, correct: 0 };

test('a clean line comes back after a longer time each time', () => {
  let l: typeof fresh & { level?: number; due?: number } = fresh;
  let now = NOW;
  for (const days of [...INTERVALS, INTERVALS[INTERVALS.length - 1]]) {
    l = practised(l, true, now);
    assert.equal(l.due, dayStart(now, days));
    now = l.due!;
    assert.ok(isDue(l, now) && !isDue(l, now - 1));
  }
  assert.equal(l.tries, INTERVALS.length + 1);
});

test('a mistake starts the line again, due the same day', () => {
  const l = practised({ ...fresh, level: 4, due: NOW - 1 }, false, NOW);
  assert.deepEqual([l.level, l.due, l.correct], [0, NOW, 0]);
  assert.equal(practised(l, true, NOW + 1000).level, 1);
});

test('practice ahead of time does not move a line on, but a mistake counts', () => {
  const l = { ...fresh, level: 2, due: dayStart(NOW, 3) };
  assert.deepEqual([practised(l, true, NOW).level, practised(l, true, NOW).due], [2, l.due]);
  assert.equal(practised(l, false, NOW).level, 0);
});

test('lines seen before come before new ones, and not the same twice in a row', () => {
  const lines = [fresh, { ...fresh, id: 'late', level: 1, due: NOW - 9e8 }, { ...fresh, id: 'today', level: 1, due: NOW - 5 }, { ...fresh, id: 'later', level: 1, due: dayStart(NOW, 2) }];
  assert.deepEqual(dueLines(lines, NOW).map((l) => l.id), ['late', 'today', 'a']);
  assert.equal(nextDue(lines, 'late', NOW)!.id, 'today');
  assert.equal(nextDue([lines[1]], 'late', NOW)!.id, 'late');
  assert.equal(nextDue([lines[3]], null, NOW), null);
  assert.equal(nextTime(lines, NOW), dayStart(NOW, 2));
});

test('times in words', () => {
  assert.deepEqual([0, 1, 5, 160].map((d) => whenText(dayStart(NOW, d), NOW)), ['today', 'tomorrow', 'in 5 days', 'in 5 months']);
});
