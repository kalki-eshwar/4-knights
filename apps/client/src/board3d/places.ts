// Where the board stands: a park, a library, a beach at sunset, a roof above
// a city at night, and a lake in the mountains. Everything is made by code.
// A square of the board is 1 wide; the table top is just below y = 0.

import * as THREE from 'three';
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { Builder, dice } from './shapes';
import { OWN, type Material } from './materials';

export interface Lamp {
  /** Middle of a square of light, and its two half sides. It shines along u × v. */
  at: [number, number, number];
  u: [number, number, number];
  v: [number, number, number];
  color: [number, number, number];
}

export interface Place {
  id: PlaceId;
  name: string;
  sky: number;
  sun: { dir: [number, number, number]; color: [number, number, number]; size: number };
  lamps: Lamp[];
  /** How bright the picture is made. */
  exposure: number;
  materials: Material[];
  build: (b: Builder) => void;
}

export type PlaceId = 'park' | 'library' | 'beach' | 'roof' | 'lake';
export const PLACE_NAMES: { id: PlaceId; name: string }[] = [
  { id: 'park', name: 'Park' },
  { id: 'library', name: 'Library' },
  { id: 'beach', name: 'Beach at sunset' },
  { id: 'roof', name: 'City roof at night' },
  { id: 'lake', name: 'Mountain lake' },
];

const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
/** Where the ground is, below the table. */
const G = -10;

/** A lump: a ball pushed in and out. */
function lump(r: number, squash: number, rough: number, seed: number, detail = 3): THREE.BufferGeometry {
  const ico = new THREE.IcosahedronGeometry(1, detail);
  ico.deleteAttribute('uv');
  ico.deleteAttribute('normal');
  // One corner where faces meet, so that the lump is round and not cut like a stone.
  const g = mergeVertices(ico);
  const p = g.getAttribute('position');
  for (let i = 0; i < p.count; i++) {
    const [x, y, z] = [p.getX(i), p.getY(i), p.getZ(i)];
    const k = 1 + rough * (Math.sin(x * 3.1 + seed) * Math.sin(y * 2.7 + seed * 2) + 0.5 * Math.sin(z * 5.3 + x * 4 + seed));
    p.setXYZ(i, x * r * k, y * r * k * squash, z * r * k);
  }
  g.computeVertexNormals();
  return g;
}

const at = (x: number, y: number, z: number) => new THREE.Matrix4().makeTranslation(x, y, z);

/** A stand of ground: a disc with gentle hills away from the table. */
function ground(b: Builder, mat: number, size: number, hill: (x: number, z: number) => number, n = 90) {
  const g = new THREE.PlaneGeometry(size, size, n, n).rotateX(-Math.PI / 2);
  const p = g.getAttribute('position');
  for (let i = 0; i < p.count; i++) p.setY(i, G + hill(p.getX(i), p.getZ(i)));
  g.computeVertexNormals();
  b.add(g, mat);
}

function tree(b: Builder, x: number, z: number, h: number, bark: number, leaf: number, rnd: () => number, leaves: number) {
  const top = V(x + (rnd() - 0.5) * 2, G + h * 0.62, z + (rnd() - 0.5) * 2);
  b.post(V(x, G - 0.5, z), top, h * 0.045, h * 0.024, bark, 9);
  const heads: [THREE.Vector3, number][] = [[top.clone().add(V(0, h * 0.14, 0)), h * 0.24]];
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 + rnd();
    const r = h * (0.17 + rnd() * 0.09);
    const c = top.clone().add(V(Math.cos(a) * h * 0.22, (rnd() - 0.25) * h * 0.2, Math.sin(a) * h * 0.22));
    b.post(top.clone().lerp(V(x, G, z), 0.25), c, h * 0.013, h * 0.006, bark, 5);
    heads.push([c, r]);
  }
  for (let i = 0; i < leaves; i++) {
    const [c, r] = heads[Math.floor(rnd() * heads.length)];
    const d = V(rnd() - 0.5, rnd() - 0.42, rnd() - 0.5).normalize();
    const p = c.clone().addScaledVector(d, r * (0.62 + 0.42 * rnd()));
    const s = h * (0.009 + rnd() * 0.008);
    const u = V(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5).normalize();
    const v = u.clone().cross(d).normalize();
    b.leaf(p, u.multiplyScalar(s * 1.5), v.multiplyScalar(s * 0.8), d.clone().lerp(V(0, 1, 0), 0.25).normalize(), leaf);
  }
  // A dark heart, so that the sky does not show through.
  for (const [c, r] of heads) b.add(lump(r * 0.72, 0.9, 0.12, rnd() * 9, 2), leaf, at(c.x, c.y, c.z));
}

function pine(b: Builder, x: number, y: number, z: number, h: number, bark: number, leaf: number, rnd: () => number) {
  b.post(V(x, y - 1, z), V(x, y + h, z), h * 0.03, h * 0.004, bark, 7);
  for (let i = 0; i < 9; i++) {
    const t = i / 9;
    const g = new THREE.ConeGeometry(h * 0.2 * (1 - t) + h * 0.03, h * 0.17, 13, 1, true);
    const p = g.getAttribute('position');
    for (let k = 0; k < p.count; k++) if (p.getY(k) < 0) p.setXYZ(k, p.getX(k) * (0.8 + rnd() * 0.45), p.getY(k) - rnd() * h * 0.02, p.getZ(k) * (0.8 + rnd() * 0.45));
    g.computeVertexNormals();
    b.add(g, leaf, at(x, y + h * (0.2 + t * 0.78), z));
  }
}

function grassBlades(b: Builder, mat: number, n: number, rnd: () => number, ok: (x: number, z: number) => boolean) {
  for (let i = 0; i < n; i++) {
    const a = rnd() * Math.PI * 2;
    const r = 5 + Math.sqrt(rnd()) * 40;
    const [x, z] = [Math.cos(a) * r, Math.sin(a) * r];
    if (!ok(x, z)) continue;
    const t = rnd() * Math.PI;
    const h = 0.35 + rnd() * 0.55;
    b.leaf(V(x, G + h * 0.7, z), V((rnd() - 0.5) * 0.4, h, (rnd() - 0.5) * 0.4), V(Math.cos(t) * 0.05, 0, Math.sin(t) * 0.05), V(0, 1, 0), mat);
  }
}

/** A round table on one foot, its top just under the board. */
function roundTable(b: Builder, r: number, top: number, leg: number) {
  b.turned([[0, -0.95], [r - 0.35, -0.95], [r - 0.08, -0.85], [r, -0.72], [r, -0.6], [r - 0.06, -0.52], [0, -0.52]], top, 0, 0, 0, 72);
  b.turned([[3.1, G], [3.1, G + 0.5], [2.5, G + 0.8], [1.2, G + 1.6], [0.85, G + 4], [1, G + 7.5], [2.6, -1.0], [0, -0.95]], leg, 0, 0, 0, 40);
}

function chair(b: Builder, z: number, seat: number, frame: number) {
  const s = Math.sign(z);
  b.box(5, 0.4, 4.6, 0, -4.8, z, seat);
  for (const x of [-2.2, 2.2]) {
    b.post(V(x, G, z - s * 2), V(x, -4.8, z - s * 2), 0.17, 0.2, frame);
    b.post(V(x, G, z + s * 2.2), V(x, 0.4, z + s * 2.9), 0.17, 0.2, frame);
  }
  for (const y of [-3.2, -1.7, -0.2]) b.box(4.4, 0.75, 0.22, 0, y, z + s * (2.55 + (y + 5) * 0.06), frame);
}

function bench(b: Builder, x: number, z: number, turn: number, wood: number, iron: number) {
  const m = new THREE.Matrix4().makeRotationY(turn).setPosition(x, 0, z);
  const put = (w: number, h: number, d: number, px: number, py: number, pz: number, mat: number) => b.add(new THREE.BoxGeometry(w, h, d), mat, m.clone().multiply(at(px, py, pz)));
  for (let i = 0; i < 4; i++) put(12, 0.22, 0.85, 0, G + 3.6, -1.6 + i * 1.0, wood);
  for (let i = 0; i < 3; i++) put(12, 0.85, 0.22, 0, G + 4.7 + i * 1.1, -2.1 - i * 0.12, wood);
  for (const s of [-4.8, 4.8]) {
    put(0.35, 3.6, 0.35, s, G + 1.8, 1.2, iron);
    put(0.35, 7.4, 0.35, s, G + 3.7, -2.2, iron);
    put(0.35, 0.3, 3.8, s, G + 3.4, -0.4, iron);
  }
}

const park: Place = {
  id: 'park',
  name: 'Park',
  sky: 0,
  sun: { dir: [-0.55, 0.78, -0.32], color: [9.5, 8.6, 7.2], size: 0.02 },
  lamps: [],
  exposure: 0.7,
  materials: [
    { color: '#4d7a2c', rough: 0.95, kind: 'grass' },
    { color: '#5b4632', rough: 0.95, kind: 'stone' },
    { color: '#4f8a2e', rough: 0.7, kind: 'leaves' },
    { color: '#a9a498', rough: 0.75, kind: 'stone' },
    { color: '#c9b795', rough: 0.95, kind: 'stone', scale: 0.6 },
    { color: '#8a5c34', rough: 0.55, kind: 'wood' },
    { color: '#1c1d1f', rough: 0.45, metal: 0.6 },
    { color: '#86a93d', rough: 0.7, kind: 'leaves' },
    { color: '#e0574f', rough: 0.7 },
    { color: '#f2d256', rough: 0.7 },
  ],
  build(b) {
    const [grass, bark, leaf, stone, path, wood, iron, light, red, yellow] = [...Array(10)].map((_, i) => OWN + i);
    const rnd = dice(11);
    const way = (x: number, z: number) => Math.abs(z + 24 + Math.sin(x * 0.05) * 5) < 4.2;
    ground(b, grass, 420, (x, z) => Math.max(0, Math.hypot(x, z) - 60) * 0.05 * (1 + Math.sin(x * 0.03) * Math.cos(z * 0.04)));
    const walk = new THREE.PlaneGeometry(400, 8.4, 120, 1).rotateX(-Math.PI / 2);
    const p = walk.getAttribute('position');
    for (let i = 0; i < p.count; i++) p.setXYZ(i, p.getX(i), G + 0.04 + Math.max(0, Math.abs(p.getX(i)) - 58) * 0.12, p.getZ(i) - 24 - Math.sin(p.getX(i) * 0.05) * 5);
    walk.computeVertexNormals();
    b.add(walk, path);
    roundTable(b, 7.6, stone, stone);
    for (const z of [-9.6, 9.6]) b.turned([[2, G], [2, G + 0.3], [1.5, G + 0.6], [1.4, G + 3.8], [2.4, G + 4.3], [2.5, G + 4.9], [2.3, G + 5.1], [0, G + 5.1]], stone, 0, 0, z, 32);
    bench(b, -11, -32, 0.16, wood, iron);
    bench(b, 24, -34, -0.22, wood, iron);
    const spots: [number, number, number][] = [[-30, -48, 34], [14, -43, 40], [34, -52, 36], [-58, -66, 44], [62, -70, 46], [-14, -88, 48], [30, -95, 50], [-46, 12, 34], [48, 6, 36], [-30, 52, 36], [28, 56, 38], [0, 74, 42], [-80, -20, 44], [84, -26, 44]];
    spots.forEach(([x, z, h], i) => tree(b, x, z, h, bark, i % 4 === 1 ? light : leaf, rnd, i < 3 ? 5600 : 2300));
    for (let i = 0; i < 22; i++) {
      const [x, z] = [(rnd() - 0.5) * 120, -40 - rnd() * 10];
      const r = 2 + rnd() * 2;
      const m = rnd() > 0.5 ? leaf : light;
      b.add(lump(r, 0.7, 0.16, rnd() * 9, 3), m, at(x, G + 1, z));
      for (let k = 0; k < 420; k++) {
        const d = V(rnd() - 0.5, rnd() * 0.6 - 0.08, rnd() - 0.5).normalize();
        const u = V(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5).normalize();
        b.leaf(V(x, G + 1, z).add(V(d.x, d.y * 0.72, d.z).multiplyScalar(r * (1 + rnd() * 0.16))), u.clone().multiplyScalar(0.34), u.clone().cross(d).normalize().multiplyScalar(0.18), d, m);
      }
    }
    grassBlades(b, grass, 9000, rnd, (x, z) => !way(x, z));
    for (let i = 0; i < 260; i++) {
      const [x, z] = [(rnd() - 0.5) * 90, -10 - rnd() * 34];
      if (way(x, z)) continue;
      const m = rnd() > 0.5 ? red : yellow;
      for (let k = 0; k < 3; k++) {
        const a = (k / 3) * Math.PI;
        b.leaf(V(x, G + 0.75, z), V(Math.cos(a) * 0.22, 0.03, Math.sin(a) * 0.22), V(-Math.sin(a) * 0.09, 0.03, Math.cos(a) * 0.09), V(0, 1, 0), m);
      }
    }
  },
};

const library: Place = {
  id: 'library',
  name: 'Library',
  sky: 3,
  sun: { dir: [0, 1, 0], color: [0, 0, 0], size: 0.01 },
  lamps: [
    // A tall window on the left, and the lamp over the table.
    { at: [-33.7, 6, -6], u: [0, 0, -7], v: [0, 9, 0], color: [9, 9.6, 10.5] },
    { at: [5, 15, -6], u: [2.3, 0, 0], v: [0, 0, 2.3], color: [46, 33, 19] },
  ],
  exposure: 1.45,
  materials: [
    { color: '#6b4226', rough: 0.35, kind: 'planks' },
    { color: '#4a2a17', rough: 0.4, kind: 'wood' },
    { color: '#ffffff', rough: 0.5, kind: 'books' },
    { color: '#6d6a52', rough: 0.9 },
    { color: '#6b1f1c', rough: 0.98, kind: 'rug' },
    { color: '#5c3319', rough: 0.22, kind: 'wood', scale: 0.5 },
    { color: '#b58a45', rough: 0.25, metal: 1 },
    { color: '#dfe9f5', rough: 0.4, glow: 5 },
    { color: '#ffcf8d', rough: 0.4, glow: 7 },
    { color: '#19402f', rough: 0.3 },
    { color: '#5a2418', rough: 0.45 },
  ],
  build(b) {
    const [floor, dark, books, wall, rug, table, brass, pane, bulb, shade, leather] = [...Array(11)].map((_, i) => OWN + i);
    b.box(72, 0.5, 72, 0, G - 0.25, 0, floor);
    b.box(30, 0.12, 24, 0, G + 0.06, 0, rug);
    b.box(72, 0.5, 72, 0, 24, 0, dark);
    b.box(72, 36, 1, 0, 7, -36, wall);
    b.box(72, 36, 1, 0, 7, 36, wall);
    b.box(1, 36, 72, 36, 7, 0, wall);
    // The left wall is built around the window.
    b.box(1, 36, 23, -36, 7, -24.5, wall);
    b.box(1, 36, 35, -36, 7, 18.5, wall);
    b.box(1, 7.4, 14, -36, -6.7, -6, wall);
    b.box(1, 9, 14, -36, 19.5, -6, wall);
    b.box(0.3, 18, 14, -34.6, 6, -6, pane);
    for (const z of [-13.2, -8.5, -3.5, 1.2]) b.box(0.7, 19, 0.45, -34.2, 6, z, dark);
    for (const y of [-3.2, 3, 9, 15.2]) b.box(0.7, 0.45, 14.8, -34.2, y, -6, dark);
    // Shelves of books along the back, the right and behind.
    const shelf = (x: number, z: number, turn: number, w: number) => {
      const m = new THREE.Matrix4().makeRotationY(turn).setPosition(x, 0, z);
      const put = (bw: number, h: number, d: number, px: number, py: number, pz: number, mat: number) => b.add(new THREE.BoxGeometry(bw, h, d), mat, m.clone().multiply(at(px, py, pz)));
      put(w, 30, 2.1, 0, 5, 0, books);
      for (let i = 0; i <= 11; i++) put(w + 0.4, 0.28, 3, 0, G + 0.6 + i * 2.6 - 0.2, 0.2, dark);
      for (let k = 0; k <= 4; k++) put(0.45, 31, 3.1, -w / 2 + (w * k) / 4, 5.2, 0.2, dark);
      put(w + 1.2, 1.1, 3.6, 0, 20.8, 0.2, dark);
    };
    shelf(0, -34, 0, 66);
    shelf(34, 0, -Math.PI / 2, 62);
    shelf(0, 34, Math.PI, 66);
    // The table, with its lamp.
    b.box(26, 0.55, 15.4, 0, -0.82, 0, table);
    b.box(23.5, 1.5, 13, 0, -1.8, 0, table);
    for (const x of [-11.4, 11.4]) for (const z of [-6.2, 6.2]) b.turned([[0.5, G], [0.65, G + 0.6], [0.45, G + 1.2], [0.75, G + 5], [0.6, G + 7], [0.8, G + 8]], table, x, 0, z, 20);
    b.turned([[1.35, -0.54], [1.35, -0.4], [0.5, -0.2], [0.2, 0.2], [0.17, 4.4], [0.3, 4.6], [0, 4.7]], brass, 9.6, 0, -4.8, 28);
    b.turned([[2.1, 4.2], [2.0, 4.7], [1.2, 5.6], [0.5, 5.9], [0, 5.95]], shade, 9.6, 0, -4.8, 36);
    b.add(new THREE.SphereGeometry(0.55, 16, 12), bulb, at(9.6, 4.35, -4.8));
    // The lamp above.
    b.post(V(5, 24, -6), V(5, 17, -6), 0.08, 0.08, brass);
    b.turned([[3.4, 15.2], [2.6, 16.4], [0.6, 17.2], [0, 17.2]], shade, 5, 0, -6, 40);
    b.add(new THREE.SphereGeometry(0.8, 16, 12), bulb, at(5, 15.9, -6));
    chair(b, -9.9, leather, dark);
    chair(b, 9.9, leather, dark);
    // Some books lying about.
    const rnd = dice(5);
    for (let i = 0; i < 4; i++) b.box(2.9 - i * 0.15, 0.42, 2.1, -9.8, -0.33 + i * 0.42, -4.6, [leather, shade, dark, rug][i], rnd() * 0.5);
  },
};

const beach: Place = {
  id: 'beach',
  name: 'Beach at sunset',
  sky: 1,
  sun: { dir: [0.42, 0.2, -0.88], color: [13, 6.4, 2.6], size: 0.035 },
  lamps: [],
  exposure: 0.85,
  materials: [
    { color: '#d9b98a', rough: 0.95, kind: 'sand' },
    { color: '#0c3a49', rough: 0.06, kind: 'water' },
    { color: '#6f5338', rough: 0.9, kind: 'stone' },
    { color: '#3f6b2a', rough: 0.55, kind: 'leaves' },
    { color: '#9b6a40', rough: 0.5, kind: 'planks', scale: 1.4 },
    { color: '#54504c', rough: 0.85, kind: 'stone', scale: 0.5 },
    { color: '#f3eee3', rough: 0.8 },
    { color: '#c23b2e', rough: 0.8 },
  ],
  build(b) {
    const [sand, water, bark, leaf, deck, rock, white, red] = [...Array(8)].map((_, i) => OWN + i);
    const rnd = dice(23);
    ground(b, sand, 260, (x, z) => (z < -14 ? -(-z - 14) * 0.09 : 0) + Math.sin(x * 0.11) * Math.cos(z * 0.13) * 0.5 + (z > 30 ? (z - 30) * 0.12 : 0), 110);
    b.add(new THREE.PlaneGeometry(2400, 1200, 1, 1).rotateX(-Math.PI / 2), water, at(0, G - 1.6, -620));
    b.add(new THREE.PlaneGeometry(60, 3, 40, 1).rotateX(-Math.PI / 2), white, at(-500, G - 1.55, -31));
    b.box(17, 0.45, 13.5, 0, -0.76, 0, deck);
    for (const x of [-6.8, 6.8]) for (const z of [-5, 5]) b.box(0.8, 9.2, 0.8, x, G + 4.5, z, deck);
    for (const z of [-9.9, 10.9]) chair(b, z, deck, deck);
    const palm = (x: number, z: number, h: number, lean: number) => {
      let p = V(x, G - 0.5, z);
      for (let i = 0; i < 9; i++) {
        const q = p.clone().add(V(lean * (i / 9) * 1.6, h / 9, (i / 9) * 0.6));
        b.post(p, q, 0.95 - i * 0.05, 0.8 - i * 0.05, bark, 9);
        p = q;
      }
      for (let i = 0; i < 13; i++) {
        const a = (i / 13) * Math.PI * 2 + rnd() * 0.3;
        const l = 11 + rnd() * 4;
        const lift = 0.5 + rnd() * 0.5;
        for (let k = 0; k < 34; k++) {
          const t = k / 34;
          const c = p.clone().add(V(Math.cos(a) * l * t, lift * 6 * t - 11 * t * t, Math.sin(a) * l * t));
          const out = V(Math.cos(a), lift - 2 * t, Math.sin(a)).normalize();
          for (const s of [-1, 1]) {
            const side = V(-Math.sin(a) * s, -0.45, Math.cos(a) * s).addScaledVector(out, 0.5).normalize();
            const w = 2.6 * Math.sin(Math.PI * Math.min(1, t + 0.12)) + 0.2;
            b.leaf(c.clone().addScaledVector(side, w * 0.5), side.clone().multiplyScalar(w * 0.55), out.clone().multiplyScalar(0.17), V(0, 1, 0), leaf);
          }
        }
      }
    };
    palm(-14, -25, 34, -1.4);
    palm(-38, -4, 30, 1.2);
    palm(38, -10, 32, 1.7);
    palm(30, 34, 30, -1);
    for (let i = 0; i < 16; i++) b.add(lump(1.5 + rnd() * 4, 0.6, 0.2, rnd() * 9, 3), rock, at(22 + rnd() * 34, G - 1.4, -34 - rnd() * 22));
    for (let i = 0; i < 9; i++) b.add(lump(1.2 + rnd() * 2.6, 0.62, 0.2, rnd() * 9, 3), rock, at(5 + rnd() * 13, G - 1.5, -33 - rnd() * 12));
    // A parasol, folded back, and a towel.
    b.post(V(-17, G, -13), V(-15.6, 7, -14), 0.16, 0.13, white);
    for (let i = 0; i < 10; i++) b.add(new THREE.ConeGeometry(7.4, 2.8, 3, 1, true, (i / 10) * Math.PI * 2, Math.PI / 5), i % 2 ? red : white, new THREE.Matrix4().makeRotationX(-0.12).setPosition(-15.6, 6.6, -14));
    b.box(5, 0.1, 9.5, -17, G + 0.3, -6, red, 0.2);
  },
};

const roof: Place = {
  id: 'roof',
  name: 'City roof at night',
  sky: 2,
  sun: { dir: [0.5, 0.6, -0.62], color: [0.16, 0.2, 0.32], size: 0.02 },
  lamps: [{ at: [-3.5, 13, -5.5], u: [1.7, 0, 0], v: [0, 0, 1.7], color: [46, 30, 15] }],
  exposure: 1.05,
  materials: [
    { color: '#3a3b42', rough: 0.35, glow: 1.6, kind: 'windows' },
    { color: '#6b4a30', rough: 0.45, kind: 'planks' },
    { color: '#7a7672', rough: 0.85, kind: 'stone' },
    { color: '#1b1c1f', rough: 0.35, metal: 0.8 },
    { color: '#ffb765', rough: 0.4, glow: 9 },
    { color: '#28241f', rough: 0.12, kind: 'marble' },
    { color: '#2f5a2b', rough: 0.7, kind: 'leaves' },
    { color: '#8a4a30', rough: 0.8 },
    { color: '#3b4252', rough: 0.9 },
  ],
  build(b) {
    const [city, deck, stone, iron, bulb, table, leaf, pot, cloth] = [...Array(9)].map((_, i) => OWN + i);
    const rnd = dice(41);
    b.box(56, 1, 52, 0, G - 0.5, 0, deck);
    for (const [w, d, x, z] of [[57, 1.2, 0, -26], [57, 1.2, 0, 26], [1.2, 52, -28, 0], [1.2, 52, 28, 0]]) b.box(w, 3.2, d, x, G + 1.6, z, stone);
    // The city, higher the farther it is from here.
    for (let i = 0; i < 190; i++) {
      const a = rnd() * Math.PI * 2;
      const r = 62 + rnd() * 330;
      const w = 13 + rnd() * 17;
      const h = 45 + rnd() * rnd() * 130 + r * 0.05;
      const foot = -110;
      b.box(w, h, 13 + rnd() * 17, Math.cos(a) * r, foot + h / 2, Math.sin(a) * r, city, Math.floor(rnd() * 2) * 0.0);
    }
    b.box(1500, 1, 1500, 0, -111, 0, iron);
    roundTable(b, 7.4, table, iron);
    chair(b, -9.9, cloth, iron);
    chair(b, 9.9, cloth, iron);
    // The lamp on its post, and lights on strings.
    b.post(V(-16, G, -14), V(-16, 16.5, -14), 0.28, 0.2, iron);
    b.post(V(-16, 16.4, -14), V(-3.5, 15.6, -5.5), 0.16, 0.12, iron);
    b.turned([[2.3, 13.2], [1.7, 14.6], [0.3, 15.6], [0, 15.6]], iron, -3.5, 0, -5.5, 32);
    b.add(new THREE.SphereGeometry(0.75, 14, 10), bulb, at(-3.5, 13.9, -5.5));
    const string = (p: THREE.Vector3, q: THREE.Vector3, n: number) => {
      let was = p;
      for (let i = 1; i <= n; i++) {
        const t = i / n;
        const c = p.clone().lerp(q, t).add(V(0, -Math.sin(Math.PI * t) * 3.2, 0));
        b.post(was, c, 0.05, 0.05, iron, 4);
        if (i < n) b.add(new THREE.SphereGeometry(0.3, 10, 8), bulb, at(c.x, c.y - 0.35, c.z));
        was = c;
      }
    };
    for (const [x, z] of [[-27, -25], [27, -25], [27, 25], [-27, 25]]) b.post(V(x, G, z), V(x, 7.5, z), 0.2, 0.2, iron);
    string(V(-27, 7, -25), V(0, 7.5, -25), 10);
    string(V(0, 7.5, -25), V(27, 7, -25), 10);
    string(V(27, 7, -25), V(27, 7, 25), 16);
    string(V(-27, 7, -25), V(-27, 7, 25), 16);
    for (const [x, z] of [[-24, -22], [-16.5, -22.6], [14, -22.5], [23.5, -21.5], [24, 10], [-24, 14]]) {
      b.turned([[1.5, G], [2.1, G + 3], [2.3, G + 3.2], [2, G + 3.2], [0, G + 2.9]], pot, x, 0, z, 24);
      const r = 2.6 + rnd();
      for (let i = 0; i < 700; i++) {
        const d = V(rnd() - 0.5, rnd() - 0.3, rnd() - 0.5).normalize();
        const p = V(x, G + 5.4, z).addScaledVector(d, r * (0.5 + 0.5 * rnd()));
        const u = V(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5).normalize();
        b.leaf(p, u.clone().multiplyScalar(0.42), u.clone().cross(d).normalize().multiplyScalar(0.2), d, leaf);
      }
    }
  },
};

const lake: Place = {
  id: 'lake',
  name: 'Mountain lake',
  sky: 4,
  sun: { dir: [-0.5, 0.6, -0.36], color: [8.8, 8.3, 7.4], size: 0.02 },
  lamps: [],
  exposure: 0.6,
  materials: [
    { color: '#eef3f8', rough: 0.9, kind: 'snow' },
    { color: '#0d3f4d', rough: 0.05, kind: 'water', scale: 0.7 },
    { color: '#4d3827', rough: 0.9, kind: 'stone' },
    { color: '#234a2b', rough: 0.85, kind: 'leaves' },
    { color: '#94714d', rough: 0.6, kind: 'planks', scale: 1.1 },
    { color: '#7d7f7e', rough: 0.9, kind: 'stone', scale: 0.4 },
    { color: '#a7462f', rough: 0.6 },
    { color: '#55703a', rough: 0.95, kind: 'grass' },
  ],
  build(b) {
    const [snow, water, bark, leaf, deck, rock, boat, shore] = [...Array(8)].map((_, i) => OWN + i);
    const rnd = dice(77);
    b.add(new THREE.PlaneGeometry(1600, 1600, 1, 1).rotateX(-Math.PI / 2), water, at(0, G - 2.2, 0));
    b.box(44, 0.5, 38, 0, G - 0.25, 4, deck);
    for (const x of [-21, -7, 7, 21]) for (const z of [-14, 4, 22]) b.post(V(x, G - 6, z), V(x, G + (z < 0 || Math.abs(x) > 20 ? 2 : -0.3), z), 0.55, 0.55, bark);
    b.box(17, 0.45, 13.5, 0, -0.76, 0, deck);
    for (const x of [-6.8, 6.8]) for (const z of [-5, 5]) b.box(0.8, 9.2, 0.8, x, G + 4.5, z, deck);
    for (const z of [-9.9, 10.9]) chair(b, z, deck, deck);
    // The mountains around the water.
    const ridge = (r0: number, r1: number, height: number, mat: number, seed: number, n: number) => {
      const g = new THREE.PlaneGeometry(1, 1, n, 22);
      const p = g.getAttribute('position');
      for (let i = 0; i < p.count; i++) {
        const a = (p.getX(i) + 0.5) * Math.PI * 2;
        const t = p.getY(i) + 0.5;
        const r = r0 + (r1 - r0) * t;
        const [x, z] = [Math.cos(a) * r, Math.sin(a) * r];
        let h = 0;
        let amp = 1;
        let f = 0.012;
        for (let o = 0; o < 5; o++) {
          h += amp * (1 - Math.abs(Math.sin(x * f + seed + o * 1.7) + Math.sin(z * f * 1.13 + seed * 2 + o)) * 0.5);
          amp *= 0.48;
          f *= 2.1;
        }
        p.setXYZ(i, x, G - 4 + Math.pow(t, 1.25) * height * (0.25 + h * 0.5), z);
      }
      g.computeVertexNormals();
      b.add(g, mat);
    };
    ridge(150, 215, 13, shore, 2, 150);
    ridge(200, 620, 190, snow, 1.3, 220);
    for (let i = 0; i < 150; i++) {
      const a = rnd() * Math.PI * 2;
      const r = 158 + rnd() * 45;
      pine(b, Math.cos(a) * r, G - 1 + (r - 158) * 0.1, Math.sin(a) * r, 15 + rnd() * 13, bark, leaf, rnd);
    }
    for (let i = 0; i < 14; i++) b.add(lump(1.6 + rnd() * 3, 0.55, 0.2, rnd() * 9, 3), rock, at(-46 + rnd() * 18, G - 2.4, -24 + rnd() * 30));
    // Two wooded points reach into the water behind the board.
    for (const [cx, cz, n] of [[-30, -56, 15], [31, -66, 17]]) {
      const isle = lump(1, 1, 0.12, cx, 4);
      b.add(isle, shore, new THREE.Matrix4().makeScale(24, 3.4, 13).setPosition(cx, G - 2.6, cz));
      for (let i = 0; i < n; i++) {
        const [a, r] = [rnd() * Math.PI * 2, Math.sqrt(rnd())];
        pine(b, cx + Math.cos(a) * r * 18, G - 1.2, cz + Math.sin(a) * r * 8, 11 + rnd() * 11, bark, leaf, rnd);
      }
      for (let i = 0; i < 9; i++) b.add(lump(0.9 + rnd() * 1.8, 0.6, 0.2, rnd() * 9, 3), rock, at(cx + (rnd() - 0.5) * 40, G - 2.3, cz + 10 + rnd() * 4));
    }
    // A rowing boat tied to the landing.
    const hull = new THREE.SphereGeometry(1, 24, 12, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2);
    b.add(hull, boat, new THREE.Matrix4().makeRotationY(0.5).multiply(new THREE.Matrix4().makeScale(9, 2.6, 2.9)).setPosition(9, G - 0.5, -30));
    b.box(5, 0.25, 1.2, 9, G - 0.7, -30, deck, 0.5 + Math.PI / 2);
  },
};

export const PLACES: Record<PlaceId, Place> = { park, library, beach, roof, lake };
