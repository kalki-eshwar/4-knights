import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { MOST, OWN } from '../src/board3d/materials';
import { PLACE_NAMES, PLACES } from '../src/board3d/places';
import { Builder, pieceShape, type Role } from '../src/board3d/shapes';
import { BONE_COUNT, sculpt } from '../src/board3d/people';
import { Player, SEAT } from '../src/board3d/player';
import { MEN_IDS, PLACE_IDS, RIVALS } from '../src/boardTheme';
import * as THREE from 'three';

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

describe('the people across the board', () => {
  const shapes = Object.fromEntries(RIVALS.map((r) => [r.id, sculpt(r.id, 2.4)]));

  test('each is whole, and every corner hangs on bones that exist', () => {
    for (const { id } of RIVALS) {
      const g = shapes[id];
      const [p, n, b, w] = ['position', 'normal', 'skinIndex', 'skinWeight'].map((k) => g.getAttribute(k));
      assert.ok(g.index!.count > 10_000, id);
      for (let i = 0; i < p.count; i++) {
        assert.ok(Number.isFinite(p.getX(i) + p.getY(i) + p.getZ(i) + n.getX(i) + n.getY(i) + n.getZ(i)), id);
        assert.ok(Math.abs(w.getX(i) + w.getY(i) + w.getZ(i) + w.getW(i) - 1) < 1e-3, id);
        assert.ok(Math.max(b.getX(i), b.getY(i), b.getZ(i), b.getW(i)) < BONE_COUNT, id);
      }
    }
  });

  test('a hand gets to every corner of the board and beside it, from either side', () => {
    const at = (x: number, z: number, y = 0) => new THREE.Vector3(x, y, z);
    const trips = [
      [at(-3.5, -3.5), at(3.5, 3.5)],
      [at(3.5, 3.5), at(-3.5, -3.5)],
      [at(-3.5, 3.5), at(3.5, -3.5)],
      [at(3.5, 3.5), at(-3.5, 3.5)],
      [at(3.5, 3.5), at(-6.2, -3.3, -0.52)],
    ];
    for (const { id } of RIVALS) {
      for (const side of [1, -1] as const) {
        const p = new Player(id, shapes[id], new THREE.MeshBasicMaterial());
        p.still = true;
        p.sit(side);
        let t = 0;
        const run = (s: number) => {
          for (const end = t + s; t < end; ) p.update((t += 1 / 60));
        };
        run(1);
        for (const [a, b] of trips) {
          const from = side > 0 ? a : at(-a.x, -a.z, a.y);
          const to = side > 0 ? b : at(-b.x, -b.z, b.y);
          const seen: THREE.Vector3[] = [];
          let done = false;
          const start = t;
          p.play([{ from, to, hold: 0.8, lift: 1, at: (x) => x && seen.push(x.clone()) }], () => (done = true));
          while (!done && t - start < 6) run(1 / 60);
          assert.ok(done && t - start < 3, `${id}: ${t - start} s`);
          const [first, last] = [seen[0], seen[seen.length - 1]];
          assert.ok(first.distanceTo(from) < 0.3, `${id} takes it ${first.distanceTo(from).toFixed(2)} off`);
          assert.ok(last.distanceTo(to) < 0.3, `${id} puts it ${last.distanceTo(to).toFixed(2)} off`);
          assert.ok(seen.every((x) => Math.abs(x.z) < SEAT && x.y > -0.6), id);
          run(1.5);
        }
      }
    }
  });

  test('letting go in the middle of a move calls nothing more', () => {
    const p = new Player('arjun', shapes.arjun, new THREE.MeshBasicMaterial());
    p.sit(1);
    let calls = 0;
    let done = false;
    p.play([{ from: new THREE.Vector3(0.5, 0, -2.5), to: new THREE.Vector3(0.5, 0, -0.5), hold: 0.8, lift: 1, at: () => calls++ }], () => (done = true));
    let t = 0;
    while (!calls && t < 3) p.update((t += 1 / 60));
    assert.ok(calls > 0);
    p.stopCarrying();
    calls = 0;
    for (; t < 6; ) p.update((t += 1 / 60));
    assert.equal(calls, 0);
    assert.equal(done, false);
  });
});
