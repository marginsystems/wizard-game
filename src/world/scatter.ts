import * as THREE from 'three';
import { type NatureKit, NatureInstancer, natureBox } from './nature.ts';
import { dressVerges } from './wildflowers.ts';
import { clearGrass, heightAt, pathDistance, STREAM_HALF_WIDTH, streamInfo, type Terrain } from './terrain.ts';
import type { Town } from './town.ts';
import type { Physics } from '../physics.ts';
import { mulberry32, smoothstep, valueNoise } from '../util.ts';

/**
 * Places the Quaternius nature kit around the valley: big round hero trees framing
 * the view, a forest band of broadleaf trees and pines on the hills, bushes and
 * ferns at their feet, flower clumps along the paths, rocks and pebbles by the stream.
 */

const lin = (r: number, g: number, b: number): THREE.Color => new THREE.Color().setRGB(r, g, b, THREE.SRGBColorSpace);

/** The models scatter.ts uses, with their foliage styling. */
export const NATURE_MODELS = {
  CommonTree_1: { sway: 0.012 }, CommonTree_2: { sway: 0.012 }, CommonTree_3: { sway: 0.012 }, CommonTree_4: { sway: 0.012 }, CommonTree_5: { sway: 0.012 },
  Pine_1: { sway: 0.006, round: 0.5 }, Pine_2: { sway: 0.006, round: 0.5 }, Pine_3: { sway: 0.006, round: 0.5 }, Pine_4: { sway: 0.006, round: 0.5 }, Pine_5: { sway: 0.006, round: 0.5 },
  Bush_Common: { sway: 0.02 }, Bush_Common_Flowers: { sway: 0.02 },
  Flower_3_Group: { sway: 0.05, round: 0 }, Flower_4_Group: { sway: 0.05, round: 0 },
  Fern_1: { sway: 0.04, round: 0.3 }, Plant_1_Big: { sway: 0.03, round: 0.3 }, Plant_7_Big: { sway: 0.03, round: 0.3 },
  Rock_Medium_1: {}, Rock_Medium_2: {}, Rock_Medium_3: {},
  Pebble_Round_1: {}, Pebble_Round_2: {}, Pebble_Round_3: {}, Pebble_Round_4: {}, Pebble_Round_5: {},
  Mushroom_Common: {},
} as const;

const BROADLEAF = ['CommonTree_1', 'CommonTree_2', 'CommonTree_3', 'CommonTree_4', 'CommonTree_5'];
const PINES = ['Pine_1', 'Pine_2', 'Pine_3', 'Pine_4', 'Pine_5'];
const ROCKS = ['Rock_Medium_1', 'Rock_Medium_2', 'Rock_Medium_3'];
const PEBBLES = ['Pebble_Round_1', 'Pebble_Round_2', 'Pebble_Round_3', 'Pebble_Round_4', 'Pebble_Round_5'];
const PLANTS = ['Fern_1', 'Plant_1_Big', 'Plant_7_Big'];

const SPAWN_X = 0, SPAWN_Z = 36;
const HAMLET_X = -10, HAMLET_Z = -16;

/** Keeps the line of sight from the spawn point down to the hamlet open. */
function inViewCorridor(x: number, z: number): boolean {
  // Segment from the spawn to the hamlet, 9 m either side.
  const ax = SPAWN_X, az = SPAWN_Z - 4, bx = HAMLET_X, bz = HAMLET_Z + 6;
  const dx = bx - ax, dz = bz - az;
  const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz)));
  return Math.hypot(ax + dx * t - x, az + dz * t - z) < 9 + t * 4;
}

export function scatterNature(kit: NatureKit, terrain: Terrain, physics: Physics, town: Town): THREE.Group {
  const inst = new NatureInstancer(kit);
  const rand = mulberry32(31);
  const pick = <T>(a: readonly T[]): T => a[Math.floor(rand() * a.length)]!;
  const leafTint = (): THREE.Color => {
    // Sunny lime to fresh green, a few warmer yellow-greens.
    const c = lin(0.94, 1.02, 0.94);
    const v = rand();
    if (v < 0.25) c.multiply(lin(1.06, 1.01, 0.82));
    else if (v < 0.5) c.multiply(lin(0.84, 0.97, 1.06));
    return c.multiplyScalar(0.92 + rand() * 0.16);
  };
  const trees: { x: number; z: number; r: number }[] = [];
  const tooCloseToTree = (x: number, z: number, r: number): boolean => trees.some((t) => Math.hypot(t.x - x, t.z - z) < t.r + r);

  const tree = (kind: string, x: number, z: number, s: number, collide: boolean): void => {
    const y = heightAt(x, z) - 0.15;
    // Only trees near the play area can fall inside the shadow frustum.
    inst.place(kind, x, y, z, rand() * Math.PI * 2, s, leafTint(), collide);
    trees.push({ x, z, r: 1.8 * s });
    if (collide) {
      physics.addStaticCylinder(x, y + 3, z, 3, 0.32 * s);
      town.footprints.push({ cx: x, cz: z, hw: 0.9 * s, hd: 0.9 * s });
    }
  };

  // Hero trees: big round broadleaves that frame the view from the spawn rise.
  const HERO: [number, number, number][] = [
    [-19, 27, 2.5], [18, 10, 2.2], [-29, -12, 2.1], [4, -30, 2.4], [-36, 8, 2.3], [32, -10, 2.2],
    [26, 42, 2.3], [-38, 42, 2.5], [-8, -38, 2.1], [16, -42, 2.2], [-52, -14, 2.3], [44, 14, 2.1],
  ];
  HERO.forEach(([x, z, s], i) => tree(BROADLEAF[i % BROADLEAF.length]!, x, z, s, true));

  // Meadow trees and the forest band.
  for (let tries = 0; tries < 20000 && trees.length < 430; tries++) {
    const x = (rand() - 0.5) * 420, z = (rand() - 0.5) * 420;
    const r = Math.hypot(x - HAMLET_X, z - HAMLET_Z);
    if (r < 26) continue;
    const band = smoothstep(55, 95, r);
    const clump = valueNoise(x / 26 + 3, z / 26 - 7);
    const p = 0.025 + band * (0.25 + 0.75 * smoothstep(0.35, 0.65, clump));
    if (rand() > p) continue;
    if (inViewCorridor(x, z) || Math.hypot(x - SPAWN_X, z - SPAWN_Z) < 14) continue;
    if (pathDistance(x, z) < 4 || streamInfo(x, z).d < STREAM_HALF_WIDTH + 3) continue;
    if (town.blocked(x, z, 3)) continue;
    const s = 1.7 + rand() * 0.9;
    if (tooCloseToTree(x, z, 1.6 * s)) continue;
    const hill = heightAt(x, z);
    const pine = rand() < 0.15 + smoothstep(8, 28, hill) * 0.55;
    tree(pine ? pick(PINES) : pick(BROADLEAF), x, z, pine ? s * 1.15 : s, r < 110);
  }

  // Bushes, ferns and mushrooms around the trees and buildings.
  for (const t of trees.slice(0, 260)) {
    const n = rand() < 0.6 ? 1 + Math.floor(rand() * 3) : 0;
    for (let i = 0; i < n; i++) {
      const a = rand() * Math.PI * 2, d = t.r * (0.5 + rand() * 0.7);
      const x = t.x + Math.cos(a) * d, z = t.z + Math.sin(a) * d;
      if (pathDistance(x, z) < 2 || streamInfo(x, z).d < STREAM_HALF_WIDTH + 0.8 || town.blocked(x, z, 0.5) || inViewCorridor(x, z)) continue;
      const k = rand();
      const kind = k < 0.45 ? (rand() < 0.4 ? 'Bush_Common_Flowers' : 'Bush_Common') : k < 0.85 ? pick(PLANTS) : 'Mushroom_Common';
      inst.place(kind, x, heightAt(x, z) - 0.08, z, rand() * 6.28, kind.startsWith('Bush') ? 1 + rand() * 0.6 : 0.8 + rand() * 0.5, leafTint(), kind.startsWith('Bush'));
    }
  }
  for (const f of town.footprints.slice(0, 4)) {
    for (let i = 0; i < 5; i++) {
      const a = rand() * Math.PI * 2;
      const x = f.cx + Math.cos(a) * (f.hw + 0.8), z = f.cz + Math.sin(a) * (f.hd + 0.8);
      if (pathDistance(x, z) < 1.8 || town.blocked(x, z, 0.1)) continue;
      inst.place(rand() < 0.5 ? 'Bush_Common_Flowers' : 'Bush_Common', x, heightAt(x, z) - 0.08, z, rand() * 6.28, 0.9 + rand() * 0.4, leafTint());
    }
  }

  // Flower clumps along the paths and dotted through the meadow near the spawn.
  for (let i = 0; i < 900; i++) {
    const x = (rand() - 0.5) * 160, z = (rand() - 0.5) * 160 + 5;
    const pd = pathDistance(x, z);
    const nearPath = pd > 1.6 && pd < 3.6;
    if (!nearPath && rand() > 0.12) continue;
    if (streamInfo(x, z).d < STREAM_HALF_WIDTH + 0.6 || town.blocked(x, z, 0.3)) continue;
    inst.place(rand() < 0.5 ? 'Flower_3_Group' : 'Flower_4_Group', x, heightAt(x, z) - 0.05, z, rand() * 6.28, 0.22 + rand() * 0.16, undefined, false);
  }

  // Rocks in the meadow and on the hills.
  for (let i = 0; i < 70; i++) {
    const x = (rand() - 0.5) * 400, z = (rand() - 0.5) * 400;
    const r = Math.hypot(x - HAMLET_X, z - HAMLET_Z);
    if (r < 18 || pathDistance(x, z) < 3 || streamInfo(x, z).d < STREAM_HALF_WIDTH + 1 || town.blocked(x, z, 2) || inViewCorridor(x, z)) continue;
    const kind = pick(ROCKS), s = 0.5 + rand() * (r > 70 ? 1.6 : 0.8);
    const y = heightAt(x, z) - 0.25 * s, ry = rand() * 6.28;
    inst.place(kind, x, y, z, ry, s);
    if (r < 110) {
      const b = natureBox(kit, kind), size = b.getSize(new THREE.Vector3()).multiplyScalar(s), c = b.getCenter(new THREE.Vector3()).multiplyScalar(s);
      physics.addStaticBox(x, y + c.y, z, size.x * 0.4, size.y * 0.45, size.z * 0.4, ry);
      town.footprints.push({ cx: x, cz: z, hw: size.x * 0.5, hd: size.z * 0.5 });
      clearGrass(terrain, x, z, size.x * 0.3, size.z * 0.3, ry);
    }
  }

  // Pebbles and a few boulders along the stream banks.
  for (let i = 0; i < 900; i++) {
    const x = (rand() - 0.5) * 300, z = (rand() - 0.5) * 260;
    const s = streamInfo(x, z);
    if (s.d < STREAM_HALF_WIDTH - 0.6 || s.d > STREAM_HALF_WIDTH + 1.6 || town.blocked(x, z, 0.3)) continue;
    const big = rand() < 0.12;
    inst.place(big ? pick(ROCKS) : pick(PEBBLES), x, heightAt(x, z) - (big ? 0.35 : 0.05), z, rand() * 6.28, big ? 0.35 + rand() * 0.3 : 0.5 + rand() * 0.8, undefined, big);
  }

  dressVerges(kit, inst, town);
  return inst.build();
}
