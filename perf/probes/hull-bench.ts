import * as THREE from 'three';
import { hullPoints, vertexCount, boundsOf, isCard, type Part } from '../../src/slice.ts';
const HULL_SCAN = 6000;
const HULL_DIRS: THREE.Vector3[] = (() => {
  const dirs: THREE.Vector3[] = [];
  for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) for (let z = -1; z <= 1; z++) if (x || y || z) dirs.push(new THREE.Vector3(x, y, z).normalize());
  return dirs;
})();
function hullPointsOld(all: Part[], max = 64): Float32Array {
  const solid = all.filter((p) => !isCard(p.material));
  // A leafy piece holding only a twig collides with its leaves too, so it does not sink into the ground.
  const parts = solid.length < all.length && solid.length && vertexCount(solid) >= 12
    && boundsOf(solid).getSize(new THREE.Vector3()).length() > 0.4 * boundsOf(all).getSize(new THREE.Vector3()).length() ? solid : all;
  const best = HULL_DIRS.map(() => ({ d: -Infinity, x: 0, y: 0, z: 0 }));
  const pts: number[] = [];
  const total = vertexCount(parts);
  const stride = Math.max(1, Math.floor(total / max));
  // Big pieces (a house half is ~30k vertices) search their extremes over an even subset of
  // vertices: the hull barely changes, and the search no longer stalls the frame that breaks them.
  const scan = Math.max(1, Math.floor(total / HULL_SCAN));
  let i = 0;
  for (const p of parts) {
    const pos = p.geometry.getAttribute('position').array as Float32Array;
    for (let k = 0; k < pos.length; k += 3, i++) {
      const x = pos[k]!, y = pos[k + 1]!, z = pos[k + 2]!;
      if (i % stride === 0) pts.push(x, y, z);
      if (scan > 1 && i % scan !== 0) continue;
      for (let j = 0; j < HULL_DIRS.length; j++) {
        const dir = HULL_DIRS[j]!, d = x * dir.x + y * dir.y + z * dir.z;
        const b = best[j]!;
        if (d > b.d) { b.d = d; b.x = x; b.y = y; b.z = z; }
      }
    }
  }
  // Neighbouring directions often share an extreme vertex; repeated points only trouble the hull builder.
  const extremes: number[] = [];
  for (const b of best) {
    if (b.d === -Infinity) continue;
    let seen = false;
    for (let k = 0; k < extremes.length && !seen; k += 3) seen = extremes[k] === b.x && extremes[k + 1] === b.y && extremes[k + 2] === b.z;
    if (!seen) extremes.push(b.x, b.y, b.z);
  }
  pts.push(...extremes);
  return new Float32Array(pts);
}

function rnd(seed: number): () => number { let s = seed; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }
const mats = [new THREE.MeshStandardMaterial(), new THREE.MeshStandardMaterial()];
mats[1]!.userData['card'] = true;
function partsOf(n: number, seed: number, cards = false, ties = false): Part[] {
  const r = rnd(seed);
  const out: Part[] = [];
  for (let k = 0; k < (cards ? 2 : 1); k++) {
    const a = new Float32Array(n * 3);
    for (let i = 0; i < a.length; i++) a[i] = ties ? Math.round((r() - 0.5) * 8) / 2 : (r() - 0.5) * 10 * (1 + k);
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(a, 3));
    out.push({ geometry: g, material: mats[k]! });
  }
  return out;
}
let bad = 0, cases = 0;
const sets: Part[][] = [];
for (let s = 1; s <= 300; s++) {
  const n = [3, 7, 12, 40, 200, 1500, 7000, 20000][s % 8]!;
  sets.push(partsOf(n, s, s % 5 === 0, s % 3 === 0));
}
sets.push(partsOf(0, 9));
for (const p of sets) for (const max of [12, 24, 48, 64]) {
  cases++;
  const a = hullPointsOld(p, max), b = hullPoints(p, max);
  const ua = new Uint32Array(a.buffer), ub = new Uint32Array(b.buffer);
  if (ua.length !== ub.length || ua.some((v, i) => v !== ub[i])) bad++;
}
console.log(`equivalence: ${cases - bad}/${cases} identical`);
for (const [name, f] of [['old', hullPointsOld], ['new', hullPoints]] as const) {
  for (let w = 0; w < 3; w++) for (const p of sets) f(p, 24);
  const t = performance.now();
  for (let w = 0; w < 5; w++) for (const p of sets) f(p, 24);
  console.log(name, ((performance.now() - t) / 5).toFixed(1), 'ms per pass');
}
