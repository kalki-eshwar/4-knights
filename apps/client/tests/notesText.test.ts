// Release notes: how they are read for display, and how versions are ordered.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { inlinePieces, newerFirst, parseNotes } from '../src/notesText';

describe('release notes', () => {
  test('headings, bullets and paragraphs are told apart', () => {
    assert.deepEqual(parseNotes('## New\n- **Sort** the games.\n\n- Another.\r\nA sentence.\n'), [
      { kind: 'heading', text: 'New' },
      { kind: 'bullet', text: '**Sort** the games.' },
      { kind: 'bullet', text: 'Another.' },
      { kind: 'text', text: 'A sentence.' },
    ]);
    assert.deepEqual(parseNotes(''), []);
  });

  test('bold pieces are cut out', () => {
    assert.deepEqual(inlinePieces('a **b** c'), [
      { bold: false, text: 'a ' },
      { bold: true, text: 'b' },
      { bold: false, text: ' c' },
    ]);
    assert.deepEqual(inlinePieces('plain'), [{ bold: false, text: 'plain' }]);
  });

  test('versions sort as numbers, newest first', () => {
    const sorted = ['0.7.1', '0.10.0', '0.8.0', 'v0.7.0', '1.0.0'].sort(newerFirst);
    assert.deepEqual(sorted, ['1.0.0', '0.10.0', '0.8.0', '0.7.1', 'v0.7.0']);
  });
});
