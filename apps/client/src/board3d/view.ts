// The 3D board: draws the position in a place, moves the men, and says which
// square is under the pointer. The rules and the clicks stay with `Board`.

import * as THREE from 'three';
import { FILES } from '../chess';
import type { Color } from '../types';
import { lookUniforms, M, OWN, personMaterial, quickMaterial, RODS, setMaterials, shadowMaterial, skyMaterial, type Material, type MenId, type Tint } from './materials';
import type { PersonId } from './people';
import { PLACES, type PlaceId } from './places';
import { Player, SEAT, SIZE, type Carry, type Ended } from './player';
import { sculpted } from './sculpted';
import { Builder, pieceShape, type Role } from './shapes';
import { Tracer } from './tracer';

export const MEN: { id: MenId; name: string; white: Material; black: Material; frame: Material; board: 1 | 2 }[] = [
  { id: 'wood', name: 'Wood', board: 1, white: { color: '#e3bf86', rough: 0.24, kind: 'wood', scale: 1.7 }, black: { color: '#3a1d12', rough: 0.2, kind: 'wood', scale: 1.7 }, frame: { color: '#4a2817', rough: 0.25, kind: 'wood', scale: 0.7 } },
  { id: 'marble', name: 'Marble', board: 2, white: { color: '#efece4', rough: 0.12, kind: 'marble', scale: 1.5 }, black: { color: '#1b1d21', rough: 0.1, kind: 'marble', scale: 1.5 }, frame: { color: '#2a2c31', rough: 0.14, kind: 'marble', scale: 0.7 } },
  { id: 'metal', name: 'Gold and steel', board: 2, white: { color: '#e6b04c', rough: 0.22, metal: 1 }, black: { color: '#4b5160', rough: 0.24, metal: 1 }, frame: { color: '#1c1a18', rough: 0.2, kind: 'wood', scale: 0.7 } },
];

export interface Look3D {
  place: PlaceId;
  men: MenId;
  rays: boolean;
  /** The colours of the squares. */
  light: string;
  dark: string;
  coords: boolean;
}

export interface Man {
  square: number;
  role: Role;
  color: Color;
}

export interface Arrow3D {
  from: string;
  to: string;
  color: string;
}

/** Who sits across the board. */
export interface Rival3D {
  id: PersonId;
  color: Color;
  thinking: boolean;
  ended: Ended | null;
  /** Another one is another game. */
  round: number | string;
  /** The board shows the game as it stands, not an earlier move. */
  live: boolean;
  /** The clock is short: no time for slow hands. */
  hurry: boolean;
}

/** Enough for a clean picture; then it rests. */
const ENOUGH = 700;
const MOVE_MS = 280;
/** How high the camera stands (an angle): over the board, or so that it looks somebody in the face. */
const UP = 0.58;
const UP_FACING = 0.53;
/** Lets the app draw and answer in between two pieces of work. */
const breath = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
/** Phones and tablets get people of fewer triangles. */
const isSmall = () => window.matchMedia?.('(pointer: coarse)').matches ?? false;

const placeOf = (square: number): [number, number] => [(square % 8) - 3.5, Math.floor(square / 8) - 3.5];
const nameToIndex = (s: string) => (8 - Number(s[1])) * 8 + FILES.indexOf(s[0]);
const indexToName = (i: number) => FILES[i % 8] + String(8 - Math.floor(i / 8));

/** How high each of them reaches, with what is on the head. */
const HEAD: Record<PersonId, number> = { turk: 12.6, kofi: 11.8, arjun: 11.7, betty: 11.9, daisy: 12.3 };

interface Standing extends Man {
  mesh: THREE.Mesh;
  from?: THREE.Vector3;
  start?: number;
  hop?: number;
  /** In somebody's hand, or waiting to be: the hand says where it is. */
  held?: boolean;
  /** Taken: where it stands beside the board. */
  aside?: THREE.Vector3;
}

export class View3D {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private over = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(40, 1, 0.5, 2600);
  private look = lookUniforms();
  private material: THREE.MeshStandardMaterial;
  private sun = new THREE.DirectionalLight(0xffffff, 1);
  private dome: THREE.Mesh;
  private lampLights: THREE.PointLight[] = [];
  private scenery: THREE.Mesh | null = null;
  private env: THREE.WebGLRenderTarget | null = null;
  private men: Standing[] = [];
  private shapes = new Map<string, THREE.BufferGeometry>();
  private tracer: Tracer | null = null;
  private tracerReady = false;
  private menStale = true;
  private labels = new Map<Color, THREE.Mesh>();
  private arrows = new THREE.Group();
  private options: Look3D | null = null;
  private side: Color = 'w';
  private turn = { around: 0, up: UP, zoom: 1 };
  private frame = 0;
  private gone = false;
  private dirty = true;
  private dragged: { square: number; at: THREE.Vector3 } | null = null;
  private distance = 20;
  private size = 0;
  /** How much of the canvas's own sharpness the ray tracer uses; less on slow machines. */
  private share = 1;
  /** Counts the times the light was set up; while one is under way, the last picture stays. */
  private lighting = 0;
  private lit = false;
  private hideMen = false;
  private rival: Rival3D | null = null;
  private player: Player | null = null;
  private skin = personMaterial();
  private inFront = shadowMaterial(this.look, true);
  private shade = shadowMaterial(this.look, false);
  /** The men that were taken, beside the board. */
  private taken: Standing[] = [];
  /** What is left to do for a move that is being made by hand. */
  private settle: (() => void)[] = [];
  /** The move is being made by hand. */
  private carrying = false;
  /** To be told when the piece that moves stands on its square. */
  private down: (() => void) | null = null;
  private lived = 0;
  private still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

  constructor(private canvas: HTMLCanvasElement, private onProgress?: (part: number) => void) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.autoClear = false;
    this.material = quickMaterial(this.look, this.renderer.capabilities.maxFragmentUniforms >= 400);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    const dome = (this.dome = new THREE.Mesh(new THREE.SphereGeometry(1200, 32, 20), skyMaterial(this.look)));
    dome.frustumCulled = false;
    this.scene.add(dome, this.sun, this.sun.target);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.radius = 2.2;
    this.sun.shadow.normalBias = 0.02;
    this.sun.shadow.bias = -0.0004;
    const s = this.sun.shadow.camera;
    Object.assign(s, { left: -15, right: 15, top: 15, bottom: -15, near: 1, far: 90 });
    this.over.add(this.arrows);
    canvas.addEventListener('webglcontextlost', this.lost);
    this.loop();
  }

  private lost = (e: Event) => {
    e.preventDefault();
    this.onLost?.();
  };
  onLost?: () => void;
  onNoRays?: () => void;

  /**
   * Everything the first picture needs, in pieces, so that the app does not
   * stand still meanwhile. False if the view was given up before it was done.
   */
  async prepare(o: Look3D): Promise<boolean> {
    for (const role of ['p', 'r', 'n', 'b', 'q', 'k'] as Role[]) {
      pieceShape(role);
      await breath();
      if (this.gone) return false;
    }
    this.setLook(o);
    return this.untilLit();
  }

  private async untilLit(): Promise<boolean> {
    while (!this.gone && !this.lit) await new Promise((resolve) => setTimeout(resolve, 16));
    return !this.gone;
  }

  setLook(o: Look3D) {
    const was = this.options;
    this.options = o;
    const place = PLACES[o.place];
    const men = MEN.find((m) => m.id === o.men) ?? MEN[0];
    setMaterials(this.look, 0, [men.white, men.black, { color: '#ffffff', rough: men.board === 2 ? 0.14 : 0.3, kind: 'board' }, men.frame, { color: '#20331f', rough: 1 }]);
    // The colours of the flat board are pale; in the light of a place they need more depth.
    this.look.uLight.value.set(o.light).multiplyScalar(0.8);
    this.look.uDark.value.set(o.dark).multiplyScalar(0.42);
    this.look.uBoardKind.value = men.board;
    if (was?.place !== o.place) this.goTo(o.place);
    else if (was.men !== o.men || was.light !== o.light || was.dark !== o.dark) void this.lightUp();
    this.renderer.toneMappingExposure = place.exposure;
    for (const l of this.labels.values()) l.visible = false;
    const l = this.label(this.side);
    l.visible = o.coords;
    if (o.rays && !this.tracer) this.startTracer();
    if (!o.rays && this.tracer) {
      this.tracer.dispose();
      this.tracer = null;
      this.tracerReady = false;
      this.onProgress?.(0);
    }
    this.changed();
  }

  private startTracer() {
    const t = new Tracer(this.renderer, this.look);
    this.tracer = t;
    this.tracerReady = false;
    if (this.scenery && this.options) t.setPlace(this.scenery.geometry, PLACES[this.options.place]);
    this.menStale = true;
    this.fitTracer();
    t.setMen(this.gather());
    this.menStale = false;
    // A graphics chip that cannot run the program keeps the quick picture.
    let refused = false;
    this.renderer.debug.onShaderError = () => (refused = true);
    t.prepare().then(
      () => {
        if (this.tracer !== t) return;
        this.renderer.debug.onShaderError = null;
        if (refused) this.onNoRays?.();
        else this.tracerReady = true;
      },
      () => undefined,
    );
  }

  private goTo(id: PlaceId) {
    const place = PLACES[id];
    setMaterials(this.look, OWN, place.materials);
    this.look.uSky.value = place.sky;
    this.look.uSunDir.value.set(...place.sun.dir).normalize();
    this.look.uSunColor.value.set(...place.sun.color);
    const b = new Builder();
    // The board itself: its frame, and the squares a hair above it.
    b.box(9.3, 0.5, 9.3, 0, -0.262, 0, M.frame);
    const f = new THREE.PlaneGeometry(8, 8).rotateX(-Math.PI / 2);
    b.add(f, M.board);
    for (const s of [-1, 1]) {
      b.box(9.3, 0.05, 0.64, 0, 0.002, s * 4.33, M.frame);
      b.box(0.64, 0.05, 8.02, s * 4.33, 0.002, 0, M.frame);
    }
    place.build(b);
    const g = b.build();
    if (this.scenery) {
      this.scene.remove(this.scenery);
      this.scenery.geometry.dispose();
    }
    this.scenery = new THREE.Mesh(g, this.material);
    this.scenery.receiveShadow = true;
    this.scenery.castShadow = true;
    this.scenery.frustumCulled = false;
    this.scene.add(this.scenery);

    for (const l of this.lampLights) this.scene.remove(l);
    this.lampLights = [];
    const sun = Math.max(...place.sun.color);
    if (place.lamps.length) {
      // The strongest lamp throws the shadows of the quick picture.
      const main = place.lamps.reduce((a, l) => (l.color[0] > a.color[0] ? l : a));
      const dir = new THREE.Vector3(...main.at);
      this.sun.position.copy(dir.clone().normalize().multiplyScalar(40));
      const area = 4 * new THREE.Vector3(...main.u).cross(new THREE.Vector3(...main.v)).length();
      const power = area / dir.lengthSq();
      this.sun.color.setRGB(main.color[0], main.color[1], main.color[2]).multiplyScalar(1 / main.color[0]);
      // Most of it throws shadows; the rest lights the room around. What is above the lamp must not shade it.
      this.sun.intensity = main.color[0] * power * 0.7;
      this.sun.shadow.camera.near = 40 - dir.length() + 1.5;
      for (const l of place.lamps) {
        const p = new THREE.PointLight(new THREE.Color(l.color[0], l.color[1], l.color[2]).multiplyScalar(1 / Math.max(...l.color)), Math.max(...l.color) * 4 * new THREE.Vector3(...l.u).cross(new THREE.Vector3(...l.v)).length() * (l === main ? 0.3 : 0.6), 0, 2);
        p.position.set(...l.at);
        this.lampLights.push(p);
      }
      this.scene.add(...this.lampLights);
    } else {
      this.sun.position.copy(this.look.uSunDir.value).multiplyScalar(40);
      this.sun.color.setRGB(place.sun.color[0] / sun, place.sun.color[1] / sun, place.sun.color[2] / sun);
      this.sun.intensity = sun;
      this.sun.shadow.camera.near = 1;
    }
    this.sun.shadow.camera.updateProjectionMatrix();
    void this.lightUp();
    this.tracer?.setPlace(g, place);
  }

  /**
   * Light from all around, for the quick picture: what is seen from just over
   * the board. The graphics chip needs a while for its programs the first time
   * (one kind without that light, one with it, one for the screen); they are
   * made beside the app, and the last picture stays until all is there.
   */
  private async lightUp() {
    const mine = ++this.lighting;
    this.lit = false;
    const over = () => this.gone || this.lighting !== mine;
    const target = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType });
    const gen = new THREE.PMREMGenerator(this.renderer);
    let first: THREE.WebGLRenderTarget | null = null;
    try {
      await this.programs(null, target);
      if (over()) return;
      first = this.around(gen, null);
      await this.programs(first.texture, target);
      if (over()) return;
      await this.programs(first.texture, null);
      if (over()) return;
      // Once more, now that the first light falls on things.
      const env = this.around(gen, first.texture);
      this.scene.environment = env.texture;
      this.env?.dispose();
      this.env = env;
      this.lit = true;
      this.changed();
    } finally {
      // Whoever comes after this one lights the scene anew.
      if (!this.lit && this.scene.environment === first?.texture) this.scene.environment = this.env?.texture ?? null;
      first?.dispose();
      target.dispose();
      gen.dispose();
    }
  }

  /** Has the programs for the scene made, for the light `env` and the place it is drawn to (null is the screen). */
  private async programs(env: THREE.Texture | null, target: THREE.WebGLRenderTarget | null, only?: THREE.Object3D) {
    const r = this.renderer;
    const was = this.scene.environment;
    this.scene.environment = env;
    r.setRenderTarget(target);
    if (target) r.toneMapping = THREE.NoToneMapping;
    const made = r.compileAsync(only ?? this.scene, this.camera, this.scene);
    r.toneMapping = THREE.ACESFilmicToneMapping;
    r.setRenderTarget(null);
    this.scene.environment = was;
    // A chip that never says it is done is not waited for: then drawing waits.
    await Promise.race([made, new Promise((resolve) => setTimeout(resolve, 5000))]);
  }

  /** What is seen from just over the board, the men and the person left out. */
  private around(gen: THREE.PMREMGenerator, env: THREE.Texture | null): THREE.WebGLRenderTarget {
    const hidden = [...this.men, ...this.taken].map((m) => m.mesh).concat(this.player ? (this.player.mesh as THREE.Mesh) : []);
    const seen = hidden.map((m) => m.visible);
    for (const m of hidden) m.visible = false;
    this.look.uStands.value = this.look.uRods.value = 0;
    this.scene.environment = env;
    this.renderer.toneMapping = THREE.NoToneMapping;
    const got = gen.fromScene(this.scene, 0.02, 0.6, 2600, { position: new THREE.Vector3(0, 2.6, 0) });
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    hidden.forEach((m, i) => (m.visible = seen[i]));
    return got;
  }

  private shape(role: Role, color: Color): THREE.BufferGeometry {
    const key = color + role;
    let g = this.shapes.get(key);
    if (!g) {
      g = pieceShape(role).clone();
      // Knights stand a little sideways, so that they are known at a glance.
      if (role === 'n') g.rotateY(0.95);
      if (color === 'b') g.rotateY(Math.PI);
      (g.getAttribute('mat').array as Float32Array).fill(color === 'w' ? M.white : M.black);
      this.shapes.set(key, g);
    }
    return g;
  }

  setMen(men: Man[], hidden: boolean) {
    this.hideMen = hidden;
    this.finishMove();
    const now = performance.now();
    const before = this.men.length;
    const left = [...this.men];
    const next: Standing[] = [];
    const take = (test: (s: Standing) => boolean) => {
      const i = left.findIndex(test);
      return i < 0 ? null : left.splice(i, 1)[0];
    };
    const coming: Man[] = [];
    for (const m of men) {
      const same = take((s) => s.square === m.square && s.role === m.role && s.color === m.color);
      if (same) next.push(same);
      else coming.push(m);
    }
    // A whole new position is just shown; a move is made by hand.
    const isMove = coming.length > 0 && coming.length <= 2 && men.length <= before && men.length >= before - 1;
    const rival = this.player && this.rival;
    // The person makes their own moves by hand, if anybody can see it.
    const byHand = isMove && !!rival && rival.live && coming[0].color === rival.color && !hidden && !document.hidden && this.canvas.offsetParent !== null;
    const carries: Carry[] = [];
    if (rival && isMove && men.length < before) {
      const i = left.findIndex((s) => s.color !== coming[0].color);
      if (i >= 0) this.setAside(left.splice(i, 1)[0], byHand ? carries : null, now);
    } else if (!isMove && this.taken.length) {
      for (const s of this.taken) this.scene.remove(s.mesh);
      this.taken = [];
    }
    // When castling, the king goes first.
    if (byHand) coming.sort((a) => (a.role === 'k' ? -1 : 0));
    for (const m of coming) {
      const [x, z] = placeOf(m.square);
      const moved = take((s) => s.role === m.role && s.color === m.color);
      const s: Standing = moved ?? { ...m, mesh: new THREE.Mesh(this.shape(m.role, m.color), this.material) };
      if (byHand) {
        const goal = new THREE.Vector3(x, 0, z);
        // A pawn that is promoted is carried to its square, and there it is another piece.
        const pawn = moved ? null : left.find((p) => p.color === m.color && p.role === 'p');
        const hand = moved ?? pawn;
        s.held = true;
        s.from = undefined;
        if (pawn) {
          left.splice(left.indexOf(pawn), 1);
          s.mesh.position.copy(goal);
          s.mesh.visible = false;
          this.settle.push(() => {
            this.scene.remove(pawn.mesh);
            s.mesh.visible = !this.hideMen;
          });
        }
        if (hand) carries.push(this.carry(hand.mesh, goal, m.role === 'n' || Math.abs(hand.square - m.square) === 2 ? 2 : 0));
        this.settle.push(() => {
          s.held = false;
          s.mesh.position.copy(goal);
        });
      } else if (moved && isMove) {
        const held = this.dragged?.square === moved.square || moved.mesh.position.y > 0.2;
        s.from = moved.mesh.position.clone();
        s.start = now - (held ? MOVE_MS * 0.6 : 0);
        s.hop = m.role === 'n' && !held ? 1.6 : 0.35;
      } else s.mesh.position.set(x, 0, z);
      s.square = m.square;
      s.mesh.castShadow = s.mesh.receiveShadow = true;
      this.scene.add(s.mesh);
      next.push(s);
    }
    for (const s of left) this.scene.remove(s.mesh);
    this.men = next;
    for (const s of [...next, ...this.taken]) if (!s.held) s.mesh.visible = !hidden;
    this.dragged = null;
    if (carries.length) {
      this.carrying = true;
      const last = carries[carries.length - 1];
      const { at } = last;
      last.at = (p) => {
        at(p);
        if (!p) this.isDown();
      };
      this.player!.play(carries, () => this.finishMove(true));
      if (men.length < before) this.settle.push(() => this.player?.react('gotOne'));
    } else if (rival && isMove) {
      const to = coming[0].square;
      this.player!.follow(new THREE.Vector3(placeOf(to)[0], 0.4, placeOf(to)[1]));
      if (men.length < before && coming[0].color !== rival.color) this.player!.react('hit');
    }
    this.menStale = true;
    this.changed();
  }

  /** Calls `f` once the move under way is done: when the piece touches the board. */
  whenDown(f: () => void) {
    if (this.carrying) {
      this.down = f;
      return;
    }
    const now = performance.now();
    const left = Math.max(0, ...this.men.filter((s) => s.from).map((s) => (s.start ?? now) + MOVE_MS - now));
    if (left > 0) window.setTimeout(f, left);
    else f();
  }

  private isDown() {
    this.carrying = false;
    const f = this.down;
    this.down = null;
    f?.();
  }

  /** Everything of a move made by hand is where it belongs, whether the hand was done or not. */
  private finishMove(done = false) {
    if (!done) this.player?.stopCarrying();
    const todo = this.settle;
    this.settle = [];
    for (const f of todo) f();
    this.isDown();
    if (todo.length) this.changed();
  }

  private carry(mesh: THREE.Mesh, to: THREE.Vector3, lift: number): Carry {
    const from = mesh.position.clone();
    const box = mesh.geometry.boundingBox ?? (mesh.geometry.computeBoundingBox(), mesh.geometry.boundingBox!);
    const way = Math.hypot(to.x - from.x, to.z - from.z);
    return { from, to, hold: box.max.y * 0.8, lift: lift || Math.min(1.3, 0.35 + way * 0.16), at: (p) => mesh.position.copy(p ?? to) };
  }

  /** A man is taken: it goes beside the board, to the right of the one who took it. */
  private setAside(s: Standing, carries: Carry[] | null, now: number) {
    const dir = s.color === 'b' ? 1 : -1;
    const n = this.taken.filter((t) => t.color === s.color).length;
    const goal = new THREE.Vector3(dir * (5.35 + Math.floor(n / 8) * 0.85), -0.52, dir * (3.3 - (n % 8) * 0.86));
    s.aside = goal;
    this.taken.push(s);
    if (carries) {
      s.held = true;
      s.from = undefined;
      carries.push(this.carry(s.mesh, goal, 2.3));
      this.settle.push(() => {
        s.held = false;
        s.mesh.position.copy(goal);
      });
    } else Object.assign(s, { from: s.mesh.position.clone(), start: now, hop: 1.5 });
  }

  /** Somebody sits across the board, or nobody does. */
  setRival(r: Rival3D | null) {
    const was = this.rival;
    this.rival = r;
    if (!was !== !r) this.turn = { around: 0, up: r ? UP_FACING : UP, zoom: 1 };
    if (!r || was?.id !== r.id) {
      this.finishMove();
      if (this.player) {
        this.scene.remove(this.player.mesh);
        this.player.dispose();
        this.player = null;
        this.look.uRods.value = 0;
      }
    }
    if (!r || was?.round !== r.round) {
      for (const s of this.taken) this.scene.remove(s.mesh);
      this.taken = [];
      this.menStale = true;
    }
    if (!r) return this.changed();
    if (!this.player) {
      void sculpted(r.id, isSmall() ? 1.5 : 1).then(async (g) => {
        const wanted = () => !this.gone && !this.player && this.rival?.id === r.id;
        if (!(await this.untilLit()) || !wanted()) return;
        const p = new Player(r.id, g, this.skin);
        await this.programs(this.scene.environment, null, p.mesh);
        const now = this.rival;
        if (!wanted() || !now) return p.dispose();
        this.player = p;
        p.still = this.still;
        p.hurry = now.hurry ? 0.6 : 1;
        p.sit(now.color === 'b' ? 1 : -1);
        this.scene.add(p.mesh);
        // Whoever comes to a game that is over knows how it went.
        if (now.ended) p.end(now.ended);
        else p.greet();
        if (now.thinking) p.think(true);
        this.changed();
      });
      return this.changed();
    }
    const p = this.player;
    p.hurry = r.hurry ? 0.6 : 1;
    if (was?.color !== r.color) {
      this.finishMove();
      p.sit(r.color === 'b' ? 1 : -1);
      this.changed();
    }
    if (was?.round !== r.round) {
      this.finishMove();
      p.greet();
    }
    p.think(r.thinking);
  }

  /** What happened on the board, once the men are on their way. */
  tellRival(what: { check: Color | null; ended: Ended | null }) {
    const [p, r] = [this.player, this.rival];
    if (!p || !r) return;
    if (what.ended) p.end(what.ended);
    else if (what.check) p.react(what.check === r.color ? 'check' : 'givesCheck');
  }

  setSquares(tints: (Tint | null)[], dots: number[]) {
    const c = new THREE.Color();
    this.look.uTint.value.forEach((v, i) => {
      const t = tints[i];
      if (t) {
        c.setRGB(t[0] / 255, t[1] / 255, t[2] / 255, THREE.SRGBColorSpace);
        v.set(c.r, c.g, c.b, t[3]);
      } else v.set(0, 0, 0, 0);
    });
    this.look.uDot.value.set(dots);
    this.changed();
  }

  setArrows(list: Arrow3D[]) {
    for (const o of [...this.arrows.children] as THREE.Mesh[]) {
      o.geometry.dispose();
      (o.material as THREE.Material).dispose();
      this.arrows.remove(o);
    }
    for (const a of list) {
      const [x1, z1] = placeOf(nameToIndex(a.from));
      const [x2, z2] = placeOf(nameToIndex(a.to));
      const len = Math.hypot(x2 - x1, z2 - z1);
      if (!len) continue;
      const s = new THREE.Shape();
      const [w, head] = [0.085, 0.42];
      const end = len - 0.12;
      s.moveTo(0.18, -w);
      s.lineTo(end - head, -w);
      s.lineTo(end - head, -0.24);
      s.lineTo(end, 0);
      s.lineTo(end - head, 0.24);
      s.lineTo(end - head, w);
      s.lineTo(0.18, w);
      const m = new THREE.Mesh(new THREE.ShapeGeometry(s), new THREE.MeshBasicMaterial({ color: a.color, transparent: true, opacity: 0.72, depthTest: false, side: THREE.DoubleSide, toneMapped: false }));
      m.rotation.set(-Math.PI / 2, 0, -Math.atan2(z2 - z1, x2 - x1));
      m.position.set(x1, 0.03, z1);
      this.arrows.add(m);
    }
    this.dirty = true;
  }

  setSide(side: Color) {
    if (side === this.side) return;
    this.side = side;
    this.turn.around = 0;
    if (this.options) {
      for (const l of this.labels.values()) l.visible = false;
      this.label(side).visible = this.options.coords;
    }
    this.changed();
  }

  /** The letters and numbers on the frame, on the near side and the left. */
  private label(side: Color): THREE.Mesh {
    const have = this.labels.get(side);
    if (have) return have;
    const c = document.createElement('canvas');
    c.width = c.height = 1024;
    const x = c.getContext('2d')!;
    x.fillStyle = 'rgba(255, 244, 224, 0.85)';
    x.font = '600 32px "Host Grotesk Variable", "Host Grotesk", sans-serif';
    x.textAlign = 'center';
    x.textBaseline = 'middle';
    const u = 1024 / 9.3;
    for (let i = 0; i < 8; i++) {
      const mid = (1.15 + i) * u;
      x.fillText(side === 'w' ? FILES[i] : FILES[7 - i], mid, 1024 - 0.32 * u);
      x.fillText(String(side === 'w' ? 8 - i : i + 1), 0.32 * u, mid);
    }
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 8;
    const m = new THREE.Mesh(new THREE.PlaneGeometry(9.3, 9.3), new THREE.MeshBasicMaterial({ map: t, transparent: true, depthTest: false, toneMapped: false }));
    m.rotation.set(-Math.PI / 2, 0, side === 'w' ? 0 : Math.PI);
    m.position.y = 0.03;
    this.over.add(m);
    this.labels.set(side, m);
    return m;
  }

  // --- The camera -------------------------------------------------------

  orbit(dx: number, dy: number) {
    this.turn.around -= dx * 0.006;
    this.turn.up = Math.min(1.5, Math.max(0.16, this.turn.up + dy * 0.005));
    this.changed();
  }

  zoom(by: number) {
    this.turn.zoom = Math.min(1.9, Math.max(0.55, this.turn.zoom * by));
    this.changed();
  }

  resetCamera() {
    this.turn = { around: 0, up: this.rival ? UP_FACING : UP, zoom: 1 };
    this.changed();
  }

  private aim() {
    const { around, up, zoom } = this.turn;
    const a = around + (this.side === 'w' ? 0 : Math.PI);
    const dir = new THREE.Vector3(Math.sin(a) * Math.cos(up), Math.sin(up), Math.cos(a) * Math.cos(up));
    const cam = this.camera;
    // Near enough that the whole board just fits across, wherever it is seen from.
    const corners = [-4.65, 4.65].flatMap((x) => [-4.65, 4.65].map((z) => new THREE.Vector3(x, 0, z)));
    const tan = Math.tan((cam.fov * Math.PI) / 360);
    const right = new THREE.Vector3(Math.cos(a), 0, -Math.sin(a));
    const above = new THREE.Vector3().crossVectors(dir, right);
    let need = 0;
    for (const c of corners) need = Math.max(need, Math.abs(c.dot(right)) / (tan * 0.985) + c.dot(dir));
    // The board sits low in the picture, so that more of the place is seen over it.
    let low = 1;
    const sink = (far: number) => {
      low = 1;
      for (const c of corners) low = Math.min(low, c.dot(above) / ((far - c.dot(dir)) * tan));
    };
    sink(need);
    const p = this.player;
    if (p && this.rival) {
      // Whoever walks around to the other side does not want to look into a neck.
      const there = this.rival.color === 'b' ? -1 : 1;
      p.mesh.visible = dir.z * there < 0.35;
      // Far enough that the face is in the picture.
      const top = new THREE.Vector3(0, HEAD[this.rival.id] * SIZE, there * (SEAT - 1.4));
      if (p.mesh.visible) for (let i = 0; i < 40 && top.dot(above) / ((need - top.dot(dir)) * tan) - 0.985 - low > 0.99; i++) sink((need *= 1.015));
    }
    this.distance = need / zoom;
    sink(this.distance);
    cam.position.copy(dir).multiplyScalar(this.distance);
    cam.up.copy(above);
    cam.lookAt(0, 0, 0);
    cam.aspect = 1;
    cam.updateProjectionMatrix();
    const shift = zoom >= 1 ? -0.985 - low : 0;
    cam.projectionMatrix.elements[9] = -shift;
    cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert();
    cam.updateMatrixWorld(true);
    p?.see(cam.position);
  }

  resize(css: number) {
    if (!css) return;
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    this.size = css;
    this.renderer.setPixelRatio(ratio);
    this.renderer.setSize(css, css, false);
    this.fitTracer();
    this.changed();
  }

  private fitTracer() {
    if (!this.tracer || !this.size) return;
    const px = Math.min(960, this.size * Math.min(1.5, window.devicePixelRatio || 1)) * this.share;
    this.tracer.resize(Math.max(64, Math.round(px)), Math.max(64, Math.round(px)));
  }

  // --- The pointer ------------------------------------------------------

  private ray(clientX: number, clientY: number): THREE.Ray {
    const r = this.canvas.getBoundingClientRect();
    const c = new THREE.Raycaster();
    c.setFromCamera(new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, 1 - ((clientY - r.top) / r.height) * 2), this.camera);
    return c.ray;
  }

  private onBoard(ray: THREE.Ray, y: number): THREE.Vector3 | null {
    return ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), -y), new THREE.Vector3());
  }

  /** The square there; with `men`, a man counts as the square it stands on. */
  squareAt(clientX: number, clientY: number, men: boolean): string | null {
    const ray = this.ray(clientX, clientY);
    if (men && !this.hideMen) {
      const c = new THREE.Raycaster(ray.origin, ray.direction);
      const hit = c.intersectObjects(this.men.map((s) => s.mesh), false)[0];
      const s = hit && this.men.find((m) => m.mesh === hit.object);
      if (s) return indexToName(s.square);
    }
    const p = this.onBoard(ray, 0);
    if (!p || Math.abs(p.x) >= 4 || Math.abs(p.z) >= 4) return null;
    return indexToName(Math.floor(p.z + 4) * 8 + Math.floor(p.x + 4));
  }

  /** Holds the man of a square up to the pointer; null puts it back. */
  drag(square: string | null, clientX = 0, clientY = 0) {
    if (!square) {
      if (!this.dragged) return;
      // It glides back, unless a move with it comes in the meantime.
      const s = this.men.find((m) => m.square === this.dragged!.square);
      if (s) Object.assign(s, { from: s.mesh.position.clone(), start: performance.now(), hop: 0 });
      this.dragged = null;
      return this.changed();
    }
    const p = this.onBoard(this.ray(clientX, clientY), 0);
    if (!p) return;
    this.dragged = { square: nameToIndex(square), at: new THREE.Vector3(THREE.MathUtils.clamp(p.x, -5, 5), 0.35, THREE.MathUtils.clamp(p.z, -5, 5)) };
    this.changed();
  }

  // --- Drawing ----------------------------------------------------------

  private changed() {
    this.dirty = true;
    this.tracer?.restart();
  }

  /** All the men as one mesh, for the ray tracer. */
  private gather(): THREE.BufferGeometry | null {
    if (this.hideMen || !this.men.length) return null;
    const parts = [...this.men, ...this.taken].map((s) => ({ g: s.mesh.geometry, p: s.aside ? s.aside.toArray() : [placeOf(s.square)[0], 0, placeOf(s.square)[1]] }));
    const n = parts.reduce((k, x) => k + x.g.getAttribute('position').count, 0);
    const [pos, nor, mat] = [new Float32Array(n * 3), new Float32Array(n * 3), new Float32Array(n)];
    let o = 0;
    for (const { g, p } of parts) {
      const src = g.getAttribute('position').array;
      for (let i = 0; i < src.length; i += 3) {
        pos[o * 3 + i] = src[i] + p[0];
        pos[o * 3 + i + 1] = src[i + 1] + p[1];
        pos[o * 3 + i + 2] = src[i + 2] + p[2];
      }
      nor.set(g.getAttribute('normal').array, o * 3);
      mat.set(g.getAttribute('mat').array, o);
      o += src.length / 3;
    }
    const out = new THREE.BufferGeometry();
    out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    out.setAttribute('mat', new THREE.BufferAttribute(mat, 1));
    return out;
  }

  /** Puts every man where it is now; true while one is on its way. */
  private walk(now: number): boolean {
    let busy = false;
    for (const s of [...this.men, ...this.taken]) {
      if (s.held) {
        busy = true;
        continue;
      }
      const [x, y, z] = s.aside ? s.aside.toArray() : [placeOf(s.square)[0], 0, placeOf(s.square)[1]];
      if (!s.aside && this.dragged?.square === s.square) {
        s.mesh.position.copy(this.dragged.at);
        busy = true;
        continue;
      }
      if (s.from && s.start !== undefined) {
        const t = Math.min(1, (now - s.start) / MOVE_MS);
        const e = t * t * (3 - 2 * t);
        s.mesh.position.set(s.from.x + (x - s.from.x) * e, s.from.y + (y - s.from.y) * e + Math.sin(Math.PI * e) * (s.hop ?? 0), s.from.z + (z - s.from.z) * e);
        if (t < 1) busy = true;
        else s.from = undefined;
        continue;
      }
      s.mesh.position.set(x, y, z);
    }
    return busy;
  }

  private loop = () => {
    if (this.gone) return;
    this.frame = requestAnimationFrame(this.loop);
    if (!this.size || !this.options || !this.lit || this.canvas.offsetParent === null) return;
    const now = performance.now();
    const moving = this.men.some((s) => s.from || s.held) || this.taken.some((s) => s.from || s.held) || !!this.dragged;
    // Somebody who only sits and looks does not need every frame.
    const p = this.player;
    const lives = !!p && p.mesh.visible && now - this.lived >= (moving || p.moving ? 0 : this.still ? 200 : 30);
    const t = this.tracer;
    const tracing = !!t && t.placed && this.tracerReady && !moving && t.count < ENOUGH;
    if (!this.dirty && !moving && !tracing && !lives) return;
    const shown = t?.count ?? 0;
    const fresh = this.dirty || moving;
    if (this.dirty) this.aim();
    if (moving) {
      this.walk(now);
      t?.restart();
      this.menStale = true;
    } else if (this.dirty) this.walk(now);
    this.dirty = false;
    if (p && (lives || fresh)) {
      this.lived = now;
      p.update(now / 1000);
      this.look.uRods.value = p.mesh.visible ? RODS : 0;
      p.rods().forEach((rod, i) => {
        this.look.uRodA.value[i].set(rod.a.x, rod.a.y, rod.a.z, rod.r);
        this.look.uRodB.value[i].set(rod.b.x, rod.b.y, rod.b.z, 0);
      });
    }
    if (fresh) this.stand();

    if (t && tracing) {
      if (this.menStale) {
        t.setMen(this.gather());
        this.menStale = false;
      }
      if (t.step(this.camera, this.distance)) this.onProgress?.(t.count / ENOUGH);
      // On a slow machine it draws fewer points, so that a picture still comes about.
      // Somebody drawn anew over every slice makes each take longer; that is no reason for a coarser picture.
      if (t.slices >= (this.player ? 48 : 16) && this.share > 0.4) {
        this.share *= 0.7;
        t.slices = 8;
        this.fitTracer();
      }
    }
    if (tracing && t!.count === shown && !fresh && !lives) return;
    const alpha = t && this.tracerReady && !moving ? THREE.MathUtils.smoothstep(t.count, 3, 40) : 0;
    const r = this.renderer;
    r.setRenderTarget(null);
    r.clear();
    if (alpha < 1) r.render(this.scene, this.camera);
    if (alpha > 0) {
      t!.draw(alpha);
      if (p?.mesh.visible) this.drawLiving(p, alpha);
    }
    r.render(this.over, this.camera);
  };

  /** Tells the materials where the men are, for the light they take from each other. */
  private stand() {
    let n = 0;
    if (!this.hideMen) {
      for (const s of [...this.men, ...this.taken]) {
        if (n === 32) break;
        const g = s.mesh.geometry;
        if (!g.boundingBox) g.computeBoundingBox();
        const at = s.mesh.position;
        this.look.uStand.value[n++].set(at.x, at.y, at.z, g.boundingBox!.max.y);
      }
    }
    this.look.uStands.value = n;
  }

  /**
   * The ray-traced picture has nobody in it, as it only grows while nothing
   * moves. The person is drawn over it, behind what is in front of them, and
   * their shadow with them.
   */
  private drawLiving(p: Player, alpha: number) {
    const r = this.renderer;
    const things = [this.scenery, ...this.men.map((m) => m.mesh), ...this.taken.map((m) => m.mesh)].filter((m): m is THREE.Mesh => !!m);
    const draw = (m: THREE.Material) => {
      for (const x of things) x.material = m;
      r.render(this.scene, this.camera);
    };
    this.dome.visible = false;
    r.clearDepth();
    // First only how far things are, and then the person among them.
    p.mesh.renderOrder = 1;
    draw(this.inFront);
    this.shade.uniforms.uAlpha.value = alpha;
    this.shade.uniforms.uTo.value.copy(this.sun.position).normalize();
    p.mesh.visible = false;
    r.shadowMap.autoUpdate = false;
    draw(this.shade);
    r.shadowMap.autoUpdate = true;
    for (const x of things) x.material = this.material;
    p.mesh.visible = this.dome.visible = true;
  }

  dispose() {
    this.gone = true;
    cancelAnimationFrame(this.frame);
    this.canvas.removeEventListener('webglcontextlost', this.lost);
    this.tracer?.dispose();
    this.env?.dispose();
    this.scenery?.geometry.dispose();
    for (const g of this.shapes.values()) g.dispose();
    this.player?.dispose();
    for (const m of [this.material, this.skin, this.inFront, this.shade]) m.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
  }
}
