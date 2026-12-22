import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { serverToUse } from '../src/shell/server';

describe('serverToUse', () => {
  const own = 'ws://localhost:8165/ws';
  const preset = 'wss://play.example.com/ws';
  test('the built-in server is used without any setting up', () => {
    assert.equal(serverToUse(null, preset), preset);
    assert.equal(serverToUse('', preset), preset);
  });
  test('the address older versions stored by themselves does not stay in the way', () => {
    assert.equal(serverToUse(own, preset), preset);
  });
  test('a server the user chose is kept', () => {
    assert.equal(serverToUse('wss://club.example.org/ws', preset), 'wss://club.example.org/ws');
    assert.equal(serverToUse('ws://192.168.1.5:8165/ws', preset), 'ws://192.168.1.5:8165/ws');
  });
  test('without a built-in server it is this computer', () => {
    assert.equal(serverToUse(null, null), own);
    assert.equal(serverToUse('wss://club.example.org/ws', null), 'wss://club.example.org/ws');
  });
});
