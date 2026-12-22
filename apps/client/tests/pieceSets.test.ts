import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CBURNETT } from '../src/cburnett';
import { PIECE_SETS, pieceImage, pieceSvg } from '../src/pieceSets';

test('every piece of both colours has a drawing, with its own colours', () => {
  for (const color of ['w', 'b'] as const) {
    for (const role of ['k', 'q', 'r', 'b', 'n', 'p']) {
      const svg = pieceSvg(color, role);
      assert.ok(svg.startsWith('<svg') && svg.endsWith('</svg>'), `${color}${role}`);
      assert.ok(svg.includes('<path'), `${color}${role} has no shape`);
    }
  }
  assert.notEqual(pieceSvg('w', 'k'), pieceSvg('b', 'k'));
  let failed = false;
  try {
    pieceSvg('w', 'x');
  } catch {
    failed = true;
  }
  assert.ok(failed, 'an unknown piece has no drawing');
});

test('a drawing becomes a CSS image without raw quotes or angle brackets', () => {
  const css = pieceImage('w', 'n');
  assert.ok(css.startsWith('url("data:image/svg+xml,') && css.endsWith('")'));
  assert.ok(!css.slice(5, -2).includes('<') && !css.slice(5, -2).includes('"'));
});

test('piece styles have distinct ids and names, starting with the classic one', () => {
  assert.equal(PIECE_SETS[0].id, 'classic');
  assert.equal(new Set(PIECE_SETS.map((s) => s.id)).size, PIECE_SETS.length);
  assert.equal(new Set(PIECE_SETS.map((s) => s.name)).size, PIECE_SETS.length);
});

test('the Lichess set has a picture for every piece', () => {
  assert.equal(Object.keys(CBURNETT).length, 12);
  assert.equal(new Set(Object.values(CBURNETT)).size, 12);
  for (const c of 'wb') for (const r of 'kqrbnp') assert.ok(CBURNETT[c + r]?.startsWith('<svg') && CBURNETT[c + r].endsWith('</svg>'), c + r);
});
