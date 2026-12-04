/**
 * translateGeometry against three's geometry.translate: bit-identical positions, normals and
 * bounds on random and real-shaped geometry, and how much faster it is.
 *    node perf/probes/translate-bench.ts
 */
import * as THREE from 'three';
import { translateGeometry } from '../../src/slice.ts';

let seed = 7;
const rnd = (): number => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

function make(n: number, withBounds: boolean): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  const p = new Float32Array(n * 3), q = new Float32Array(n * 3), uv = new Float32Array(n * 2);
  for (let i = 0; i < n * 3; i++) p[i] = (rnd() - 0.5) * 40;
  for (let i = 0; i < n; i++) {
    // Mostly unit normals, some slightly off, some axis-aligned with zeros (sign-of-zero cases).
    const k = i % 5;
    let x = rnd() - 0.5, y = rnd() - 0.5, z = rnd() - 0.5;
    if (k === 0) { x = 0; y = 1; z = -0; }
    const l = Math.hypot(x, y, z) * (k === 1 ? 1.0001 : 1);
    q[i * 3] = x / l; q[i * 3 + 1] = y / l; q[i * 3 + 2] = z / l;
  }
  for (let i = 0; i < n * 2; i++) uv[i] = rnd();
  g.setAttribute('position', new THREE.BufferAttribute(p, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(q, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  if (withBounds) { g.computeBoundingBox(); g.computeBoundingSphere(); }
  return g;
}

const same = (a: Float32Array, b: Float32Array): boolean => {
  const x = new Uint32Array(a.buffer, a.byteOffset, a.length), y = new Uint32Array(b.buffer, b.byteOffset, b.length);
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
  return x.length === y.length;
};

let ok = 0, total = 0;
for (let c = 0; c < 400; c++) {
  const n = 3 * (1 + Math.floor(rnd() * 2000));
  const a = make(n, c % 2 === 0);
  const b = a.clone();
  const t = [(rnd() - 0.5) * 300, (rnd() - 0.5) * 300, (rnd() - 0.5) * 300] as const;
  a.translate(t[0], t[1], t[2]);
  translateGeometry(b, t[0], t[1], t[2]);
  const good = same(a.getAttribute('position').array as Float32Array, b.getAttribute('position').array as Float32Array)
    && same(a.getAttribute('normal').array as Float32Array, b.getAttribute('normal').array as Float32Array)
    && (a.boundingSphere === null) === (b.boundingSphere === null)
    && (!a.boundingSphere || (a.boundingSphere.equals(b.boundingSphere!) && a.boundingBox!.equals(b.boundingBox!)));
  total++; if (good) ok++;
}
console.log(`bit-identical: ${ok}/${total}`);

const big = make(30000, true);
for (const [name, f] of [['three translate', (g: THREE.BufferGeometry) => g.translate(0.5, -0.25, 0.125)], ['translateGeometry', (g: THREE.BufferGeometry) => translateGeometry(g, 0.5, -0.25, 0.125)]] as const) {
  const g = big.clone(); g.boundingBox = null; g.boundingSphere = null;
  for (let i = 0; i < 20; i++) f(g);
  const t0 = performance.now();
  for (let i = 0; i < 200; i++) f(g);
  console.log(`${name}: ${((performance.now() - t0) / 200).toFixed(3)} ms per 30k vertices`);
}
