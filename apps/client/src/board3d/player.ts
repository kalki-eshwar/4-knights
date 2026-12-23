// How the person across the board moves: breathes, looks, thinks, takes a
// piece between the fingers and puts it down, and reacts to the game. The
// shape is made in `people.ts`; here its bones are bent, anew for every
// picture, from what the person is doing.
//
// All of it is in the person's own space: they sit at the origin and look
// along +z (see `people.ts`); `home` says where that is beside the board.

import * as THREE from 'three';
import { ARM, armBone, boneOf, BONE_COUNT, BUNCH, FINGERS, FORE, GEARS, REST, UPPER, type Bone, type PersonId } from './people';

const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const { PI, abs, atan2, exp, hypot, max, min, sin, cos } = Math;
const clamp = (x: number, a: number, b: number) => min(b, max(a, x));

/** How far from the middle of the board the person sits, and how large they are beside it. */
export const SEAT = 9.3;
export const SIZE = 0.84;
/** The middle of the board and the table top, from the person. */
const BOARD = SEAT / SIZE;
const TABLE = -0.5;

/** How each finger is bent (first joint, second joint), from the thumb on, and how far they are spread. */
interface Grip {
  bend: number[];
  spread: number;
}
const GRIPS = {
  /** Lying on the table. */
  rest: { bend: [0.15, 0.25, 0.28, 0.35, 0.32, 0.4, 0.36, 0.45, 0.42, 0.5], spread: 0.04 },
  flat: { bend: [0.0, 0.1, 0.06, 0.1, 0.05, 0.1, 0.06, 0.12, 0.1, 0.12], spread: 0.1 },
  /** About to take a piece, and holding it. */
  open: { bend: [0.1, 0.1, 0.35, 0.45, 0.4, 0.5, 0.75, 0.9, 0.95, 1.05], spread: 0.05 },
  pinch: { bend: [0.62, 0.42, 0.72, 0.72, 0.78, 0.76, 1.05, 1.15, 1.2, 1.3], spread: -0.02 },
  /** Loosely closed, as under a chin. */
  fist: { bend: [0.55, 0.6, 1.25, 1.35, 1.3, 1.4, 1.35, 1.4, 1.4, 1.4], spread: 0 },
  point: { bend: [0.6, 0.6, 0.12, 0.12, 1.2, 1.3, 1.35, 1.4, 1.4, 1.4], spread: 0 },
  stroke: { bend: [0.3, 0.3, 0.5, 0.55, 0.55, 0.6, 0.65, 0.7, 0.8, 0.8], spread: 0.03 },
} satisfies Record<string, Grip>;

interface Pose {
  /** Where the wrist is, and how the hand is turned (+z to the finger tips, -y out of the palm). */
  p: THREE.Vector3;
  q: THREE.Quaternion;
  grip: Grip;
  /** The place is measured from the head, and goes with it. */
  onHead?: boolean;
}

/** A hand that points along `to`, with its palm facing `palm`. */
function turned(to: THREE.Vector3, palm: THREE.Vector3): THREE.Quaternion {
  const z = to.clone().normalize();
  const y = palm.clone().negate().addScaledVector(z, palm.dot(z)).normalize();
  return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(y.clone().cross(z), y, z));
}

const mixGrip = (a: Grip, b: Grip, t: number): Grip => ({ bend: a.bend.map((x, i) => x + (b.bend[i] - x) * t), spread: a.spread + (b.spread - a.spread) * t });

/** The way a hand goes by itself: it starts and stops softly. */
const soft = (t: number) => t * t * t * (10 - 15 * t + 6 * t * t);
/** The way clockwork goes: even, tooth by tooth. */
const clockwork = (t: number, teeth: number) => {
  const even = t < 0.12 ? (t * t) / 0.24 / 0.88 : t > 0.88 ? 1 - ((1 - t) * (1 - t)) / 0.24 / 0.88 : (t - 0.06) / 0.88;
  return clamp(even - (sin(even * teeth * 2 * PI) / (teeth * 2 * PI)) * 0.85, 0, 1);
};

/** A value that follows another, softly and without overshooting. */
class Follow {
  v = 0;
  private s = 0;
  constructor(public x = 0, private quick = 8) {}
  to(target: number, dt: number, quick = this.quick): number {
    // Critically damped, exact for any step.
    const e = exp(-quick * dt);
    const d = this.x - target;
    const k = (this.s + quick * d) * dt;
    this.x = target + (d + k) * e;
    this.s = (this.s - quick * k) * e;
    this.v = this.s;
    return this.x;
  }
}

class ArmMotion {
  private from: Pose;
  private goal: Pose;
  private start = -1;
  private dur = 1;
  private lift = 0;
  private lead = 1;
  now: Pose;
  constructor(pose: Pose) {
    this.from = this.goal = this.now = pose;
  }
  /** Goes to a pose in `dur` seconds, over an arc `lift` high. With `lead` the fingers are ready earlier. */
  go(t: number, goal: Pose, dur: number, lift = 0, lead = 1) {
    this.from = { ...this.now };
    this.goal = goal;
    this.start = t;
    this.dur = max(0.01, dur);
    this.lift = lift;
    this.lead = lead;
  }
  sample(t: number, head: THREE.Matrix4, machine: boolean): Pose {
    const u = clamp((t - this.start) / this.dur, 0, 1);
    const k = machine ? clockwork(u, max(2, Math.round(this.dur * 9))) : soft(u);
    const place = (p: Pose) => (p.onHead ? p.p.clone().applyMatrix4(head) : p.p);
    const turn = (p: Pose) => (p.onHead ? new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().extractRotation(head)).multiply(p.q) : p.q);
    const p = place(this.from).clone().lerp(place(this.goal), k);
    p.y += this.lift * sin(PI * k);
    this.now = {
      p,
      q: turn(this.from).clone().slerp(turn(this.goal), k),
      grip: mixGrip(this.from.grip, this.goal.grip, soft(clamp(u * this.lead, 0, 1))),
    };
    return this.now;
  }
}

/** A piece to be carried by hand. Places are in the world. */
export interface Carry {
  from: THREE.Vector3;
  to: THREE.Vector3;
  /** Where on the piece the fingers close, above its foot. */
  hold: number;
  /** How high it is lifted over the others. */
  lift: number;
  /** Called with where its foot is, for as long as it is held; null once it stands. */
  at: (p: THREE.Vector3 | null) => void;
}

interface Mood {
  smile: number;
  brow: number;
  frown: number;
  open: number;
  squint: number;
}
const CALM: Mood = { smile: 0.12, brow: 0, frown: 0, open: 0, squint: 0 };

/** What each of them is like. */
const MANNER: Record<PersonId, { pace: number; calm: Mood; machine?: boolean; beard?: boolean; glasses?: boolean; child?: boolean; hands: number }> = {
  turk: { pace: 1.18, calm: { ...CALM, smile: 0, brow: 0.15 }, machine: true, hands: 0 },
  kofi: { pace: 1.12, calm: { ...CALM, smile: 0.25, squint: 0.15 }, beard: true, hands: 1 },
  arjun: { pace: 0.9, calm: CALM, hands: 1 },
  betty: { pace: 1.05, calm: { ...CALM, smile: 0.38, brow: 0.1 }, glasses: true, hands: 1 },
  daisy: { pace: 0.92, calm: { ...CALM, smile: 0.42, brow: 0.22 }, child: true, hands: 1 },
};

export type Ended = 'won' | 'lost' | 'drawn';
type Script = Generator<number, void, void>;

/** Something that wanders slowly and never repeats. */
const drift = (t: number, seed: number) => (sin(t * 0.61 + seed) + sin(t * 1.13 + seed * 2.3) * 0.6 + sin(t * 0.37 + seed * 4.1) * 0.8) / 2.4;

export class Player {
  readonly mesh: THREE.SkinnedMesh;
  /** From the person's space to the world. */
  readonly home = new THREE.Matrix4();
  private out = new THREE.Matrix4();
  private skeleton: THREE.Skeleton;
  private d: THREE.Matrix4[] = Array.from({ length: BONE_COUNT }, () => new THREE.Matrix4());
  private manner: (typeof MANNER)[PersonId];
  private arms: Record<-1 | 1, ArmMotion>;
  private clock = 0;
  private last = 0;
  private script: { run: Script; wake: number } | null = null;
  private then: (() => void) | null = null;
  private held: Carry | null = null;
  private busyMoving = false;
  private thinking = false;
  private nextIdle = 5;
  private nextLook = 1;
  private nextBlink = 2;
  private blink = 9;
  /** What the eyes are on, in the person's space. */
  private gaze = V(0, 0, BOARD);
  private watch: THREE.Vector3 | null = null;
  private you = V(0, 10, 28);
  private mood: Mood;
  private moodUntil = 0;
  private face = { smile: new Follow(0.1, 7), brow: new Follow(0, 9), frown: new Follow(0, 7), open: new Follow(0, 14), squint: new Follow(0, 8) };
  private lean = new Follow(0.06, 7);
  private yaw = new Follow(0, 6);
  private roll = new Follow(0, 5);
  private headYaw = new Follow(0, 7);
  private headPitch = new Follow(0.4, 7);
  private headRoll = new Follow(0, 4);
  private eyeYaw = new Follow(0, 26);
  private eyePitch = new Follow(0, 26);
  private posture = 0.1;
  private nod = { at: -9, times: 0, shake: false };
  private pinchAt: THREE.Vector3;
  private gearTurn = 0;
  /** How far the bunches of hair hang out of line, sideways and forwards, and how fast they swing. */
  private swing = { x: 0, vx: 0, z: 0, vz: 0, yaw: 0, pitch: 0 };
  private restPose: Record<-1 | 1, Pose>;

  constructor(readonly id: PersonId, shape: THREE.BufferGeometry, material: THREE.Material) {
    this.manner = MANNER[id];
    this.mood = { ...this.manner.calm };
    this.mesh = new THREE.SkinnedMesh(shape, material);
    const bones = Array.from({ length: BONE_COUNT }, () => {
      const b = new THREE.Bone();
      b.matrixAutoUpdate = b.matrixWorldAutoUpdate = false;
      return b;
    });
    this.skeleton = new THREE.Skeleton(bones, bones.map(() => new THREE.Matrix4()));
    this.mesh.bind(this.skeleton, new THREE.Matrix4());
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = this.mesh.receiveShadow = true;
    const lay = (s: -1 | 1): Pose => ({ p: V(s * (s < 0 ? 2.5 : 2.2), 0.02, s < 0 ? 4.5 : 4.2), q: turned(V(-s * 0.55, -0.06, 0.8), V(-s * 0.12, -1, 0)), grip: GRIPS.rest });
    this.restPose = { [-1]: lay(-1), 1: lay(1) } as Record<-1 | 1, Pose>;
    this.arms = { [-1]: new ArmMotion(this.restPose[-1]), 1: new ArmMotion(this.restPose[1]) } as Record<-1 | 1, ArmMotion>;
    this.pinchAt = this.pinchPoint();
  }

  /** Sits down on a side of the board: 1 looks towards +z, -1 the other way. */
  sit(side: 1 | -1) {
    this.home.makeRotationY(side > 0 ? 0 : PI).scale(V(SIZE, SIZE, SIZE)).setPosition(0, TABLE * (1 - SIZE), -side * SEAT);
    this.out.copy(this.home).invert();
  }

  dispose() {
    this.skeleton.dispose();
  }

  // --- What the game tells them ---------------------------------------------

  get moving(): boolean {
    return this.busyMoving;
  }

  /** Where the one who looks at the picture is. */
  see(camera: THREE.Vector3) {
    this.you.copy(camera).applyMatrix4(this.out);
  }

  think(on: boolean) {
    if (on === this.thinking) return;
    this.thinking = on;
    if (on && !this.busyMoving) this.act(this.pondering(), 0.55);
    else if (!on && !this.busyMoving) this.act(this.settle(0.8));
  }

  /** Looks at a place on the board for a moment. */
  follow(world: THREE.Vector3 | null) {
    this.watch = world ? world.clone().applyMatrix4(this.out) : null;
    this.nextLook = this.clock + (world ? 1.1 : 0);
  }

  /** You took one of theirs, or gave check. */
  react(kind: 'hit' | 'check' | 'gotOne' | 'givesCheck') {
    const t = this.clock;
    const calm = this.manner.calm;
    if (kind === 'hit') this.feel({ ...calm, smile: -0.35, brow: 0.7, frown: 0.25, open: 0.15 }, 1.6);
    else if (kind === 'check') this.feel({ ...calm, smile: -0.1, brow: 0.9, frown: 0, open: 0.35 }, 1.4);
    else if (kind === 'gotOne') this.feel({ ...calm, smile: this.manner.child ? 1 : 0.75, brow: 0.2, frown: 0, open: this.manner.child ? 0.4 : 0, squint: 0.35 }, 2.2);
    else {
      this.feel({ ...calm, smile: 0.5, brow: 0.45, frown: 0, open: 0, squint: 0.1 }, 2);
      // The Turk nodded three times to say check.
      this.nod = { at: t + 0.2, times: this.id === 'turk' ? 3 : 1, shake: false };
    }
  }

  end(how: Ended) {
    this.thinking = false;
    const go = () => this.act(how === 'won' ? this.pleased() : this.offersHand(how));
    if (this.busyMoving) this.then = go;
    else go();
  }

  /** A new game: hands on the table, a look at you. */
  greet() {
    this.stopCarrying();
    this.act(this.greeting());
  }

  /** Carries pieces by hand, one after the other. `done` is called when the last one stands. */
  play(list: Carry[], done: () => void) {
    this.stopCarrying();
    this.busyMoving = true;
    this.act(this.carrying(list, done));
  }

  /** Lets go of what is held; the board puts it where it belongs. */
  stopCarrying() {
    if (this.busyMoving) this.act(this.settle());
    this.held = null;
    this.busyMoving = false;
    this.then = null;
  }

  private feel(m: Mood, seconds: number) {
    this.mood = m;
    this.moodUntil = this.clock + seconds;
  }

  private act(run: Script, after = 0) {
    this.script = { run, wake: this.clock + after };
  }

  // --- What they do ---------------------------------------------------------

  private *settle(dur = 0.9): Script {
    this.posture = 0.1;
    for (const s of [-1, 1] as const) this.arms[s].go(this.clock, this.restPose[s], dur * this.manner.pace, 0.5);
    yield dur * this.manner.pace;
  }

  private *greeting(): Script {
    this.watch = null;
    this.gaze.copy(this.you);
    this.nextLook = this.clock + 2.2;
    this.feel({ ...this.manner.calm, smile: 0.8, brow: 0.5, frown: 0, open: 0, squint: 0.3 }, 2.2);
    yield* this.settle(0.6);
    this.nod = { at: this.clock, times: 1, shake: false };
    yield 1.4;
  }

  /** The wrist, and the turn of the hand, that put the closed finger tips at a place. */
  private reachFor(p: THREE.Vector3, s: -1 | 1, grip: Grip, above = 0): Pose {
    const from = V(s * 2.6, 6, 0);
    const way = V(p.x - from.x, 0, p.z - from.z).normalize();
    const far = clamp((p.z - 6.5) / 7, 0, 1);
    // Near the body the hand points steeply down; far away it lies flatter.
    const down = 1.25 - 0.45 * far;
    const q = turned(V(way.x * 0.8 - s * 0.25, -down, way.z), V(-way.x * down * 0.7, -0.75, -way.z * down));
    const tip = this.pinchAt.clone();
    if (s > 0) tip.x = -tip.x;
    return { p: V(p.x, p.y + above, p.z).sub(tip.applyQuaternion(q)), q, grip };
  }

  private *carrying(list: Carry[], done: () => void): Script {
    // Two trips for one move: a little quicker each.
    const pace = this.manner.pace * this.hurry * (list.length > 1 ? 0.84 : 1);
    const inside = list.map((c) => ({ c, a: c.from.clone().applyMatrix4(this.out), b: c.to.clone().applyMatrix4(this.out) }));
    // The nearer hand does it; most of it the right one.
    const mid = inside.reduce((k, m) => k + m.a.x + m.b.x, 0) / (2 * inside.length);
    const s: -1 | 1 = mid > 1.4 ? 1 : -1;
    const arm = this.arms[s];
    const other = this.arms[-s as -1 | 1];
    this.posture = 0.1;
    this.watch = inside[inside.length - 1].b.clone();
    this.nextLook = this.clock + 0.5;
    yield 0.1 * pace;
    other.go(this.clock, this.restPose[-s as -1 | 1], 0.5 * pace, 0.2);
    let first = true;
    for (const { c, a, b } of inside) {
      this.watch = a.clone();
      this.nextLook = this.clock + 3;
      const grab = V(a.x, a.y + c.hold / SIZE, a.z);
      const near = this.reachFor(grab, s, GRIPS.open, 0.9);
      const way = arm.now.p.distanceTo(near.p);
      const t1 = (0.26 + 0.026 * way) * pace;
      arm.go(this.clock, near, t1, first ? 1.0 : 0.5, 1.2);
      yield t1 * 0.9;
      arm.go(this.clock, this.reachFor(grab, s, GRIPS.open), 0.17 * pace);
      yield 0.17 * pace;
      arm.go(this.clock, this.reachFor(grab, s, GRIPS.pinch), 0.09 * pace);
      yield 0.09 * pace;
      this.held = c;
      this.watch = b.clone();
      const drop = V(b.x, b.y + c.hold / SIZE, b.z);
      const t2 = (0.3 + 0.045 * a.distanceTo(b)) * pace;
      arm.go(this.clock, this.reachFor(drop, s, GRIPS.pinch, 0.1), t2, c.lift / SIZE);
      yield t2;
      arm.go(this.clock, this.reachFor(drop, s, GRIPS.pinch), 0.08 * pace);
      yield 0.08 * pace;
      this.held = null;
      c.at(null);
      arm.go(this.clock, this.reachFor(drop, s, GRIPS.open, 0.85), 0.16 * pace, 0, 2.2);
      yield 0.12 * pace;
      first = false;
    }
    this.busyMoving = false;
    done();
    const then = this.then as (() => void) | null;
    this.then = null;
    this.nextLook = this.clock + 0.5;
    arm.go(this.clock, this.restPose[s], 0.75 * pace, 0.7);
    if (then) return then();
    yield 0.75 * pace;
    // Then a look at you: your turn.
    if (Math.random() < 0.6) {
      this.watch = this.you.clone();
      this.nextLook = this.clock + 1.3;
    }
    this.nextIdle = this.clock + 4 + Math.random() * 6;
  }

  private chin(s: -1 | 1): Pose {
    // From the middle of the head: under the chin, a little to the side of the arm.
    return { onHead: true, p: V(s * 0.95, -3.05 + (this.manner.beard ? -0.35 : 0), 1.35), q: turned(V(-s * 0.45, 1, 0.12), V(-s * 0.3, 0.1, -1)), grip: GRIPS.fist };
  }

  private *pondering(): Script {
    const { machine } = this.manner;
    this.feel({ ...this.manner.calm, smile: -0.05, frown: 0.32, brow: 0.05, squint: 0.2 }, 60);
    this.posture = 0.24;
    if (machine) {
      // Clockwork does not hold its chin. The head goes from side to side, and the eyes roll.
      for (;;) {
        const side = Math.random() < 0.5 ? -1 : 1;
        this.watch = V(side * (1 + Math.random() * 3), 0, BOARD + (Math.random() - 0.5) * 7);
        this.nextLook = this.clock + 9;
        yield 0.9 + Math.random() * 0.8;
      }
    }
    const s: -1 | 1 = Math.random() < 0.7 ? -1 : 1;
    const other = -s as -1 | 1;
    // One arm lies across, the elbow of the other on it.
    this.arms[other].go(this.clock, { p: V(other * 0.6, 0.05, 4.0), q: turned(V(s * 1, -0.02, 0.18), V(0, -1, 0.05)), grip: GRIPS.rest }, 0.8, 0.3);
    this.arms[s].go(this.clock, this.chin(s), 0.85, 0.3);
    yield 1.4 + Math.random();
    for (;;) {
      if (this.manner.beard) {
        // He strokes his beard.
        for (let i = 0; i < 3; i++) {
          const top = this.chin(s);
          this.arms[s].go(this.clock, { ...top, p: top.p.clone().add(V(-s * 0.35, 0.1, 0.35)), grip: GRIPS.stroke }, 0.4);
          yield 0.45;
          this.arms[s].go(this.clock, { ...top, p: top.p.clone().add(V(-s * 0.45, -0.75, 0.5)), grip: GRIPS.stroke }, 0.65);
          yield 0.75;
        }
        this.arms[s].go(this.clock, this.chin(s), 0.5);
      } else {
        // A finger along the cheek.
        const c = this.chin(s);
        this.arms[s].go(this.clock, { ...c, grip: GRIPS.point }, 0.35);
        yield 1.2;
        this.arms[s].go(this.clock, c, 0.4);
      }
      yield 1.8 + Math.random() * 2.5;
    }
  }

  private *pleased(): Script {
    this.watch = this.you.clone();
    this.nextLook = this.clock + 6;
    this.feel({ ...this.manner.calm, smile: 1, brow: 0.35, frown: 0, open: this.manner.machine ? 0 : 0.25, squint: 0.6 }, 6);
    if (this.manner.child) {
      yield* this.clapping(7);
      return yield* this.settle(0.7);
    }
    yield* this.settle(0.8);
    this.posture = -0.12;
    this.nod = { at: this.clock, times: 2, shake: false };
    yield 5;
    this.posture = 0.05;
  }

  /** Claps her hands before her chest. */
  private *clapping(times: number): Script {
    this.posture = -0.04;
    const hand = (s: -1 | 1, wide: number): Pose => ({ p: V(s * (0.34 + wide), 3.9, 3.5), q: turned(V(-s * 0.18, 0.86, 0.5), V(-s, 0, 0)), grip: GRIPS.flat });
    for (const s of [-1, 1] as const) this.arms[s].go(this.clock, hand(s, 1.1), 0.5, 0.2);
    yield 0.5;
    for (let i = 0; i < times; i++) {
      for (const s of [-1, 1] as const) this.arms[s].go(this.clock, hand(s, 0), 0.1);
      yield 0.11;
      for (const s of [-1, 1] as const) this.arms[s].go(this.clock, hand(s, 0.8), 0.15);
      yield 0.16;
    }
  }

  /** A good game: a hand over the board. */
  private *offersHand(how: Ended): Script {
    this.watch = this.you.clone();
    this.nextLook = this.clock + 6;
    if (how === 'lost') {
      this.feel({ ...this.manner.calm, smile: -0.4, brow: 0.6, frown: 0.2, open: 0, squint: 0 }, 1.3);
      this.nod = { at: this.clock + 0.1, times: 2, shake: true };
      yield 1.3;
    }
    this.feel({ ...this.manner.calm, smile: 0.85, brow: 0.3, frown: 0, open: 0, squint: 0.45 }, 5);
    this.posture = 0.3;
    this.arms[-1].go(this.clock, { p: V(-0.9, 3.4, 8.2), q: turned(V(0.12, 0.05, 1), V(1, -0.12, 0)), grip: GRIPS.flat }, 0.9 * this.manner.pace, 0.6);
    this.nod = { at: this.clock + 0.9, times: 1, shake: false };
    yield 3.2;
    yield* this.settle(1);
  }

  /** Small things to do while it is your move. */
  private *fidget(): Script {
    const { machine, glasses, beard } = this.manner;
    const t = this.clock;
    const pick = Math.random();
    const calm = this.manner.calm;
    if (machine) {
      if (pick < 0.45) {
        // The head turns to one side, to the other, and comes back.
        for (const x of [-7, 7]) {
          this.watch = V(x, 7, 16);
          this.nextLook = this.clock + 3;
          yield 1.3;
        }
        this.watch = this.you.clone();
        this.nextLook = this.clock + 1.4;
        yield 1.4;
      } else if (pick < 0.75) {
        this.arms[1].go(t, { p: V(2.6, 2.2, 5), q: turned(V(-0.2, 0.25, 1), V(-0.1, -1, 0.2)), grip: GRIPS.flat }, 0.9, 0);
        yield 1.2;
        this.arms[1].go(this.clock, this.restPose[1], 0.9, 0);
        yield 1;
      } else {
        this.nod = { at: t, times: 2, shake: false };
        yield 1.6;
      }
      return;
    }
    if (this.manner.child && pick < 0.4) {
      if (pick < 0.2) {
        // She plays with one of her bunches.
        const s = -1;
        const at = (y: number, z: number): Pose => ({ onHead: true, p: V(s * 2.75, y, z), q: turned(V(-s * 0.1, 1, 0.05), V(-s * 0.9, 0, -0.45)), grip: GRIPS.stroke });
        this.headTilt = -s * 0.12;
        this.arms[s].go(t, at(-3.5, 1.1), 0.8, 0.2);
        yield 0.85;
        for (let i = 0; i < 3; i++) {
          this.arms[s].go(this.clock, at(-4.1, 0.9), 0.35);
          this.swing.vx += 0.7;
          yield 0.4;
          this.arms[s].go(this.clock, at(-3.5, 1.1), 0.3);
          yield 0.35;
        }
        this.headTilt = 0;
      } else {
        // She hums, and sways to it.
        for (let i = 0; i < 6; i++) {
          this.headTilt = i % 2 ? 0.17 : -0.17;
          yield 0.5;
        }
        this.headTilt = 0;
      }
    } else if (glasses && pick < 0.35) {
      // She puts her glasses straight.
      const s = -1;
      this.arms[s].go(t, { onHead: true, p: V(-2.05, -2.15, 2.3), q: turned(V(0.32, 1, -0.25), V(0.9, -0.1, -0.5)), grip: GRIPS.open }, 0.75, 0.2);
      yield 0.8;
      this.arms[s].go(this.clock, { onHead: true, p: V(-1.95, -1.98, 2.25), q: turned(V(0.32, 1, -0.25), V(0.9, -0.1, -0.5)), grip: GRIPS.pinch }, 0.22);
      this.feel({ ...calm, brow: 0.6, squint: 0.4 }, 0.8);
      yield 0.5;
    } else if (beard && pick < 0.35) {
      const s = -1;
      const top = this.chin(s);
      this.arms[s].go(t, { ...top, p: top.p.clone().add(V(0.35, 0.1, 0.35)), grip: GRIPS.stroke }, 0.8, 0.2);
      yield 0.85;
      this.arms[s].go(this.clock, { ...top, p: top.p.clone().add(V(0.45, -0.8, 0.5)), grip: GRIPS.stroke }, 0.7);
      yield 0.8;
    } else if (pick < 0.62) {
      // Fingers drum on the table, one after the other.
      const s = Math.random() < 0.5 ? -1 : 1;
      const base = this.restPose[s];
      for (let i = 0; i < 9; i++) {
        const bend = [...GRIPS.rest.bend];
        const f = 4 - (i % 4);
        bend[f * 2] -= 0.34;
        this.arms[s].go(this.clock, { ...base, grip: { bend, spread: 0.04 } }, 0.09);
        yield 0.1;
      }
    } else if (pick < 0.82) {
      // Leans back and looks around.
      this.posture = -0.1;
      this.watch = V((Math.random() < 0.5 ? -1 : 1) * (9 + Math.random() * 8), 8 + Math.random() * 4, 14);
      this.nextLook = this.clock + 1.8;
      yield 2.4;
      this.posture = 0.1;
    } else {
      // A smile for you.
      this.watch = this.you.clone();
      this.nextLook = this.clock + 2.4;
      this.feel({ ...calm, smile: 0.8, brow: 0.45, squint: 0.35 }, 2.2);
      this.headTilt = 0.1 * (Math.random() < 0.5 ? -1 : 1);
      yield 2.3;
      this.headTilt = 0;
    }
    yield* this.settle(0.8);
  }
  private headTilt = 0;
  /** Under 1 when the clock is short: then the hands hurry. */
  hurry = 1;
  /** Without the small movements that mean nothing, for those who do not want them. */
  still = false;

  // --- Every picture ----------------------------------------------------------

  /** Bends the bones for a moment, in seconds. */
  update(time: number) {
    const dt = clamp(time - this.last, 0, 0.3);
    this.last = time;
    this.clock += dt;
    const t = this.clock;
    // The script runs until it waits for something later than now.
    for (let i = 0; i < 12 && this.script && this.script.wake <= t; i++) {
      const s = this.script;
      const n = s.run.next();
      if (this.script !== s) continue;
      if (n.done) this.script = null;
      else s.wake = Math.max(s.wake, t - 0.05) + n.value;
    }
    if (!this.script && this.thinking) this.act(this.pondering());
    else if (!this.script && !this.still && t > this.nextIdle) {
      this.act(this.fidget());
      this.nextIdle = t + 9 + Math.random() * 11;
    }
    if (t > this.moodUntil) this.mood = this.manner.calm;
    this.look(t);
    this.bend(t, dt);
    this.skeleton.bones.forEach((b, i) => b.matrixWorld.multiplyMatrices(this.home, this.d[i]));
  }

  private look(t: number) {
    if (t > this.nextLook) {
      const r = Math.random();
      const was = this.gaze.clone();
      // Mostly at the board, from piece to piece; at times at you.
      if (!this.thinking && r < 0.2) this.watch = this.you.clone();
      else this.watch = V((Math.random() - 0.5) * 7.5, 0.3, BOARD + (Math.random() - 0.5) * 7.5);
      this.nextLook = t + (this.thinking ? 0.45 + Math.random() * 1.1 : 0.9 + Math.random() * 2.2);
      // A great turn of the eyes goes with a blink.
      if (was.distanceTo(this.watch) > 7) this.nextBlink = min(this.nextBlink, t + 0.05);
    }
    if (this.watch) this.gaze.copy(this.watch);
    if (t > this.nextBlink) {
      this.blink = t;
      this.nextBlink = t + (this.manner.machine ? 4 + Math.random() * 5 : Math.random() < 0.15 ? 0.3 : 2 + Math.random() * 4);
    }
  }

  private joint(into: THREE.Matrix4, parent: THREE.Matrix4, at: THREE.Vector3, q: THREE.Quaternion, move?: THREE.Vector3, scale?: THREE.Vector3) {
    const m = new THREE.Matrix4().compose(move ? at.clone().add(move) : at, q, scale ?? V(1, 1, 1));
    return into.multiplyMatrices(parent, m.multiply(new THREE.Matrix4().makeTranslation(-at.x, -at.y, -at.z)));
  }

  private bend(t: number, dt: number) {
    const { machine, child } = this.manner;
    const set = (b: Bone) => this.d[boneOf(b)];
    const turn = (x: number, y: number, z: number) => new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, z, 'YXZ'));
    const breath = machine ? 0 : sin(t * 1.45) * 0.5 + 0.5;

    // The arms first, as they were: where they want to go says how the body leans.
    const headWas = this.d[boneOf('head')];
    const faceWas = headWas.clone().multiply(new THREE.Matrix4().makeTranslation(REST.face.x, REST.face.y, REST.face.z));
    const pose = { [-1]: this.arms[-1].sample(t, faceWas, !!machine), 1: this.arms[1].sample(t, faceWas, !!machine) } as Record<-1 | 1, Pose>;
    const long = UPPER + FORE;
    let need = 0;
    let turnTo = 0;
    let side = 0;
    for (const s of [-1, 1] as const) {
      const far = pose[s].p.distanceTo(V(s * REST.shoulder.x, REST.shoulder.y, REST.shoulder.z)) - long * 0.8;
      if (far > 0 && pose[s].p.z > 3) {
        need = max(need, far);
        turnTo += -s * clamp(far * 0.055, 0, 0.32);
        side += clamp((pose[s].p.x - s * 3) * 0.02, -0.12, 0.12) * clamp(far / 3, 0, 1);
      }
    }
    const quick = this.busyMoving ? 11 : 4.5;
    const lean = this.lean.to(this.posture + clamp(need * 0.115, 0, 0.8) + (machine ? 0 : 0.012 * drift(t, 3)), dt, quick);
    const yaw = this.yaw.to(turnTo + (machine ? 0 : 0.035 * drift(t, 1)), dt, quick);
    const roll = this.roll.to(side + (machine ? 0 : 0.02 * drift(t, 7)), dt, quick);

    set('hips').identity();
    this.joint(set('spine'), set('hips'), REST.spine, turn(lean * 0.52, yaw * 0.35, -roll * 0.5));
    this.joint(set('chest'), set('spine'), REST.chest, turn(lean * 0.48 - 0.012 * breath, yaw * 0.65, -roll * 0.5), V(0, 0.035 * breath, 0.02 * breath), V(1 + 0.008 * breath, 1, 1 + 0.018 * breath));

    // The head follows the eyes, the eyes are there first.
    const eyes = V(0, REST.face.y, 0.8).applyMatrix4(set('chest'));
    const to = this.gaze.clone().sub(eyes);
    const wantYaw = atan2(to.x, to.z);
    const wantPitch = -atan2(to.y, hypot(to.x, to.z));
    const slow = machine ? 3.6 : 6.5;
    let hy = this.headYaw.to(clamp((wantYaw - yaw) * 0.72, -1, 1), dt, slow);
    let hp = this.headPitch.to(clamp((wantPitch - lean) * 0.62, -0.55, 0.6), dt, slow);
    const hr = this.headRoll.to(this.headTilt + (machine ? 0 : 0.05 * drift(t, 5)) - roll * 0.5, dt);
    const since = t - this.nod.at;
    if (since > 0 && since < this.nod.times * 0.42) {
      const w = sin((since / 0.42) * PI * 2 - PI / 2) * 0.5 + 0.5;
      if (this.nod.shake) hy += sin((since / 0.42) * PI * 2) * 0.16;
      else hp += w * 0.2;
    }
    if (machine) {
      // Its wheels turn the head tooth by tooth.
      const tooth = 0.045;
      const notch = (a: number) => {
        const k = a / tooth;
        const f = k - Math.floor(k);
        return (Math.floor(k) + clamp((f - 0.6) / 0.4, 0, 1)) * tooth;
      };
      hy = notch(hy);
      hp = notch(hp);
    }
    this.joint(set('neck'), set('chest'), REST.neck, turn(hp * 0.42, hy * 0.4, -hr * 0.4));
    this.joint(set('head'), set('neck'), REST.head, turn(hp * 0.58, hy * 0.6, -hr * 0.6), undefined, child ? V(1.13, 1.13, 1.13) : undefined);

    const f = this.face;
    const m = this.mood;
    const smile = f.smile.to(m.smile, dt);
    const brow = f.brow.to(m.brow, dt);
    const frown = f.frown.to(child ? m.frown * 0.35 : m.frown, dt);
    const open = f.open.to(m.open, dt);
    const squint = f.squint.to(m.squint + max(0, smile) * 0.25, dt);
    const ey = this.eyeYaw.to(clamp(wantYaw - yaw - hy, -0.5, 0.5), dt);
    const ep = this.eyePitch.to(clamp(wantPitch - lean - hp, -0.4, 0.42), dt);
    const since2 = t - this.blink;
    const shut = since2 < 0.22 ? sin(clamp(since2 / 0.22, 0, 1) * PI) ** 0.6 : 0;
    const H = set('head');
    const Q0 = new THREE.Quaternion();
    this.joint(set('jaw'), H, V(0, REST.face.y - 0.35, -0.3), turn(open * 0.17 + 0.004 * breath, 0, 0));
    for (const [s, n] of [[1, 'L'], [-1, 'R']] as const) {
      const eye = V(s * REST.eye.x, REST.face.y + REST.eye.y, REST.eye.z);
      // The eyes look at one thing that is near: a little inwards.
      const cross = clamp(0.68 / max(6, to.length()), 0, 0.1);
      this.joint(set(`eye${n}`), H, eye, turn(ep, ey - s * cross, 0));
      const lift = (child ? 0.5 : 0.36) + 0.16 * brow - 0.22 * squint - 0.12 * frown;
      const upper = -lift + ep * 0.75;
      this.joint(set(`lid${n}`), H, eye, turn(upper + (0.34 - upper) * shut, 0, s * 0.05));
      this.joint(set(`under${n}`), H, eye, turn(0.4 - 0.24 * squint + ep * 0.3 - 0.06 * shut, 0, s * -0.04));
      const b = V(s * 0.7, REST.face.y + 0.5, 1.7);
      this.joint(set(`brow${n}`), H, b, turn(0, 0, s * (0.26 * frown - 0.1 * brow)), V(-s * 0.05 * frown, 0.17 * brow - 0.1 * frown - 0.03 * shut, 0.02 * frown));
      this.joint(set(`mouth${n}`), H, REST.face, Q0, V(s * 0.2 * max(0, smile) - s * 0.05 * min(0, smile), 0.25 * smile - 0.05 * open, -0.09 * abs(smile)));
      this.joint(set(`cheek${n}`), H, REST.face, Q0, V(s * 0.05 * max(0, smile), 0.16 * max(0, smile), 0.09 * max(0, smile)));
    }

    // The works in the chest go faster when it thinks.
    this.gearTurn += dt * (this.thinking || this.busyMoving ? 2.6 : 0.7);
    if (child) {
      // The bunches lag behind the head, and swing on when it stops.
      const w = this.swing;
      const n = Math.ceil(dt / 0.012);
      for (let i = 0; i < n; i++) {
        const h = dt / n;
        w.vx += h * (-95 * w.x - 5 * w.vx);
        w.vz += h * (-95 * w.z - 5 * w.vz);
        w.x += h * w.vx;
        w.z += h * w.vz;
      }
      const [all, tip] = [yaw + hy, lean + hp];
      w.x = clamp(w.x - (all - w.yaw) * 0.75, -0.5, 0.5);
      w.z = clamp(w.z - (tip - w.pitch) * 0.7, -0.5, 0.5);
      [w.yaw, w.pitch] = [all, tip];
      for (const [s, b] of [[1, 'gearA'], [-1, 'gearB']] as const) {
        // They hang down whichever way the head leans; the head is in the way inwards.
        const out = max(-0.12, s * (hr * 0.8 + w.x * 0.35));
        this.joint(set(b), H, V(s * BUNCH.x, BUNCH.y, BUNCH.z), turn(-tip * 0.55 - w.z - s * w.x, 0, s * out));
      }
    } else for (const g of GEARS) {
      const at = V(g.x, 3.2 + g.y, 1.72 + g.z);
      const way = g.bone === 'gearA' ? 1 : -1;
      const notch = clockwork((this.gearTurn * 1.6) % 1, 1) + Math.floor(this.gearTurn * 1.6);
      this.joint(set(g.bone), set('chest'), at, new THREE.Quaternion().setFromAxisAngle(V(0, sin(0.12), cos(0.12)), (way * notch * 0.45 * 16) / g.teeth));
    }

    for (const s of [-1, 1] as const) this.arm(s, pose[s]);
    if (this.held) {
      // The piece hangs between the finger tips, upright.
      const tip = this.pinchAt.clone();
      if (this.heldBy > 0) tip.x = -tip.x;
      const p = pose[this.heldBy];
      const w = tip.applyQuaternion(p.q).add(this.wrist[this.heldBy]).applyMatrix4(this.home);
      this.held.at(w.setY(max(min(this.held.from.y, this.held.to.y), w.y - this.held.hold)));
    } else this.heldBy = this.busyMoving && this.arms[1].now.p.z > this.arms[-1].now.p.z ? 1 : -1;
  }
  private heldBy: -1 | 1 = -1;
  private wrist: Record<-1 | 1, THREE.Vector3> = { [-1]: V(0, 0, 0), 1: V(0, 0, 0) } as Record<-1 | 1, THREE.Vector3>;

  private arm(s: -1 | 1, pose: Pose) {
    const D = (b: (typeof ARM)[number]) => this.d[armBone(s, b)];
    const S0 = V(s * REST.shoulder.x, REST.shoulder.y, REST.shoulder.z);
    const E0 = V(s * REST.elbow.x, REST.elbow.y, REST.elbow.z);
    const W0 = V(s * REST.wrist.x, REST.wrist.y, REST.wrist.z);
    const chest = this.d[boneOf('chest')];
    // The shoulder goes along a little with a far or a high hand.
    const S = S0.clone().applyMatrix4(chest);
    const reach = clamp((pose.p.distanceTo(S) - (UPPER + FORE) * 0.82) / 2, 0, 1);
    const up = clamp((pose.p.y - 5) / 5, 0, 1);
    const move = V(-s * (0.3 * reach + (this.manner.child ? 0.5 : 0)), 0.35 * up + 0.12 * reach, 0.75 * reach);
    this.joint(D('shoulder'), chest, S0, new THREE.Quaternion(), move);
    S.copy(S0).applyMatrix4(D('shoulder'));
    const W = pose.p.clone();
    const to = W.clone().sub(S);
    const dist = clamp(to.length(), 1.5, (UPPER + FORE) * 0.995);
    to.normalize();
    W.copy(S).addScaledVector(to, dist);
    this.wrist[s] = W;
    // Where the elbow goes: down and out, and for a hand at the face, onto the table.
    const pole = V(s * (0.55 - 0.25 * up), -1, 0.15 + 0.55 * up);
    pole.addScaledVector(to, -pole.dot(to)).normalize();
    const a = (UPPER * UPPER + dist * dist - FORE * FORE) / (2 * dist);
    const h = Math.sqrt(max(0, UPPER * UPPER - a * a));
    const E = S.clone().addScaledVector(to, a).addScaledVector(pole, h);
    // Over the board the elbow stays above the pieces: it swings outwards until it does.
    const out = V(s, 0.25, -0.1);
    out.addScaledVector(to, -out.dot(to)).normalize();
    for (let i = 1; i <= 10 && E.y < 0.55 + clamp((E.z - 3.2) * 0.8, 0, 1.9); i++) {
      const k = pole.clone().lerp(out, i / 10).normalize();
      E.copy(S).addScaledVector(to, a).addScaledVector(k, h);
      if (i === 10 || E.y >= 0.55 + clamp((E.z - 3.2) * 0.8, 0, 1.9)) pole.copy(k);
    }
    const frame = (x: THREE.Vector3, y: THREE.Vector3, z: THREE.Vector3) => {
      const u = y.clone().sub(x).normalize();
      const n = u.clone().cross(z.clone().sub(y).normalize());
      if (n.lengthSq() < 1e-6) n.copy(pole).cross(u);
      n.normalize();
      return { u, n, w: z.clone().sub(y).normalize() };
    };
    const was = frame(S0, E0, W0);
    const is = frame(S, E, W);
    // With the arm nearly straight, the plane of the bend is that of the pole.
    is.n.copy(is.u).cross(pole).negate().normalize();
    if (is.n.dot(E.clone().sub(S).cross(W.clone().sub(E))) < 0) is.n.negate();
    const basis = (u: THREE.Vector3, n: THREE.Vector3) => {
      const k = n.clone().addScaledVector(u, -n.dot(u)).normalize();
      return new THREE.Matrix4().makeBasis(u, k, u.clone().cross(k));
    };
    const rigid = (into: THREE.Matrix4, q: THREE.Matrix4, from: THREE.Vector3, at: THREE.Vector3) => into.makeTranslation(at.x, at.y, at.z).multiply(q).multiply(new THREE.Matrix4().makeTranslation(-from.x, -from.y, -from.z));
    rigid(D('upper'), basis(is.u, is.n).multiply(basis(was.u, was.n).transpose()), S0, S);
    rigid(D('fore'), basis(is.w, is.n).multiply(basis(was.w, was.n).transpose()), E0, E);
    const hand = rigid(D('hand'), new THREE.Matrix4().makeRotationFromQuaternion(pose.q), W0, W);
    FINGERS.forEach((f, i) => {
      const at = V(-s * f.at.x, f.at.y, f.at.z);
      const dir = V(-s * f.dir.x, f.dir.y, f.dir.z);
      const [q1, q2] = this.fingerTurns(i, pose.grip, s);
      const one = D(`${f.name}1`);
      this.joint(one, hand, at.clone().add(W0), q1);
      this.joint(D(`${f.name}2`), one, at.addScaledVector(dir, f.long[0]).add(W0), q2);
    });
  }

  /** How the two joints of a finger turn for a grip. */
  private fingerTurns(i: number, g: Grip, s: -1 | 1): [THREE.Quaternion, THREE.Quaternion] {
    const [a, b] = [g.bend[i * 2], g.bend[i * 2 + 1]];
    const about = (x: number, y: number, z: number, by: number) => new THREE.Quaternion().setFromAxisAngle(V(x, s < 0 ? y : -y, s < 0 ? z : -z).normalize(), by);
    // The thumb closes across the palm, against the others.
    if (i === 0) return [about(0.55, -0.62, -0.3, a), about(0.35, -0.8, -0.3, b)];
    const wide = about(0, 1, 0, g.spread * (2.4 - i));
    return [wide.multiply(about(1, 0, 0, a)), about(1, 0, 0, b)];
  }

  /** Where the tips of thumb, index and middle finger meet, from the wrist of the right hand. */
  private pinchPoint(): THREE.Vector3 {
    const sum = V(0, 0, 0);
    for (const i of [0, 1, 2]) {
      const f = FINGERS[i];
      const [q1, q2] = this.fingerTurns(i, GRIPS.pinch, -1);
      const tip = f.dir.clone().multiplyScalar(f.long[1]).applyQuaternion(q2).addScaledVector(f.dir, f.long[0]).applyQuaternion(q1).add(f.at);
      sum.addScaledVector(tip, i === 0 ? 0.5 : 0.25);
    }
    return sum;
  }

  /** A rough body of rods, for the shadow and the reflection in the ray-traced picture: from, thickness, to, colour. */
  rods(): { a: THREE.Vector3; b: THREE.Vector3; r: number; cloth: boolean }[] {
    const at = (b: Bone, p: THREE.Vector3) => p.clone().applyMatrix4(this.d[boneOf(b)]).applyMatrix4(this.home);
    const out = [
      { a: at('head', V(0, REST.face.y + 0.5, -0.2)), b: at('head', V(0, REST.face.y - 0.7, 0.2)), r: 1.75, cloth: false },
      { a: at('chest', V(-1.7, 4.4, -0.2)), b: at('chest', V(1.7, 4.4, -0.2)), r: 1.7, cloth: true },
      { a: at('spine', V(0, 2.6, 0)), b: at('spine', V(0, -2.5, 0)), r: 2.3, cloth: true },
    ];
    for (const s of [-1, 1] as const) {
      const p = (b: 'upper' | 'fore' | 'hand', q: THREE.Vector3) => V(s * q.x, q.y, q.z).applyMatrix4(this.d[armBone(s, b)]).applyMatrix4(this.home);
      out.push({ a: p('upper', REST.shoulder), b: p('upper', REST.elbow), r: 0.9, cloth: true });
      out.push({ a: p('fore', REST.elbow), b: p('fore', REST.wrist), r: 0.62, cloth: true });
      out.push({ a: p('hand', REST.wrist), b: p('hand', V(REST.wrist.x, REST.wrist.y, REST.wrist.z + 1.9)), r: 0.42, cloth: false });
    }
    for (const o of out) o.r *= SIZE;
    return out;
  }
}
