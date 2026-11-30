import * as THREE from 'three';
import { mulberry32 } from '../util.ts';
import { TERRAIN_SIZE } from './terrain.ts';

/**
 * Grass and flowers as instanced blades in a tile that wraps around the camera,
 * so the meadow never runs out. Heights and the density mask come from the
 * terrain's field texture. Blades lean in the wind and flatten under spell blasts.
 */

export const MAX_BLASTS = 6;

export interface FieldUniforms {
  uTime: THREE.IUniform<number>;
  uCenter: THREE.IUniform<THREE.Vector2>;
  uPlayer: THREE.IUniform<THREE.Vector3>;
  uBlasts: THREE.IUniform<THREE.Vector4[]>;
  uSunDir: THREE.IUniform<THREE.Vector3>;
}

export function createFieldUniforms(): FieldUniforms {
  return {
    uTime: { value: 0 },
    uCenter: { value: new THREE.Vector2() },
    uPlayer: { value: new THREE.Vector3(0, -100, 0) },
    uBlasts: { value: Array.from({ length: MAX_BLASTS }, () => new THREE.Vector4(0, 0, 0, 0)) },
    uSunDir: { value: new THREE.Vector3(0.5, 0.8, 0.3).normalize() },
  };
}

const NOISE = /* glsl */ `
  float gHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float gNoise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(gHash(i), gHash(i + vec2(1, 0)), f.x), mix(gHash(i + vec2(0, 1)), gHash(i + vec2(1, 1)), f.x), f.y);
  }
`;

const VERT = /* glsl */ `
  #include <common>
  #include <fog_pars_vertex>
  ${NOISE}
  attribute vec4 rnd;
  attribute vec3 tint;
  uniform sampler2D uHeight;
  uniform float uTerrainSize;
  uniform float uTile;
  uniform float uInner;
  uniform float uTime;
  uniform float uBaseScale;
  uniform float uDensityBias;
  uniform float uFlower;
  uniform vec3 uPalette[5];
  uniform vec2 uCenter;
  uniform vec3 uPlayer;
  uniform vec4 uBlasts[${MAX_BLASTS}];
  varying float vH;
  varying vec3 vTint;
  varying vec2 vUv;
  varying vec3 vWorld;
  varying vec3 vNormal2;
  varying float vField;

  void main() {
    vec2 local = rnd.xy * uTile;
    vec2 world = uCenter + mod(local - uCenter + 0.5 * uTile, uTile) - 0.5 * uTile;
    vec2 tuv = (world + 0.5 * uTerrainSize) / uTerrainSize;
    vec2 hd = texture2D(uHeight, tuv).rg;
    float dist = length(world - uCenter);
    float fade = (1.0 - smoothstep(uTile * 0.3, uTile * 0.49, dist)) * smoothstep(uInner * 0.7, uInner, dist);
    float keep = step(fract(rnd.w * 7.31) + uDensityBias, hd.g);
    // Clumps: tall tufts and low lawn.
    float clump = gNoise(world * 0.35) * 0.65 + gNoise(world * 1.7) * 0.35;
    float field = gNoise(world * 0.045 + 3.0);
    vField = field;
    vTint = tint;
    float tall = 0.55 + 0.9 * clump;
    if (uFlower > 0.5) {
      // Flowers grow in patches, one colour per patch.
      float flowerPatch = gNoise(world * 0.11 + 17.0);
      keep *= step(0.58, flowerPatch + rnd.w * 0.12);
      int ci = int(floor(gNoise(world * 0.025 - 9.0) * 4.99));
      vTint = uPalette[ci] * (0.85 + 0.3 * rnd.w);
      tall = 0.8 + 0.5 * clump;
    }
    float s = (0.7 + rnd.w * 0.5) * tall * fade * keep * uBaseScale;

    float ca = cos(rnd.z), sa = sin(rnd.z);
    vec3 p = position * vec3(1.0 + clump * 0.5, 1.0, 1.0) * s;
    p = vec3(p.x * ca - p.z * sa, p.y, p.x * sa + p.z * ca);
    float h = uv.y;

    float gust = gNoise(world * 0.05 + vec2(uTime * 0.35, uTime * 0.12));
    float flutter = sin(uTime * 3.4 + rnd.z * 6.0 + world.x * 0.5) * 0.5;
    vec2 bend = vec2(0.8, 0.35) * (gust * 0.9 + flutter * 0.15) + vec2(cos(rnd.z), sin(rnd.z)) * 0.25;

    vec2 toP = world - uPlayer.xz;
    float pd = length(toP);
    bend += normalize(toP + 1e-4) * (1.0 - smoothstep(0.2, 1.0, pd)) * 1.8 * step(abs(uPlayer.y - hd.r), 2.5);
    for (int i = 0; i < ${MAX_BLASTS}; i++) {
      vec4 b = uBlasts[i];
      if (b.w <= 0.0) continue;
      vec2 d = world - b.xy;
      float l = length(d);
      bend += normalize(d + 1e-4) * (1.0 - smoothstep(b.z * 0.6, b.z, l)) * b.w * 2.6;
    }
    p.xz += bend * h * h * s;
    p.y *= 1.0 - min(length(bend) * 0.2, 0.6) * h;

    vec3 wp = vec3(world.x + p.x, hd.r + p.y - 0.03, world.y + p.z);
    vWorld = wp;
    vH = h;
    vUv = uv;
    vNormal2 = normalize(vec3(bend.x * 0.5, 1.0, bend.y * 0.5));
    vec4 mvPosition = viewMatrix * vec4(wp, 1.0);
    gl_Position = projectionMatrix * mvPosition;
    #include <fog_vertex>
  }
`;

const GRASS_FRAG = /* glsl */ `
  #include <common>
  #include <fog_pars_fragment>
  uniform vec3 uSunDir;
  uniform vec3 uRoot;
  uniform vec3 uMid;
  uniform vec3 uTipA;
  uniform vec3 uTipB;
  uniform vec3 uTipC;
  varying float vH;
  varying vec3 vTint;
  varying vec2 vUv;
  varying vec3 vWorld;
  varying vec3 vNormal2;
  varying float vField;

  void main() {
    // Meadow colour field: lush, sun-bleached and cool patches.
    vec3 tip = mix(uTipA, uTipB, smoothstep(0.55, 0.85, vField));
    tip = mix(tip, uTipC, smoothstep(0.4, 0.12, vField));
    tip *= vTint;
    vec3 col = mix(uRoot, uMid, smoothstep(0.0, 0.45, vH));
    col = mix(col, tip, smoothstep(0.3, 1.0, vH));
    float ndl = max(dot(vNormal2, uSunDir), 0.0);
    vec3 lit = col * (0.5 + 0.75 * ndl) + tip * 0.35 * pow(vH, 4.0);
    gl_FragColor = vec4(lit, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    #include <fog_fragment>
  }
`;

const FLOWER_FRAG = /* glsl */ `
  #include <common>
  #include <fog_pars_fragment>
  uniform vec3 uSunDir;
  varying float vH;
  varying vec3 vTint;
  varying vec2 vUv;
  varying vec3 vWorld;
  varying vec3 vNormal2;
  varying float vField;

  void main() {
    if (vUv.y < 0.5) {
      gl_FragColor = vec4(vec3(0.03, 0.12, 0.02), 1.0);
    } else {
      vec2 q = (vUv - vec2(0.5, 0.75)) * vec2(2.0, 4.0);
      float r = length(q), a = atan(q.y, q.x);
      float petal = 0.62 + 0.38 * cos(5.0 * a);
      if (r > petal) discard;
      vec3 col = r < 0.22 ? vec3(1.0, 0.85, 0.3) : vTint * (0.75 + 0.45 * (1.0 - r));
      gl_FragColor = vec4(col * (0.75 + 0.45 * max(uSunDir.y, 0.0)), 1.0);
    }
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    #include <fog_fragment>
  }
`;

function bladeGeometry(): THREE.BufferGeometry {
  const w = [0.05, 0.04, 0.022, 0];
  const ys = [0, 0.36, 0.7, 1];
  const pos: number[] = [], uv: number[] = [], idx: number[] = [];
  for (let i = 0; i < 3; i++) {
    pos.push(-w[i]!, ys[i]!, 0, w[i]!, ys[i]!, 0);
    uv.push(0, ys[i]!, 1, ys[i]!);
  }
  pos.push(0, 1, 0.02);
  uv.push(0.5, 1);
  for (let i = 0; i < 2; i++) {
    const a = i * 2;
    idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
  }
  idx.push(4, 5, 6);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  return g;
}

function flowerGeometry(): THREE.BufferGeometry {
  // A thin stem quad and a petal quad on top, crossed twice so it reads from any side.
  const pos: number[] = [], uv: number[] = [], idx: number[] = [];
  const quad = (x0: number, y0: number, x1: number, y1: number, v0: number, v1: number, rot: number): void => {
    const c = Math.cos(rot), s = Math.sin(rot), b = pos.length / 3;
    const pts: [number, number, number, number][] = [[x0, y0, 0, v0], [x1, y0, 1, v0], [x1, y1, 1, v1], [x0, y1, 0, v1]];
    for (const [x, y, u, v] of pts) { pos.push(x * c, y, x * s); uv.push(u, v); }
    idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
  };
  for (const r of [0, Math.PI / 2]) {
    quad(-0.008, 0, 0.008, 0.26, 0, 0.49, r);
    quad(-0.075, 0.2, 0.075, 0.38, 0.5, 1, r);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  return g;
}

interface LayerOptions {
  count: number;
  tile: number;
  baseScale: number;
  densityBias: number;
  geometry: THREE.BufferGeometry;
  fragment: string;
  tints: THREE.Color[];
  seed: number;
  inner?: number;
  flower?: boolean;
  extraUniforms?: Record<string, THREE.IUniform>;
}

function createLayer(o: LayerOptions, heightTexture: THREE.Texture, shared: FieldUniforms): THREE.Mesh {
  const geo = new THREE.InstancedBufferGeometry();
  geo.index = o.geometry.index;
  geo.setAttribute('position', o.geometry.getAttribute('position'));
  geo.setAttribute('uv', o.geometry.getAttribute('uv'));
  const rand = mulberry32(o.seed);
  const rnd = new Float32Array(o.count * 4), tint = new Float32Array(o.count * 3);
  for (let i = 0; i < o.count; i++) {
    rnd[i * 4] = rand(); rnd[i * 4 + 1] = rand(); rnd[i * 4 + 2] = rand() * Math.PI * 2; rnd[i * 4 + 3] = rand();
    const c = o.tints[Math.floor(rand() * o.tints.length)]!;
    const v = 0.85 + rand() * 0.3;
    tint[i * 3] = c.r * v; tint[i * 3 + 1] = c.g * v; tint[i * 3 + 2] = c.b * v;
  }
  geo.setAttribute('rnd', new THREE.InstancedBufferAttribute(rnd, 4));
  geo.setAttribute('tint', new THREE.InstancedBufferAttribute(tint, 3));
  geo.instanceCount = o.count;
  const mat = new THREE.ShaderMaterial({
    vertexShader: VERT,
    fragmentShader: o.fragment,
    side: THREE.DoubleSide,
    fog: true,
    uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, {
      uHeight: { value: heightTexture },
      uTerrainSize: { value: TERRAIN_SIZE },
      uTile: { value: o.tile },
      uBaseScale: { value: o.baseScale },
      uDensityBias: { value: o.densityBias },
      uInner: { value: o.inner ?? 0 },
      uFlower: { value: o.flower ? 1 : 0 },
      uPalette: { value: PALETTE },
      ...o.extraUniforms,
    }]),
  });
  // Share the live uniforms (merge clones them).
  Object.assign(mat.uniforms, shared);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  return mesh;
}

const srgb = (r: number, g: number, b: number): THREE.Color => new THREE.Color().setRGB(r, g, b, THREE.SRGBColorSpace);
const PALETTE = [srgb(0.32, 0.42, 0.95), srgb(0.95, 0.22, 0.28), srgb(0.62, 0.36, 0.92), srgb(0.98, 0.96, 1), srgb(0.98, 0.5, 0.72)];

/** Matches the terrain under the grass, so far ground and near blades read as one meadow. */
export const MEADOW_GROUND = srgb(0.17, 0.34, 0.06);

export function createMeadow(heightTexture: THREE.Texture, shared: FieldUniforms): THREE.Group {
  const group = new THREE.Group();
  group.name = 'meadow';
  const grassUniforms = {
    uRoot: { value: srgb(0.08, 0.2, 0.03) },
    uMid: { value: srgb(0.2, 0.42, 0.06) },
    uTipA: { value: srgb(0.45, 0.74, 0.14) },
    uTipB: { value: srgb(0.7, 0.78, 0.22) },
    uTipC: { value: srgb(0.3, 0.62, 0.26) },
  };
  const tints = [srgb(1, 1, 1), srgb(1.06, 1.02, 0.9), srgb(0.92, 1.04, 0.95)];
  // Dense lawn around the player.
  group.add(createLayer({ count: 320_000, tile: 56, baseScale: 0.34, densityBias: 0, geometry: bladeGeometry(), fragment: GRASS_FRAG, tints, seed: 11, extraUniforms: grassUniforms }, heightTexture, shared));
  // A coarser layer that carries the meadow out to the fog.
  group.add(createLayer({ count: 160_000, tile: 140, baseScale: 0.5, densityBias: 0, inner: 20, geometry: bladeGeometry(), fragment: GRASS_FRAG, tints, seed: 12, extraUniforms: grassUniforms }, heightTexture, shared));
  group.add(createLayer({ count: 45_000, tile: 90, baseScale: 1, densityBias: 0.1, flower: true, geometry: flowerGeometry(), fragment: FLOWER_FRAG, tints: [srgb(1, 1, 1)], seed: 23 }, heightTexture, shared));
  return group;
}
