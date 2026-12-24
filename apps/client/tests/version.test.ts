import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

test('the app says the version its newest release notes are for', () => {
  const parts = (v: string) => v.split('.').map(Number);
  const newest = readdirSync('release-notes')
    .map((f) => f.replace(/\.md$/, ''))
    .filter((v) => /^\d+\.\d+\.\d+$/.test(v))
    .sort((a, b) => parts(b).map((n, i) => n - parts(a)[i]).find((d) => d !== 0) ?? 0)[0];
  const found = [
    readFileSync('../../Cargo.toml', 'utf8').match(/\[workspace\.package\][^[]*?\nversion = "([^"]+)"/)?.[1],
    (JSON.parse(readFileSync('package.json', 'utf8')) as { version: string }).version,
    (JSON.parse(readFileSync('src-tauri/tauri.conf.json', 'utf8')) as { version: string }).version,
  ];
  assert.deepEqual(found, [newest, newest, newest], 'Run: node scripts/set-version.mjs ' + newest);
});
