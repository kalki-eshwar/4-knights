// Shapes for the 3D board, all made by code: a builder that gathers
// triangles with a material number on every corner, and the chessmen.

import * as THREE from 'three';

export type Role = 'p' | 'n' | 'b' | 'r' | 'q' | 'k';

/** Gathers shapes into one mesh. Every corner has a material number (see `materials.ts`). */
export class Builder {
  private pos: number[] = [];
  private nor: number[] = [];
  private mat: number[] = [];

  add(g: THREE.BufferGeometry, mat: number, m?: THREE.Matrix4): this {
    const src = g.index ? g.toNonIndexed() : g;
    if (m) src.applyMatrix4(m);
    if (!src.getAttribute('normal')) src.computeVertexNormals();
    const p = src.getAttribute('position');
    const n = src.getAttribute('normal');
    for (let i = 0; i < p.count; i++) {
      this.pos.push(p.getX(i), p.getY(i), p.getZ(i));
      // On the axis of a turned shape there may be none: there it is up, or down at the foot.
      const len = Math.hypot(n.getX(i), n.getY(i), n.getZ(i));
      if (len > 0.01) this.nor.push(n.getX(i) / len, n.getY(i) / len, n.getZ(i) / len);
      else this.nor.push(0, p.getY(i) > 0.1 ? 1 : -1, 0);
      this.mat.push(mat);
    }
    src.dispose();
    return this;
  }

  box(w: number, h: number, d: number, x: number, y: number, z: number, mat: number, turn = 0): this {
    return this.add(new THREE.BoxGeometry(w, h, d), mat, new THREE.Matrix4().makeRotationY(turn).setPosition(x, y, z));
  }

  /** A round post from `a` to `b`. */
  post(a: THREE.Vector3, b: THREE.Vector3, r0: number, r1: number, mat: number, sides = 10): this {
    const d = b.clone().sub(a);
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.clone().normalize());
    const m = new THREE.Matrix4().compose(a.clone().add(b).multiplyScalar(0.5), q, new THREE.Vector3(1, 1, 1));
    return this.add(new THREE.CylinderGeometry(r1, r0, d.length(), sides, 1), mat, m);
  }

  turned(profile: [number, number][], mat: number, x = 0, y = 0, z = 0, sides = 48): this {
    const g = new THREE.LatheGeometry(profile.map(([r, h]) => new THREE.Vector2(r, h)), sides);
    return this.add(g, mat, new THREE.Matrix4().makeTranslation(x, y, z));
  }

  /** One flat four-cornered leaf, blade or petal. */
  leaf(c: THREE.Vector3, u: THREE.Vector3, v: THREE.Vector3, n: THREE.Vector3, mat: number): this {
    const p = [c.clone().sub(u), c.clone().sub(v), c.clone().add(u), c.clone().add(v)];
    for (const i of [0, 1, 2, 0, 2, 3]) {
      this.pos.push(p[i].x, p[i].y, p[i].z);
      this.nor.push(n.x, n.y, n.z);
      this.mat.push(mat);
    }
    return this;
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(this.pos), 3));
    g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(this.nor), 3));
    g.setAttribute('mat', new THREE.BufferAttribute(new Float32Array(this.mat), 1));
    return g;
  }
}

/** The same numbers every time, so a place always looks the same. */
export function dice(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Pt = [number, number];

/** A smooth line through the points. */
function smooth(pts: Pt[], steps = 5): Pt[] {
  const c = new THREE.CatmullRomCurve3(pts.map(([x, y]) => new THREE.Vector3(x, y, 0)), false, 'centripetal');
  return c.getPoints((pts.length - 1) * steps).map((p) => [Math.max(0, p.x), p.y]);
}

/** The foot every piece stands on; `r` is its radius. Ends at (0.62 r, 0.27). */
const foot = (r: number): Pt[] => [
  [0, 0],
  [r * 0.97, 0],
  [r, 0.02],
  [r, 0.07],
  [r * 0.97, 0.1],
  [r * 0.88, 0.125],
  ...smooth([
    [r * 0.88, 0.13],
    [r * 0.94, 0.16],
    [r * 0.88, 0.195],
  ], 4),
  ...smooth([
    [r * 0.86, 0.2],
    [r * 0.75, 0.225],
    [r * 0.62, 0.27],
  ], 3),
];

/** A ring around the neck at height `y`. */
const collar = (r: number, y: number, h = 0.045): Pt[] => [
  [r * 0.72, y],
  [r * 0.96, y + h * 0.25],
  [r, y + h * 0.5],
  [r * 0.96, y + h * 0.75],
  [r * 0.7, y + h],
];

const ball = (r: number, y: number, from = -0.9, n = 10): Pt[] =>
  Array.from({ length: n + 1 }, (_, i) => {
    const a = from + ((Math.PI / 2 - from) * i) / n;
    return [Math.max(0, Math.cos(a) * r), y + Math.sin(a) * r] as Pt;
  });

function pawn(b: Builder) {
  b.turned([...foot(0.27), ...smooth([[0.16, 0.28], [0.115, 0.38], [0.092, 0.53]]), ...collar(0.165, 0.545, 0.05), ...ball(0.158, 0.735)], 0);
}

function rook(b: Builder) {
  b.turned([...foot(0.31), ...smooth([[0.19, 0.28], [0.165, 0.42], [0.16, 0.66]]), ...collar(0.215, 0.68, 0.05), ...smooth([[0.17, 0.74], [0.22, 0.79], [0.235, 0.83]], 3), [0.235, 0.92], [0.16, 0.92], [0.16, 0.86], [0, 0.86]], 0);
  // The battlements: six blocks standing on the rim.
  for (let i = 0; i < 6; i++) {
    const s = new THREE.Shape();
    const [a, z] = [(i * Math.PI) / 3 + 0.12, ((i + 1) * Math.PI) / 3 - 0.12];
    s.absarc(0, 0, 0.235, a, z, false);
    s.absarc(0, 0, 0.16, z, a, true);
    b.add(new THREE.ExtrudeGeometry(s, { depth: 0.085, bevelEnabled: false, curveSegments: 6 }), 0, new THREE.Matrix4().makeRotationX(-Math.PI / 2).setPosition(0, 0.918, 0));
  }
}

function bishop(b: Builder) {
  const g = new THREE.LatheGeometry(
    [...foot(0.3), ...smooth([[0.18, 0.28], [0.12, 0.45], [0.09, 0.8]]), ...collar(0.175, 0.82, 0.05), ...collar(0.125, 0.875, 0.035), ...smooth([[0.095, 0.915], [0.155, 1.02], [0.15, 1.11], [0.085, 1.24], [0.035, 1.295]], 7), ...ball(0.05, 1.33, -0.8, 8)].map(([r, y]) => new THREE.Vector2(r, y)),
    64,
  );
  // The cut in the mitre: corners near a slanting plane are pushed in.
  const p = g.getAttribute('position');
  for (let i = 0; i < p.count; i++) {
    const [x, y, z] = [p.getX(i), p.getY(i), p.getZ(i)];
    if (y < 1.04 || y > 1.27 || x < 0.01) continue;
    const off = Math.abs(y - (1.02 + x * 1.35));
    const k = Math.max(0, 1 - off / 0.045);
    p.setXYZ(i, x * (1 - 0.45 * k), y, z * (1 - 0.3 * k));
  }
  g.computeVertexNormals();
  b.add(g, 0);
}

function queen(b: Builder) {
  b.turned([...foot(0.34), ...smooth([[0.21, 0.28], [0.14, 0.48], [0.105, 0.98]]), ...collar(0.2, 1.0, 0.055), ...collar(0.145, 1.06, 0.035), ...smooth([[0.11, 1.1], [0.14, 1.25], [0.215, 1.42]]), [0.205, 1.44], [0.17, 1.42], ...smooth([[0.16, 1.43], [0.1, 1.49], [0.045, 1.515]], 4), ...ball(0.052, 1.56, -0.8, 8)], 0);
  for (let i = 0; i < 9; i++) {
    const a = (i / 9) * Math.PI * 2;
    b.add(new THREE.SphereGeometry(0.036, 12, 8), 0, new THREE.Matrix4().makeTranslation(Math.cos(a) * 0.2, 1.445, Math.sin(a) * 0.2));
  }
}

function king(b: Builder) {
  b.turned([...foot(0.35), ...smooth([[0.22, 0.28], [0.15, 0.5], [0.115, 1.06]]), ...collar(0.21, 1.08, 0.055), ...collar(0.155, 1.14, 0.035), ...smooth([[0.12, 1.18], [0.145, 1.32], [0.195, 1.5]]), [0.185, 1.525], ...smooth([[0.17, 1.53], [0.1, 1.575], [0.05, 1.59]], 4), [0.045, 1.62], [0, 1.625]], 0);
  // The cross, wider towards its ends.
  const s = new THREE.Shape();
  const [t, w, l] = [0.022, 0.04, 0.085];
  s.moveTo(-w, -l);
  for (const [x, y] of [[w, -l], [t, -t], [l, -w], [l, w], [t, t], [w, l], [-w, l], [-t, t], [-l, w], [-l, -w], [-t, -t]] as Pt[]) s.lineTo(x, y);
  b.add(new THREE.ExtrudeGeometry(s, { depth: 0.036, bevelEnabled: true, bevelSize: 0.008, bevelThickness: 0.008, bevelSegments: 2 }), 0, new THREE.Matrix4().makeTranslation(0, 1.705, -0.018));
}

// The knight's head: its outline from the side (forward, up), given a body.
const HEAD: Pt[] = [
  [-0.21, 0.2], [-0.235, 0.36], [-0.235, 0.55], [-0.205, 0.74], [-0.14, 0.92], [-0.055, 1.04], [-0.03, 1.17], [0.035, 1.09],
  [0.09, 1.03], [0.16, 0.95], [0.25, 0.83], [0.335, 0.745], [0.36, 0.68], [0.335, 0.62], [0.27, 0.6], [0.19, 0.645],
  [0.11, 0.66], [0.055, 0.6], [0.075, 0.51], [0.145, 0.41], [0.195, 0.3], [0.2, 0.2],
];

/** How far (u, v) is from the outline; negative inside. */
function toOutline(u: number, v: number): number {
  let d = Infinity;
  let inside = false;
  for (let i = 0, j = HEAD.length - 1; i < HEAD.length; j = i++) {
    const [ax, ay] = HEAD[j];
    const [bx, by] = HEAD[i];
    const [ex, ey, wx, wy] = [bx - ax, by - ay, u - ax, v - ay];
    const k = Math.min(1, Math.max(0, (wx * ex + wy * ey) / (ex * ex + ey * ey)));
    d = Math.min(d, Math.hypot(wx - ex * k, wy - ey * k));
    if (ay > v !== by > v && u < ((bx - ax) * (v - ay)) / (by - ay) + ax) inside = !inside;
  }
  return inside ? -d : d;
}

function headField(u: number, v: number, z: number): number {
  const d = toOutline(u, v) - 0.012;
  const round = 0.1;
  // Broad at the chest, slim at the nose.
  let w = v < 0.6 ? 0.19 - (v - 0.2) * 0.15 : 0.13 - Math.max(0, u) * 0.16;
  // The mane: locks along the back of the neck.
  if (u < 0 && v > 0.32) w *= 1 + 0.13 * Math.sin((v * 0.9 - u * 0.75) * 62) * Math.min(1, -u * 9);
  let f = Math.hypot((Math.max(d + round, 0) * w) / round, z) - w;
  const hole = (x: number, y: number, s: number, r: number) => (f = Math.max(f, r - Math.hypot(u - x, v - y, Math.abs(z) - s)));
  hole(0.09, 0.9, 0.13, 0.036);
  hole(0.315, 0.715, 0.092, 0.024);
  // The mouth.
  if (u > 0.2) f = Math.max(f, 0.013 - Math.hypot(v - (0.655 + (u - 0.2) * 0.08), (Math.abs(z) - 0.1) * 0.35));
  return f;
}

/**
 * The surface where `f` is zero, as triangles (surface nets). With `honest`,
 * `f` is about as large as the way to the surface, so what is far from it is
 * looked at once for many places.
 */
export function surface(f: (x: number, y: number, z: number) => number, lo: number[], hi: number[], step: number, honest = false): THREE.BufferGeometry {
  const n = [0, 1, 2].map((i) => Math.ceil((hi[i] - lo[i]) / step) + 1);
  const at = (i: number, j: number, k: number) => i + n[0] * (j + n[1] * k);
  const val = new Float32Array(n[0] * n[1] * n[2]);
  const block = honest ? 5 : 1;
  const mid = ((block - 1) / 2) * step;
  for (let k = 0; k < n[2]; k += block) {
    for (let j = 0; j < n[1]; j += block) {
      for (let i = 0; i < n[0]; i += block) {
        const far = honest ? f(lo[0] + i * step + mid, lo[1] + j * step + mid, lo[2] + k * step + mid) : 0;
        const skip = honest && Math.abs(far) > mid * 1.75 * 1.5 + step;
        for (let c = k; c < Math.min(n[2], k + block); c++) for (let b = j; b < Math.min(n[1], j + block); b++) for (let a = i; a < Math.min(n[0], i + block); a++) val[at(a, b, c)] = skip ? far : f(lo[0] + a * step, lo[1] + b * step, lo[2] + c * step);
      }
    }
  }
  const corner = new Int32Array(val.length).fill(-1);
  const pos: number[] = [];
  const idx: number[] = [];
  for (let k = 0; k < n[2] - 1; k++) {
    for (let j = 0; j < n[1] - 1; j++) {
      for (let i = 0; i < n[0] - 1; i++) {
        // Most cells are all inside or all outside.
        const o = at(i, j, k);
        const [dj, dk] = [n[0], n[0] * n[1]];
        const inside = val[o] < 0;
        if (inside === val[o + 1] < 0 && inside === val[o + dj] < 0 && inside === val[o + dj + 1] < 0 && inside === val[o + dk] < 0 && inside === val[o + dk + 1] < 0 && inside === val[o + dk + dj] < 0 && inside === val[o + dk + dj + 1] < 0) continue;
        const sum = [0, 0, 0];
        let hits = 0;
        for (let e = 0; e < 12; e++) {
          const axis = e >> 2;
          const [p, q] = [e & 1, (e >> 1) & 1];
          const a = [0, 0, 0];
          a[(axis + 1) % 3] = p;
          a[(axis + 2) % 3] = q;
          const z = [...a];
          z[axis] = 1;
          const va = val[at(i + a[0], j + a[1], k + a[2])];
          const vb = val[at(i + z[0], j + z[1], k + z[2])];
          if (va < 0 === vb < 0) continue;
          const t = va / (va - vb);
          for (let c = 0; c < 3; c++) sum[c] += a[c] + (z[c] - a[c]) * t;
          hits++;
        }
        if (!hits) continue;
        corner[at(i, j, k)] = pos.length / 3;
        pos.push(lo[0] + (i + sum[0] / hits) * step, lo[1] + (j + sum[1] / hits) * step, lo[2] + (k + sum[2] / hits) * step);
      }
    }
  }
  // A face for every grid edge the surface crosses, between the four cells around it.
  for (let k = 1; k < n[2] - 1; k++) {
    for (let j = 1; j < n[1] - 1; j++) {
      for (let i = 1; i < n[0] - 1; i++) {
        const o = at(i, j, k);
        const here = val[o] < 0;
        if (here === val[o + 1] < 0 && here === val[o + n[0]] < 0 && here === val[o + n[0] * n[1]] < 0) continue;
        const quad = (next: number, a: number, b: number, c: number, d: number) => {
          if (here === val[next] < 0) return;
          const q = here ? [a, b, c, d] : [a, d, c, b];
          const v = q.map((x) => corner[x]);
          if (v.includes(-1)) return;
          idx.push(v[0], v[1], v[2], v[0], v[2], v[3]);
        };
        quad(at(i + 1, j, k), at(i, j - 1, k - 1), at(i, j, k - 1), at(i, j, k), at(i, j - 1, k));
        quad(at(i, j + 1, k), at(i - 1, j, k - 1), at(i - 1, j, k), at(i, j, k), at(i, j, k - 1));
        quad(at(i, j, k + 1), at(i - 1, j - 1, k), at(i, j - 1, k), at(i, j, k), at(i - 1, j, k));
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
  g.setIndex(idx);
  const nor = new Float32Array(pos.length);
  const h = step * 0.6;
  for (let i = 0; i < pos.length; i += 3) {
    const [x, y, z] = [pos[i], pos[i + 1], pos[i + 2]];
    const v = new THREE.Vector3(f(x + h, y, z) - f(x - h, y, z), f(x, y + h, z) - f(x, y - h, z), f(x, y, z + h) - f(x, y, z - h)).normalize();
    nor.set([v.x, v.y, v.z], i);
  }
  g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  return g;
}

function knight(b: Builder) {
  b.turned([...foot(0.31), [0.17, 0.285], [0, 0.29]], 0);
  // It looks along +x here; turned so that it looks away from White's side (-z).
  b.add(surface(headField, [-0.32, 0.2, -0.26], [0.44, 1.26, 0.26], 0.024), 0, new THREE.Matrix4().makeRotationY(Math.PI / 2));
}

const MAKE: Record<Role, (b: Builder) => void> = { p: pawn, n: knight, b: bishop, r: rook, q: queen, k: king };

const made = new Map<Role, THREE.BufferGeometry>();
/** The shape of a piece, standing at the middle of its square, a square being 1 wide. */
export function pieceShape(role: Role): THREE.BufferGeometry {
  let g = made.get(role);
  if (!g) {
    const b = new Builder();
    MAKE[role](b);
    made.set(role, (g = b.build()));
  }
  return g;
}
