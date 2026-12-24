import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { endings, percent, reasonText, scoreOf, wentFor, type Count, type PlayedGame } from '../src/shell/people';
import { restart, restartHeard, restartNow, restartText, stage, subscribeRestart, welcomed } from '../src/shell/restart';

const c = (side: Count['side'], went: Count['went'], games: number, reason = 'checkmate', category: Count['category'] = 'blitz'): Count => ({ side, category, went, reason, games });
const RECORD = [c('white', 'won', 3), c('white', 'lost', 1, 'timeout'), c('black', 'drawn', 2, 'agreement', 'rapid'), c('black', 'won', 2, 'resignation'), c('black', 'won', 1, 'resignation', 'rapid')];

describe('profiles', () => {
  test('results add up, and by what they are asked for', () => {
    assert.deepEqual(scoreOf(RECORD), { won: 6, drawn: 2, lost: 1, games: 9 });
    assert.equal(percent(scoreOf(RECORD)), 78);
    assert.deepEqual(scoreOf(RECORD, (x) => x.category === 'rapid'), { won: 1, drawn: 2, lost: 0, games: 3 });
    assert.equal(percent(scoreOf([])), 0);
    assert.deepEqual(endings(RECORD, 'won'), [{ reason: 'checkmate', games: 3 }, { reason: 'resignation', games: 3 }]);
    assert.deepEqual([reasonText('timeout'), reasonText('something_new'), reasonText('')], ['Out of time', 'Something new', 'Other']);
  });
  test('how a game went for somebody', () => {
    const g = (result: string) => ({ white: 'Ann', black: 'Bob', result }) as PlayedGame;
    assert.deepEqual([wentFor(g('1-0'), 'Ann'), wentFor(g('1-0'), 'Bob'), wentFor(g('0-1'), 'Bob'), wentFor(g('1/2-1/2'), 'Ann')], ['won', 'lost', 'won', 'drawn']);
  });
});

describe('the server restarts', () => {
  test('it is said in minutes, then seconds', () => {
    assert.equal(restartText(60 * 60_000), 'The 4Knights server will restart in 60 minutes to install an update.');
    assert.match(restartText(61_000), /in 2 minutes/);
    assert.match(restartText(42_000), /in 42 seconds/);
    assert.match(restartText(0), /is restarting/);
    assert.deepEqual([60, 10, 5, 2, 1].map((m) => stage(m * 60_000)).concat(stage(0)), [1, 2, 2, 3, 3, 4]);
  });
  test('it is kept, taken back, and over once the server is back', async () => {
    let told = 0;
    const stop = subscribeRestart(() => told++);
    restartHeard(3600, 0);
    assert.deepEqual(restart(), { at: 3_600_000 });
    // The same moment again, a little off.
    restartHeard(3598, 1500);
    assert.deepEqual([restart(), told], [{ at: 3_600_000 }, 1]);
    assert.deepEqual([restartNow(3_000_000), restartNow(3_599_000)], [false, true]);
    restartHeard(null);
    assert.equal(restart(), null);
    // Connected anew: it says so again at once, or it has done it.
    restartHeard(60);
    welcomed(20);
    restartHeard(58);
    await new Promise((r) => setTimeout(r, 40));
    assert.ok(restart());
    welcomed(20);
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(restart(), null);
    stop();
  });
});
