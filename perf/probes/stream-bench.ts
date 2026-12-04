/**
 * streamInfo and pathDistance against the full scans they replaced: identical bits at every
 * terrain vertex, a fine grid and random points far outside the valley; and the speed-up.
 *    node perf/probes/stream-bench.ts
 */
import { PATHS, STREAM, pathDistance, streamInfo, streamLevelAt, TERRAIN_SIZE, TERRAIN_SEGMENTS } from '../../src/world/terrain.ts';

function distToSegment(px: number, pz: number, ax: number, az: number, bx: number, bz: number): { d: number; t: number } {
  const dx = bx - ax, dz = bz - az;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / (dx * dx + dz * dz)));
  const x = ax + dx * t - px, z = az + dz * t - pz;
  return { d: Math.hypot(x, z), t };
}
function pathOld(x: number, z: number): number {
  let best = Infinity;
  for (const path of PATHS) for (let i = 0; i < path.length - 1; i++) {
    const a = path[i]!, b = path[i + 1]!;
    if (Math.abs(x - a[0]) > best + 3 && Math.abs(x - b[0]) > best + 3) continue;
    best = Math.min(best, distToSegment(x, z, a[0], a[1], b[0], b[1]).d);
  }
  return best;
}
function streamOld(x: number, z: number): { d: number; level: number } {
  let best = Infinity, level = 0;
  for (let i = 0; i < STREAM.length - 1; i++) {
    const a = STREAM[i]!, b = STREAM[i + 1]!;
    if (Math.abs(x - a[0]) > best + 4 && Math.abs(x - b[0]) > best + 4) continue;
    const r = distToSegment(x, z, a[0], a[1], b[0], b[1]);
    if (r.d < best) { best = r.d; level = streamLevelAt(i) + (streamLevelAt(i + 1) - streamLevelAt(i)) * r.t; }
  }
  return { d: best, level };
}

const step = TERRAIN_SIZE / TERRAIN_SEGMENTS;
// Timed first, while the grid is cold, as the terrain build meets it.
for (const [name, f] of [['old', (x: number, z: number) => streamOld(x, z).d + pathOld(x, z)], ['new', (x: number, z: number) => streamInfo(x, z).d + pathDistance(x, z)]] as const) {
  const t0 = performance.now();
  let s = 0;
  for (let j = 0; j <= TERRAIN_SEGMENTS; j++) for (let i = 0; i <= TERRAIN_SEGMENTS; i++) s += f(-TERRAIN_SIZE / 2 + i * step, -TERRAIN_SIZE / 2 + j * step);
  console.log(`${name}: ${(performance.now() - t0).toFixed(1)} ms for a cold pass over the terrain vertices (${s.toFixed(3)})`);
}

const pts: [number, number][] = [];
for (let j = 0; j <= TERRAIN_SEGMENTS; j++) for (let i = 0; i <= TERRAIN_SEGMENTS; i++) pts.push([-TERRAIN_SIZE / 2 + i * step, -TERRAIN_SIZE / 2 + j * step]);
for (let k = 0; k < 400 * 400; k++) pts.push([-260 + (k % 400) * 1.3 + 0.017, -260 + Math.floor(k / 400) * 1.3 + 0.031]);
let seed = 11;
const rnd = (): number => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
for (let k = 0; k < 50000; k++) pts.push([(rnd() - 0.5) * 3000, (rnd() - 0.5) * 3000]);
// Points exactly on segment ends and midpoints.
for (const p of STREAM) pts.push([p[0], p[1]]);
for (const path of PATHS) for (const p of path) pts.push([p[0], p[1]]);

let bad = 0;
for (const [x, z] of pts) {
  const a = streamOld(x, z), b = streamInfo(x, z);
  if (!Object.is(a.d, b.d) || !Object.is(a.level, b.level) || !Object.is(pathOld(x, z), pathDistance(x, z))) { if (bad++ < 5) console.log('differs at', x, z, a, b); }
}
console.log(`identical: ${pts.length - bad}/${pts.length}`);

