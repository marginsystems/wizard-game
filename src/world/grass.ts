import * as THREE from 'three';
import { mulberry32 } from '../util.ts';
import { TERRAIN_SIZE } from './terrain.ts';

/**
 * Grass and flowers as instanced blades in tiles that wrap around the camera, so
 * the meadow never runs out. Heights and the density mask come from the terrain's
 * field texture. Blades lean in the wind and flatten under the player and spell blasts.
 *
 * The blade shape and shading follow SimonDev's Quick_Grass (MIT, see README):
 * curved multi-segment blades, normals rounded across the blade and blended toward
 * the sky, wrap lighting, and a back-scatter term for sunlit translucency.
 */

export const MAX_BLASTS = 6;

export interface FieldUniforms {
  uTime: THREE.IUniform<number>;
  uCenter: THREE.IUniform<THREE.Vector2>;
  uPlayer: THREE.IUniform<THREE.Vector3>;
  uBlasts: THREE.IUniform<THREE.Vector4[]>;
  uSunDir: THREE.IUniform<THREE.Vector3>;
  uSunColour: THREE.IUniform<THREE.Color>;
  uSkyColour: THREE.IUniform<THREE.Color>;
  uGroundColour: THREE.IUniform<THREE.Color>;
}

export function createFieldUniforms(): FieldUniforms {
  return {
    uTime: { value: 0 },
    uCenter: { value: new THREE.Vector2() },
    uPlayer: { value: new THREE.Vector3(0, -100, 0) },
    uBlasts: { value: Array.from({ length: MAX_BLASTS }, () => new THREE.Vector4(0, 0, 0, 0)) },
    uSunDir: { value: new THREE.Vector3(0.5, 0.8, 0.3).normalize() },
    uSunColour: { value: new THREE.Color(3, 2.7, 2.2) },
    uSkyColour: { value: new THREE.Color(0.5, 0.65, 0.9) },
    uGroundColour: { value: new THREE.Color(0.2, 0.3, 0.08) },
  };
}

const NOISE = /* glsl */ `
  float gHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float gNoise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(gHash(i), gHash(i + vec2(1, 0)), f.x), mix(gHash(i + vec2(0, 1)), gHash(i + vec2(1, 1)), f.x), f.y);
  }
  mat3 gRotY(float a) { float c = cos(a), s = sin(a); return mat3(c, 0.0, -s, 0.0, 1.0, 0.0, s, 0.0, c); }
  mat3 gRotX(float a) { float c = cos(a), s = sin(a); return mat3(1.0, 0.0, 0.0, 0.0, c, s, 0.0, -s, c); }
  mat3 gRotAxis(vec3 ax, float a) {
    float s = sin(a), c = cos(a), oc = 1.0 - c;
    return mat3(
      oc * ax.x * ax.x + c,        oc * ax.x * ax.y + ax.z * s, oc * ax.z * ax.x - ax.y * s,
      oc * ax.x * ax.y - ax.z * s, oc * ax.y * ax.y + c,        oc * ax.y * ax.z + ax.x * s,
      oc * ax.z * ax.x + ax.y * s, oc * ax.y * ax.z - ax.x * s, oc * ax.z * ax.z + c);
  }
`;

const VERT = /* glsl */ `
  #include <common>
  #include <fog_pars_vertex>
  #include <shadowmap_pars_vertex>
  ${NOISE}
  attribute vec4 rnd;
  uniform sampler2D uHeight;
  uniform float uTerrainSize;
  uniform float uTile;
  uniform float uInner;
  uniform float uTime;
  uniform float uBaseScale;
  uniform float uWidth;
  uniform float uFlower;
  uniform vec3 uPalette[6];
  uniform vec2 uCenter;
  uniform vec3 uPlayer;
  uniform vec4 uBlasts[${MAX_BLASTS}];
  varying vec4 vParams;   // height along blade, across blade, colour field, ao
  varying vec3 vTint;
  varying vec2 vUv;
  varying vec3 vN;
  varying vec3 vWorld;

  void main() {
    vec2 local = rnd.xy * uTile;
    vec2 world = uCenter + mod(local - uCenter + 0.5 * uTile, uTile) - 0.5 * uTile;
    vec2 tuv = (world + 0.5 * uTerrainSize) / uTerrainSize;
    vec2 hd = texture2D(uHeight, tuv).rg;
    float dist = length(world - uCenter);
    float fade = (1.0 - smoothstep(uTile * 0.22, uTile * 0.49, dist)) * smoothstep(uInner * 0.45, uInner, dist);
    float keep = step(fract(rnd.w * 7.31) * 0.9 + 0.05, hd.g);
    float clump = gNoise(world * 0.3) * 0.6 + gNoise(world * 1.9) * 0.4;
    float field = gNoise(world * 0.04 + 3.0);
    vTint = vec3(1.0);
    float tall = 0.7 + 0.6 * clump;
    if (uFlower > 0.5) {
      // Flowers grow in drifts, one colour per drift.
      float drift = gNoise(world * 0.12 + 17.0);
      keep *= step(0.6, drift + rnd.w * 0.14);
      int ci = int(floor(gNoise(world * 0.03 - 9.0) * 5.99));
      vTint = uPalette[ci] * (0.85 + 0.3 * fract(rnd.w * 13.7));
      tall = 0.85 + 0.4 * clump;
    }
    float s = (0.75 + rnd.w * 0.5) * tall * fade * keep * uBaseScale * (0.35 + 0.65 * smoothstep(0.0, 0.9, hd.g));

    float h = uv.y, xSide = uv.x;
    // Curve: each vertex rotates by an angle that grows with its height.
    float lean = 0.25 + 0.45 * fract(rnd.w * 5.13) + gNoise(world * 3.0 + uTime * 0.35) * 0.1;
    float curve = -lean * h * h;

    // Tilt from wind, the player and spell blasts, as an XZ vector the tip leans toward.
    float windDir = gNoise(world * 0.04 + 0.04 * uTime) * 6.2831 * 0.35 + 0.6;
    float gust = gNoise(world * 0.18 + vec2(uTime * 0.9, uTime * 0.3));
    vec2 tilt = vec2(cos(windDir), sin(windDir)) * (0.18 + gust * gust * 1.0);
    vec2 toP = world - uPlayer.xz;
    float pd = length(toP);
    tilt += normalize(toP + 1e-4) * (1.0 - smoothstep(0.25, 1.1, pd)) * 1.3 * step(abs(uPlayer.y - hd.r), 2.5);
    for (int i = 0; i < ${MAX_BLASTS}; i++) {
      vec4 b = uBlasts[i];
      if (b.w <= 0.0) continue;
      vec2 d = world - b.xy;
      float l = length(d);
      tilt += normalize(d + 1e-4) * (1.0 - smoothstep(b.z * 0.6, b.z, l)) * b.w * 1.6;
    }
    float tiltAmt = min(length(tilt), 1.45);
    vec3 tiltAxis = normalize(vec3(tilt.y, 0.0, -tilt.x) + vec3(1e-5, 0.0, 0.0));
    mat3 m = gRotAxis(tiltAxis, tiltAmt * h) * gRotY(rnd.z);

    float width = uWidth * (uFlower > 0.5 ? 1.0 : (1.0 - pow(h, 1.6)));
    vec3 p = vec3((xSide - 0.5) * width * (0.8 + 0.4 * clump), h, 0.0);
    if (uFlower > 0.5) p = position;
    p *= s;
    p = gRotX(curve) * p;
    p = m * p;

    // Normals: rotated either side of the face so the blade reads as rounded.
    vec3 nFace = gRotX(curve) * vec3(0.0, 0.0, 1.0);
    vec3 n = mix(gRotY(0.9) * nFace, gRotY(-0.9) * nFace, xSide);
    vN = m * n;

    vec3 wp = vec3(world.x + p.x, hd.r + p.y - 0.04, world.y + p.z);
    vWorld = wp;
    // Ambient occlusion: dark where the meadow is dense, at the roots.
    vParams = vec4(h, xSide, field, mix(0.6, 1.0, h));
    vUv = uv;
    vec4 worldPosition = vec4(wp, 1.0);
    vec4 mvPosition = viewMatrix * worldPosition;
    // Edge-on blades get a little wider in view space so the meadow never looks sparse.
    vec3 faceW = m * vec3(0.0, 0.0, 1.0);
    vec3 viewDir = normalize(cameraPosition - wp);
    float vdn = abs(dot(normalize(faceW.xz + 1e-5), normalize(viewDir.xz + 1e-5)));
    if (uFlower < 0.5) mvPosition.x += (1.0 - vdn) * (xSide - 0.5) * width * s * 0.6;
    gl_Position = projectionMatrix * mvPosition;
    #include <shadowmap_vertex>
    #include <fog_vertex>
  }
`;

const LIGHTING = /* glsl */ `
  #include <common>
  #include <packing>
  #include <fog_pars_fragment>
  #include <lights_pars_begin>
  #include <shadowmap_pars_fragment>
  #include <shadowmask_pars_fragment>
  uniform vec3 uSunDir;
  uniform vec3 uSunColour;
  uniform vec3 uSkyColour;
  uniform vec3 uGroundColour;
  uniform float uSkyNormal;
  varying vec4 vParams;
  varying vec3 vTint;
  varying vec2 vUv;
  varying vec3 vN;
  varying vec3 vWorld;

  vec3 shadeBlade(vec3 albedo, vec3 n, float shadow, float translucency) {
    vec3 viewDir = normalize(cameraPosition - vWorld);
    // Back faces mirror the horizontal part of the normal.
    if (!gl_FrontFacing) n.xz = -n.xz;
    n = normalize(mix(vec3(0.0, 1.0, 0.0), normalize(n), uSkyNormal));
    float wrap = 0.5;
    float ndl = clamp((dot(n, uSunDir) + wrap) / (1.0 + wrap), 0.0, 1.0);
    vec3 amb = mix(uGroundColour, uSkyColour, n.y * 0.5 + 0.5);
    float back = clamp((dot(viewDir, -uSunDir) + 0.5) / 1.5, 0.0, 1.0);
    vec3 lit = albedo * (amb + uSunColour * ndl * shadow);
    lit += albedo * uSunColour * back * back * translucency * shadow;
    vec3 hv = normalize(uSunDir + viewDir);
    lit += uSunColour * pow(max(dot(n, hv), 0.0), 24.0) * 0.06 * shadow * clamp(vParams.x, 0.0, 1.0);
    return lit;
  }
`;

const GRASS_FRAG = /* glsl */ `
  ${LIGHTING}
  uniform vec3 uRoot;
  uniform vec3 uRootB;
  uniform vec3 uTipA;
  uniform vec3 uTipB;
  uniform vec3 uTipC;

  void main() {
    // Interpolated varyings can dip just below zero; pow() of a negative is NaN, which bloom spreads.
    float h = clamp(vParams.x, 0.0, 1.0), field = vParams.z;
    vec3 tip = mix(uTipA, uTipB, smoothstep(0.55, 0.85, field));
    tip = mix(tip, uTipC, smoothstep(0.38, 0.12, field));
    vec3 root = mix(uRoot, uRootB, field);
    vec3 albedo = mix(root, tip, smoothstep(0.0, 0.85, h));
    // A soft spine down the middle of the blade.
    // Darker edges, a lighter spine.
    albedo *= mix(1.0, 0.86, smoothstep(0.0, 0.45, abs(vParams.y - 0.5)));
    albedo *= vParams.w;
    float shadow = getShadowMask();
    vec3 col = shadeBlade(albedo, vN, mix(1.0, shadow, 0.85), 0.55);
    gl_FragColor = vec4(col, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    #include <fog_fragment>
  }
`;

const FLOWER_FRAG = /* glsl */ `
  ${LIGHTING}

  void main() {
    vec3 albedo;
    if (vUv.y < 0.5) {
      albedo = vec3(0.05, 0.16, 0.03);
    } else {
      vec2 q = (vUv - vec2(0.5, 0.75)) * vec2(2.0, 4.0);
      float r = length(q), a = atan(q.y, q.x);
      float petal = 0.62 + 0.38 * cos(5.0 * a);
      if (r > petal) discard;
      albedo = r < 0.24 ? vec3(1.0, 0.78, 0.18) : vTint * (0.8 + 0.35 * (1.0 - r));
    }
    float shadow = getShadowMask();
    vec3 col = shadeBlade(albedo, vec3(0.0, 1.0, 0.0), mix(1.0, shadow, 0.85), 0.3);
    gl_FragColor = vec4(col, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    #include <fog_fragment>
  }
`;

/** One blade: `segments` quads tapering to a point; uv.x is the side, uv.y the height. */
function bladeGeometry(segments: number): THREE.BufferGeometry {
  const pos: number[] = [], uv: number[] = [], idx: number[] = [];
  for (let i = 0; i <= segments; i++) {
    const v = i / segments;
    pos.push(-0.5, v, 0, 0.5, v, 0);
    uv.push(0, v, 1, v);
  }
  for (let i = 0; i < segments; i++) {
    const a = i * 2;
    if (i === segments - 1) idx.push(a, a + 1, a + 2);
    else idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
  }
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
    quad(-0.006, 0, 0.006, 0.3, 0, 0.49, r);
    quad(-0.055, 0.255, 0.055, 0.365, 0.5, 1, r);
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
  width: number;
  geometry: THREE.BufferGeometry;
  fragment: string;
  seed: number;
  inner?: number;
  flower?: boolean;
  skyNormal?: number;
  extraUniforms?: Record<string, THREE.IUniform>;
}

function createLayer(o: LayerOptions, heightTexture: THREE.Texture, shared: FieldUniforms): THREE.Mesh {
  const geo = new THREE.InstancedBufferGeometry();
  geo.index = o.geometry.index;
  geo.setAttribute('position', o.geometry.getAttribute('position'));
  geo.setAttribute('uv', o.geometry.getAttribute('uv'));
  const rand = mulberry32(o.seed);
  const rnd = new Float32Array(o.count * 4);
  for (let i = 0; i < o.count; i++) {
    rnd[i * 4] = rand(); rnd[i * 4 + 1] = rand(); rnd[i * 4 + 2] = rand() * Math.PI * 2; rnd[i * 4 + 3] = rand();
  }
  geo.setAttribute('rnd', new THREE.InstancedBufferAttribute(rnd, 4));
  geo.instanceCount = o.count;
  const mat = new THREE.ShaderMaterial({
    vertexShader: VERT,
    fragmentShader: o.fragment,
    side: THREE.DoubleSide,
    fog: true,
    lights: true,
    uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, THREE.UniformsLib.lights, {
      uHeight: { value: heightTexture },
      uTerrainSize: { value: TERRAIN_SIZE },
      uTile: { value: o.tile },
      uBaseScale: { value: o.baseScale },
      uWidth: { value: o.width },
      uInner: { value: o.inner ?? 0 },
      uFlower: { value: o.flower ? 1 : 0 },
      uSkyNormal: { value: o.skyNormal ?? 0.35 },
      uPalette: { value: PALETTE },
      ...o.extraUniforms,
    }]),
  });
  // Share the live uniforms (merge clones them).
  Object.assign(mat.uniforms, shared);
  mat.uniforms['uHeight']!.value = heightTexture;
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.receiveShadow = true;
  return mesh;
}

const srgb = (r: number, g: number, b: number): THREE.Color => new THREE.Color().setRGB(r, g, b, THREE.SRGBColorSpace);
// Blue, red, purple, pink, white, cornflower.
const PALETTE = [srgb(0.3, 0.45, 1), srgb(0.95, 0.18, 0.22), srgb(0.62, 0.32, 0.95), srgb(1, 0.5, 0.75), srgb(1, 0.72, 0.85), srgb(0.45, 0.62, 1)];

export function createMeadow(heightTexture: THREE.Texture, shared: FieldUniforms): THREE.Group {
  const group = new THREE.Group();
  group.name = 'meadow';
  const grassUniforms = {
    uRoot: { value: srgb(0.2, 0.42, 0.06) },
    uRootB: { value: srgb(0.26, 0.48, 0.07) },
    uTipA: { value: srgb(0.66, 0.9, 0.26) },
    uTipB: { value: srgb(0.86, 0.94, 0.36) },
    uTipC: { value: srgb(0.5, 0.82, 0.3) },
  };
  // Dense, detailed blades around the camera.
  group.add(createLayer({ count: 460_000, tile: 32, baseScale: 0.42, width: 0.032, geometry: bladeGeometry(4), fragment: GRASS_FRAG, seed: 11, extraUniforms: grassUniforms }, heightTexture, shared));
  // A coarser layer that carries the meadow out to the haze.
  group.add(createLayer({ count: 380_000, tile: 140, baseScale: 0.44, width: 0.09, inner: 13, skyNormal: 0.2, geometry: bladeGeometry(2), fragment: GRASS_FRAG, seed: 12, extraUniforms: grassUniforms }, heightTexture, shared));
  group.add(createLayer({ count: 40_000, tile: 70, baseScale: 1, width: 1, flower: true, geometry: flowerGeometry(), fragment: FLOWER_FRAG, seed: 23 }, heightTexture, shared));
  return group;
}
