// The lobby of the play server, kept up to date from what changed in it.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { changedLobby, withChanges, type LobbyOf } from '../src/shell/lobby';

type Lobby = LobbyOf<{ id: number; by: string }, { id: string }>;
const seek = (id: number, by = 'Ann') => ({ id, by });
const game = (id: string) => ({ id });
const ids = (l: Lobby) => [l.seeks.map((s) => s.id), l.games.map((g) => g.id), l.online];

test('changes are put into the lobby in order', () => {
  const was: Lobby = { seeks: [seek(3), seek(8, 'Bob'), seek(9)], games: [game('b'), game('d')], online: 4 };
  const now = changedLobby(was, { seeks: [seek(12), seek(5)], seeks_gone: [3, 77], games: [game('c')], games_gone: ['d'], online: 6 }, 'Bob');
  assert.deepEqual(ids(now), [[5, 8, 9, 12], ['b', 'c'], 6]);
  assert.deepEqual(ids(changedLobby(now, { online: 7 }, 'Bob')), [[5, 8, 9, 12], ['b', 'c'], 7]);
  assert.deepEqual(ids(was), [[3, 8, 9], ['b', 'd'], 4]);
});

test('only their owner keeps offers that are no longer listed', () => {
  const was: Lobby = { seeks: [seek(1, 'Bob'), seek(2)], games: [], online: 2 };
  const change = { seeks: [seek(3)], seeks_unlisted: [1, 2], online: 2 };
  assert.deepEqual(ids(changedLobby(was, change, 'Bob'))[0], [1, 3]);
  assert.deepEqual(ids(changedLobby(was, change, 'Ann'))[0], [2, 3]);
  assert.deepEqual(ids(changedLobby(was, change, undefined))[0], [3]);
});

test('a listed offer sent again is there once', () => {
  const was: Lobby = { seeks: [seek(1)], games: [], online: 1 };
  assert.deepEqual(ids(changedLobby(was, { seeks: [seek(1)], online: 1 }, undefined))[0], [1]);
});

test('the server is asked for changes', () => {
  assert.equal(withChanges('wss://example.org/ws'), 'wss://example.org/ws?lobby=changes');
  assert.equal(withChanges('ws://localhost:8165/ws?a=1'), 'ws://localhost:8165/ws?a=1&lobby=changes');
});
