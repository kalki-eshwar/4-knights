import { test } from 'node:test';
import assert from 'node:assert/strict';
import { explanation, turned } from '../src/shell/explain';
import { annotate } from '../src/shell/autoAnnotate';
import { fromMoves } from '../src/shell/gametree';
import { inBackup } from '../src/shell/backup';

test('how the game turned is said from the side that moved', () => {
  assert.equal(turned({ color: 'w', before: 620, after: 10 }), 'White goes from winning to level');
  assert.equal(turned({ color: 'b', before: -620, after: 1000 }), 'Black goes from winning to losing');
  assert.equal(turned({ color: 'b', before: 60, after: 160 }), 'Black goes from a little worse to much worse');
  assert.equal(turned({ color: 'w', before: 40, after: -20 }), '');
});

test('an explanation names the better move once', () => {
  assert.equal(explanation({ why: 'It allows mate at once: Qh4#.', better: null }, 'Nc3', 'g4'), 'It allows mate at once: Qh4#. Better was Nc3.');
  assert.equal(explanation({ why: null, better: 'Nxd5 wins a queen.' }, 'Nxd5', 'a3'), 'Nxd5 wins a queen.');
  assert.equal(explanation({ why: 'It allows Qg4.', better: 'Nxd5 wins a queen.' }, 'Nxd5', 'a3'), 'It allows Qg4. Better: Nxd5 wins a queen.');
  assert.equal(explanation(undefined, 'Nc3', 'g4'), 'Better was Nc3.');
  assert.equal(explanation({ why: null, better: null }, 'g4', 'g4'), '');
  assert.equal(explanation(undefined, null, 'g4'), '');
});

test('the words go into an annotated game', () => {
  const moves = [{ uci: 'g2g4', san: 'g4', fen: 'after g4' }];
  const move = { index: 0, san: 'g4', color: 'w' as const, number: 1, before: 30, after: -200, loss: 230, cls: 'blunder' as const, accuracy: 10 };
  const line = [{ uci: 'e2e4', san: 'e4', fen: 'after e4' }];
  const r = annotate(fromMoves(moves), {}, [{ move, line, text: 'It weakens the king. Better was e4.' }], null);
  assert.ok(Object.values(r.notes).some((n) => n.comment === '+0.3 → −2.0. It weakens the king. Better was e4.'));
  assert.ok(inBackup('sq.mistakes'));
});
