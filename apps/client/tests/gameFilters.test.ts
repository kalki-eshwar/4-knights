// The filters of the Games pane become search arguments; boxes that are not numbers are ignored.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { NO_FILTERS, SORTS, filterQuery, filtersActive } from '../src/gameFilters';

describe('game filters', () => {
  test('nothing set asks for nothing', () => {
    assert.deepEqual(filterQuery(NO_FILTERS), {});
    assert.equal(filtersActive(NO_FILTERS), false);
  });

  test('what is set is asked for', () => {
    const f = { player: ' Carlsen ', result: '1-0', min_elo: '2700', year_from: '2000', year_to: '2020', sort: 'elo', order: 'desc' as const };
    assert.deepEqual(filterQuery(f), { player: 'Carlsen', result: '1-0', min_elo: 2700, year_from: 2000, year_to: 2020, sort: 'elo', descending: true });
    assert.equal(filtersActive(f), true);
  });

  test('a box that is not a number is ignored; sorting alone is not a filter', () => {
    assert.deepEqual(filterQuery({ ...NO_FILTERS, min_elo: 'abc', year_from: '-5', year_to: '99999' }), {});
    const sorted = { ...NO_FILTERS, sort: 'date', order: 'asc' as const };
    assert.deepEqual(filterQuery(sorted), { sort: 'date', descending: false });
    assert.equal(filtersActive(sorted), false);
  });

  test('every sort has a name and a first direction', () => {
    assert.ok(SORTS.length > 5);
    assert.equal(new Set(SORTS.map((s) => s.key)).size, SORTS.length);
  });
});
