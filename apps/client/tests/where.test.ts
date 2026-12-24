import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { emptyMemory, keptInCloud, type Memory } from '../src/shell/cloud/sync';

const db = (path: string, version = 1) => ({ path, version }) as unknown as Memory['dbs'][string];

describe('what is kept in the cloud', () => {
  test('Lichess games are not, unless they are there already or the user asks for it', () => {
    const m = emptyMemory();
    assert.equal(keptInCloud(m, { path: '/l', kind: 'lichess', games: 10 }), false);
    assert.equal(keptInCloud(m, { path: '/m', kind: 'mine', games: 10 }), true);
    m.root.list.dbs.u1 = { label: 'Lichess', kind: 'lichess' };
    assert.equal(keptInCloud(m, { path: '/l', kind: 'lichess', games: 10 }), true);
    m.away = ['u1'];
    assert.equal(keptInCloud(m, { path: '/l', kind: 'lichess', games: 10 }), false);
    m.choice['/l'] = true;
    assert.equal(keptInCloud(m, { path: '/l', kind: 'lichess', games: 10 }), true);
  });

  test('what the user decided counts first', () => {
    const m = emptyMemory();
    m.dbs.u2 = db('/m');
    m.choice['/m'] = false;
    assert.equal(keptInCloud(m, { path: '/m', kind: 'mine', games: 10 }), false);
  });
});
