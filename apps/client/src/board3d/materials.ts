// What things look like: the numbered materials, the patterns on them (wood,
// marble, grass, water…) and the skies, as one piece of shader code that the
// quick picture and the ray-traced one share, so that both show the same.

import * as THREE from 'three';

/** Patterns. */
/** What the men are made of. */
export type MenId = 'wood' | 'marble' | 'metal';

export const KIND = { plain: 0, wood: 1, marble: 2, grass: 3, stone: 4, water: 5, leaves: 6, board: 7, sand: 8, books: 9, windows: 10, planks: 11, rug: 12, snow: 13 } as const;

export interface Material {
  color: string;
  rough: number;
  kind?: keyof typeof KIND;
  metal?: number;
  /** Light it gives off. */
  glow?: number;
  /** How fine the pattern is. */
  scale?: number;
}

/** Material numbers every place shares; a place's own start at `OWN`. */
export const M = { white: 0, black: 1, board: 2, frame: 3, felt: 4 } as const;
export const OWN = 5;
export const MOST = 28;

export type Tint = [number, number, number, number];

/** The values both pictures read. */
/** How many rods a person is made of for the shadows (see `Player.rods`). */
export const RODS = 9;

export function lookUniforms() {
  return {
    uColor: { value: Array.from({ length: MOST }, () => new THREE.Vector4(0.5, 0.5, 0.5, 0.5)) },
    uProp: { value: Array.from({ length: MOST }, () => new THREE.Vector4()) },
    uLight: { value: new THREE.Color('#e8d3ae') },
    uDark: { value: new THREE.Color('#8a5a37') },
    /** The board's own pattern: 1 wood, 2 marble. */
    uBoardKind: { value: 1 },
    uTint: { value: Array.from({ length: 64 }, () => new THREE.Vector4(0, 0, 0, 0)) },
    /** Dots (1) and rings (2) on the squares a piece can go to. */
    uDot: { value: new Float32Array(64) },
    uSky: { value: 0 },
    uSunDir: { value: new THREE.Vector3(0, 1, 0) },
    uSunColor: { value: new THREE.Vector3() },
    /** Where the men stand: x, foot, z and height. */
    uStand: { value: Array.from({ length: 32 }, () => new THREE.Vector4()) },
    uStands: { value: 0 },
    /** The person as rods: one end and the thickness, and the other end. */
    uRodA: { value: Array.from({ length: RODS }, () => new THREE.Vector4()) },
    uRodB: { value: Array.from({ length: RODS }, () => new THREE.Vector4()) },
    uRods: { value: 0 },
  };
}
export type LookUniforms = ReturnType<typeof lookUniforms>;

export function setMaterials(u: LookUniforms, first: number, list: Material[]) {
  list.forEach((m, i) => {
    const c = new THREE.Color(m.color);
    u.uColor.value[first + i].set(c.r, c.g, c.b, m.rough);
    u.uProp.value[first + i].set(m.metal ?? 0, m.glow ?? 0, KIND[m.kind ?? 'plain'], m.scale ?? 1);
  });
}

export const NOISE_GLSL = /* glsl */ `
float hash1(vec3 p) { p = fract(p * vec3(.1031, .1030, .0973)); p += dot(p, p.yxz + 33.33); return fract((p.x + p.y) * p.z); }
float noise3(vec3 p) {
  vec3 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
  return mix(mix(mix(hash1(i), hash1(i + vec3(1,0,0)), f.x), mix(hash1(i + vec3(0,1,0)), hash1(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(hash1(i + vec3(0,0,1)), hash1(i + vec3(1,0,1)), f.x), mix(hash1(i + vec3(0,1,1)), hash1(i + vec3(1,1,1)), f.x), f.y), f.z);
}
float fbm(vec3 p) { float a = .5, s = 0.; for (int i = 0; i < 4; i++) { s += a * noise3(p); p = p * 2.03 + 7.1; a *= .5; } return s / .9375; }
`;

export const LOOK_GLSL = /* glsl */ `
uniform vec4 uColor[${MOST}];
uniform vec4 uProp[${MOST}];
uniform vec3 uLight;
uniform vec3 uDark;
uniform int uBoardKind;
uniform vec4 uTint[64];
uniform float uDot[64];
uniform int uSky;
uniform vec3 uSunDir;
uniform vec3 uSunColor;

${NOISE_GLSL}
// The sky in a direction: 0 a clear day, 1 sunset, 2 night, 3 indoors, 4 a bright winter day.
vec3 skyColor(vec3 d) {
  float up = max(d.y, 0.);
  if (uSky == 0 || uSky == 4) {
    vec3 c = mix(vec3(.62, .76, .92), vec3(.13, .30, .66), pow(up, .55));
    if (uSky == 4) c = mix(vec3(.78, .86, .95), vec3(.10, .27, .62), pow(up, .6));
    vec2 q = d.xz / (d.y + .12);
    float cl = smoothstep(.5, .78, fbm(vec3(q * 1.3, 2.))) * smoothstep(.02, .22, d.y);
    c = mix(c, vec3(1.02, 1., .97), cl * .85);
    return c * 1.05 + uSunColor * .012 * pow(max(dot(d, uSunDir), 0.), 60.);
  }
  if (uSky == 1) {
    vec3 c = mix(vec3(1.25, .56, .24), vec3(.62, .36, .44), smoothstep(0., .22, d.y));
    c = mix(c, vec3(.12, .17, .38), smoothstep(.1, .75, d.y));
    float s = max(dot(d, uSunDir), 0.);
    c += vec3(1., .5, .2) * (pow(s, 8.) * .5 + pow(s, 90.) * 1.2);
    vec2 q = d.xz / (d.y + .1);
    float cl = smoothstep(.48, .75, fbm(vec3(q.x * .7, q.y * 2.2, 5.))) * smoothstep(.01, .15, d.y);
    return mix(c, mix(vec3(.95, .42, .3), vec3(.4, .26, .4), up), cl * .6);
  }
  if (uSky == 2) {
    vec3 c = mix(vec3(.05, .05, .1), vec3(.006, .009, .028), pow(up, .5));
    vec3 g = floor(d * 170.);
    float st = step(.9982, hash1(g)) * smoothstep(.05, .3, d.y);
    return c + st * (.3 + hash1(g + 5.));
  }
  return vec3(.10, .085, .07);
}

struct Look { vec3 color; float rough; float metal; vec3 glow; };

vec3 woodGrain(vec3 c, vec3 p, float s) {
  p *= s;
  float g = fbm(vec3(p.x * .55, p.y * 5., p.z * 5.));
  float rings = .5 + .5 * sin((p.z + p.y * .6 + g * 1.6) * 9.);
  float fine = noise3(vec3(p.x * 2.2, p.y * 60., p.z * 60.));
  return c * (.70 + .28 * g + .14 * rings + .12 * fine);
}
vec3 marbleVeins(vec3 c, vec3 p, float s) {
  p *= s;
  float w = fbm(p * 1.4 + 3.) * 3.2;
  float v = pow(1. - abs(sin(p.x * 1.1 + p.z * .8 + p.y * .7 + w)), 9.);
  float v2 = pow(1. - abs(sin(p.x * 2.7 - p.z * 2.1 + w * 1.7 + 1.)), 14.);
  float lum = dot(c, vec3(.33));
  vec3 vein = lum > .3 ? c * vec3(.50, .52, .56) : c * 2.2 + .07;
  return mix(c * (.93 + .12 * fbm(p * 3.)), vein, clamp(v * .6 + v2 * .35, 0., .8));
}

// Looks up material m at place p; may tilt the normal n.
Look lookAt3(int m, vec3 p, inout vec3 n) {
  vec4 c = uColor[m]; vec4 q = uProp[m];
  Look l = Look(c.rgb, c.a, q.x, vec3(0.));
  int k = int(q.z + .5); float s = q.w;
  if (k == 1) l.color = woodGrain(c.rgb, p, s);
  else if (k == 2) l.color = marbleVeins(c.rgb, p, s);
  else if (k == 3) {
    float a = fbm(p * vec3(.35, 1., .35) * s), b = noise3(p * 6. * s);
    l.color = c.rgb * (.35 + .6 * a + .3 * b) * mix(vec3(1.), vec3(1.25, 1.1, .7), smoothstep(.5, .8, fbm(p * .13 + 9.)));
  } else if (k == 4) {
    float a = fbm(p * 2.2 * s), b = noise3(p * 26. * s);
    l.color = c.rgb * (.72 + .36 * a + .16 * b);
    n = normalize(n + (vec3(noise3(p * 21. * s), noise3(p * 21. * s + 9.), noise3(p * 21. * s + 17.)) - .5) * .16);
  } else if (k == 5) {
    vec3 w = vec3(p.x * .55, 0., p.z * .8) * s;
    float e = .08, h = fbm(w), hx = fbm(w + vec3(e, 0., 0.)), hz = fbm(w + vec3(0., 0., e));
    n = normalize(n + vec3(h - hx, 0., h - hz) * 1.1);
  } else if (k == 6) l.color = c.rgb * (.6 + .8 * noise3(p * 1.7 * s)) * mix(vec3(1.), vec3(1.25, 1.12, .6), noise3(p * .45 + 4.) * .7);
  else if (k == 7) {
    vec2 b = p.xz + 4.; ivec2 i = clamp(ivec2(floor(b)), ivec2(0), ivec2(7));
    bool light = ((i.x + i.y) & 1) == 0;
    vec3 base = light ? uLight : uDark;
    vec3 at = p + vec3(float(i.x) * 3.7, 0., float(i.y) * 5.3);
    if (light) at.xz = at.zx;
    l.color = uBoardKind == 2 ? marbleVeins(base, at, .9) : woodGrain(base, at, 1.1);
    vec4 t = uTint[i.y * 8 + i.x];
    l.color = mix(l.color, t.rgb, t.a);
    float dt = uDot[i.y * 8 + i.x]; float r = length(fract(b) - .5);
    if (dt > .5) {
      float on = dt < 1.5 ? smoothstep(.15, .135, r) : smoothstep(.40, .415, r) * smoothstep(.485, .47, r);
      l.color = mix(l.color, vec3(.05, .22, .09), on * .8);
    }
    vec2 g = min(fract(b), 1. - fract(b));
    l.color *= .75 + .25 * smoothstep(0., .012, min(g.x, g.y));
  } else if (k == 8) {
    float r = sin(p.x * 1.7 + p.z * 4.5 + fbm(p * .5) * 7.);
    l.color = c.rgb * (.84 + .1 * noise3(p * 40.) + .12 * fbm(p * .4) + .03 * r);
    n = normalize(n + vec3(.05, 0., .13) * cos(p.x * 1.7 + p.z * 4.5 + fbm(p * .5) * 7.));
  } else if (k == 9) {
    float along = abs(n.x) > .5 ? p.z : p.x; float id = floor(along / .42); float sh = floor(p.y / 2.6);
    float h1 = hash1(vec3(id, sh, 3.)), h2 = hash1(vec3(id, sh, 8.));
    vec3 a = h1 < .25 ? vec3(.33, .07, .05) : h1 < .5 ? vec3(.06, .13, .10) : h1 < .72 ? vec3(.07, .09, .18) : h1 < .88 ? vec3(.30, .19, .09) : vec3(.45, .38, .27);
    float e = abs(fract(along / .42) - .5) * 2.; float y = fract(p.y / 2.6);
    l.color = a * (.7 + .5 * h2) * (1. - .65 * smoothstep(.72, 1., e));
    if (y > .70 + .2 * h2) l.color = vec3(.018, .012, .009);
    else if (abs(y - .58) < .012 || abs(y - .14) < .012) l.color = vec3(.55, .40, .15);
    l.rough = .5;
  } else if (k == 10) {
    float along = abs(n.x) > .5 ? p.z : p.x; vec2 g = vec2(along / 1.5, p.y / 2.1); vec2 f = fract(g); float h = hash1(vec3(floor(g), floor(n.x * 2. + n.z * 5.) + floor((p.x + p.z) / 23.)));
    bool win = f.x > .22 && f.x < .78 && f.y > .25 && f.y < .8 && abs(n.y) < .5;
    if (win) { l.rough = .1; l.color = vec3(.02, .025, .035); if (h > .62) l.glow = mix(vec3(1., .62, .28), vec3(.75, .85, 1.), step(.93, h)) * (.35 + 1.1 * fract(h * 37.)) * q.y; }
    return l;
  } else if (k == 11) {
    float w = 1.7 / s; float id = floor(p.z / w); float x = p.x + hash1(vec3(id, 1., 2.)) * 30.; float cut = floor(x / 14.);
    l.color = woodGrain(c.rgb * (.75 + .5 * hash1(vec3(id, cut, 5.))), vec3(p.x + id * 7., 0., p.z + cut * 3.), .55);
    float e = min(fract(p.z / w), 1. - fract(p.z / w)) * w; float e2 = min(fract(x / 14.), 1. - fract(x / 14.)) * 14.;
    l.color *= .35 + .65 * smoothstep(0., .05, min(e, e2));
  } else if (k == 12) {
    float r = max(abs(p.x) / 15., abs(p.z) / 12.);
    float pat = sin(p.x * 1.9) * sin(p.z * 1.9);
    l.color = r > .93 ? vec3(.30, .22, .11) : r > .84 ? vec3(.05, .06, .12) : mix(c.rgb, c.rgb * vec3(.35, .3, .6) + .02, smoothstep(.1, .3, pat));
    l.color *= .8 + .4 * noise3(p * 30.);
  } else if (k == 13) {
    float steep = smoothstep(.62, .42, n.y + (fbm(p * .12) - .5) * .7);
    l.color = mix(c.rgb, vec3(.17, .165, .17) * (.6 + .8 * fbm(p * .6)), steep);
  }
  l.glow = c.rgb * q.y;
  return l;
}
`;

/** The material of the quick picture: the usual one of three.js, with colours, roughness, glow and bumps from the code above. */
/** `near`: with the light that things take from each other, which not every chip has the room for. */
export function quickMaterial(u: LookUniforms, near: boolean): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ side: THREE.DoubleSide });
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, u);
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float mat;\nvarying float vMat;\nvarying vec3 vAt;\nvarying vec3 vUp;\nflat varying vec2 vOwn;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvMat = mat;\nvAt = (modelMatrix * vec4(transformed, 1.)).xyz;\nvUp = mat3(modelMatrix) * objectNormal;\nvOwn = modelMatrix[3].xz;');
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying float vMat;\nvarying vec3 vAt;\nvarying vec3 vUp;\nflat varying vec2 vOwn;\n${LOOK_GLSL}\n${near ? NEAR_GLSL : ''}`)
      .replace('#include <color_fragment>', 'vec3 nWas = normalize(vUp); vec3 nNow = nWas;\nLook look = lookAt3(int(vMat + .5), vAt, nNow);\ndiffuseColor.rgb = look.color;')
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = look.rough;')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = look.metal;')
      .replace('#include <normal_fragment_maps>', 'normal = normalize((viewMatrix * vec4(nNow, 0.)).xyz);')
      .replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance = look.glow;');
    if (near)
      s.fragmentShader = s.fragmentShader.replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
        vec3 seen = normalize(cameraPosition - vAt);
        float free = openness(vAt, nNow, vOwn);
        reflectedLight.indirectDiffuse *= free;
        reflectedLight.directDiffuse *= mix(1., free, .3);
        reflectedLight.indirectSpecular *= free * (look.rough < .5 && length(vAt.xz) < 9. ? mirrored(vAt, reflect(-seen, nNow), vOwn, look.rough) : 1.);`);
  };
  return m;
}

/**
 * What stands near a place takes light from it: the men (upright rods), and
 * the person at the board (`uRodA` to `uRodB`). Worked out from their simple
 * shapes, so that it can follow every movement.
 */
const NEAR_GLSL = /* glsl */ `
uniform vec4 uStand[32];
uniform int uStands;
uniform vec4 uRodA[${RODS}];
uniform vec4 uRodB[${RODS}];
uniform int uRods;
float shut(vec3 p, vec3 n, vec3 c, float r) { vec3 d = c - p; float l = max(length(d), r); return max(0., dot(n, d) / l) * r * r / (l * l); }
float rodShut(vec3 p, vec3 n, vec3 a, vec3 b, float r) { vec3 ba = b - a; float h = clamp(dot(p - a, ba) / dot(ba, ba), 0., 1.); return shut(p, n, a + ba * h, r); }
// 1 where a ray passes a rod freely, 0 where it meets it; soft in between.
float passes(vec3 o, vec3 d, vec3 a, vec3 b, float r, float k) {
  vec3 ba = b - a, oa = o - a; float oad = dot(oa, d), dba = dot(d, ba), baba = dot(ba, ba), oaba = dot(oa, ba);
  vec2 t = vec2(-oad * baba + dba * oaba, oaba - oad * dba) / max(baba - dba * dba, 1e-4);
  t.x = max(t.x, .0001); t.y = clamp(t.y, 0., 1.);
  float s = clamp(k * (length(a + ba * t.y - o - d * t.x) - r) / t.x + .5, 0., 1.);
  return s * s * (3. - 2. * s);
}
float rodsOpen(vec3 p, vec3 n) { float f = 1.; for (int i = 0; i < uRods; i++) f *= 1. - .85 * rodShut(p, n, uRodA[i].xyz, uRodB[i].xyz, uRodA[i].w); return f; }
float openness(vec3 p, vec3 n, vec2 own) {
  float f = 1.;
  if (abs(p.x) < 9. && abs(p.z) < 7. && p.y > -1. && p.y < 3.) for (int i = 0; i < uStands; i++) {
    vec4 s = uStand[i];
    if (abs(s.x - own.x) + abs(s.z - own.y) < .02 || abs(s.x - p.x) + abs(s.z - p.z) > 3.) continue;
    f *= 1. - .9 * shut(p, n, vec3(s.x, s.y + .26, s.z), .36);
    f *= 1. - .8 * rodShut(p, n, vec3(s.x, s.y + .5, s.z), vec3(s.x, s.y + s.w, s.z), .2);
  }
  return f * rodsOpen(p, n);
}
float mirrored(vec3 p, vec3 d, vec2 own, float rough) {
  float f = 1., k = mix(26., 5., clamp(rough * 2.5, 0., 1.));
  if (p.y < 3. && p.y > -1.) for (int i = 0; i < uStands; i++) {
    vec4 s = uStand[i];
    if (abs(s.x - own.x) + abs(s.z - own.y) < .02) continue;
    f *= mix(.2, 1., passes(p, d, vec3(s.x, s.y + .2, s.z), vec3(s.x, s.y + s.w - .15, s.z), .24, k));
  }
  for (int i = 0; i < uRods; i++) f *= mix(.25, 1., passes(p, d, uRodA[i].xyz, uRodB[i].xyz, uRodA[i].w, k));
  return f;
}
`;

/**
 * The shadow of the living person on the ray-traced picture, which is only
 * drawn anew when a piece moves. With `depth` it draws nothing, but tells what
 * is in front of the person.
 */
export function shadowMaterial(u: LookUniforms, depth: boolean): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { ...u, uAlpha: { value: 1 }, uTo: { value: new THREE.Vector3(0, 1, 0) }, uShare: { value: 0.4 } },
    side: THREE.DoubleSide,
    colorWrite: !depth,
    depthWrite: depth,
    transparent: false,
    blending: THREE.CustomBlending,
    blendEquation: THREE.AddEquation,
    blendSrc: THREE.ZeroFactor,
    blendDst: THREE.SrcColorFactor,
    vertexShader: 'varying vec3 vAt; varying vec3 vUp; void main() { vec4 w = modelMatrix * vec4(position, 1.); vAt = w.xyz; vUp = mat3(modelMatrix) * normal; gl_Position = projectionMatrix * viewMatrix * w; }',
    fragmentShader: `varying vec3 vAt; varying vec3 vUp; uniform float uAlpha; uniform vec3 uTo; uniform float uShare;\n${NEAR_GLSL}
      void main() {
        if (uRods == 0 || length(vAt) > 40.) { gl_FragColor = vec4(1.); return; }
        vec3 n = normalize(vUp); if (dot(n, cameraPosition - vAt) < 0.) n = -n;
        float f = rodsOpen(vAt, n); float s = 1.;
        if (dot(n, uTo) > 0.) for (int i = 0; i < uRods; i++) s = min(s, passes(vAt + n * .03, uTo, uRodA[i].xyz, uRodB[i].xyz, uRodA[i].w * .9, 9.));
        f *= mix(1., s, uShare * clamp(dot(n, uTo) * 3., 0., 1.));
        gl_FragColor = vec4(vec3(mix(1., pow(f, .4545), uAlpha)), 1.);
      }`,
  });
}

/** The dome of the sky for the quick picture. */
export function skyMaterial(u: LookUniforms): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: u,
    side: THREE.BackSide,
    depthWrite: false,
    vertexShader: 'varying vec3 vDir; void main() { vDir = (modelMatrix * vec4(position, 0.)).xyz; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); gl_Position.z = gl_Position.w * .99999; }',
    fragmentShader: `varying vec3 vDir;\n${LOOK_GLSL}\nvoid main() { gl_FragColor = vec4(skyColor(normalize(vDir)), 1.);\n#include <tonemapping_fragment>\n#include <colorspace_fragment>\n}`,
  });
}

/** The people: painted on every corner, with cloth, hair and skin drawn finer than that. */
export function personMaterial(): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ side: THREE.DoubleSide, vertexColors: true });
  m.onBeforeCompile = (s) => {
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec3 stuff;\nflat varying vec3 vStuff;\nvarying vec3 vBind;\nvarying vec3 vBindN;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvStuff = stuff;\nvBind = position;\nvBindN = normal;');
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', `#include <common>\nflat varying vec3 vStuff;\nvarying vec3 vBind;\nvarying vec3 vBindN;\n${NOISE_GLSL}\n${STUFF_GLSL}`)
      .replace('#include <color_fragment>', 'vec4 stuffed = stuffAt(int(vStuff.x + .5), vBind, normalize(vBindN), vColor.rgb, vStuff.y);\ndiffuseColor.rgb = stuffed.rgb;')
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = gRough;')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = max(vStuff.z, gMetal);')
      .replace('#include <normal_fragment_maps>', `{ vec3 dx = dFdx(-vViewPosition), dy = dFdy(-vViewPosition); vec3 r1 = cross(dy, normal), r2 = cross(normal, dx); float det = dot(dx, r1); float hx = dFdx(stuffed.a), hy = dFdy(stuffed.a);
        vec3 g = sign(det) * (hx * r1 + hy * r2); normal = normalize(abs(det) * normal - g); }`)
      // Light goes a little way into skin, and comes out redder where it turns away.
      .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
        // Faces are seen against the light in most places; a little is thrown back on them by the board.
        reflectedLight.indirectDiffuse *= 1.3;
        // The light that makes an eye look alive.
        if (vStuff.y < .1) reflectedLight.directSpecular += vec3(2.2) * smoothstep(.972, .99, dot(normal, normalize(vec3(-.34, .42, .84)))) + vec3(.5) * smoothstep(.98, .992, dot(normal, normalize(vec3(.34, -.26, .9))));
        if (int(vStuff.x + .5) == 1) { float edge = pow(1. - clamp(dot(normal, normalize(vViewPosition)), 0., 1.), 3.);
          reflectedLight.indirectDiffuse *= 1. + vec3(.55, .16, .06) * (.35 + edge); reflectedLight.directDiffuse *= 1. + vec3(.10, .02, 0.); }`);
  };
  return m;
}

const STUFF_GLSL = /* glsl */ `
float gRough = .5; float gMetal = 0.;
// The colour of a stuff, and how high its surface is there. Cloth lies along the body: across, and down.
vec4 stuffAt(int k, vec3 p, vec3 n, vec3 c, float rough) {
  gRough = rough;
  bool flat_ = abs(n.y) > .72;
  float u = abs(n.x) > .72 ? p.z : p.x, v = flat_ ? p.z : p.y;
  if (abs(n.x) > .72 && p.z > 2.) { u = p.y; v = p.z; }
  // Threads finer than a point of the picture are left out, or they flicker.
  float weave = 1. - smoothstep(.006, .02, length(fwidth(p)));
  if (k == 1) {
    float a = fbm(p * 2.3), b = noise3(p * 34.);
    gRough = rough * (.94 + .12 * b);
    return vec4(c * (.95 + .09 * a) * mix(vec3(1.), vec3(1.04, .97, .95), noise3(p * 5.)), .0016 * b * weave);
  }
  if (k == 2) {
    vec2 q = vec2(u * 5.2, v * 6.5);
    float col = fract(q.x) - .5; float row = fract(q.y + abs(col) * 1.1);
    float yarn = sqrt(max(0., 1. - pow(abs(row - .5) * 2., 2.))) * (1. - .75 * pow(abs(col) * 2., 5.));
    float rib = .5 + .5 * cos(q.x * 6.2831853 / 4.);
    return vec4(c * (.52 + .5 * yarn) * (.88 + .2 * rib) * (.92 + .16 * noise3(p * 30.)), .035 * yarn + .05 * rib);
  }
  if (k == 3) {
    float w = (.5 + .25 * (sin(u * 85.) + sin(v * 85.)) * .5) * weave;
    return vec4(c * (.88 + .2 * fbm(p * 1.3) + .06 * w), .004 * w + .012 * noise3(p * 4.));
  }
  if (k == 4) {
    float a = noise3(vec3(p.x * 34., p.y * 7., p.z * 34.)), b = noise3(vec3(p.x * 80., p.y * 12., p.z * 80.));
    gRough = rough * (.75 + .5 * a);
    return vec4(c * (.62 + .5 * a + .3 * b * weave), .026 * a + .012 * b * weave);
  }
  if (k == 5) {
    vec2 q = vec2(u, v) * .82; vec2 cell = floor(q); vec2 f = fract(q) - .5;
    bool odd = mod(cell.x + cell.y, 2.) > .5;
    vec3 gold = vec3(.72, .38, .035), red = vec3(.40, .035, .02), dark = c * .22;
    float d = abs(f.x) + abs(f.y);
    vec3 o = c;
    if (dot(c, vec3(1.)) > .75) { o = mix(c, c * .55, step(.5, fract(v * 7.)) * .6); }
    else if (odd) { o = d < .13 ? red : d < .24 ? gold : d < .31 ? dark : d < .40 ? c * 1.5 : c; }
    else { float s = fract(f.y * 5.); o = abs(f.x) < .36 ? (s < .34 ? gold : s < .67 ? red : dark) : c; }
    float w = sin(u * 80.) * sin(v * 80.) * weave;
    return vec4(o * (.88 + .16 * fbm(p * 1.4) + .05 * w), .004 * w + .012 * noise3(p * 8.));
  }
  if (k == 6) {
    float g = fbm(vec3(p.x * 4., p.y * .9, p.z * 4.)); float fine = noise3(vec3(p.x * 46., p.y * 3., p.z * 46.));
    // Old varnish, with fine cracks in it.
    float crack = smoothstep(.02, .0, abs(noise3(p * 3.1 + fbm(p * 5.)) - .5)) * smoothstep(.45, .7, noise3(p * 1.1 + 4.));
    gRough = rough * (.8 + .5 * g) + .25 * crack;
    return vec4(c * (.78 + .32 * g + .1 * fine) * (1. - .55 * crack), .003 * fine - .008 * crack);
  }
  if (k == 7) {
    vec2 q = vec2(u, v) * .62; q.y += .5 * mod(floor(q.x), 2.); vec2 f = fract(q) - .5;
    float r = length(f * vec2(1., .82)), a = atan(f.y, f.x);
    float leaf = smoothstep(.02, -.02, abs(r - .27 - .07 * cos(a * 6.)) - .028) + smoothstep(.02, -.02, r - .10 - .035 * cos(a * 5. + 1.)) + smoothstep(.02, -.02, abs(abs(f.x) + abs(f.y) - .66) - .02);
    leaf = clamp(leaf, 0., 1.);
    if (c.r > c.g * 3.) { gMetal = leaf * .8; gRough = mix(rough, .34, leaf); c = mix(c, vec3(.62, .34, .09), leaf); }
    float w = sin(u * 70.) * sin(v * 70.) * weave;
    return vec4(c * (.8 + .3 * fbm(p * 1.2)), .02 * leaf + .004 * w);
  }
  return vec4(c, 0.);
}
`;
