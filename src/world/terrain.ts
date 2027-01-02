import * as THREE from 'three';
import { fbm, smoothstep, valueNoise } from '../util.ts';
import { craterDelta } from './crater-field.ts';
import { patchValleyStandardMaterial } from '../render/valley-bounce.ts';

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

/**
 * The segments of some polylines, with a lazily built grid that lists, for each cell, the
 * only segments that can be nearest to a point in it. Every terrain vertex asks for its
 * distance to the stream and the paths (several times), and scanning all ~400 segments
 * each time was most of the terrain build.
 *
 * The answer is exactly the full scan's: a cell keeps every segment whose distance to some
 * point of the cell could come within 1e-6 m of the nearest one, and the kept segments are
 * scanned in their original order with the same arithmetic. Every point of a cell lies within
 * the half-diagonal h of its centre, so its nearest segment is no farther than m + h, where m
 * is the nearest centre distance; a segment whose centre distance exceeds m + 2h is farther
 * than that from every point of the cell, so it is never the nearest. A cell's list is drawn
 * from the list of the coarse cell around it (4x4 cells), which by the same argument holds
 * every segment that can be nearest anywhere in it.
 */
interface SegmentGrid { ax: Float64Array; az: Float64Array; bx: Float64Array; bz: Float64Array; all: Int32Array; cells: Map<number, Int32Array>; coarse: Map<number, Int32Array> }
const GRID_CELL = 8;

function segmentGrid(lines: ReadonlyArray<ReadonlyArray<Pt>>): SegmentGrid {
  const ax: number[] = [], az: number[] = [], bx: number[] = [], bz: number[] = [];
  for (const line of lines) for (let i = 0; i < line.length - 1; i++) {
    ax.push(line[i]![0]); az.push(line[i]![1]); bx.push(line[i + 1]![0]); bz.push(line[i + 1]![1]);
  }
  return { ax: Float64Array.from(ax), az: Float64Array.from(az), bx: Float64Array.from(bx), bz: Float64Array.from(bz), all: Int32Array.from(ax.keys()), cells: new Map(), coarse: new Map() };
}

function segDist(g: SegmentGrid, i: number, px: number, pz: number): number {
  const ax = g.ax[i]!, az = g.az[i]!, dx = g.bx[i]! - ax, dz = g.bz[i]! - az;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / (dx * dx + dz * dz)));
  return Math.hypot(ax + dx * t - px, az + dz * t - pz);
}

/** Of the segments `from` (ascending), those that can be nearest somewhere in the square cell (cx, cz) of side `size`. */
function cellSegments(g: SegmentGrid, from: Int32Array, cx: number, cz: number, size: number): Int32Array {
  const mx = (cx + 0.5) * size, mz = (cz + 0.5) * size, half = Math.SQRT1_2 * size;
  const d = new Float64Array(from.length);
  let m = Infinity;
  for (let k = 0; k < from.length; k++) { d[k] = segDist(g, from[k]!, mx, mz); if (d[k]! < m) m = d[k]!; }
  const keep: number[] = [];
  for (let k = 0; k < from.length; k++) if (d[k]! <= m + 2 * half + 1e-6) keep.push(from[k]!);
  return Int32Array.from(keep);
}

/** Indices (ascending) of the segments that can be nearest to (x, z). */
function nearSegments(g: SegmentGrid, x: number, z: number): Int32Array {
  const cx = Math.floor(x / GRID_CELL), cz = Math.floor(z / GRID_CELL);
  const key = cx * 65536 + cz;
  let list = g.cells.get(key);
  if (!list) {
    const qx = Math.floor(cx / 4), qz = Math.floor(cz / 4), qkey = qx * 65536 + qz;
    let coarse = g.coarse.get(qkey);
    if (!coarse) { coarse = cellSegments(g, g.all, qx, qz, GRID_CELL * 4); g.coarse.set(qkey, coarse); }
    list = cellSegments(g, coarse, cx, cz, GRID_CELL);
    g.cells.set(key, list);
  }
  return list;
}

const PATH_GRID = segmentGrid(PATHS);

export function pathDistance(x: number, z: number): number {
  const g = PATH_GRID;
  let best = Infinity;
  for (const i of nearSegments(g, x, z)) best = Math.min(best, segDist(g, i, x, z));
  return best;
}

/** Ground shape before the stream is cut in. */
export function baseHeight(x: number, z: number): number {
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

const STREAM_GRID = segmentGrid([STREAM]);

/** Distance to the stream's centre line and the water level there. */
export function streamInfo(x: number, z: number): { d: number; level: number } {
  const g = STREAM_GRID;
  let best = Infinity, level = 0;
  for (const i of nearSegments(g, x, z)) {
    const ax = g.ax[i]!, az = g.az[i]!, dx = g.bx[i]! - ax, dz = g.bz[i]! - az;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz)));
    const d = Math.hypot(ax + dx * t - x, az + dz * t - z);
    if (d < best) { best = d; level = STREAM_LEVEL[i]! + (STREAM_LEVEL[i + 1]! - STREAM_LEVEL[i]!) * t; }
  }
  return { d: best, level };
}

export function streamLevelAt(i: number): number { return STREAM_LEVEL[i]!; }

/** Undisturbed ground height in metres (stream carved in, without dynamic craters). */
export function staticHeightAt(x: number, z: number): number {
  let h = baseHeight(x, z);
  const s = streamInfo(x, z);
  if (s.d < STREAM_HALF_WIDTH + 14) {
    const W = STREAM_HALF_WIDTH;
    // Low grassy banks, then the channel.
    h = s.level + 0.45 + (h - s.level - 0.45) * smoothstep(W + 1, W + 14, s.d);
    const bed = s.level - 1.0 - 0.3 * smoothstep(W * 0.8, 0, s.d);
    h += (bed - h) * smoothstep(W + 0.9, W - 0.8, s.d);
  }
  return h;
}

/** Ground height in metres. */
export function heightAt(x: number, z: number): number {
  return staticHeightAt(x, z) + craterDelta(x, z);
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

let preloadedTrail: { map: THREE.Texture; normalMap: THREE.Texture } | null = null;

function loadTrailTextures(): { map: THREE.Texture; normalMap: THREE.Texture } {
  const loader = new THREE.TextureLoader();
  const map = loader.load('assets/tex/trail_color.webp');
  const normalMap = loader.load('assets/tex/trail_normal.webp');
  map.colorSpace = THREE.SRGBColorSpace;
  for (const tex of [map, normalMap]) {
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.setScalar(TERRAIN_SIZE / 3.6);
    tex.anisotropy = 4;
  }
  return { map, normalMap };
}

/** Start loading the terrain trail maps early so they download in parallel with physics WASM init. */
export function preloadTerrainTextures(): void {
  if (!preloadedTrail) preloadedTrail = loadTrailTextures();
}

/** Ground material: blends the near and far colour by camera distance. */
function groundMaterial(): THREE.MeshStandardMaterial {
  const { map, normalMap } = preloadedTrail ?? loadTrailTextures();
  preloadedTrail = null;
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
  mat.customProgramCacheKey = () => 'valley-terrain';
  return patchValleyStandardMaterial(mat);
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
  mesh.updateMatrix();
  mesh.matrixAutoUpdate = false;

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
  // Populated by commitGrass() right after town/nature layout clears grass exclusion zones.

  return {
    mesh,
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
