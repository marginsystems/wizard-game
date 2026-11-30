import * as THREE from 'three';
import { fbm, smoothstep, valueNoise } from '../util.ts';
import { craterDelta } from './crater-field.ts';

export const TERRAIN_SIZE = 420;
export const TERRAIN_SEGMENTS = 280;
const HALF = TERRAIN_SIZE / 2;

/** Dirt paths as polylines in XZ; the grass and the ground colour both read them. */
export const PATHS: ReadonlyArray<ReadonlyArray<readonly [number, number]>> = [
  [[0, 70], [2, 48], [-1, 30], [0, 12], [0, -2]],
  [[0, -2], [-6, -18], [-4, -36], [0, -50]],
  [[0, -2], [18, -6], [34, -2], [52, 10], [70, 14]],
  [[0, -2], [-20, 2], [-34, -8], [-52, -20], [-80, -24]],
];
const PATH_HALF_WIDTH = 1.5;

function distToSegment(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax, dz = bz - az;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / (dx * dx + dz * dz)));
  const x = ax + dx * t - px, z = az + dz * t - pz;
  return Math.hypot(x, z);
}

export function pathDistance(x: number, z: number): number {
  let best = Infinity;
  for (const path of PATHS) {
    for (let i = 0; i < path.length - 1; i++) {
      const a = path[i]!, b = path[i + 1]!;
      best = Math.min(best, distToSegment(x, z, a[0], a[1], b[0], b[1]));
    }
  }
  return best;
}

/** Ground height in metres. The village in the middle stays nearly flat, hills rise beyond it. */
export function heightAt(x: number, z: number): number {
  const r = Math.hypot(x, z);
  const outside = smoothstep(52, 100, r);
  const gentle = fbm(x / 70, z / 70, 3) * 1.6 + fbm(x / 22 + 11, z / 22 - 4, 2) * 0.35;
  const hills = outside * (fbm(x / 85 + 7, z / 85 - 3, 4) * 16 + 9);
  const rim = smoothstep(135, 190, r) * (26 + fbm(x / 50, z / 50, 3) * 18);
  return gentle * (0.25 + 0.75 * outside) + hills + rim + craterDelta(x, z);
}

/** 0 where grass should not grow (paths, plaza), 1 in open meadow. */
export function grassDensity(x: number, z: number): number {
  const p = smoothstep(PATH_HALF_WIDTH * 0.7, PATH_HALF_WIDTH + 1.4, pathDistance(x, z));
  const plaza = smoothstep(7, 10, Math.hypot(x, z + 2));
  return p * plaza;
}

const tmpColor = new THREE.Color();

function groundColour(x: number, z: number, slope: number, out: THREE.Color): THREE.Color {
  const n = valueNoise(x / 9, z / 9), m = valueNoise(x / 31 + 5, z / 31 - 9);
  // Lush meadow greens, warmer in patches.
  // Same dark lush green as the grass roots, so gaps between blades never show pale ground.
  out.setRGB(0.15 + 0.06 * m, 0.32 + 0.06 * n, 0.05 + 0.03 * n, THREE.SRGBColorSpace);
  tmpColor.setRGB(0.36, 0.42, 0.1, THREE.SRGBColorSpace);
  out.lerp(tmpColor, smoothstep(0.62, 0.9, m) * 0.45);
  // Rocky on steep slopes.
  tmpColor.setRGB(0.46, 0.44, 0.4, THREE.SRGBColorSpace);
  out.lerp(tmpColor, smoothstep(0.45, 0.8, slope));
  // Packed dirt on paths and the plaza.
  const dirt = 1 - grassDensity(x, z);
  tmpColor.setRGB(0.5 + 0.06 * n, 0.36 + 0.05 * n, 0.22, THREE.SRGBColorSpace);
  out.lerp(tmpColor, dirt * 0.95);
  return out;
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

export function syncTexture(field: Float32Array, tex: THREE.DataTexture): void {
  const out = tex.image.data as Uint16Array;
  for (let i = 0; i < field.length; i++) out[i] = THREE.DataUtils.toHalfFloat(field[i]!);
  tex.needsUpdate = true;
}

export function buildTerrain(): Terrain {
  const geo = new THREE.PlaneGeometry(TERRAIN_SIZE, TERRAIN_SIZE, TERRAIN_SEGMENTS, TERRAIN_SEGMENTS);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) pos.setY(i, heightAt(pos.getX(i), pos.getZ(i)));
  geo.computeVertexNormals();
  const normals = geo.getAttribute('normal') as THREE.BufferAttribute;
  const colours = new Float32Array(pos.count * 3);
  const c = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    const slope = 1 - normals.getY(i);
    groundColour(pos.getX(i), pos.getZ(i), slope * 3, c);
    colours[i * 3] = c.r; colours[i * 3 + 1] = c.g; colours[i * 3 + 2] = c.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colours, 3));
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.96, metalness: 0 });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  mesh.name = 'terrain';

  const res = TERRAIN_SEGMENTS + 1;
  const data = new Float32Array(res * res * 2);
  for (let j = 0; j < res; j++) {
    for (let i = 0; i < res; i++) {
      const x = -HALF + (i / TERRAIN_SEGMENTS) * TERRAIN_SIZE;
      const z = -HALF + (j / TERRAIN_SEGMENTS) * TERRAIN_SIZE;
      data[(j * res + i) * 2] = heightAt(x, z);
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
