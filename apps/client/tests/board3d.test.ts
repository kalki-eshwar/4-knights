import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { MOST, OWN } from '../src/board3d/materials';
import { PLACE_NAMES, PLACES } from '../src/board3d/places';
import { Builder, pieceShape, type Role } from '../src/board3d/shapes';
import { MEN_IDS, PLACE_IDS } from '../src/boardTheme';

type Shape = ReturnType<typeof pieceShape>;
const sound = (g: Shape) => {
  const p = g.getAttribute('position');
  const n = g.getAttribute('normal');
  assert.ok(p.count > 0 && p.count % 3 === 0 && n.count === p.count);
  for (let i = 0; i < p.count; i++) {
    assert.ok(Number.isFinite(p.getX(i) + p.getY(i) + p.getZ(i)));
    assert.ok(Math.abs(Math.hypot(n.getX(i), n.getY(i), n.getZ(i)) - 1) < 0.02, `normal ${i}`);
  }
};

describe('the 3D board', () => {
  test('every piece fits its square, and the king is the tallest', () => {
    const high: Record<string, number> = {};
    for (const role of ['p', 'n', 'b', 'r', 'q', 'k'] as Role[]) {
      const g = pieceShape(role);
      sound(g);
      g.computeBoundingBox();
      const { min, max } = g.boundingBox!;
      assert.ok(min.y > -0.001 && Math.max(-min.x, max.x, -min.z, max.z) < 0.5, role);
      high[role] = max.y;
    }
    assert.ok(high.p < high.r && high.r < high.n && high.n < high.b && high.b < high.q && high.q < high.k);
  });

  test('every place is sound, uses only its own materials, and leaves the board free', () => {
    assert.deepEqual(PLACE_NAMES.map((p) => p.id), PLACE_IDS);
    assert.equal(MEN_IDS.length, 3);
    for (const id of PLACE_IDS) {
      const place = PLACES[id];
      assert.ok(OWN + place.materials.length <= MOST, id);
      const b = new Builder();
      place.build(b);
      const g = b.build();
      const p = g.getAttribute('position');
      const m = g.getAttribute('mat');
      for (let i = 0; i < p.count; i++) {
        assert.ok(Number.isFinite(p.getX(i) + p.getY(i) + p.getZ(i)), id);
        assert.ok(m.getX(i) >= OWN && m.getX(i) < OWN + place.materials.length, `${id}: material ${m.getX(i)}`);
        const over = Math.abs(p.getX(i)) < 4.65 && Math.abs(p.getZ(i)) < 4.65 && p.getY(i) > -0.5 && p.getY(i) < 4;
        assert.ok(!over, `${id}: something stands on the board`);
      }
    }
  });
});
