/**
 * computeSphere against three's computeBoundingSphere: bit-identical centre and radius on random
 * geometry (including -0, empty and NaN cases), and how much faster it is.
 *    npx esbuild perf/probes/sphere-bench.ts --bundle --platform=node --format=esm --outfile=<tmp>/sb.mjs && node <tmp>/sb.mjs
 */
import * as THREE from 'three';
import { computeSphere } from '../../src/slice.ts';

console.error = console.warn = () => {}; // three warns about the NaN cases on purpose

let seed = 11;
const rnd = (): number => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

function make(n: number, kind: number): THREE.BufferGeometry {
  const p = new Float32Array(n * 3);
  for (let i = 0; i < n * 3; i++) {
    const r = rnd();
    p[i] = kind === 1 && r < 0.3 ? (r < 0.15 ? -0 : 0) : kind === 2 && r < 0.001 ? NaN : (rnd() - 0.5) * 60 + (kind === 3 ? 1e4 : 0);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(p, 3));
  return g;
}

const bits = (x: number): string => { const d = new DataView(new ArrayBuffer(8)); d.setFloat64(0, x); return d.getBigUint64(0).toString(16); };
const key = (s: THREE.Sphere): string => [s.center.x, s.center.y, s.center.z, s.radius].map(bits).join(',');

let ok = 0, total = 0;
for (let c = 0; c < 600; c++) {
  const n = c % 50 === 0 ? 0 : 1 + Math.floor(rnd() * 3000);
  const a = make(n, c % 4), b = a.clone();
  if (c % 3 === 0) b.boundingSphere = new THREE.Sphere(new THREE.Vector3(9, 9, 9), 9); // an existing sphere is overwritten
  a.computeBoundingSphere(); computeSphere(b);
  total++; if (key(a.boundingSphere!) === key(b.boundingSphere!)) ok++; else if (total - ok < 4) console.log('differs', c, key(a.boundingSphere!), key(b.boundingSphere!));
}
console.log(`bit-identical: ${ok}/${total}`);

const big = make(30000, 0);
for (const [name, f] of [['three computeBoundingSphere', (g: THREE.BufferGeometry) => g.computeBoundingSphere()], ['computeSphere', computeSphere]] as const) {
  for (let i = 0; i < 30; i++) f(big);
  const t0 = performance.now();
  for (let i = 0; i < 300; i++) f(big);
  console.log(`${name}: ${((performance.now() - t0) / 300).toFixed(3)} ms per 30k vertices`);
}
