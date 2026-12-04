/**
 * splitParts and shatterParts against the versions in a saved copy of slice.ts (pass its path as
 * OLD_SLICE when bundling): bit-identical outputs on boxes, spheres, cylinders and merged
 * clusters, cut by random planes and by planes through their vertices and faces, and the timing.
 *    git show <rev>:src/slice.ts > <tmp>/slice-old.ts
 *    npx esbuild perf/probes/clip-bench.ts --bundle --platform=node --format=esm --alias:OLD_SLICE=<tmp>/slice-old.ts --outfile=<tmp>/cb.mjs && node <tmp>/cb.mjs
 */
import * as THREE from 'three';
import * as now from '../../src/slice.ts';
// @ts-expect-error resolved by the esbuild alias above
import * as old from 'OLD_SLICE';

let seed = 5;
const rnd = (): number => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const mats = [new THREE.MeshStandardMaterial(), new THREE.MeshStandardMaterial(), new THREE.MeshStandardMaterial()];

function shape(k: number): now.Part[] {
  const geos = [
    () => new THREE.BoxGeometry(1 + rnd() * 6, 1 + rnd() * 6, 1 + rnd() * 6, 1 + Math.floor(rnd() * 6), 1 + Math.floor(rnd() * 6), 1 + Math.floor(rnd() * 6)),
    () => new THREE.SphereGeometry(1 + rnd() * 3, 8 + Math.floor(rnd() * 24), 6 + Math.floor(rnd() * 16)),
    () => new THREE.CylinderGeometry(rnd() * 2, 0.5 + rnd() * 2, 1 + rnd() * 6, 6 + Math.floor(rnd() * 20)),
  ];
  const parts: now.Part[] = [];
  const n = k % 3 === 0 ? 1 + Math.floor(rnd() * 8) : 1;
  for (let i = 0; i < n; i++) {
    const mesh = new THREE.Mesh(geos[Math.floor(rnd() * 3)]!(), mats[Math.floor(rnd() * 3)]!);
    // Half the shapes stay axis-aligned, so planes through their faces hit the tolerance band.
    if (k % 2 === 0) mesh.rotation.set(rnd() * 6, rnd() * 6, rnd() * 6);
    mesh.position.set(Math.round((rnd() - 0.5) * 8), Math.round((rnd() - 0.5) * 8), Math.round((rnd() - 0.5) * 8));
    mesh.updateMatrixWorld(true);
    parts.push(...now.meshParts(mesh, mesh.matrixWorld));
  }
  return now.partsByMaterial(parts, false);
}

function plane(parts: now.Part[], k: number): THREE.Plane {
  const pos = parts[0]!.geometry.getAttribute('position');
  const v = new THREE.Vector3().fromBufferAttribute(pos, Math.floor(rnd() * pos.count));
  const axes = [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1)];
  const n = k % 3 === 0 ? axes[k % 9 / 3 | 0]! : new THREE.Vector3(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5).normalize();
  // Through a vertex (so edges and faces lie in the plane), or anywhere near the middle.
  return k % 2 === 0 ? new THREE.Plane().setFromNormalAndCoplanarPoint(n, v) : new THREE.Plane(n, (rnd() - 0.5) * 4);
}

const bytes = (ps: now.Part[][]): string => {
  let h = 2166136261, s = '';
  for (const side of ps) for (const p of side) {
    s += `|${mats.indexOf(p.material as THREE.MeshStandardMaterial)}`;
    for (const name of ['position', 'normal', 'uv', 'color']) {
      const a = p.geometry.getAttribute(name);
      if (!a) continue;
      const u = new Uint8Array((a.array as Float32Array).buffer, (a.array as Float32Array).byteOffset, (a.array as Float32Array).byteLength);
      for (let i = 0; i < u.length; i++) h = Math.imul(h ^ u[i]!, 16777619);
      s += `${name}${a.count}`;
    }
  }
  return `${s}#${h >>> 0}`;
};

let ok = 0, total = 0, okS = 0, totalS = 0;
const cases: [now.Part[], THREE.Plane][] = [];
for (let c = 0; c < 500; c++) {
  const parts = shape(c);
  const pl = plane(parts, c);
  cases.push([parts, pl]);
  const cap = new THREE.MeshStandardMaterial();
  const a = bytes(old.splitParts(parts, pl, cap)), b = bytes(now.splitParts(parts, pl, cap));
  total++; if (a === b) ok++; else if (total - ok < 4) console.log('split differs', c);
  if (c % 5 === 0) {
    const s0 = seed; let r = 0x12345;
    const mr = Math.random; Math.random = () => { r = (r * 1103515245 + 12345) % 2147483648; return r / 2147483648; };
    const x = old.shatterParts(parts, 6, undefined, cap).map((ps: now.Part[]) => bytes([ps])).join(';');
    r = 0x12345;
    const y = now.shatterParts(parts, 6, undefined, cap).map((ps) => bytes([ps])).join(';');
    Math.random = mr; seed = s0;
    totalS++; if (x === y) okS++; else if (totalS - okS < 4) console.log('shatter differs', c);
  }
}
console.log(`splitParts bit-identical: ${ok}/${total}; shatterParts: ${okS}/${totalS}`);

for (const [name, f] of [['old splitParts', old.splitParts], ['new splitParts', now.splitParts]] as const) {
  const cap = new THREE.MeshStandardMaterial();
  for (const [p, pl] of cases.slice(0, 100)) f(p, pl, cap);
  const t0 = performance.now();
  for (let r = 0; r < 3; r++) for (const [p, pl] of cases) f(p, pl, cap);
  console.log(`${name}: ${((performance.now() - t0) / 3).toFixed(1)} ms for ${cases.length} cuts`);
}

// Building-sized: ~30k vertices in a few materials, cut once each.
const big: [now.Part[], THREE.Plane][] = [];
for (let c = 0; c < 20; c++) {
  const parts: now.Part[] = [];
  for (let i = 0; i < 24; i++) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1 + rnd() * 3, 1 + rnd() * 3, 1 + rnd() * 3, 6, 6, 6), mats[i % 3]!);
    mesh.position.set((rnd() - 0.5) * 10, rnd() * 8, (rnd() - 0.5) * 10);
    mesh.updateMatrixWorld(true);
    parts.push(...now.meshParts(mesh, mesh.matrixWorld));
  }
  const merged = now.partsByMaterial(parts, false);
  big.push([merged, new THREE.Plane(new THREE.Vector3(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5).normalize(), (rnd() - 0.5) * 3)]);
}
console.log(`building-sized: ${now.vertexCount(big[0]![0])} vertices each`);
for (const [name, f] of [['old splitParts', old.splitParts], ['new splitParts', now.splitParts], ['old splitParts', old.splitParts], ['new splitParts', now.splitParts]] as const) {
  const cap = new THREE.MeshStandardMaterial();
  for (const [p, pl] of big) f(p, pl, cap);
  const t0 = performance.now();
  for (let r = 0; r < 5; r++) for (const [p, pl] of big) f(p, pl, cap);
  console.log(`${name}: ${((performance.now() - t0) / 5 / big.length).toFixed(2)} ms per building cut`);
}
