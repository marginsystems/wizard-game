import * as THREE from 'three';
import { fbm, smoothstep, valueNoise } from '../util.ts';
import { craterDelta } from './crater-field.ts';

export const TERRAIN_SIZE = 440;
export const TERRAIN_SEGMENTS = 220;
const HALF = TERRAIN_SIZE / 2;

/**
 * The valley: the player spawns on a gentle rise and looks down over a meadow to a
 * cottage and a stone tower. A stream winds behind the hamlet and loops back past
 * the right-hand side; dirt paths wind down from the rise. Hills climb beyond.
 */

type Pt = readonly [number, number];

/** Catmull-Rom resample of a control polyline every `step` metres. */
function spline(ctrl: ReadonlyArray<Pt>, step: number): Pt[] {
  const out: Pt[] = [];
  for (let i = 0; i < ctrl.length - 1; i++) {
    const p0 = ctrl[Math.max(0, i - 1)]!, p1 = ctrl[i]!, p2 = ctrl[i + 1]!, p3 = ctrl[Math.min(ctrl.length - 1, i + 2)]!;
    const n = Math.max(1, Math.ceil(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) / step));
    for (let k = 0; k < n; k++) {
      const t = k / n, t2 = t * t, t3 = t2 * t;
      const f = (a: number, b: number, c: number, d: number): number =>
        0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
      out.push([f(p0[0], p1[0], p2[0], p3[0]), f(p0[1], p1[1], p2[1], p3[1])]);
    }
  }
  out.push(ctrl[ctrl.length - 1]!);
  return out;
}

/** Dirt paths in XZ; the grass and the ground colour both read them. */
export const PATHS: ReadonlyArray<ReadonlyArray<Pt>> = [
  spline([[2, 62], [1, 46], [-1, 36], [-3, 24], [-8, 13], [-6, 2], [-8, -6]], 1.5),
  spline([[-6, 2], [4, -4], [16, -10], [28, -18], [38, -22]], 1.5),
  spline([[-1, 36], [12, 34], [26, 30], [40, 30], [52, 36]], 1.5),
  spline([[-8, -6], [-20, -10], [-34, -6], [-52, 2], [-80, 4]], 1.5),
];
const PATH_HALF_WIDTH = 0.85;

/** The stream's centre line, upstream first. */
export const STREAM: ReadonlyArray<Pt> = spline([
  [-215, -112], [-160, -96], [-112, -78], [-74, -62], [-44, -52], [-16, -48], [12, -44], [32, -32],
  [44, -14], [52, 6], [60, 24], [76, 40], [104, 54], [150, 66], [215, 80],
], 2);
export const STREAM_HALF_WIDTH = 2.6;
export const WATER_RIBBON_HALF_WIDTH = STREAM_HALF_WIDTH + 1.0;

function distToSegment(px: number, pz: number, ax: number, az: number, bx: number, bz: number): { d: number; t: number } {
  const dx = bx - ax, dz = bz - az;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / (dx * dx + dz * dz)));
  const x = ax + dx * t - px, z = az + dz * t - pz;
  return { d: Math.hypot(x, z), t };
}

export function pathDistance(x: number, z: number): number {
  let best = Infinity;
  for (const path of PATHS) {
    for (let i = 0; i < path.length - 1; i++) {
      const a = path[i]!, b = path[i + 1]!;
      if (Math.abs(x - a[0]) > best + 3 && Math.abs(x - b[0]) > best + 3) continue;
      best = Math.min(best, distToSegment(x, z, a[0], a[1], b[0], b[1]).d);
    }
  }
  return best;
}

/** Ground shape before the stream is cut in. */
function baseHeight(x: number, z: number): number {
  const r = Math.hypot(x + 6, z + 14);
  const gentle = fbm(x / 60, z / 60, 3) * 1.4 + fbm(x / 21 + 11, z / 21 - 4, 2) * 0.3;
  // The rise the player spawns on.
  const rise = 4.6 * Math.exp(-((x * x) / (2 * 22 * 22) + ((z - 42) * (z - 42)) / (2 * 16 * 16)));
  const outside = smoothstep(58, 120, r);
  const hills = outside * (fbm(x / 80 + 7, z / 80 - 3, 4) * 14 + 10);
  const rim = smoothstep(150, 210, r) * (24 + fbm(x / 46, z / 46, 3) * 16);
  return gentle + rise + hills + rim;
}

/** Water level along the stream: follows the ground, only ever falls downstream. */
const STREAM_LEVEL: number[] = (() => {
  const raw = STREAM.map(([x, z]) => {
    let lo = Infinity;
    for (let a = 0; a < 6; a++) lo = Math.min(lo, baseHeight(x + Math.cos(a) * 6, z + Math.sin(a) * 6));
    return lo;
  });
  // Smooth, then force monotonic.
  const sm = raw.map((_, i) => {
    let s = 0, n = 0;
    for (let k = -6; k <= 6; k++) { const v = raw[i + k]; if (v !== undefined) { s += v; n++; } }
    return s / n;
  });
  for (let i = 1; i < sm.length; i++) sm[i] = Math.min(sm[i]!, sm[i - 1]!);
  return sm.map((v) => v - 0.35);
})();

/** Distance to the stream's centre line and the water level there. */
export function streamInfo(x: number, z: number): { d: number; level: number } {
  let best = Infinity, level = 0;
  for (let i = 0; i < STREAM.length - 1; i++) {
    const a = STREAM[i]!, b = STREAM[i + 1]!;
    if (Math.abs(x - a[0]) > best + 4 && Math.abs(x - b[0]) > best + 4) continue;
    const r = distToSegment(x, z, a[0], a[1], b[0], b[1]);
    if (r.d < best) { best = r.d; level = STREAM_LEVEL[i]! + (STREAM_LEVEL[i + 1]! - STREAM_LEVEL[i]!) * r.t; }
  }
  return { d: best, level };
}

export function streamLevelAt(i: number): number { return STREAM_LEVEL[i]!; }

/** Ground height in metres. */
export function heightAt(x: number, z: number): number {
  let h = baseHeight(x, z);
  const s = streamInfo(x, z);
  if (s.d < STREAM_HALF_WIDTH + 14) {
    const W = STREAM_HALF_WIDTH;
    // Low grassy banks, then the channel.
    h = s.level + 0.45 + (h - s.level - 0.45) * smoothstep(W + 1, W + 14, s.d);
    const bed = s.level - 1.0 - 0.3 * smoothstep(W * 0.8, 0, s.d);
    h += (bed - h) * smoothstep(W + 0.9, W - 0.8, s.d);
  }
  return h + craterDelta(x, z);
}

/** 0 where grass should not grow (paths, water), 1 in open meadow. */
export function grassDensity(x: number, z: number): number {
  const p = smoothstep(PATH_HALF_WIDTH * 0.7, PATH_HALF_WIDTH + 0.9, pathDistance(x, z) + (valueNoise(x * 0.7, z * 0.7) - 0.5) * 0.8);
  const s = smoothstep(STREAM_HALF_WIDTH - 0.6, STREAM_HALF_WIDTH + 0.2, streamInfo(x, z).d);
  return p * s;
}

const tmp = new THREE.Color();
const srgb = (c: THREE.Color, r: number, g: number, b: number): THREE.Color => c.setRGB(r, g, b, THREE.SRGBColorSpace);

/**
 * Two ground colours per vertex: `near` is the shaded soil between blades (dark, so
 * gaps never read pale), `far` is the meadow seen from a distance, where the blades
 * thin out and the ground has to carry the grass colour on its own.
 */
function groundColours(x: number, z: number, slope: number, near: THREE.Color, far: THREE.Color): number {
  const n = valueNoise(x / 7, z / 7), m = valueNoise(x / 37 + 5, z / 37 - 9), q = valueNoise(x / 15 - 3, z / 15 + 8);
  srgb(near, 0.19 + 0.05 * m, 0.39 + 0.08 * n, 0.17 + 0.04 * n);
  // Sunny meadow from afar: lime, warmer and cooler drifts.
  srgb(far, 0.36 + 0.12 * m, 0.59 + 0.08 * n, 0.26 + 0.05 * q);
  far.lerp(srgb(tmp, 0.62, 0.7, 0.18), smoothstep(0.6, 0.9, m) * 0.5);
  far.lerp(srgb(tmp, 0.24, 0.5, 0.14), smoothstep(0.45, 0.15, q) * 0.45);
  // Rock on steep slopes.
  srgb(tmp, 0.5, 0.5, 0.44);
  near.lerp(tmp, smoothstep(0.5, 0.9, slope));
  far.lerp(tmp, smoothstep(0.5, 0.9, slope));
  const s = streamInfo(x, z);
  // Wet sand and pebbles in the stream bed.
  const bed = smoothstep(STREAM_HALF_WIDTH + 0.6, STREAM_HALF_WIDTH - 0.6, s.d);
  srgb(tmp, 0.42 + 0.06 * n, 0.4 + 0.05 * n, 0.3);
  near.lerp(tmp, bed); far.lerp(tmp, bed);
  // Packed dirt on the paths: light, warm.
  const dirt = 1 - smoothstep(PATH_HALF_WIDTH * 0.6, PATH_HALF_WIDTH + 0.9, pathDistance(x, z) + (n - 0.5) * 0.7);
  srgb(tmp, 0.78 + 0.05 * n, 0.68 + 0.05 * n, 0.48 + 0.04 * q);
  near.lerp(tmp, dirt); far.lerp(tmp, dirt);
  return Math.max(bed, dirt);
}

export interface Terrain {
  mesh: THREE.Mesh;
  vertices: Float32Array;
  indices: Uint32Array;
  /** R = height, G = grass density, res x res, row-major from -HALF. */
  field: Float32Array;
  /** The field as an RG half-float texture for the grass shader (always linearly filterable). */
  heightTexture: THREE.DataTexture;
}

/** Copy the height/grass field into its half-float texture; `from`/`to` limit the copy to a range of entries. */
export function syncTexture(field: Float32Array, tex: THREE.DataTexture, from = 0, to = field.length): void {
  const out = tex.image.data as Uint16Array;
  for (let i = from; i < to; i++) out[i] = THREE.DataUtils.toHalfFloat(field[i]!);
  tex.needsUpdate = true;
}

/** Ground material: blends the near and far colour by camera distance. */
function groundMaterial(): THREE.MeshStandardMaterial {
  const loader = new THREE.TextureLoader();
  const map = loader.load('assets/tex/trail_color.webp');
  const normalMap = loader.load('assets/tex/trail_normal.webp');
  map.colorSpace = THREE.SRGBColorSpace;
  for (const tex of [map, normalMap]) {
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.setScalar(TERRAIN_SIZE / 3.6);
    tex.anisotropy = 4;
  }
  const mat = new THREE.MeshStandardMaterial({
    map, normalMap, normalScale: new THREE.Vector2(0.95, 0.95), vertexColors: true, roughness: 0.86, metalness: 0.04,
  });
  mat.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec3 farColor;\nattribute float exposedSoil;\nvarying float vSoil;\nvarying vec3 vFarColor;\nvarying vec3 vGroundWorld;')
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvSoil = exposedSoil;\nvFarColor = farColor;\nvGroundWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vSoil;\nvarying vec3 vFarColor;\nvarying vec3 vGroundWorld;')
      .replace('#include <map_fragment>', 'vec3 trail = texture2D(map, vMapUv).rgb;')
      .replace('#include <color_fragment>', `#include <color_fragment>
        float gFar = smoothstep(18.0, 60.0, distance(vGroundWorld.xz, cameraPosition.xz));
        vec3 grass = mix(diffuseColor.rgb, vFarColor, gFar);
        // Preserve the scan's stone colours in exposed soil and just its grain under the blades.
        float grain = clamp(dot(trail, vec3(0.25, 0.6, 0.15)) * 7.0, 0.45, 1.7);
        diffuseColor.rgb = mix(grass * mix(1.0, grain, 0.22), trail * 1.45, vSoil * 0.94);`);
  };
  return mat;
}

export function buildTerrain(): Terrain {
  const geo = new THREE.PlaneGeometry(TERRAIN_SIZE, TERRAIN_SIZE, TERRAIN_SEGMENTS, TERRAIN_SEGMENTS);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) pos.setY(i, heightAt(pos.getX(i), pos.getZ(i)));
  geo.computeVertexNormals();
  const normals = geo.getAttribute('normal') as THREE.BufferAttribute;
  const nearC = new Float32Array(pos.count * 3), farC = new Float32Array(pos.count * 3);
  const soil = new Float32Array(pos.count);
  const a = new THREE.Color(), b = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    soil[i] = groundColours(pos.getX(i), pos.getZ(i), (1 - normals.getY(i)) * 3, a, b);
    nearC[i * 3] = a.r; nearC[i * 3 + 1] = a.g; nearC[i * 3 + 2] = a.b;
    farC[i * 3] = b.r; farC[i * 3 + 1] = b.g; farC[i * 3 + 2] = b.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(nearC, 3));
  geo.setAttribute('exposedSoil', new THREE.BufferAttribute(soil, 1));
  geo.setAttribute('farColor', new THREE.BufferAttribute(farC, 3));
  const mesh = new THREE.Mesh(geo, groundMaterial());
  mesh.receiveShadow = true;
  mesh.name = 'terrain';

  const res = TERRAIN_SEGMENTS + 1;
  const data = new Float32Array(res * res * 2);
  for (let j = 0; j < res; j++) {
    for (let i = 0; i < res; i++) {
      const x = -HALF + (i / TERRAIN_SEGMENTS) * TERRAIN_SIZE;
      const z = -HALF + (j / TERRAIN_SEGMENTS) * TERRAIN_SIZE;
      data[(j * res + i) * 2] = pos.getY(j * res + i);
      data[(j * res + i) * 2 + 1] = grassDensity(x, z);
    }
  }
  const heightTexture = new THREE.DataTexture(new Uint16Array(data.length), res, res, THREE.RGFormat, THREE.HalfFloatType);
  heightTexture.magFilter = THREE.LinearFilter;
  heightTexture.minFilter = THREE.LinearFilter;
  heightTexture.wrapS = heightTexture.wrapT = THREE.ClampToEdgeWrapping;
  syncTexture(data, heightTexture);

  return {
    mesh,
    vertices: new Float32Array(pos.array as ArrayLike<number>),
    indices: new Uint32Array((geo.getIndex() as THREE.BufferAttribute).array as ArrayLike<number>),
    field: data,
    heightTexture,
  };
}

/** Exclusion zones (buildings and the like) are punched into the grass texture after layout. */
export function clearGrass(t: Terrain, x: number, z: number, halfW: number, halfD: number, rotY = 0): void {
  const res = TERRAIN_SEGMENTS + 1;
  const data = t.field;
  const cos = Math.cos(rotY), sin = Math.sin(rotY);
  const r = Math.hypot(halfW, halfD) + 1;
  const step = TERRAIN_SIZE / TERRAIN_SEGMENTS;
  for (let gz = z - r; gz <= z + r; gz += step * 0.5) {
    for (let gx = x - r; gx <= x + r; gx += step * 0.5) {
      const dx = gx - x, dz = gz - z;
      const lx = dx * cos - dz * sin, lz = dx * sin + dz * cos;
      if (Math.abs(lx) > halfW + 0.4 || Math.abs(lz) > halfD + 0.4) continue;
      const i = Math.round((gx + HALF) / step), j = Math.round((gz + HALF) / step);
      if (i < 0 || j < 0 || i >= res || j >= res) continue;
      data[(j * res + i) * 2 + 1] = 0;
    }
  }
}

/** Call once after all clearGrass calls. */
export function commitGrass(t: Terrain): void {
  syncTexture(t.field, t.heightTexture);
}
