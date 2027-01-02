import * as THREE from 'three';
import { mulberry32 } from '../util.ts';
import { TERRAIN_SIZE } from './terrain.ts';
import { attachValleyBounceUniforms, VALLEY_BOUNCE_CUSTOM_GLSL } from '../render/valley-bounce.ts';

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
    // Field samples sit on terrain vertices, including both boundary vertices.
    vec2 texels = vec2(textureSize(uHeight, 0));
    vec2 hd = texture2D(uHeight, (tuv * (texels - 1.0) + 0.5) / texels).rg;
    float dist = length(world - uCenter);
    float fade = (1.0 - smoothstep(uTile * 0.22, uTile * 0.49, dist));
    if (uInner > 0.0) fade *= smoothstep(uInner * 0.45, uInner, dist);
    float keep = step(fract(rnd.w * 7.31) * 0.9 + 0.05, hd.g);
    // A blade right in front of the eye would cover the whole view: those shrink away.
    fade *= smoothstep(0.5, 1.5, distance(cameraPosition, vec3(world.x, hd.r + 0.35, world.y)));
    // Skip the rest for blades that draw nothing: a zero-size blade (faded out or not kept here collapses to a
    // point), or one whose whole reach (4 m around its middle; the tallest flower reaches under 2.5 m from its root)
    // is outside the view. The tile wraps all the way around the camera, so that is most of them. Every vertex of a
    // skipped blade goes to the same point outside the view, so it rasterises nothing, as before.
    if (fade * keep <= 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
    if (projectionMatrix[2][3] != 0.0) {
      vec3 c = (viewMatrix * vec4(world.x, hd.r + 1.0, world.y, 1.0)).xyz;
      const float R = 4.0;
      float sx = projectionMatrix[0][0], sy = projectionMatrix[1][1];
      if (c.z > R
        || (sx * abs(c.x) + c.z) * inversesqrt(sx * sx + 1.0) > R
        || (sy * abs(c.y) + c.z) * inversesqrt(sy * sy + 1.0) > R) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
    }
    float clump = gNoise(world * 0.3) * 0.6 + gNoise(world * 1.9) * 0.4;
    float field = gNoise(world * 0.04 + 3.0);
    vTint = vec3(1.0);
    float tall = 0.7 + 0.6 * clump;
    if (uFlower > 0.5) {
      // Flowers grow in drifts, one colour per drift.
      float drift = gNoise(world * vec2(0.18, 0.29) + 17.0);
      keep *= step(0.64, drift + rnd.w * 0.16);
      int ci = int(floor(gNoise(world * 0.09 - 9.0) * 5.99));
      vTint = uPalette[ci] * (0.85 + 0.3 * fract(rnd.w * 13.7));
      tall = 1.05 + 0.65 * clump;
    }
    float s = (0.75 + rnd.w * 0.5) * tall * fade * keep * uBaseScale * (0.35 + 0.65 * smoothstep(0.0, 0.9, hd.g));

    float h = uFlower > 0.5 ? clamp(position.y / 0.38, 0.0, 1.0) : uv.y;
    float xSide = uv.x;
    // Curve: each vertex rotates by an angle that grows with its height.
    float lean = 0.25 + 0.45 * fract(rnd.w * 5.13);
    float curve = -lean * h * h;

    // Tilt from wind, the player and spell blasts, as an XZ vector the tip leans toward.
    // Broad wind fronts travel across the slope. Local flutter breaks up their edges.
    float front = dot(world, vec2(0.58, 0.31)) - uTime * 1.95 + clump * 2.8;
    float gust = smoothstep(-0.52, 0.94, sin(front));
    float flutter = sin(dot(world, vec2(2.7, -1.2)) + rnd.w * 4.0 - uTime * 4.2);
    vec2 tilt = vec2(0.89, 0.45) * (0.12 + 0.49 * gust + 0.09 * flutter)
              + vec2(-0.45, 0.89) * (0.09 * sin(front * 0.53 + clump));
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
    // Ambient occlusion: rich organic depth at the roots, sunlit brightness at the tips.
    vParams = vec4(h, xSide, field, mix(0.36, 1.04, h) * (1.0 + 0.16 * gust * h));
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
  ${VALLEY_BOUNCE_CUSTOM_GLSL}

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
    lit += sampleValleyBounce(vWorld, n, n, albedo);
    // Warm sunlit subsurface translucency when light passes through the blade!
    lit += albedo * uSunColour * back * back * (translucency * 1.45) * shadow;
    // Crisp morning dewdrop specular glint along the curved grass blades!
    vec3 hv = normalize(uSunDir + viewDir);
    float specBroad = pow(max(dot(n, hv), 0.0), 22.0) * 0.055;
    float dewGlint = pow(max(dot(n, hv), 0.0), 64.0) * 0.24 * smoothstep(0.45, 1.0, vParams.x);
    lit += uSunColour * (specBroad + dewGlint) * shadow * clamp(vParams.x, 0.0, 1.0);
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
    tip = mix(tip, uTipC, (1.0 - smoothstep(0.12, 0.42, field)));
    vec3 root = mix(uRoot, uRootB, field);
    vec3 albedo = mix(root, tip, smoothstep(0.0, 0.85, h));
    // A soft spine down the middle of the blade.
    // Darker edges, a lighter spine.
    albedo *= mix(1.0, 0.86, smoothstep(0.0, 0.45, abs(vParams.y - 0.5)));
    albedo *= vParams.w;
    float shadow = getShadowMask();
    vec3 col = shadeBlade(albedo, vN, mix(1.0, shadow, 0.85), 0.28);
    gl_FragColor = vec4(col, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    #include <fog_fragment>
  }
`;

const FLOWER_FRAG = /* glsl */ `
  ${LIGHTING}

  void main() {
    // UV.y encodes stem, golden disc, or petal from base to lip.
    vec3 albedo = vec3(0.035, 0.13, 0.045);
    if (vUv.y > 0.9) albedo = vec3(0.92, 0.55, 0.09);
    else if (vUv.y > 0.3) albedo = mix(vTint * 0.62, vTint * 1.16, smoothstep(0.4, 0.8, vUv.y));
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
  const pos: number[] = [], uv: number[] = [], idx: number[] = [];
  const vertex = (x: number, y: number, z: number, region: number): number => {
    pos.push(x, y, z);
    uv.push(0.5, region);
    return pos.length / 3 - 1;
  };
  const ring = (angle: number, radius: number, height: number, region: number): number =>
    vertex(Math.cos(angle) * radius, height + Math.sin(angle) * radius * 0.24, Math.sin(angle) * radius, region);
  for (const angle of [0, Math.PI / 2]) {
    const x = Math.cos(angle) * 0.006, z = Math.sin(angle) * 0.006;
    const a = vertex(-x, 0, -z, 0), b = vertex(x, 0, z, 0);
    const c = vertex(x, 0.32, z, 0), d = vertex(-x, 0.32, -z, 0);
    idx.push(a, b, c, a, c, d);
  }
  const disc = vertex(0, 0.334, 0, 1);
  for (let i = 0; i < 6; i++) {
    const a = i * Math.PI / 3;
    const left = ring(a - 0.50, 0.015, 0.32, 0.4), right = ring(a + 0.50, 0.015, 0.32, 0.4);
    const rimL = ring(a - 0.30, 0.055, 0.345, 0.76), rimR = ring(a + 0.30, 0.055, 0.345, 0.76);
    const tip = ring(a, 0.062, 0.352, 0.85);
    idx.push(left, rimL, tip, left, tip, right, right, tip, rimR);
    idx.push(disc, ring(a - Math.PI / 6, 0.017, 0.323, 1), ring(a + Math.PI / 6, 0.017, 0.323, 1));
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
  attachValleyBounceUniforms(mat.uniforms);
  mat.uniforms['uHeight']!.value = heightTexture;
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.receiveShadow = true;
  return mesh;
}

const srgb = (r: number, g: number, b: number): THREE.Color => new THREE.Color().setRGB(r, g, b, THREE.SRGBColorSpace);
// Cornflower, periwinkle, porcelain blue, violet, poppy and buttercream.
const PALETTE = [srgb(0.25, 0.43, 0.86), srgb(0.48, 0.54, 0.95), srgb(0.48, 0.69, 0.99), srgb(0.68, 0.46, 0.84), srgb(0.92, 0.35, 0.38), srgb(0.98, 0.90, 0.68)];

export interface Meadow {
  group: THREE.Group;
  setPlanet(planet: 'meadow' | 'mars' | 'aether'): void;
}

const PLANET_GRASS: Record<'meadow' | 'mars' | 'aether', {
  root: THREE.Color; rootB: THREE.Color; tipA: THREE.Color; tipB: THREE.Color; tipC: THREE.Color;
  flowers: THREE.Color[];
}> = {
  meadow: {
    root: srgb(0.14, 0.34, 0.15), rootB: srgb(0.23, 0.42, 0.16),
    tipA: srgb(0.56, 0.76, 0.33), tipB: srgb(0.74, 0.81, 0.38), tipC: srgb(0.37, 0.68, 0.43),
    flowers: PALETTE,
  },
  mars: {
    root: srgb(0.34, 0.13, 0.08), rootB: srgb(0.45, 0.18, 0.09),
    tipA: srgb(0.84, 0.42, 0.20), tipB: srgb(0.95, 0.62, 0.26), tipC: srgb(0.68, 0.28, 0.16),
    flowers: [srgb(1.0, 0.56, 0.22), srgb(1.0, 0.78, 0.32), srgb(0.95, 0.32, 0.26), srgb(0.92, 0.48, 0.68), srgb(1.0, 0.85, 0.45), srgb(0.88, 0.36, 0.18)],
  },
  aether: {
    root: srgb(0.06, 0.18, 0.30), rootB: srgb(0.14, 0.12, 0.34),
    tipA: srgb(0.24, 0.86, 0.88), tipB: srgb(0.62, 0.42, 0.98), tipC: srgb(0.28, 0.96, 0.68),
    flowers: [srgb(0.42, 0.98, 1.0), srgb(0.96, 0.48, 1.0), srgb(0.62, 0.56, 1.0), srgb(0.35, 1.0, 0.76), srgb(1.0, 0.64, 0.92), srgb(0.72, 0.92, 1.0)],
  },
};

export function createMeadow(heightTexture: THREE.Texture, shared: FieldUniforms): Meadow {
  const group = new THREE.Group();
  group.name = 'meadow';
  const grassUniforms = {
    uRoot: { value: PLANET_GRASS.meadow.root.clone() },
    uRootB: { value: PLANET_GRASS.meadow.rootB.clone() },
    uTipA: { value: PLANET_GRASS.meadow.tipA.clone() },
    uTipB: { value: PLANET_GRASS.meadow.tipB.clone() },
    uTipC: { value: PLANET_GRASS.meadow.tipC.clone() },
  };
  // FPS-optimized lush blades: wider blades at lean triangle budget for locked 60 FPS!
  const near = createLayer({ count: 80_000, tile: 32, baseScale: 0.50, width: 0.068, geometry: bladeGeometry(3), fragment: GRASS_FRAG, seed: 11, extraUniforms: grassUniforms }, heightTexture, shared);
  const far = createLayer({ count: 65_000, tile: 140, baseScale: 0.52, width: 0.155, inner: 13, skyNormal: 0.2, geometry: bladeGeometry(2), fragment: GRASS_FRAG, seed: 12, extraUniforms: grassUniforms }, heightTexture, shared);
  const flowers = createLayer({ count: 6_500, tile: 70, baseScale: 1.12, width: 1, flower: true, geometry: flowerGeometry(), fragment: FLOWER_FRAG, seed: 23 }, heightTexture, shared);
  for (const m of [near, far, flowers]) {
    m.updateMatrix();
    m.matrixAutoUpdate = false;
  }
  group.add(near, far, flowers);
  group.updateMatrixWorld(true);
  group.matrixAutoUpdate = false;
  group.matrixWorldAutoUpdate = false;

  // Share the live colour uniform objects across near & far grass layers so planet switches are instant!
  for (const m of [near, far]) {
    const u = (m.material as THREE.ShaderMaterial).uniforms;
    u['uRoot'] = grassUniforms.uRoot;
    u['uRootB'] = grassUniforms.uRootB;
    u['uTipA'] = grassUniforms.uTipA;
    u['uTipB'] = grassUniforms.uTipB;
    u['uTipC'] = grassUniforms.uTipC;
  }
  const flowerPaletteUniform = (flowers.material as THREE.ShaderMaterial).uniforms['uPalette']!;

  return {
    group,
    setPlanet(planet) {
      const p = PLANET_GRASS[planet];
      grassUniforms.uRoot.value.copy(p.root);
      grassUniforms.uRootB.value.copy(p.rootB);
      grassUniforms.uTipA.value.copy(p.tipA);
      grassUniforms.uTipB.value.copy(p.tipB);
      grassUniforms.uTipC.value.copy(p.tipC);
      flowerPaletteUniform.value = p.flowers;
    },
  };
}
