import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { cleanColumns, moved, shownColumns, toggled, USUAL, type ColumnId } from '../src/shell/columns';
import { changes, cleanLabel, labelState, starsOf } from '../src/shell/marks';
import { expectedIssue, getWeekly, issueDate, issuesToGet, lastIssue } from '../src/shell/weekly';
import { placeText } from '../src/shell/place';
import { inBackup } from '../src/shell/backup';

const stored = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => void stored.set(k, v), removeItem: (k: string) => void stored.delete(k) },
});
let there = true;
const imported: string[] = [];
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const path = new URL(String(input), 'http://app.test').pathname;
  const body = init?.body ? JSON.parse(String(init.body)) : {};
  if (path === '/api/own_database_path') return Response.json(`/dbs/${body.name}`);
  if (path === '/api/browse_names') return Response.json({ total: there ? 3 : 0, names: [] });
  if (path === '/api/import_pgn_text_into') {
    assert.equal(body.path, '/dbs/weekly');
    imported.push(body.text);
    return Response.json({ games: 10, duplicates: 0, database: { path: body.path } });
  }
  throw new Error(`unexpected ${path}`);
}) as typeof fetch;

beforeEach(() => {
  stored.clear();
  imported.length = 0;
  there = true;
});

test('columns: unknown ones are dropped, marks appear by themselves until a choice is made', () => {
  assert.deepEqual(cleanColumns(['white', 'nope', 'white', 3, 'site']), ['white', 'site']);
  assert.equal(cleanColumns([]), null);
  assert.equal(cleanColumns('white'), null);
  assert.deepEqual(shownColumns(null, [{ eco: 'B90', stars: 0, labels: [] }]), USUAL);
  assert.deepEqual(shownColumns(null, []), USUAL);
  assert.equal(shownColumns(null, [{ eco: null }]).includes('eco'), false);
  assert.deepEqual(shownColumns(null, [{ stars: 2 }, { labels: ['A'] }]).slice(-2), ['stars', 'labels']);
  assert.deepEqual(shownColumns(['white'], [{ stars: 2 }]), ['white']);
});

test('places: a web address is shortened to its site', () => {
  assert.equal(placeText('https://www.lichess.org/broadcast/a/b/c'), 'lichess.org');
  assert.equal(placeText(' Budapest HUN '), 'Budapest HUN');
  assert.equal(placeText('https://'), 'https://');
  assert.equal(placeText(null), '');
});

test('columns: switched on where they usually stand, moved, and never all gone', () => {
  const ids: ColumnId[] = ['white', 'black', 'eco'];
  assert.deepEqual(toggled(ids, 'result'), ['white', 'black', 'result', 'eco']);
  assert.deepEqual(toggled(ids, 'labels'), [...ids, 'labels']);
  assert.deepEqual(toggled(['white'], 'white'), ['white']);
  assert.deepEqual(moved(ids, 'eco', -1), ['white', 'eco', 'black']);
  assert.equal(moved(ids, 'white', -1), ids);
});

test('tags: cleaned as the backend does, and told apart when only some games have one', () => {
  assert.equal(cleanLabel('  a;b \n c '), 'a,b c');
  assert.equal(cleanLabel(' \t'), null);
  assert.equal([...cleanLabel('é'.repeat(50))!].length, 40);
  const games = [{ labels: ['Good'], stars: 2 }, { labels: ['good', 'X'], stars: 2 }];
  assert.deepEqual([labelState(games, 'GOOD'), labelState(games, 'x'), labelState(games, 'y')], ['all', 'some', 'none']);
  assert.equal(starsOf(games), 2);
  assert.equal(starsOf([...games, {}]), null);
  assert.equal(changes({ add: [], remove: [] }), false);
  assert.equal(changes({ stars: 0 }), true);
});

test('weekly games: issue numbers and dates', () => {
  // Issue 920 came out on 25 June 2012.
  assert.equal(issueDate(920).toISOString().slice(0, 10), '2012-06-25');
  assert.equal(expectedIssue(Date.UTC(2026, 11, 27)), 1676);
  assert.equal(expectedIssue(Date.UTC(2026, 11, 28)), 1677);
  assert.deepEqual(issuesToGet(1676, null, 3), [1674, 1675, 1676]);
  assert.deepEqual(issuesToGet(1676, 1674, 52), [1675, 1676]);
  assert.deepEqual(issuesToGet(1676, 1676, 52), []);
  assert.equal(inBackup('sq.weekly'), false);
  assert.equal(inBackup('sq.columns'), true);
});

test('weekly games: each issue is kept before the next is fetched', async () => {
  const source = {
    latest: async () => 1676,
    issue: async (n: number) => {
      if (n === 1676) throw 'broke off';
      return `issue ${n}`;
    },
  };
  await assert.rejects(getWeekly(3, () => {}, () => false, () => {}, source), /broke off/);
  assert.deepEqual(imported, ['issue 1674', 'issue 1675']);
  assert.equal(lastIssue(), 1675);
  // Next time only what is missing.
  const r = await getWeekly(3, () => {}, () => false, () => {}, { ...source, issue: async (n) => `issue ${n}` });
  assert.deepEqual([r.issues, r.games, lastIssue()], [1, 10, 1676]);
  // The database was deleted: from the start again, and stopping leaves no gap.
  there = false;
  let asked = 0;
  await getWeekly(2, () => {}, () => asked > 0, () => {}, { ...source, issue: async (n) => (asked++, `issue ${n}`) });
  assert.equal(imported.length, 3);
});
