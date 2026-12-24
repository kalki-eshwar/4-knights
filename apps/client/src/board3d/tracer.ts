// The ray tracer: follows light through the scene, a little more on every
// frame, so that the picture gets cleaner for as long as nothing moves. It
// runs on the graphics chip with WebGL 2, which every device has.

import * as THREE from 'three';
import { BVHShaderGLSL, FloatVertexAttributeTexture, MeshBVH, MeshBVHUniformStruct, SAH, type SerializedBVH } from 'three-mesh-bvh';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import { LOOK_GLSL, type LookUniforms } from './materials';
import type { Place } from './places';

const LAMPS = 2;

const FRAGMENT = /* glsl */ `
precision highp float;
precision highp int;
precision highp isampler2D;
precision highp usampler2D;
${BVHShaderGLSL.common_functions}
${BVHShaderGLSL.bvh_struct_definitions}
${BVHShaderGLSL.bvh_ray_functions}
${LOOK_GLSL}
uniform BVH uPlace;
uniform BVH uMen;
uniform sampler2D uPlaceInfo;
uniform sampler2D uMenInfo;
uniform bool uHasMen;
uniform sampler2D uBefore;
uniform float uCount;
uniform vec2 uSize;
uniform mat4 uCamera;
uniform mat4 uUnproject;
uniform float uLens;
uniform float uFocus;
uniform float uSunSize;
uniform vec3 uLampAt[${LAMPS}];
uniform vec3 uLampU[${LAMPS}];
uniform vec3 uLampV[${LAMPS}];
uniform vec3 uLampColor[${LAMPS}];
uniform int uLamps;
in vec2 vUv;
out vec4 result;

uvec4 seed;
uvec4 stir(uvec4 v) { v = v * 1664525u + 1013904223u; v.x += v.y * v.w; v.y += v.z * v.x; v.z += v.x * v.y; v.w += v.y * v.z; v ^= v >> 16u; v.x += v.y * v.w; v.y += v.z * v.x; v.z += v.x * v.y; v.w += v.y * v.z; return v; }
vec4 rand() { seed = stir(seed); return vec4(seed) / 4294967296.; }

struct Hit { bool any; float t; vec3 n; int m; };

Hit rayHit(vec3 o, vec3 d) {
  Hit h = Hit(false, 1e9, vec3(0., 1., 0.), 0);
  uvec4 f = uvec4(0u); vec3 fn = vec3(0.), bc = vec3(0.); float side = 1., t = 0.;
  if (bvhIntersectFirstHit(uPlace, o, d, f, fn, bc, side, t)) {
    vec4 i = textureSampleBarycoord(uPlaceInfo, bc, f.xyz);
    h = Hit(true, t, normalize(i.xyz), int(i.w + .5));
    if (dot(h.n, d) > 0.) h.n = side > 0. ? normalize(h.n - 1.02 * dot(h.n, d) * d) : -h.n;
  }
  if (uHasMen) {
    // The men stand in a box over the board and beside it; most rays miss it.
    vec3 inv = 1. / d; vec3 a = (vec3(-7.2, -.55, -4.6) - o) * inv, b = (vec3(7.2, 2.6, 4.6) - o) * inv;
    vec3 lo = min(a, b), hi = max(a, b);
    float t0 = max(max(lo.x, lo.y), lo.z), t1 = min(min(hi.x, hi.y), hi.z);
    if (t1 > max(t0, 0.) && t0 < h.t && bvhIntersectFirstHit(uMen, o, d, f, fn, bc, side, t) && t < h.t) {
      vec4 i = textureSampleBarycoord(uMenInfo, bc, f.xyz);
      h = Hit(true, t, normalize(i.xyz), int(i.w + .5));
      if (dot(h.n, d) > 0.) h.n = normalize(h.n - 1.02 * dot(h.n, d) * d);
    }
  }
  return h;
}

bool clearTo(vec3 o, vec3 d, float far) { Hit h = rayHit(o, d); return !h.any || h.t > far; }

mat3 basis(vec3 n) { float s = n.z >= 0. ? 1. : -1.; float a = -1. / (s + n.z); float b = n.x * n.y * a; return mat3(vec3(1. + s * n.x * n.x * a, s * b, -s * n.x), vec3(b, s + n.y * n.y * a, -n.y), n); }

float ggx(float nh, float a) { float a2 = a * a; float k = nh * nh * (a2 - 1.) + 1.; return a2 / (3.14159265 * k * k); }
float vis(float nv, float nl, float a) { float k = a * .5; return .25 / ((nv * (1. - k) + k) * (nl * (1. - k) + k)); }

// How a surface sends light from l towards v, times the cosine.
vec3 shade(Look s, vec3 n, vec3 v, vec3 l) {
  float nl = dot(n, l), nv = max(dot(n, v), .001); if (nl <= 0.) return vec3(0.);
  vec3 h = normalize(l + v); float a = max(s.rough * s.rough, .002);
  vec3 f0 = mix(vec3(.04), s.color, s.metal);
  vec3 f = f0 + (1. - f0) * pow(1. - max(dot(h, v), 0.), 5.);
  vec3 spec = f * ggx(max(dot(n, h), 0.), a) * vis(nv, nl, a);
  return (s.color * (1. - s.metal) * (1. - f) / 3.14159265 + spec) * nl;
}

vec3 trace(vec3 o, vec3 d) {
  vec3 sum = vec3(0.), pass = vec3(1.);
  // Lamps and the sun are found by looking at them; a scattered ray that runs into one must not count it again.
  bool seesLamps = true;
  for (int bounce = 0; bounce < 4; bounce++) {
    Hit h = rayHit(o, d);
    if (!h.any) {
      vec3 sky = skyColor(d);
      if (seesLamps && uSunSize > .015) sky += uSunColor * smoothstep(cos(uSunSize * 1.35), cos(uSunSize), dot(d, uSunDir)) * (uSky == 2 ? 14. : 2.5);
      sum += pass * sky;
      break;
    }
    vec3 p = o + d * h.t; vec3 n = h.n;
    Look s = lookAt3(h.m, p, n);
    if (dot(n, d) > -.01) n = normalize(n - (dot(n, d) + .01) * d);
    if (max(s.glow.r, max(s.glow.g, s.glow.b)) > 0.) { if (seesLamps) sum += pass * s.glow; if (bounce == 0 || s.glow.r > 1.) break; }
    vec3 v = -d; vec3 from = p + h.n * .002 * max(1., h.t * .02);
    vec4 r = rand();
    if (max(uSunColor.r, uSunColor.b) > 0.) {
      vec2 q = vec2(sqrt(r.x) * uSunSize, r.y * 6.2831853);
      vec3 l = normalize(basis(uSunDir) * vec3(q.x * cos(q.y), q.x * sin(q.y), 1.));
      vec3 c = shade(s, n, v, l);
      if (dot(c, vec3(1.)) > 1e-5 && dot(h.n, l) > 0. && clearTo(from, l, 1e8)) sum += pass * c * uSunColor;
    }
    if (uLamps > 0) {
      int i = min(int(r.z * float(uLamps)), uLamps - 1); vec4 k = rand();
      vec3 q = uLampAt[i] + uLampU[i] * (k.x * 2. - 1.) + uLampV[i] * (k.y * 2. - 1.);
      vec3 to = q - from; float far = length(to); to /= far;
      vec3 face = cross(uLampU[i], uLampV[i]); float area = 4. * length(face); face = normalize(face);
      float cosL = max(-dot(face, to), 0.);
      vec3 c = shade(s, n, v, to);
      if (cosL > 0. && dot(c, vec3(1.)) > 1e-6 && clearTo(from, to, far - .05)) sum += pass * min(c * uLampColor[i] * cosL * area / (far * far) * float(uLamps), vec3(12.));
    }
    // On: a mirror-like bounce, or a scattered one.
    r = rand();
    vec3 f0 = mix(vec3(.04), s.color, s.metal);
    vec3 fres = f0 + (max(vec3(1. - s.rough), f0) - f0) * pow(1. - max(dot(n, v), 0.), 5.);
    float pick = clamp(max(fres.r, max(fres.g, fres.b)), .06, 1.); if (s.metal > .9) pick = 1.;
    if (r.z < pick) {
      float a = max(s.rough * s.rough, .002);
      float ct = sqrt((1. - r.x) / (1. + (a * a - 1.) * r.x)), st = sqrt(max(0., 1. - ct * ct)), ph = 6.2831853 * r.y;
      vec3 half_ = basis(n) * vec3(st * cos(ph), st * sin(ph), ct);
      d = reflect(-v, half_);
      if (dot(d, h.n) <= 0.) d = reflect(d, h.n);
      pass *= fres / pick;
      seesLamps = s.rough < .25;
    } else {
      float q = sqrt(r.x), ph = 6.2831853 * r.y;
      d = normalize(basis(n) * vec3(q * cos(ph), q * sin(ph), sqrt(max(0., 1. - r.x))));
      if (dot(d, h.n) <= 0.) d = reflect(d, h.n);
      pass *= s.color * (1. - s.metal) * (1. - fres) / (1. - pick);
      seesLamps = false;
    }
    o = from;
    if (bounce > 0) { float keep = clamp(max(pass.r, max(pass.g, pass.b)), .05, 1.); if (r.w > keep) break; pass /= keep; }
  }
  return sum;
}

void main() {
  ivec2 px = ivec2(gl_FragCoord.xy);
  seed = uvec4(uint(px.x), uint(px.y), uint(uCount), uint(px.x * 7919 + px.y));
  vec4 r = rand();
  vec2 at = (gl_FragCoord.xy + r.xy - .5) / uSize * 2. - 1.;
  vec4 far = uUnproject * vec4(at, 1., 1.);
  vec3 local = normalize(far.xyz / far.w);
  vec3 o = uCamera[3].xyz;
  vec3 focus = o + mat3(uCamera) * (local * (uFocus / -local.z));
  vec2 q = vec2(sqrt(r.z) * uLens, r.w * 6.2831853);
  o += uCamera[0].xyz * q.x * cos(q.y) + uCamera[1].xyz * q.x * sin(q.y);
  vec3 c = trace(o, normalize(focus - o));
  if (any(isnan(c)) || any(isinf(c))) c = vec3(0.);
  c = min(c, vec3(10.));
  vec4 was = texture(uBefore, gl_FragCoord.xy / uSize);
  result = vec4(mix(was.rgb, c, 1. / (uCount + 1.)), 1.);
}
`;

/** The numbers of a mesh the shader reads at a hit: its smooth normal, and its material. */
function infoOf(g: THREE.BufferGeometry): THREE.BufferAttribute {
  const n = g.getAttribute('normal');
  const m = g.getAttribute('mat');
  const out = new Float32Array(n.count * 4);
  for (let i = 0; i < n.count; i++) {
    out[i * 4] = n.getX(i);
    out[i * 4 + 1] = n.getY(i);
    out[i * 4 + 2] = n.getZ(i);
    out[i * 4 + 3] = m.getX(i);
  }
  return new THREE.BufferAttribute(out, 4);
}

/** The triangles of a scene, sorted by where they are; in a worker, or here if there is none. */
function sorted(g: THREE.BufferGeometry): Promise<MeshBVH> {
  return new Promise<MeshBVH>((done, fail) => {
    const w = new Worker(new URL('./sorter.ts', import.meta.url), { type: 'module' });
    const over = (then: () => void) => {
      window.clearTimeout(stop);
      w.terminate();
      then();
    };
    const stop = window.setTimeout(() => over(() => fail(new Error('too slow'))), 12_000);
    w.onerror = () => over(() => fail(new Error('no worker')));
    w.onmessage = (e: MessageEvent<SerializedBVH>) => over(() => done(MeshBVH.deserialize(e.data, g)));
    w.postMessage({ position: g.getAttribute('position').array, index: g.index ? new Uint32Array(g.index.array) : null });
  }).catch(() => new MeshBVH(g, { strategy: SAH }));
}

export class Tracer {
  /** The place is there to be drawn. */
  placed = false;
  private placing = 0;
  /** How many rays every point has had. */
  count = 0;
  /** In how many slices a round is drawn, and which one is next. */
  slices = 8;
  private slice = 0;
  private fence: WebGLSync | null = null;
  private looks = 0;
  private quad: FullScreenQuad;
  private material: THREE.ShaderMaterial;
  private targets: THREE.WebGLRenderTarget[] = [];
  private place = new MeshBVHUniformStruct();
  private men = new MeshBVHUniformStruct();
  private placeInfo = new FloatVertexAttributeTexture();
  private menInfo = new FloatVertexAttributeTexture();
  private show: THREE.ShaderMaterial;
  private showQuad: FullScreenQuad;

  constructor(private renderer: THREE.WebGLRenderer, look: LookUniforms) {
    this.material = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      depthWrite: false,
      depthTest: false,
      uniforms: {
        ...look,
        uPlace: { value: this.place },
        uMen: { value: this.men },
        uPlaceInfo: { value: this.placeInfo },
        uMenInfo: { value: this.menInfo },
        uHasMen: { value: false },
        uBefore: { value: null },
        uCount: { value: 0 },
        uSize: { value: new THREE.Vector2(1, 1) },
        uCamera: { value: new THREE.Matrix4() },
        uUnproject: { value: new THREE.Matrix4() },
        uLens: { value: 0.05 },
        uFocus: { value: 20 },
        uSunSize: { value: 0.02 },
        uLampAt: { value: Array.from({ length: LAMPS }, () => new THREE.Vector3()) },
        uLampU: { value: Array.from({ length: LAMPS }, () => new THREE.Vector3()) },
        uLampV: { value: Array.from({ length: LAMPS }, () => new THREE.Vector3()) },
        uLampColor: { value: Array.from({ length: LAMPS }, () => new THREE.Vector3()) },
        uLamps: { value: 0 },
      },
      vertexShader: 'out vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }',
      fragmentShader: FRAGMENT,
    });
    this.quad = new FullScreenQuad(this.material);
    this.show = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      depthTest: false,
      uniforms: { uPicture: { value: null }, uAlpha: { value: 1 } },
      vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }',
      fragmentShader: 'uniform sampler2D uPicture; uniform float uAlpha; varying vec2 vUv; void main() { gl_FragColor = vec4(texture2D(uPicture, vUv).rgb, uAlpha);\n#include <tonemapping_fragment>\n#include <colorspace_fragment>\n}',
    });
    this.showQuad = new FullScreenQuad(this.show);
  }

  setPlace(g: THREE.BufferGeometry, place: Place) {
    const u = this.material.uniforms;
    const mine = ++this.placing;
    this.placed = false;
    const copy = g.clone();
    void sorted(copy).then((bvh) => {
      if (this.placing === mine) {
        this.place.updateFrom(bvh);
        this.placeInfo.updateFrom(infoOf(copy));
        this.placed = true;
        this.restart();
      }
      copy.dispose();
    });
    u.uSunSize.value = place.sun.size;
    u.uLamps.value = Math.min(LAMPS, place.lamps.length);
    place.lamps.slice(0, LAMPS).forEach((l, i) => {
      u.uLampAt.value[i].set(...l.at);
      u.uLampU.value[i].set(...l.u);
      u.uLampV.value[i].set(...l.v);
      u.uLampColor.value[i].set(...l.color);
    });
    this.restart();
  }

  setMen(g: THREE.BufferGeometry | null) {
    this.material.uniforms.uHasMen.value = !!g;
    if (g) {
      this.men.updateFrom(new MeshBVH(g));
      this.menInfo.updateFrom(infoOf(g));
      g.dispose();
    }
    this.restart();
  }

  resize(w: number, h: number) {
    if (this.targets[0]?.width === w && this.targets[0]?.height === h) return;
    this.targets.forEach((t) => t.dispose());
    const type = this.renderer.extensions.has('EXT_color_buffer_float') ? THREE.FloatType : THREE.HalfFloatType;
    // Float pictures cannot be smoothed everywhere; the picture is shown at its own size or close to it.
    const filter = type === THREE.HalfFloatType || this.renderer.extensions.has('OES_texture_float_linear') ? THREE.LinearFilter : THREE.NearestFilter;
    this.targets = [0, 1].map(() => new THREE.WebGLRenderTarget(w, h, { type, format: THREE.RGBAFormat, minFilter: filter, magFilter: filter, depthBuffer: false }));
    this.material.uniforms.uSize.value.set(w, h);
    this.restart();
  }

  restart() {
    this.count = 0;
    this.slice = 0;
  }

  /** Gets the program ready without holding up the app. */
  async prepare() {
    if (!this.targets.length) this.resize(8, 8);
    const scene = new THREE.Scene();
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.material);
    mesh.frustumCulled = false;
    scene.add(mesh);
    const was = this.renderer.getRenderTarget();
    this.renderer.setRenderTarget(this.targets[0]);
    const ready = this.renderer.compileAsync(scene, new THREE.Camera());
    this.renderer.setRenderTarget(was);
    await ready;
    mesh.geometry.dispose();
  }

  /**
   * Some more of the picture: one slice of it, and only once the chip has
   * finished the last, so that it is never given more than it can do. The
   * slices are made thinner until each takes a moment. True when a whole
   * round (one more ray for every point) is done.
   */
  step(camera: THREE.PerspectiveCamera, focus: number): boolean {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    if (this.fence) {
      const done = gl.getSyncParameter(this.fence, gl.SYNC_STATUS) === gl.SIGNALED;
      this.looks++;
      if (!done && !gl.isContextLost()) return false;
      gl.deleteSync(this.fence);
      this.fence = null;
      // Counted in looks (one a frame) and not in time, which is long for
      // other reasons too, such as a window in the background.
      if (this.looks > 2) this.slices = Math.min(64, this.slices * 2);
      else if (this.looks === 1 && this.slice === 0) this.slices = Math.max(1, this.slices / 2);
      this.looks = 0;
    }
    if (this.slice >= this.slices) this.slice = 0;
    const u = this.material.uniforms;
    const [from, to] = this.targets;
    u.uBefore.value = from.texture;
    u.uCount.value = this.count;
    u.uCamera.value.copy(camera.matrixWorld);
    u.uUnproject.value.copy(camera.projectionMatrixInverse);
    u.uFocus.value = focus;
    const was = this.renderer.getRenderTarget();
    const from0 = Math.round((this.slice * to.height) / this.slices);
    const to0 = Math.round(((this.slice + 1) * to.height) / this.slices);
    to.scissorTest = true;
    to.scissor.set(0, from0, to.width, to0 - from0);
    this.renderer.setRenderTarget(to);
    this.quad.render(this.renderer);
    this.renderer.setRenderTarget(was);
    this.fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    if (++this.slice < this.slices) return false;
    this.slice = 0;
    this.targets.reverse();
    this.count++;
    return true;
  }

  /** Lays the picture over what is on the canvas. */
  draw(alpha: number) {
    this.show.uniforms.uPicture.value = this.targets[0].texture;
    this.show.uniforms.uAlpha.value = alpha;
    this.showQuad.render(this.renderer);
  }

  dispose() {
    this.placing++;
    this.targets.forEach((t) => t.dispose());
    this.place.dispose();
    this.men.dispose();
    this.placeInfo.dispose();
    this.menInfo.dispose();
    this.material.dispose();
    this.show.dispose();
    this.quad.dispose();
    this.showQuad.dispose();
  }
}
