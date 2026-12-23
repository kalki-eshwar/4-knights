// The people who can sit across the 3D board: their bodies, faces and
// clothes, all made by code. Shapes are written as distances (how far a place
// is from the surface), which lets a nose grow out of a face without a seam,
// and turned into triangles. Every corner knows which bones move it; what the
// bones do is in `player.ts`.
//
// A person sits at the origin and looks along +z; up is +y. Their right hand
// is at -x. A square of the board is 1 wide, so a head is about 4 high.

import * as THREE from 'three';
import { surface } from './shapes';

export type PersonId = 'turk' | 'kofi' | 'arjun' | 'betty' | 'daisy';

// --- Bones -------------------------------------------------------------

export const BONES = ['hips', 'spine', 'chest', 'neck', 'head', 'jaw', 'browL', 'browR', 'mouthL', 'mouthR', 'cheekL', 'cheekR', 'lidL', 'lidR', 'underL', 'underR', 'eyeL', 'eyeR', 'gearA', 'gearB', 'gearC'] as const;
export const ARM = ['shoulder', 'upper', 'fore', 'hand', 'thumb1', 'thumb2', 'index1', 'index2', 'middle1', 'middle2', 'ring1', 'ring2', 'little1', 'little2'] as const;
export type Bone = (typeof BONES)[number];
export type ArmBone = (typeof ARM)[number];
const B = Object.fromEntries(BONES.map((b, i) => [b, i])) as Record<Bone, number>;
export const boneOf = (b: Bone) => B[b];
/** The number of a bone of an arm; `s` is -1 for the right arm, 1 for the left. */
export const armBone = (s: number, b: ArmBone) => BONES.length + (s < 0 ? 0 : ARM.length) + ARM.indexOf(b);
export const BONE_COUNT = BONES.length + 2 * ARM.length;

const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

/** Where things are while nothing is bent. */
export const REST = {
  spine: V(0, -3.4, -0.3),
  chest: V(0, 1.3, -0.35),
  neck: V(0, 6.3, -0.3),
  head: V(0, 7.7, -0.05),
  /** The middle of the head, from which the face is measured. */
  face: V(0, 9.5, 0),
  eye: V(0.68, 0.06, 1.27),
  shoulder: V(3.0, 5.6, -0.2),
  elbow: V(4.2, 1.3, 1.2),
  wrist: V(3.7, 1.4, 5.8),
};
export const UPPER = REST.shoulder.distanceTo(REST.elbow);
export const FORE = REST.elbow.distanceTo(REST.wrist);

/** The fingers of a right hand, from the wrist: +z to the finger tips, -y out of the palm, +x to the thumb. */
export const FINGERS: { name: 'thumb' | 'index' | 'middle' | 'ring' | 'little'; at: THREE.Vector3; dir: THREE.Vector3; long: [number, number]; r: [number, number, number] }[] = [
  { name: 'thumb', at: V(0.5, -0.12, 0.45), dir: V(0.66, -0.22, 0.72).normalize(), long: [0.78, 0.62], r: [0.27, 0.22, 0.17] },
  { name: 'index', at: V(0.56, 0.02, 1.5), dir: V(0.07, 0, 1).normalize(), long: [0.8, 0.66], r: [0.215, 0.19, 0.15] },
  { name: 'middle', at: V(0.17, 0.05, 1.58), dir: V(0.01, 0, 1).normalize(), long: [0.88, 0.7], r: [0.215, 0.19, 0.15] },
  { name: 'ring', at: V(-0.22, 0.02, 1.52), dir: V(-0.05, 0, 1).normalize(), long: [0.82, 0.66], r: [0.205, 0.18, 0.145] },
  { name: 'little', at: V(-0.58, -0.04, 1.36), dir: V(-0.12, 0, 1).normalize(), long: [0.66, 0.54], r: [0.18, 0.16, 0.125] },
];

// --- Distances ---------------------------------------------------------

const { abs, max, min, sqrt, hypot, sin, cos } = Math;
const ball = (x: number, y: number, z: number, cx: number, cy: number, cz: number, r: number) => sqrt((x - cx) ** 2 + (y - cy) ** 2 + (z - cz) ** 2) - r;
function egg(x: number, y: number, z: number, cx: number, cy: number, cz: number, rx: number, ry: number, rz: number): number {
  const [a, b, c] = [(x - cx) / rx, (y - cy) / ry, (z - cz) / rz];
  const k = sqrt(a * a + b * b + c * c);
  const l = sqrt((a / rx) ** 2 + (b / ry) ** 2 + (c / rz) ** 2);
  return l < 1e-6 ? -min(rx, ry, rz) : (k * (k - 1)) / l;
}
/** A rod with round ends, `ra` thick at a and `rb` at b. */
function rod(x: number, y: number, z: number, ax: number, ay: number, az: number, bx: number, by: number, bz: number, ra: number, rb: number): number {
  const [ex, ey, ez, px, py, pz] = [bx - ax, by - ay, bz - az, x - ax, y - ay, z - az];
  const t = min(1, max(0, (px * ex + py * ey + pz * ez) / (ex * ex + ey * ey + ez * ez)));
  return sqrt((px - ex * t) ** 2 + (py - ey * t) ** 2 + (pz - ez * t) ** 2) - ra - (rb - ra) * t;
}
/** Together, with a soft seam `k` wide. */
const join = (a: number, b: number, k: number) => {
  const h = max(k - abs(a - b), 0) / k;
  return min(a, b) - h * h * k * 0.25;
};
/** Only where both are. */
const both = (a: number, b: number, k: number) => -join(-a, -b, k);
const step = (a: number, b: number, x: number) => {
  const t = min(1, max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const near = (x: number, y: number, z: number, cx: number, cy: number, cz: number, r: number) => Math.exp(-((x - cx) ** 2 + (y - cy) ** 2 + (z - cz) ** 2) / (r * r));

type Field = (x: number, y: number, z: number) => number;
type Rgb = [number, number, number];
type Paint = (x: number, y: number, z: number) => Rgb;
type Pull = [bone: number, weight: number][];
type Pulls = (x: number, y: number, z: number) => Pull;

const hex = (c: string): Rgb => new THREE.Color(c).toArray() as Rgb;
const blend = (a: Rgb, b: Rgb, t: number): Rgb => [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)];

// --- What a person is made of ------------------------------------------

/** What the shader does with a surface. */
export const STUFF = { plain: 0, skin: 1, knit: 2, cloth: 3, hair: 4, print: 5, wood: 6, brocade: 7 } as const;
interface Stuff {
  kind: keyof typeof STUFF;
  rough: number;
  metal?: number;
}

/** Gathers the parts of a person into one shape with bones. */
class Sculptor {
  private pos: number[] = [];
  private nor: number[] = [];
  private col: number[] = [];
  private stuff: number[] = [];
  private bone: number[] = [];
  private pull: number[] = [];
  private idx: number[] = [];

  /** `coarse` over 1 makes larger triangles, for small devices. */
  constructor(readonly coarse = 1) {}

  add(g: THREE.BufferGeometry, s: Stuff, paint: Paint, pulls: Pulls): this {
    const first = this.pos.length / 3;
    const p = g.getAttribute('position');
    const n = g.getAttribute('normal');
    for (let i = 0; i < p.count; i++) {
      const [x, y, z] = [p.getX(i), p.getY(i), p.getZ(i)];
      this.pos.push(x, y, z);
      this.nor.push(n.getX(i), n.getY(i), n.getZ(i));
      this.col.push(...paint(x, y, z));
      this.stuff.push(STUFF[s.kind], s.rough, s.metal ?? 0);
      // The four strongest, adding up to one.
      const w = pulls(x, y, z)
        .filter((q) => q[1] > 0.002)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 4);
      const sum = w.reduce((k, q) => k + q[1], 0) || 1;
      for (let k = 0; k < 4; k++) {
        this.bone.push(w[k]?.[0] ?? 0);
        this.pull.push((w[k]?.[1] ?? 0) / sum);
      }
    }
    if (g.index) for (let i = 0; i < g.index.count; i++) this.idx.push(first + g.index.getX(i));
    else for (let i = 0; i < p.count; i++) this.idx.push(first + i);
    g.dispose();
    return this;
  }

  field(f: Field, lo: number[], hi: number[], size: number, s: Stuff, paint: Paint, pulls: Pulls): this {
    return this.add(surface(f, lo, hi, size * this.coarse, true), s, paint, pulls);
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(this.pos), 3));
    g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(this.nor), 3));
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(this.col), 3));
    g.setAttribute('stuff', new THREE.BufferAttribute(new Float32Array(this.stuff), 3));
    g.setAttribute('skinIndex', new THREE.BufferAttribute(new Uint16Array(this.bone), 4));
    g.setAttribute('skinWeight', new THREE.BufferAttribute(new Float32Array(this.pull), 4));
    g.setIndex(this.idx);
    return g;
  }
}

const only = (b: number): Pulls => () => [[b, 1]];
const plain = (c: string): Paint => {
  const v = hex(c);
  return () => v;
};

// --- The face -----------------------------------------------------------

interface Face {
  jaw: number;
  chin: number;
  cheek: number;
  nose: number;
  noseLong: number;
  lips: number;
  brow: number;
  ear: number;
  /** How deep the lines of age are. */
  age: number;
  skin: string;
  /** The redder skin of cheeks, nose and ears. */
  warm: string;
  mouth: string;
  iris: string;
  /** How large the eyes are. */
  eye?: number;
  /** 1 for a child: a short chin, a small upturned nose, a mouth nearer to it. */
  young?: number;
  painted?: boolean;
}

const FY = REST.face.y;

function faceField(f: Face): Field {
  const kid = f.young ?? 0;
  return (x0, y0, z) => {
    const x = abs(x0);
    const y = y0 - FY;
    let d = egg(x, y, z, 0, 0.62, -0.3, 1.66, 1.7, 1.9);
    d = join(d, egg(x, y, z, 0, -0.68 + 0.08 * kid, 0.34, 1.3 * f.jaw, 1.5 - 0.17 * kid, 1.4), 0.6);
    d = join(d, ball(x, y, z, 0, -1.84 + 0.2 * kid, 1.14, 0.4 * f.chin), 0.55);
    d = join(d, ball(x, y, z, 0.84, -0.52, 1.1, 0.5 * f.cheek), 0.45);
    d = join(d, rod(x, y, z, 0.12, 0.5, 1.6, 0.98, 0.46, 1.2, 0.19 * f.brow, 0.14 * f.brow), 0.3);
    // The hollows of the eyes, and room for the balls in them.
    d = both(d, -ball(x, y, z, 0.7, 0.05, 1.88 + 0.05 * kid, 0.36 - 0.06 * kid), 0.4);
    d = both(d, -ball(x, y, z, REST.eye.x, REST.eye.y, REST.eye.z, 0.425 * (f.eye ?? 1)), 0.05);
    // The nose.
    let n = rod(x, y, z, 0, 0.3, 1.6 - 0.08 * kid, 0, -0.36 * f.noseLong, 1.98 - 0.12 * kid, 0.13, 0.18 - 0.03 * kid);
    n = join(n, ball(x, y, z, 0, -0.46 * f.noseLong + 0.03 * kid, 2.03 - 0.06 * kid, 0.225 * f.nose), 0.16);
    n = join(n, ball(x, y, z, 0.21 * f.nose, -0.54 * f.noseLong, 1.84, 0.155 * f.nose), 0.12);
    n = both(n, -ball(x, y, z, 0.12 * f.nose, -0.7 * f.noseLong, 1.97, 0.075), 0.05);
    d = join(d, n, 0.2);
    // The mouth: its mound, the lips, and the line between them.
    d = join(d, egg(x, y, z, 0, -1.16, 1.4, 0.64, 0.44, 0.42), 0.35);
    let l = rod(x, y, z, 0, -1.08, 1.83, 0.5, -1.15, 1.6, 0.1 * f.lips, 0.045);
    l = min(l, rod(x, y, z, 0, -1.33, 1.8, 0.4, -1.23, 1.63, 0.12 * f.lips, 0.05));
    d = join(d, l, 0.09);
    d = both(d, -rod(x, y, z, 0, -1.2, 1.98, 0.55, -1.165, 1.68, 0.05, 0.03), 0.04);
    // The ears.
    let e = egg(x, y, z, 1.62, -0.05, -0.12, 0.2, 0.58 * f.ear, 0.4 * f.ear);
    e = both(e, -egg(x, y, z, 1.86, -0.02, 0.0, 0.2, 0.34 * f.ear, 0.2 * f.ear), 0.08);
    d = join(d, e, 0.12);
    if (f.age > 0) {
      // From the nose to the corners of the mouth, at the eyes, and over the brow.
      const fold = abs(rod(x, y, z, 0.32, -0.62, 1.85, 0.66, -1.22, 1.55, 0, 0));
      d += 0.055 * f.age * Math.exp(-((fold / 0.085) ** 2));
      const bag = abs(rod(x, y, z, 0.42, -0.42, 1.68, 0.98, -0.36, 1.32, 0, 0));
      d += 0.03 * f.age * Math.exp(-((bag / 0.07) ** 2));
      if (y > 0.7 && z > 0.8) d += 0.016 * f.age * sin(y * 21 + cos(x * 2.4) * 1.2) * step(0.75, 0.95, y) * step(1.75, 1.45, y);
      d += 0.014 * f.age * sin((y - (x - 1.1) * 0.8) * 34) * near(x, y, z, 1.22, 0.05, 1.05, 0.28);
    }
    if (f.painted) {
      // The cuts beside the mouth, where the jaw of a puppet moves.
      const cut = abs(x - 0.6) + (y > -1.12 ? 1 : 0);
      d += 0.05 * Math.exp(-((cut / 0.045) ** 2));
    }
    return d;
  };
}

function facePaint(f: Face): Paint {
  const [skin, warm, mouth, dark] = [hex(f.skin), hex(f.warm), hex(f.mouth), blend(hex(f.mouth), [0.01, 0.004, 0.004], 0.85)];
  const lip = (x: number, y: number, z: number) => min(rod(x, y, z, 0, -1.07, 1.86, 0.5, -1.15, 1.63, 0.13 * f.lips, 0.05), rod(x, y, z, 0, -1.34, 1.83, 0.4, -1.24, 1.65, 0.14 * f.lips, 0.05));
  return (x0, y0, z) => {
    const x = abs(x0);
    const y = y0 - FY;
    let c = skin;
    c = blend(c, warm, min(1, 0.75 * near(x, y, z, 0.86, -0.5, 1.5, 0.5) + 0.7 * near(x, y, z, 0, -0.46, 2.15, 0.34) + 0.6 * near(x, y, z, 1.75, 0, -0.1, 0.5) + 0.5 * (1 - (f.young ?? 0)) * near(x, y, z, 0.7, 0.02, 1.6, 0.42)) * (f.painted ? 0.8 : 1));
    c = blend(c, mouth, step(0.05, -0.02, lip(x, y, z)) * (z > 1.2 ? 1 : 0));
    // Dark between the lips, and in the nose.
    c = blend(c, dark, min(1, step(0.05, 0.0, rod(x, y, z, 0, -1.2, 1.85, 0.52, -1.165, 1.62, 0.02, 0.012)) + 0.8 * near(x, y, z, 0.12 * f.nose, -0.68 * f.noseLong, 1.95, 0.09)));
    return c;
  };
}

/** Which bones pull at a place of the face. */
const facePulls: Pulls = (x, y0, z) => {
  const y = y0 - FY;
  const out: Pull = [];
  let rest = 1;
  const pull = (b: Bone, w: number) => {
    const k = min(rest, w);
    if (k > 0.004) out.push([B[b], k]);
    rest -= k;
  };
  if (z > 0.6) {
    const s = x >= 0 ? 'L' : 'R';
    const a = abs(x);
    const inner = step(-0.22, 0.22, x);
    pull(`brow${s}`, 0.85 * near(a, y, z, 0.66, 0.56, 1.6, 0.42));
    // In the middle both corners pull a little.
    const corner = 0.95 * near(a, y * 1.15, z, 0.58, -1.17 * 1.15, 1.58, 0.4);
    pull('mouthL', corner * inner);
    pull('mouthR', corner * (1 - inner));
    pull(`cheek${s}`, 0.8 * near(a, y, z, 0.85, -0.55, 1.45, 0.45));
  }
  pull('jaw', step(-1.16, -1.3, y - max(0, 0.5 - z) * 1.4) * step(-0.3, 0.5, z));
  out.push([B.head, max(0, rest)]);
  return out;
};

/** Eyes with their lids: balls and shells that turn. */
function eyes(sc: Sculptor, f: Face) {
  const [white, iris, skin] = [hex(f.painted ? '#efe6d2' : '#ece7e0'), hex(f.iris), blend(hex(f.skin), hex(f.warm), f.young ? 0.12 : 0.45)];
  const rim = blend(skin, [0.02, 0.01, 0.008], 0.75);
  for (const s of [1, -1]) {
    const c = V(s * REST.eye.x, FY + REST.eye.y, REST.eye.z);
    const r = 0.375 * (f.eye ?? 1);
    // Rings around the look, so that the edges of iris and pupil are sharp.
    const rings: [number, Rgb][] = [[0, [0.004, 0.004, 0.004]], [0.2, [0.004, 0.004, 0.004]], [0.215, blend(iris, [1, 1, 1], 0.22)], [0.42, iris], [0.52, blend(iris, [0, 0, 0], 0.55)], [0.555, blend(white, iris, 0.35)], [0.61, white], [0.9, white], [1.4, blend(white, [0.6, 0.2, 0.15], 0.25)], [2, white], [Math.PI, white]];
    const pos: number[] = [];
    const nor: number[] = [];
    const col: Rgb[] = [];
    const idx: number[] = [];
    const n = 28;
    rings.forEach(([a, k], i) => {
      for (let j = 0; j <= n; j++) {
        const b = (j / n) * Math.PI * 2;
        const d = V(sin(a) * cos(b), sin(a) * sin(b), cos(a));
        // The cornea stands out a little.
        const bulge = r * (1 + 0.05 * step(0.6, 0, a));
        pos.push(c.x + d.x * bulge, c.y + d.y * bulge, c.z + d.z * bulge);
        nor.push(d.x, d.y, d.z);
        col.push(k);
        if (i && j) {
          const [p, q] = [i * (n + 1) + j, (i - 1) * (n + 1) + j];
          idx.push(q - 1, p - 1, p, q - 1, p, q);
        }
      }
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
    g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(nor), 3));
    g.setIndex(idx);
    let i = 0;
    sc.add(g, { kind: 'plain', rough: 0.07 }, () => col[i++], only(B[s > 0 ? 'eyeL' : 'eyeR']));
    // The lids: the edge of each is level, half shut; opening turns them away.
    for (const upper of [true, false]) {
      const shell = new THREE.SphereGeometry(0.425 * (f.eye ?? 1), 32, 14, 0, Math.PI * 2, upper ? 0 : Math.PI / 2, Math.PI / 2);
      shell.translate(c.x, c.y, c.z);
      sc.add(shell, f.painted ? { kind: 'wood', rough: 0.3 } : { kind: 'skin', rough: 0.5 }, (_x, y, z) => (z > c.z + 0.1 && abs(y - c.y) < 0.045 ? (upper ? rim : blend(skin, rim, 0.35)) : skin), only(B[`${upper ? 'lid' : 'under'}${s > 0 ? 'L' : 'R'}` as Bone]));
    }
  }
}

function eyebrows(sc: Sculptor, color: string, thick: number, stuff: Stuff = { kind: 'hair', rough: 0.7 }, arch = 0.1) {
  const paint = plain(color);
  for (const s of [1, -1]) {
    sc.field(
      (x, y0, z) => {
        const [a, y] = [x * s, y0 - FY];
        let d = rod(a, y, z, 0.27, 0.57, 1.8, 0.74, 0.55 + arch, 1.68, 0.075 * thick, 0.085 * thick);
        d = join(d, rod(a, y, z, 0.74, 0.55 + arch, 1.68, 1.14, 0.44, 1.3, 0.085 * thick, 0.03), 0.06);
        return d + 0.018 * min(1, thick * thick) * sin(a * 52 + y * 30);
      },
      s > 0 ? [0.1, FY + 0.2, 1.1] : [-1.3, FY + 0.2, 1.1],
      s > 0 ? [1.3, FY + 0.85, 2.1] : [-0.1, FY + 0.85, 2.1],
      0.05,
      stuff,
      paint,
      only(B[s > 0 ? 'browL' : 'browR']),
    );
  }
}

function head(sc: Sculptor, f: Face, stuff: Stuff) {
  sc.field(faceField(f), [-2.05, FY - 2.5, -2.4], [2.05, FY + 2.5, 2.45], 0.052, stuff, facePaint(f), facePulls);
  eyes(sc, f);
  // The neck, from inside the collar to under the jaw.
  const n = 0.86 * (0.5 + 0.5 * f.jaw);
  sc.field(
    (x, y, z) => {
      let d = rod(x, y, z, 0, 5.4, -0.35, 0, 8.7, -0.15, n * 1.12, n);
      if (f.age > 0) d = join(d, rod(abs(x), y, z, 0.32, 5.9, 0.42, 0.7, 8.2, 0.1, 0.1, 0.12), 0.25);
      return d;
    },
    [-1.4, 4.6, -1.6],
    [1.4, 9.2, 1.3],
    0.12,
    stuff,
    plain(f.skin),
    (_x, y) => [
      [B.chest, step(6.6, 5.9, y)],
      [B.neck, step(5.9, 6.6, y) * step(8.3, 7.4, y)],
      [B.head, step(7.4, 8.3, y)],
    ],
  );
}

// --- Body, arms and hands -----------------------------------------------

const bodyPulls: Pulls = (x, y) => {
  const a = abs(x);
  const s = step(1.7, 3.4, a) * step(3.6, 5.2, y) * 0.6;
  const up = step(-0.6, 3.2, y);
  const down = step(-2.4, -4.4, y);
  return [
    [B.hips, down],
    [B.spine, (1 - down) * (1 - up)],
    [B.chest, up * (1 - s)],
    [armBone(x < 0 ? -1 : 1, 'shoulder'), up * s],
  ];
};

function torsoField(w: number, belly: number, extra = 0): Field {
  return (x0, y, z) => {
    const x = abs(x0);
    let d = egg(x, y, z, 0, 3.5, -0.2, 2.75 * w, 3, 1.75);
    d = join(d, rod(x, y, z, 0, 5.6, -0.3, 2.5 * w, 5.35, -0.25, 1.0, 0.95), 0.9);
    d = join(d, egg(x, y, z, 0, -0.9, 0.1, 2.55 * w, 3.6, 1.75 * belly), 1.4);
    d = join(d, rod(x, y, z, 0, 6.0, -0.35, 0, 6.7, -0.3, 1.15, 1.0), 0.7);
    d = both(d, -4.9 - y, 0.3);
    // Cloth hangs in soft folds.
    d += 0.05 * sin(x * 2.1 + y * 0.8 + sin(y * 0.9) * 1.4) * step(4.6, 1, y) + 0.03 * sin(y * 2.6 + x * 1.7 + z);
    return d - extra;
  };
}

function legs(sc: Sculptor, color: string, shoe: string, wide = 1) {
  sc.field(
    (x0, y, z) => {
      const x = abs(x0);
      let d = rod(x, y, z, 1.15, -4.1, 0, 1.7, -4.4, 5.1, 1.35 * wide, 1.0 * wide);
      d = join(d, rod(x, y, z, 1.7, -4.4, 5.1, 1.7, -8.9, 4.5, 0.95 * wide, 0.62 * wide), 0.5);
      return d + 0.04 * sin(z * 2.3 + y * 1.9);
    },
    [-3.4, -9.7, -1.8],
    [3.4, -2.4, 6.6],
    0.24,
    { kind: 'cloth', rough: 0.9 },
    plain(color),
    only(B.hips),
  );
  for (const s of [-1, 1]) sc.add(new THREE.SphereGeometry(1, 20, 12).scale(0.72, 0.5, 1.35).translate(s * 1.7, -9.55, 5.1), { kind: 'plain', rough: 0.4 }, plain(shoe), only(B.hips));
}

interface Sleeve {
  /** Where on the forearm it ends (1: at the wrist). */
  to: number;
  thick: number;
  /** How much wider it is at its end. */
  flare: number;
  stuff: Stuff;
  paint: Paint;
  cuff?: { stuff: Stuff; paint: Paint; thick: number };
}

const armAt = (s: number) => ({
  S: V(s * REST.shoulder.x, REST.shoulder.y, REST.shoulder.z),
  E: V(s * REST.elbow.x, REST.elbow.y, REST.elbow.z),
  W: V(s * REST.wrist.x, REST.wrist.y, REST.wrist.z),
});

/** How far along a line a place is, 0 at a and 1 at b. */
const along = (a: THREE.Vector3, b: THREE.Vector3, x: number, y: number, z: number) => ((x - a.x) * (b.x - a.x) + (y - a.y) * (b.y - a.y) + (z - a.z) * (b.z - a.z)) / a.distanceToSquared(b);

function armPulls(s: number): Pulls {
  const { S, E, W } = armAt(s);
  // At the elbow, the plane that halves the bend.
  const n = W.clone().sub(E).normalize().add(E.clone().sub(S).normalize()).normalize();
  return (x, y, z) => {
    const bend = (x - E.x) * n.x + (y - E.y) * n.y + (z - E.z) * n.z;
    const fore = step(-0.75, 0.75, bend);
    const top = step(0.16, -0.12, along(S, E, x, y, z)) * (1 - fore);
    return [
      [armBone(s, 'fore'), fore],
      [armBone(s, 'shoulder'), top],
      [armBone(s, 'upper'), max(0, 1 - fore - top)],
    ];
  };
}

function arms(sc: Sculptor, sl: Sleeve, skin: { stuff: Stuff; paint: Paint }, thin = 1) {
  for (const s of [-1, 1]) {
    const { S, E, W } = armAt(s);
    const C = E.clone().lerp(W, sl.to);
    const pulls = armPulls(s);
    const [lx, hx] = s < 0 ? [-6.4, -1.6] : [1.6, 6.4];
    const end = W.clone().sub(E).normalize();
    sc.field(
      (x, y, z) => {
        const t = along(E, W, x, y, z);
        let d = rod(x, y, z, S.x - s * 0.25, S.y - 0.3, S.z, E.x, E.y, E.z, 0.98 * sl.thick, 0.82 * sl.thick);
        d = join(d, rod(x, y, z, E.x, E.y, E.z, C.x, C.y, C.z, 0.82 * sl.thick, (0.62 + sl.flare) * sl.thick), 0.35);
        // It is cut straight, and hollow at the end.
        const cut = (x - C.x) * end.x + (y - C.y) * end.y + (z - C.z) * end.z;
        d = both(d, cut, 0.08);
        const wave = 0.5 + 0.5 * step(1.2, 0, abs(t));
        d += 0.032 * wave * sin(t * 21 + x * 2 + sin(y * 3) * 1.6) + 0.03 * sin(y * 3.1 + x * 2.3 + z);
        // Only there: the front of the upper arm may lie as far forward.
        return both(d, -max(d + 0.16, max(-cut - 0.5, ball(x, y, z, C.x, C.y, C.z, 0.85))), 0.05);
      },
      [lx, -0.6, -1.7],
      [hx, 7, 6.6],
      0.11,
      sl.stuff,
      sl.paint,
      pulls,
    );
    if (sl.cuff) {
      const k = sl.cuff;
      const q = new THREE.Quaternion().setFromUnitVectors(V(0, 0, 1), end);
      const r = (0.6 + sl.flare) * sl.thick;
      sc.add(new THREE.TorusGeometry(r, k.thick, 14, 36).applyQuaternion(q).translate(C.x, C.y, C.z), k.stuff, k.paint, only(armBone(s, 'fore')));
    }
    if (sl.to < 0.96) {
      sc.field(
        (x, y, z) => {
          const d = rod(x, y, z, E.x, E.y, E.z, W.x, W.y, W.z, 0.66 * thin, 0.42 * thin);
          // Only from inside the sleeve on.
          return both(d, (sl.to - 0.16 - along(E, W, x, y, z)) * FORE, 0.05);
        },
        [lx, 0, 0.2],
        [hx, 2.6, 6.6],
        0.11,
        skin.stuff,
        skin.paint,
        pulls,
      );
    }
  }
}

/** The hands. `f` is a right hand (see `FINGERS`); the left one is its mirror. */
function hands(sc: Sculptor, stuff: Stuff, colors: { skin: string; palm: string; nail: string }, plump: number, jointed = false, rings: { finger: number; color: string }[] = []) {
  const [skin, palm, nail] = [hex(colors.skin), hex(colors.palm), hex(colors.nail)];
  const parts = FINGERS.map((f) => {
    const mid = f.at.clone().addScaledVector(f.dir, f.long[0]);
    return { ...f, r: f.r.map((r) => r * plump) as [number, number, number], mid, tip: mid.clone().addScaledVector(f.dir, f.long[1]) };
  });
  const field: Field = (x, y, z) => {
    // The palm: flat, thicker at the ball of the thumb.
    let d = rod(x, y * 1.35, z, 0, 0, -0.75, 0, 0, 0.1, 0.42 * plump, 0.46 * plump);
    d = join(d, egg(x, y, z, -0.02, 0, 0.85, 0.8 * plump, 0.34 * plump, 0.95), 0.3);
    d = join(d, egg(x, y, z, 0.42, -0.14, 0.62, 0.36 * plump, 0.3 * plump, 0.6), 0.2);
    d = join(d, egg(x, y, z, -0.45, -0.1, 0.62, 0.3 * plump, 0.26 * plump, 0.65), 0.2);
    for (const f of parts) {
      let k = rod(x, y, z, f.at.x, f.at.y, f.at.z, f.mid.x, f.mid.y, f.mid.z, f.r[0], f.r[1]);
      k = min(k, rod(x, y, z, f.mid.x, f.mid.y, f.mid.z, f.tip.x, f.tip.y, f.tip.z, f.r[1], f.r[2]));
      if (jointed) k += 0.035 * Math.exp(-(((hypot(x - f.mid.x, y - f.mid.y, z - f.mid.z) - 0.03) / 0.2) ** 2));
      else k = join(k, ball(x, y, z, f.mid.x, f.mid.y + 0.03, f.mid.z, f.r[1] * 1.04), 0.06);
      d = join(d, k, f.name === 'thumb' ? 0.16 : 0.07);
    }
    return d;
  };
  const paint: Paint = (x, y, z) => {
    let c = blend(skin, palm, step(0.02, -0.22, y));
    for (const f of parts) {
      // A nail on the back of every tip.
      const p = f.tip.clone().addScaledVector(f.dir, -0.04);
      const up = f.name === 'thumb' ? V(0.5, 0.8, 0) : V(0, 1, 0);
      const q = p.addScaledVector(up, f.r[2] * 0.95);
      c = blend(c, nail, step(0.15, 0.1, hypot((x - q.x) * 1.1, (y - q.y) * 0.8, (z - q.z) * 0.8)));
      if (!jointed) c = blend(c, blend(skin, palm, 0.5), 0.35 * near(x, y, z, f.mid.x, f.mid.y + f.r[1], f.mid.z, 0.16));
    }
    return c;
  };
  const pulls = (s: number): Pulls => (x, y, z) => {
    let best = parts[0];
    let far = Infinity;
    for (const f of parts) {
      const d = min(rod(x, y, z, f.at.x, f.at.y, f.at.z, f.mid.x, f.mid.y, f.mid.z, f.r[0], f.r[1]), rod(x, y, z, f.mid.x, f.mid.y, f.mid.z, f.tip.x, f.tip.y, f.tip.z, f.r[1], f.r[2]));
      if (d < far) [far, best] = [d, f];
    }
    const t = (x - best.at.x) * best.dir.x + (y - best.at.y) * best.dir.y + (z - best.at.z) * best.dir.z;
    const one = step(-0.2, 0.16, t) * step(0.3, 0.05, far);
    const two = step(best.long[0] - 0.14, best.long[0] + 0.14, t) * one;
    // The skin behind the wrist stays with the arm, so that it bends softly.
    const back = step(0.12, -0.55, z);
    return [
      [armBone(s, 'fore'), back],
      [armBone(s, 'hand'), max(0, 1 - one - back)],
      [armBone(s, `${best.name}1` as ArmBone), one - two],
      [armBone(s, `${best.name}2` as ArmBone), two],
    ];
  };
  const place = (g: THREE.BufferGeometry, s: number) => {
    if (s > 0) {
      g.scale(-1, 1, 1);
      const i = g.index!;
      for (let k = 0; k < i.count; k += 3) {
        const a = i.getX(k);
        i.setX(k, i.getX(k + 1));
        i.setX(k + 1, a);
      }
    }
    return g.translate(s * REST.wrist.x, REST.wrist.y, REST.wrist.z);
  };
  // Back from where the hand is to the hand itself.
  const home = <T>(s: number, f: (x: number, y: number, z: number) => T) => (x: number, y: number, z: number) => f((x - s * REST.wrist.x) * -s, y - REST.wrist.y, z - REST.wrist.z);
  const made = surface(field, [-1.05, -0.62, -1.2], [1.6, 0.62, 3.4], 0.05 * sc.coarse, true);
  for (const s of [-1, 1]) {
    const g = made.clone();
    const n = g.getAttribute('normal') as THREE.BufferAttribute;
    if (s > 0) for (let i = 0; i < n.count; i++) n.setX(i, -n.getX(i));
    const was = n.clone();
    place(g, s);
    g.setAttribute('normal', was);
    sc.add(g, stuff, home(s, paint), home(s, pulls(s)));
    for (const r of s > 0 ? rings : []) {
      const f = parts[r.finger];
      const at = f.at.clone().addScaledVector(f.dir, f.long[0] * 0.5);
      const t = new THREE.TorusGeometry(f.r[0] * 1.02, 0.035, 10, 28).applyQuaternion(new THREE.Quaternion().setFromUnitVectors(V(0, 0, 1), f.dir));
      t.translate(-at.x + REST.wrist.x, at.y + REST.wrist.y, at.z + REST.wrist.z);
      sc.add(t, { kind: 'plain', rough: 0.2, metal: 1 }, plain(r.color), only(armBone(1, `${f.name}1` as ArmBone)));
    }
  }
  made.dispose();
}

const onHead = only(B.head);
const ring = (r: number, thick: number, at: THREE.Vector3, turn: THREE.Euler, sides = 40) => new THREE.TorusGeometry(r, thick, 12, sides).applyQuaternion(new THREE.Quaternion().setFromEuler(turn)).translate(at.x, at.y, at.z);
function wire(points: THREE.Vector3[], r: number, steps = 24) {
  return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points), steps, r, 10);
}

function glasses(sc: Sculptor, color: string, metal: boolean, r: number) {
  const s: Stuff = { kind: 'plain', rough: 0.22, metal: metal ? 1 : 0 };
  const paint = plain(color);
  const thick = metal ? 0.032 : 0.055;
  for (const k of [-1, 1]) {
    sc.add(ring(r, thick, V(k * 0.7, FY - 0.02, 1.96), new THREE.Euler(-0.08, k * 0.2, 0)).scale(1, 1, 1), s, paint, onHead);
    sc.add(wire([V(k * (0.66 + r), FY + 0.1, 1.86), V(k * 1.52, FY + 0.14, 1.3), V(k * 1.74, FY + 0.16, 0.2), V(k * 1.72, FY - 0.1, -0.4)], thick, 20), s, paint, onHead);
  }
  sc.add(wire([V(-0.28, FY + 0.1, 2.02), V(0, FY + 0.17, 2.08), V(0.28, FY + 0.1, 2.02)], thick, 10), s, paint, onHead);
}

/** Hair that stands off the skull by `off`, where `where` is below zero. */
function shell(face: Field, off: number, rough: Field, where: Field): Field {
  return (x, y, z) => both(face(x, y, z) - off + rough(x, y, z), where(x, y, z), 0.1);
}

// --- Who there is ------------------------------------------------------------

function turk(sc: Sculptor) {
  const f: Face = { jaw: 0.98, chin: 1.1, cheek: 0.95, nose: 1.0, noseLong: 1.12, lips: 0.85, brow: 1.15, ear: 1, age: 0.35, skin: '#c08a5c', warm: '#b5573c', mouth: '#8e2f27', iris: '#7a4a1e', painted: true };
  const wood: Stuff = { kind: 'wood', rough: 0.3 };
  const black: Stuff = { kind: 'hair', rough: 0.42 };
  const gold: Stuff = { kind: 'plain', rough: 0.24, metal: 1 };
  const face = faceField(f);
  head(sc, f, wood);
  eyebrows(sc, '#1a100b', 1.25, black, 0.16);
  // The moustache, waxed upwards, and a pointed beard.
  sc.field(
    (x0, y0, z) => {
      const [x, y] = [abs(x0), y0 - FY];
      let d = rod(x, y, z, 0.05, -0.92, 2.02, 0.55, -1.04, 1.9, 0.12, 0.13);
      d = join(d, rod(x, y, z, 0.55, -1.04, 1.9, 1.06, -0.86, 1.72, 0.13, 0.07), 0.1);
      d = join(d, rod(x, y, z, 1.06, -0.86, 1.72, 1.28, -0.5, 1.68, 0.07, 0.03), 0.08);
      return d + 0.012 * sin((y * 1.1 - x * 0.4) * 60);
    },
    [-1.45, FY - 1.35, 1.4],
    [1.45, FY - 0.35, 2.35],
    0.05,
    black,
    plain('#17100c'),
    (x, y) => [
      [B.head, 0.55],
      [x > 0 ? B.mouthL : B.mouthR, 0.45 * step(0.2, 0.6, abs(x)) * step(0, 1, 1 - abs(y - FY + 1))],
    ],
  );
  sc.field(
    (x, y0, z) => {
      const y = y0 - FY;
      let d = shell(face, 0.13, () => 0, (px, py, pz) => max(py - FY + 1.0 + 0.95 * step(0.55, 1.4, abs(px)) * -0.9, 0.35 - pz + step(0.6, 1.5, abs(px)) * 0.6, 0.27 - hypot(px * 0.6, py - FY + 1.18)))(x, y0, z);
      d = join(d, rod(x, y, z, 0, -1.9, 1.3, 0, -2.75, 1.55, 0.42, 0.06), 0.3);
      return d + 0.018 * sin(x * 44 + y * 9);
    },
    [-1.8, FY - 3, 0],
    [1.8, FY - 0.3, 2.3],
    0.06,
    black,
    plain('#17100c'),
    (_x, y) => [
      [B.jaw, 0.8 * step(-1.0, -1.5, y - FY)],
      [B.head, 1 - 0.8 * step(-1.0, -1.5, y - FY)],
    ],
  );
  // The turban: bands wound around, each a little askew.
  const cloth = hex('#ece2cd');
  const shade = hex('#cdbb98');
  sc.field(
    (x, y0, z) => {
      const y = y0 - FY;
      let d = egg(x, y, z, 0, 1.55, -0.35, 1.95, 1.35, 2.05);
      for (let i = 0; i < 6; i++) {
        const lean = 0.34 * (i % 2 ? 1 : -1) * (1 - i * 0.1);
        const h = 1.08 + i * 0.3 + lean * x * 0.42 - 0.12 * (z + 0.3) * (i < 3 ? -0.8 : 0.4);
        const r = 2.02 - i * i * 0.05;
        const t = hypot(hypot(x, (z + 0.35) * 0.95) - r, y - h) - 0.33;
        d = join(d, t, 0.07);
      }
      const front = 0.2 + 0.62 * step(-0.4, 1, z) - y;
      return both(d, front, 0.12);
    },
    [-2.6, FY + 0.1, -2.9],
    [2.6, FY + 3.4, 2.5],
    0.075,
    { kind: 'cloth', rough: 0.85 },
    (x, y, z) => blend(cloth, shade, 0.5 + 0.5 * sin(y * 9 + x * 2 + z)),
    onHead,
  );
  const jewel = V(0, FY + 1.62, 1.98);
  sc.add(new THREE.SphereGeometry(0.27, 20, 14).scale(1, 1.25, 0.6).translate(jewel.x, jewel.y, jewel.z), { kind: 'plain', rough: 0.05 }, plain('#7a0f1c'), onHead);
  sc.add(ring(0.32, 0.06, jewel, new THREE.Euler(0, 0, 0)).scale(1, 1, 1), gold, plain('#e2ab45'), onHead);
  // The feather over it.
  sc.field(
    (x, y0, z) => {
      const y = y0 - FY;
      const t = min(1, max(0, (y - 1.8) / 2.9));
      const bend = 1.9 + 0.35 * sin(t * 2) - t * t * 1.1;
      return hypot(max(0, abs(x) - 0.42 * sin(Math.PI * min(1, t * 0.86 + 0.14))), (z - bend) * 1) - 0.035 + (y > 4.7 || y < 1.75 ? 0.3 : 0);
    },
    [-0.7, FY + 1.6, 0.4],
    [0.7, FY + 5, 2.6],
    0.045,
    { kind: 'hair', rough: 0.9 },
    (x) => blend(hex('#f4efe4'), hex('#8fb7b3'), step(0.3, 0.02, abs(x))),
    onHead,
  );
  // A robe with a border of fur.
  const [robe, sash, fur] = [hex('#6d1420'), hex('#c4872c'), hex('#efe8da')];
  sc.field(torsoField(1.04, 1.02, 0.05), [-4.6, -5.2, -3], [4.6, 7.6, 3], 0.13, { kind: 'brocade', rough: 0.55 }, (_x, y) => (y < -1.4 && y > -2.8 ? sash : robe), bodyPulls);
  const torso = torsoField(1.04, 1.02, 0.05);
  sc.field(
    (x, y, z) => {
      const v = abs(abs(x) - 1.42 - max(0, y - 1.5) * 0.05) - 0.34;
      return both(abs(torso(x, y, z)) - 0.26 + 0.05 * sin(x * 17 + y * 5) * sin(y * 15 + z * 9), max(v, -z - 0.2 + (y > 5.8 ? 3 : 0), -2 - y), 0.16);
    },
    [-2.6, -2.2, -2],
    [2.6, 7.6, 3],
    0.085,
    { kind: 'cloth', rough: 1 },
    (x, y, z) => blend(fur, [0.02, 0.02, 0.02], step(0.93, 0.97, sin(x * 5.1 + y * 2.3) * sin(y * 3.7 - z * 2) * 0.5 + 0.5)),
    bodyPulls,
  );
  // The works show through a window in the chest.
  const m = V(0, 3.2, 1.72);
  const tilt = (g: THREE.BufferGeometry, x: number, y: number, z: number) => g.rotateX(-0.12).translate(m.x + x, m.y + y, m.z + z);
  sc.add(tilt(new THREE.CylinderGeometry(1.02, 1.02, 0.1, 40).rotateX(Math.PI / 2), 0, 0, -0.06), { kind: 'plain', rough: 0.6 }, plain('#0b0807'), only(B.chest));
  sc.add(tilt(new THREE.TorusGeometry(1.04, 0.11, 14, 48), 0, 0, 0.02), gold, plain('#d79c3c'), only(B.chest));
  for (const g of GEARS) {
    const s = new THREE.Shape();
    const n = g.teeth;
    for (let i = 0; i < n * 4; i++) {
      const a = ((i + 0.5) / (n * 4)) * Math.PI * 2;
      const r = g.r * (i % 4 < 2 ? 1.1 : 0.9);
      if (i) s.lineTo(cos(a) * r, sin(a) * r);
      else s.moveTo(cos(a) * r, sin(a) * r);
    }
    for (let i = 0; i < 4; i++) {
      const h = new THREE.Path();
      const a = (i / 4) * Math.PI * 2 + 0.4;
      h.absarc(cos(a) * g.r * 0.5, sin(a) * g.r * 0.5, g.r * 0.2, 0, Math.PI * 2, true);
      s.holes.push(h);
    }
    const e = new THREE.ExtrudeGeometry(s, { depth: 0.07, bevelEnabled: true, bevelSize: 0.012, bevelThickness: 0.012, bevelSegments: 1, curveSegments: 10 });
    sc.add(tilt(e, g.x, g.y, g.z), gold, plain(g.color), only(B[g.bone]));
  }
  const sleeve = hex('#6d1420');
  arms(sc, { to: 0.9, thick: 1.12, flare: 0.2, stuff: { kind: 'brocade', rough: 0.55 }, paint: () => sleeve, cuff: { stuff: { kind: 'cloth', rough: 1 }, paint: plain('#efe8da'), thick: 0.26 } }, { stuff: wood, paint: plain(f.skin) });
  hands(sc, wood, { skin: '#c08a5c', palm: '#b27a4d', nail: '#d8a679' }, 1.02, true);
  legs(sc, '#3a2a55', '#3b2413', 1.1);
}

/** The wheels in the chest of the Turk, and how they turn against each other. */
export const GEARS: { bone: 'gearA' | 'gearB' | 'gearC'; x: number; y: number; z: number; r: number; teeth: number; color: string }[] = [
  { bone: 'gearA', x: -0.28, y: 0.14, z: 0, r: 0.5, teeth: 16, color: '#d9a13f' },
  { bone: 'gearB', x: 0.42, y: -0.32, z: 0.02, r: 0.34, teeth: 11, color: '#c07a3a' },
  { bone: 'gearC', x: 0.4, y: 0.46, z: 0.05, r: 0.28, teeth: 9, color: '#d8d2c4' },
];

function kofi(sc: Sculptor) {
  const f: Face = { jaw: 1.0, chin: 1.0, cheek: 1.08, nose: 1.32, noseLong: 1.0, lips: 1.3, brow: 1.1, ear: 1.08, age: 1, skin: '#5a3521', warm: '#6e3a26', mouth: '#93503f', iris: '#6a3d1c' };
  const skin: Stuff = { kind: 'skin', rough: 0.46 };
  const white: Stuff = { kind: 'hair', rough: 0.85 };
  const face = faceField(f);
  head(sc, f, skin);
  eyebrows(sc, '#c9c4bb', 1.1, white, 0.06);
  // A short white beard, and what is left of the hair.
  const grain: Field = (x, y, z) => 0.03 * sin(x * 31 + y * 17) * sin(y * 29 - z * 23) + 0.02 * sin(z * 41 + x * 13);
  const beard = shell(face, 0.13, grain, (x0, y0, z) => {
    const [x, y] = [abs(x0), y0 - FY];
    const edge = y + 0.86 - 0.95 * step(0.62, 1.45, x) * step(1.3, 0.2, z);
    const lips = 0.29 - hypot(x * 0.5, y + 1.2);
    return max(edge, z < 0.1 ? 0.1 - z : -1, z > 1.3 ? lips : -1);
  });
  sc.field(beard, [-1.9, FY - 2.6, -0.3], [1.9, FY + 0.4, 2.4], 0.055, white, (x, y, z) => blend(hex('#d9d5cc'), hex('#8f8a82'), 0.5 + 0.5 * sin(x * 9 + z * 7 + y * 5)), (_x, y, z) => {
    const j = 0.9 * step(-1.2, -1.42, y - FY) * step(0, 0.7, z);
    return [
      [B.jaw, j],
      [B.head, 1 - j],
    ];
  });
  sc.field(
    (x0, y0, z) => {
      const [x, y] = [abs(x0), y0 - FY];
      return rod(x, y, z, 0.06, -0.86, 1.98, 0.56, -1.08, 1.76, 0.11, 0.08) + grain(x, y, z) * 0.7;
    },
    [-0.8, FY - 1.35, 1.4],
    [0.8, FY - 0.6, 2.3],
    0.05,
    white,
    plain('#d3cfc6'),
    (x) => [
      [B.head, 0.6],
      [x > 0 ? B.mouthL : B.mouthR, 0.4 * step(0.1, 0.5, abs(x))],
    ],
  );
  sc.field(
    shell(face, 0.07, grain, (_x, y, z) => max(z - 0.35, FY - 0.95 - y + step(0, -1.4, z) * 0.4, y - FY - 1.6)),
    [-2, FY - 1.6, -2.5],
    [2, FY + 1.6, 0.7],
    0.075,
    white,
    plain('#b9b4ab'),
    onHead,
  );
  // His cap.
  sc.field(
    (x, y0, z0) => {
      const [y, z] = [y0 - FY, z0 + 0.32];
      const r = hypot(x, z * 0.92);
      const h = y - 1.72 - 0.08 * z;
      const q = [r - 1.52, abs(h) - 0.52];
      const d = min(max(q[0], q[1]), 0) + hypot(max(q[0], 0), max(q[1], 0)) - 0.24;
      return d + 0.02 * sin(h * 26);
    },
    [-2.1, FY + 0.7, -2.6],
    [2.1, FY + 2.8, 2],
    0.075,
    { kind: 'print', rough: 0.85 },
    plain('#1d1a17'),
    onHead,
  );
  // A wide printed shirt, embroidered at the neck.
  const [cloth, gold] = [hex('#1f5a46'), hex('#d9a13a')];
  const shirt: Paint = (x, y, z) => {
    if (z > -0.4) {
      const v = abs(x) + (y > 5.7 ? 0 : (5.7 - y) * 0.42);
      const edge = (a: number, b: number) => step(a - 0.07, a + 0.07, v) * step(b + 0.07, b - 0.07, v) * step(2.1, 2.4, y);
      return blend(blend(cloth, gold, edge(0.95, 1.5)), hex('#b3372a'), edge(0.62, 0.86));
    }
    return cloth;
  };
  sc.field(torsoField(1.0, 1.05, 0.1), [-4.6, -5.2, -3], [4.6, 7.7, 3], 0.12, { kind: 'print', rough: 0.9 }, shirt, bodyPulls);
  arms(sc, { to: 0.42, thick: 1.2, flare: 0.42, stuff: { kind: 'print', rough: 0.9 }, paint: (x, y, z) => (along(armAt(x < 0 ? -1 : 1).E, armAt(x < 0 ? -1 : 1).W, x, y, z) > 0.34 ? gold : cloth) }, { stuff: skin, paint: plain(f.skin) }, 0.95);
  hands(sc, skin, { skin: '#573320', palm: '#a8755a', nail: '#c39a82' }, 1.04, false, [{ finger: 3, color: '#e0ad4a' }]);
  legs(sc, '#2c2a2b', '#3a2416');
}

function arjun(sc: Sculptor) {
  const f: Face = { jaw: 1.0, chin: 1.08, cheek: 0.98, nose: 1.04, noseLong: 1.08, lips: 1.0, brow: 1.1, ear: 1, age: 0.14, skin: '#9a6a44', warm: '#a95f41', mouth: '#8d4a3d', iris: '#6b4120' };
  const skin: Stuff = { kind: 'skin', rough: 0.48 };
  const hair: Stuff = { kind: 'hair', rough: 0.4 };
  const face = faceField(f);
  const base = facePaint(f);
  // The shadow of a beard, shaved this morning.
  const stubble = hex('#5b4133');
  sc.field(face, [-2.05, FY - 2.5, -2.4], [2.05, FY + 2.5, 2.45], 0.052, skin, (x0, y0, z) => {
    const [x, y] = [abs(x0), y0 - FY];
    const low = step(-0.62, -1.02, y - 0.75 * step(0.8, 1.4, x)) * step(-0.1, 0.4, z) * step(0.27, 0.36, hypot(x * 0.6, y + 1.2));
    return blend(base(x0, y0, z), stubble, 0.5 * low);
  }, facePulls);
  eyes(sc, f);
  sc.field((x, y, z) => rod(x, y, z, 0, 5.4, -0.35, 0, 8.7, -0.15, 0.98, 0.87), [-1.4, 4.6, -1.6], [1.4, 9.2, 1.3], 0.12, skin, plain(f.skin), (_x, y) => [
    [B.chest, step(6.6, 5.9, y)],
    [B.neck, step(5.9, 6.6, y) * step(8.3, 7.4, y)],
    [B.head, step(7.4, 8.3, y)],
  ]);
  eyebrows(sc, '#140d09', 1.2, hair, 0.09);
  sc.field(
    (x0, y0, z) => {
      const [x, y] = [abs(x0), y0 - FY];
      let d = rod(x, y, z, 0.05, -0.88, 1.98, 0.5, -1.02, 1.82, 0.095, 0.1);
      d = join(d, rod(x, y, z, 0.5, -1.02, 1.82, 0.74, -1.18, 1.62, 0.1, 0.04), 0.08);
      return d + 0.012 * sin(x * 48 + y * 22);
    },
    [-0.95, FY - 1.4, 1.35],
    [0.95, FY - 0.65, 2.25],
    0.045,
    hair,
    plain('#150e0a'),
    (x) => [
      [B.head, 0.55],
      [x > 0 ? B.mouthL : B.mouthR, 0.45 * step(0.1, 0.55, abs(x))],
    ],
  );
  // Thick hair, combed to one side.
  sc.field(
    (x, y0, z) => {
      const y = y0 - FY;
      let d = egg(x, y, z, 0, 0.76, -0.42, 1.84, 1.66, 2.02);
      d = join(d, egg(x, y, z, 0.35, 1.72, 0.82, 1.25, 0.62, 0.92), 0.6);
      d = join(d, egg(x, y, z, -0.8, 1.55, 0.45, 0.85, 0.55, 1.0), 0.5);
      const part = (x + 1.02 + 0.12 * z) / 0.07;
      if (y > 1.4) d += 0.1 * Math.exp(-part * part);
      const line = 1.32 * step(0.35, 1.35, z) - 0.95 * step(0.1, -1.3, z) + 0.12 - 0.35 * step(1.0, 1.7, abs(x)) * step(0.9, 0.2, z);
      d = both(d, line - y, 0.14);
      return d + 0.028 * sin((x * 0.9 + z * 0.35 - y * 0.25) * 21 + sin(z * 3) * 1.5) * step(0.3, 1.4, y) + 0.014 * sin(z * 34 + y * 12);
    },
    [-2.2, FY - 1.4, -2.8],
    [2.2, FY + 2.95, 2],
    0.062,
    hair,
    (x, _, z) => blend(hex('#120c09'), hex('#2a1c14'), 0.5 + 0.5 * sin((x * 0.9 + z * 0.35) * 21)),
    onHead,
  );
  // A light kurta under a dark waistcoat with a stand-up collar.
  const [kurta, vest] = [hex('#e6dcc6'), hex('#22304a')];
  sc.field(torsoField(1.0, 0.94), [-4.4, -5.2, -3], [4.4, 7.4, 3], 0.13, { kind: 'cloth', rough: 0.9 }, () => kurta, bodyPulls);
  const over = torsoField(1.0, 0.94, 0.13);
  sc.field(
    (x, y, z) => both(both(over(x, y, z), abs(x) - 2.55 + max(0, 4.6 - y) * -0.16, 0.12), z > 0 ? 0.03 - abs(x - 0.02) : -1, 0.03),
    [-3.6, -5.2, -3],
    [3.6, 6.9, 3],
    0.1,
    { kind: 'cloth', rough: 0.75 },
    () => vest,
    bodyPulls,
  );
  sc.add(new THREE.CylinderGeometry(1.06, 1.16, 0.62, 40, 1, true, 0.12, Math.PI * 2 - 0.24).rotateX(0.06).translate(0, 6.72, -0.27), { kind: 'cloth', rough: 0.75 }, () => vest, () => [
    [B.chest, 0.75],
    [B.neck, 0.25],
  ]);
  for (let i = 0; i < 5; i++) {
    const y = 5.5 - i * 1.25;
    // On the front of the cloth, wherever that is at this height.
    let z = 3;
    while (z > 0 && over(0.16, y, z) > 0) z -= 0.02;
    sc.add(new THREE.SphereGeometry(0.12, 14, 10).scale(1, 1, 0.5).translate(0.16, y, z + 0.02), { kind: 'plain', rough: 0.3, metal: 1 }, plain('#c9a25a'), only(y > 1.5 ? B.chest : B.spine));
  }
  arms(sc, { to: 0.93, thick: 1.0, flare: 0.06, stuff: { kind: 'cloth', rough: 0.9 }, paint: () => kurta }, { stuff: skin, paint: plain(f.skin) });
  // A steel watch on the left wrist.
  const { E, W } = armAt(1);
  const at = E.clone().lerp(W, 0.99);
  const turn = new THREE.Quaternion().setFromUnitVectors(V(0, 0, 1), W.clone().sub(E).normalize());
  sc.add(new THREE.TorusGeometry(0.46, 0.085, 10, 36).scale(1, 0.86, 1.4).applyQuaternion(turn).translate(at.x, at.y, at.z), { kind: 'plain', rough: 0.25, metal: 1 }, plain('#b9bcc2'), only(armBone(1, 'hand')));
  sc.add(new THREE.CylinderGeometry(0.33, 0.33, 0.12, 30).applyQuaternion(turn).translate(at.x, at.y + 0.43, at.z), { kind: 'plain', rough: 0.12 }, plain('#0e1420'), only(armBone(1, 'hand')));
  hands(sc, skin, { skin: '#97683f', palm: '#bd8a66', nail: '#d2a88c' }, 1);
  legs(sc, '#3a3d45', '#2a1a10');
}

function betty(sc: Sculptor) {
  const f: Face = { jaw: 0.95, chin: 0.9, cheek: 1.12, nose: 0.92, noseLong: 0.94, lips: 0.9, brow: 0.8, ear: 0.92, age: 0.9, skin: '#dba88c', warm: '#d3806c', mouth: '#b24a4f', iris: '#3f6f8e' };
  const skin: Stuff = { kind: 'skin', rough: 0.52 };
  head(sc, f, skin);
  eyebrows(sc, '#8f867d', 0.8, { kind: 'hair', rough: 0.85 }, 0.15);
  // Curls: many small balls around the head, but not over the face.
  const curls: [number, number, number, number][] = [];
  for (let i = 0; i < 170; i++) {
    const t = i / 169;
    const up = 1 - 1.62 * t;
    const a = i * 2.39996;
    const r = sqrt(max(0, 1 - up * up));
    const [x, y, z] = [cos(a) * r, up, sin(a) * r];
    if (z > 0.38 && y < 0.62 - 0.1 * abs(x)) continue;
    if (z > 0.1 && y < -0.35) continue;
    const k = 0.4 + 0.1 * sin(i * 7.7);
    curls.push([x * 1.78, 0.68 + y * 1.8, -0.38 + z * 1.98, k]);
  }
  sc.field(
    (x, y0, z) => {
      const y = y0 - FY;
      let d = both(egg(x, y, z, 0, 0.72, -0.4, 1.78, 1.78, 1.98), z > 0.6 ? 1.0 - y : -1, 0.2);
      for (const c of curls) {
        const b = ball(x, y, z, c[0], c[1], c[2], c[3]);
        if (b < d + 0.2) d = join(d, b, 0.12);
      }
      return d + 0.022 * sin(x * 26 + sin(y * 20) * 1.6) * sin(z * 24 + sin(x * 14));
    },
    [-2.5, FY - 1.9, -3],
    [2.5, FY + 3.1, 2.2],
    0.068,
    { kind: 'hair', rough: 0.62 },
    (x, y, z) => blend(hex('#cfcac6'), hex('#8d8a8c'), 0.5 + 0.5 * sin(x * 7 + sin(y * 6) * 2 + z * 5)),
    onHead,
  );
  glasses(sc, '#7c2f3e', false, 0.5);
  // Pearls: in the ears, and around the neck.
  const pearl: Stuff = { kind: 'plain', rough: 0.16 };
  for (const s of [-1, 1]) sc.add(new THREE.SphereGeometry(0.14, 16, 12).translate(s * 1.74, FY - 0.66, 0.02), pearl, plain('#f0e8dd'), onHead);
  const body = torsoField(0.98, 1.06);
  for (let i = 0; i < 25; i++) {
    const a = ((i - 12) / 12) * 2.2;
    const [x, y] = [sin(a) * 1.22, 6.1 - 0.62 * cos(a)];
    let z = 2.5;
    const out = cos(a) > -0.2 ? 1 : 0;
    while (out && z > -1 && body(x, y, z) > 0.02) z -= 0.02;
    if (!out) continue;
    sc.add(new THREE.SphereGeometry(0.135, 14, 10).translate(x, y, z + 0.08), pearl, plain('#f2eadf'), only(B.chest));
  }
  // A blouse, and over it a knitted cardigan, open at the front.
  const [blouse, wool] = [hex('#efe9e2'), hex('#8a6fa8')];
  sc.field(body, [-4.4, -5.2, -3], [4.4, 7.2, 3.2], 0.13, { kind: 'cloth', rough: 0.8 }, () => blouse, bodyPulls);
  const over = torsoField(0.98, 1.06, 0.2);
  sc.field(
    (x, y, z) => both(over(x, y, z), max(z > -0.4 ? 0.42 + max(0, y - 1.2) * 0.2 - abs(x) : -1, y - 6.45), 0.12),
    [-4.6, -5.3, -3.2],
    [4.6, 7, 3.4],
    0.11,
    { kind: 'knit', rough: 0.98 },
    () => wool,
    bodyPulls,
  );
  arms(sc, { to: 0.9, thick: 1.02, flare: 0.02, stuff: { kind: 'knit', rough: 0.98 }, paint: () => wool, cuff: { stuff: { kind: 'knit', rough: 0.98 }, paint: () => blend(wool, [1, 1, 1], 0.12), thick: 0.15 } }, { stuff: skin, paint: plain(f.skin) }, 0.86);
  hands(sc, skin, { skin: '#d9a68b', palm: '#e2a896', nail: '#b8404c' }, 0.93, false, [{ finger: 3, color: '#e6c069' }]);
  legs(sc, '#4a4f63', '#4a2d2a', 1.05);
}

/** Where the bunches of Daisy's hair hang from the head, for the left one. */
export const BUNCH = V(1.86, FY + 0.5, -0.55);

function daisy(sc: Sculptor) {
  const f: Face = { jaw: 1, chin: 0.62, cheek: 1.36, nose: 0.8, noseLong: 0.86, lips: 0.62, brow: 0.3, ear: 0.86, age: 0, skin: '#e6b496', warm: '#e29580', mouth: '#d08478', iris: '#4f7d4a', eye: 1.3, young: 1 };
  const skin: Stuff = { kind: 'skin', rough: 0.5 };
  const hair: Stuff = { kind: 'hair', rough: 0.5 };
  const [light, deep] = [hex('#a8552a'), hex('#6f3216')];
  const base = facePaint(f);
  // Freckles over the nose and the cheeks.
  const spots = Array.from({ length: 26 }, (_, i) => {
    const a = ((i * 0.618034) % 1) * 2 - 1;
    return [a * 1.15, -0.28 - 0.34 * ((i * 0.7548777) % 1), 0.03 + 0.014 * ((i * 0.5698403) % 1)];
  });
  const freckle = hex('#a8623f');
  sc.field(faceField(f), [-2.05, FY - 2.5, -2.4], [2.05, FY + 2.5, 2.45], 0.05, skin, (x, y, z) => {
    let c = base(x, y, z);
    if (z > 1) for (const [a, b, r] of spots) c = blend(c, freckle, 0.3 * step(r + 0.035, r, hypot(x - a, y - FY - b)));
    return c;
  }, facePulls);
  eyes(sc, f);
  sc.field((x, y, z) => rod(x, y, z, 0, 5.4, -0.35, 0, 8.7, -0.15, 0.8, 0.7), [-1.4, 4.6, -1.6], [1.4, 9.2, 1.3], 0.12, skin, plain(f.skin), (_x, y) => [
    [B.chest, step(6.6, 5.9, y)],
    [B.neck, step(5.9, 6.6, y) * step(8.3, 7.4, y)],
    [B.head, step(7.4, 8.3, y)],
  ]);
  eyebrows(sc, '#9a5230', 0.6, hair, 0.16);
  // Hair with a parting in the middle, combed to both sides, and a fringe.
  const strands: Paint = (x, y, z) => blend(light, deep, 0.5 + 0.5 * sin(x * 19 + z * 8 + sin(y * 1.6) * 1.8));
  sc.field(
    (x, y0, z) => {
      const y = y0 - FY;
      let d = egg(x, y, z, 0, 0.7, -0.36, 1.86, 1.78, 2.12);
      if (y > 0.9) d += 0.1 * Math.exp(-((x / 0.075) ** 2)) * step(1.3, 0.6, z);
      const a = abs(x);
      const fringe = 0.86 + 0.09 * sin(x * 8.5) - 0.32 * step(0.95, 1.55, a);
      const line = z > 0.3 ? mix(-0.45, fringe, step(0.3, 0.9, z)) : -0.45 - 0.75 * step(0.2, -1.2, z);
      d = both(d, line - y, 0.12);
      return d + 0.017 * sin((a * 1.1 + z * 0.35) * 17 + sin(y * 1.3) * 1.5) + 0.006 * sin(x * 41 + y * 4);
    },
    [-2.2, FY - 1.7, -2.8],
    [2.2, FY + 2.8, 2.2],
    0.06,
    hair,
    strands,
    onHead,
  );
  // Two bunches, which swing when she turns her head.
  for (const s of [1, -1]) {
    const bunch = only(B[s > 0 ? 'gearA' : 'gearB']);
    sc.field(
      (x0, y0, z0) => {
        const [x, y, z] = [x0 * s - BUNCH.x, y0 - BUNCH.y, z0 - BUNCH.z];
        let d = rod(x, y, z, 0.1, 0.02, 0, 0.5, -0.35, 0, 0.2, 0.46);
        d = join(d, rod(x, y, z, 0.5, -0.35, 0, 0.62, -1.35, 0.1, 0.5, 0.46), 0.25);
        d = join(d, rod(x, y, z, 0.62, -1.35, 0.1, 0.4, -2.25, 0.2, 0.44, 0.08), 0.25);
        const turn = Math.atan2(z - 0.1, x - 0.55);
        return d + 0.05 * sin(turn * 5 + y * 3.4) + 0.016 * sin(turn * 17 + y * 6);
      },
      s > 0 ? [1.5, FY - 2.4, -1.5] : [-3.3, FY - 2.4, -1.5],
      s > 0 ? [3.3, FY + 1.1, 0.6] : [-1.5, FY + 1.1, 0.6],
      0.06,
      hair,
      strands,
      bunch,
    );
    // A band of cloth around each.
    const band = new THREE.TorusGeometry(0.25, 0.12, 12, 28).applyQuaternion(new THREE.Quaternion().setFromUnitVectors(V(0, 0, 1), V(s * 0.8, -0.55, 0).normalize()));
    sc.add(band.translate(s * (BUNCH.x + 0.16), BUNCH.y - 0.03, BUNCH.z), { kind: 'cloth', rough: 0.8 }, plain('#e4574c'), bunch);
  }
  /** A daisy, facing along `out`. */
  const flower = (at: THREE.Vector3, out: THREE.Vector3, r: number, pulls: Pulls) => {
    const q = new THREE.Quaternion().setFromUnitVectors(V(0, 0, 1), out.clone().normalize());
    for (let i = 0; i < 11; i++) {
      const a = (i / 11) * Math.PI * 2;
      const p = new THREE.SphereGeometry(1, 12, 8).scale(r * 0.42, r * 0.19, r * 0.07).translate(r * 0.62, 0, 0).rotateZ(a);
      sc.add(p.applyQuaternion(q).translate(at.x, at.y, at.z), { kind: 'plain', rough: 0.7 }, plain('#f6f3ea'), pulls);
    }
    sc.add(new THREE.SphereGeometry(r * 0.3, 16, 10).scale(1, 1, 0.55).translate(0, 0, r * 0.07).applyQuaternion(q).translate(at.x, at.y, at.z), { kind: 'cloth', rough: 0.9 }, plain('#f0b323'), pulls);
  };
  flower(V(-1.22, FY + 1.72, 1.02), V(-0.62, 0.62, 0.62), 0.52, onHead);
  // A striped shirt under dungarees.
  const [yellow, white, denim, seam] = [hex('#f2bd3d'), hex('#f7efdd'), hex('#3f618f'), hex('#d9a35c')];
  const body = torsoField(0.82, 0.92);
  const stripes: Paint = (_x, y) => blend(yellow, white, step(-0.25, 0.25, sin(y * 4.4)));
  // Around the sleeves they run across the arm.
  const cuffs: Paint = (x, y, z) => {
    const { S, E } = armAt(x < 0 ? -1 : 1);
    return blend(yellow, white, step(-0.25, 0.25, sin(along(S, E, x, y, z) * UPPER * 4.4)));
  };
  sc.field(body, [-4, -5.2, -3], [4, 7.4, 3], 0.1, { kind: 'cloth', rough: 0.9 }, stripes, bodyPulls);
  const over = torsoField(0.82, 0.92, 0.14);
  sc.field(
    (x0, y, z) => {
      const x = abs(x0);
      // The bib in front and behind, all around below it, and two straps.
      const bib = max(x - 1.28, y - 4.15);
      const low = y - 1.35 + 0.5 * step(1.2, 2.4, x);
      const strap = max(abs(x - 1.02 - 0.05 * (y - 4)) - 0.27, 3.6 - y);
      return both(both(over(x0, y, z), min(min(bib, low), strap), 0.08), -max(over(x0, y, z) + 0.3, -9), 0.02);
    },
    [-4, -5.3, -3],
    [4, 7.4, 3],
    0.085,
    { kind: 'cloth', rough: 0.85 },
    (x0, y, z) => {
      const x = abs(x0);
      const edge = y > 1.7 ? min(abs(x - 1.16), abs(y - 4.02) + (x > 1.2 ? 1 : 0)) : 1;
      return blend(blend(denim, [0.02, 0.03, 0.06], 0.18 + 0.18 * sin(x0 * 3.1 + y * 2.3 + z)), seam, z > 0 && y < 4.2 ? 0.7 * step(0.06, 0.02, edge) : 0);
    },
    bodyPulls,
  );
  const front = (x: number, y: number) => {
    let z = 3;
    while (z > 0 && over(x, y, z) > 0) z -= 0.02;
    return z;
  };
  for (const s of [-1, 1]) sc.add(new THREE.CylinderGeometry(0.21, 0.21, 0.09, 22).rotateX(Math.PI / 2).translate(s * 1.0, 3.82, front(1.0, 3.82) + 0.05), { kind: 'plain', rough: 0.28, metal: 1 }, plain('#d8b15a'), only(B.chest));
  flower(V(0, 2.75, front(0, 2.75) + 0.05), V(0, 0.02, 1), 0.62, only(B.chest));
  arms(sc, { to: 0.13, thick: 0.86, flare: 0.3, stuff: { kind: 'cloth', rough: 0.9 }, paint: cuffs }, { stuff: skin, paint: plain(f.skin) }, 0.8);
  // A bracelet of beads she threaded herself.
  const { E, W } = armAt(-1);
  const at = E.clone().lerp(W, 0.9);
  const turn = new THREE.Quaternion().setFromUnitVectors(V(0, 0, 1), W.clone().sub(E).normalize());
  const beads = ['#e4574c', '#f0b323', '#4f9d69', '#4a86c5', '#a56bb5'];
  for (let i = 0; i < 15; i++) {
    const a = (i / 15) * Math.PI * 2;
    const p = V(cos(a) * 0.43, sin(a) * 0.43, 0).applyQuaternion(turn).add(at);
    sc.add(new THREE.SphereGeometry(0.095, 12, 8).translate(p.x, p.y, p.z), { kind: 'plain', rough: 0.25 }, plain(beads[i % 5]), only(armBone(-1, 'fore')));
  }
  hands(sc, skin, { skin: '#dfa98a', palm: '#e8b09c', nail: '#efc3b2' }, 0.86);
  legs(sc, '#3f618f', '#c94b45', 0.85);
}

const MAKE: Record<PersonId, (sc: Sculptor) => void> = { turk, kofi, arjun, betty, daisy };

export function sculpt(id: PersonId, coarse = 1): THREE.BufferGeometry {
  const sc = new Sculptor(coarse);
  MAKE[id](sc);
  return sc.build();
}
