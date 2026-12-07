import * as THREE from 'three';

/**
 * Cuts meshes exactly along planes. Triangles that cross the plane are clipped
 * with every vertex attribute interpolated, so the cut lands on the plane, and
 * each piece gets a cap over the cross-section of every solid it cut through
 * (drawn with a glowing "fresh cut" material that cools down).
 *
 * All geometry here is non-indexed with plain Float32 attributes
 * (position, normal, and uv / color when the source has them).
 */

export interface Part {
  geometry: THREE.BufferGeometry;
  material: THREE.Material;
}

const ATTRS = ['position', 'normal', 'uv', 'color'] as const;
type AttrName = (typeof ATTRS)[number];
const SIZE: Record<AttrName, number> = { position: 3, normal: 3, uv: 2, color: 3 };

/** Rewrite a geometry as non-indexed Float32 position/normal/uv/color (denormalising kit colours). */
function plainGeometry(src: THREE.BufferGeometry): THREE.BufferGeometry {
  let g = src.index ? src.toNonIndexed() : src;
  if (!g.getAttribute('normal')) { if (g === src) g = src.clone(); g.computeVertexNormals(); }
  const out = new THREE.BufferGeometry();
  const n = g.getAttribute('position').count;
  for (const name of ATTRS) {
    const a = g.getAttribute(name) as THREE.BufferAttribute | THREE.InterleavedBufferAttribute | undefined;
    if (!a) continue;
    const size = SIZE[name];
    const arr = new Float32Array(n * size);
    for (let i = 0; i < n; i++) {
      arr[i * size] = a.getX(i);
      if (size > 1) arr[i * size + 1] = a.getY(i);
      if (size > 2) arr[i * size + 2] = a.itemSize > 2 ? a.getZ(i) : 1;
    }
    out.setAttribute(name, new THREE.BufferAttribute(arr, size));
  }
  return out;
}

/** Flatten an object's meshes into plain parts in the object's local frame. */
export function partsOf(root: THREE.Object3D, frame?: THREE.Matrix4): Part[] {
  root.updateMatrixWorld(true);
  const inv = frame ? frame.clone() : new THREE.Matrix4().copy(root.matrixWorld).invert();
  const parts: Part[] = [];
  root.traverse((o) => {
    if (!(o instanceof THREE.Mesh) || o instanceof THREE.InstancedMesh) return;
    const m = new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld);
    parts.push(...meshParts(o, m));
  });
  return parts;
}

/** Plain parts of one mesh placed by a matrix (one part per material group). */
export function meshParts(o: THREE.Mesh, matrix: THREE.Matrix4): Part[] {
  const g = plainGeometry(o.geometry as THREE.BufferGeometry);
  g.applyMatrix4(matrix);
  const mats = Array.isArray(o.material) ? o.material : [o.material];
  const groups = (o.geometry as THREE.BufferGeometry).groups;
  if (mats.length === 1 || groups.length === 0) return [{ geometry: g, material: mats[0]! }];
  const out: Part[] = [];
  for (const grp of groups) {
    const sub = new THREE.BufferGeometry();
    for (const name of Object.keys(g.attributes)) {
      const a = g.getAttribute(name) as THREE.BufferAttribute;
      sub.setAttribute(name, new THREE.BufferAttribute((a.array as Float32Array).slice(grp.start * a.itemSize, (grp.start + grp.count) * a.itemSize), a.itemSize));
    }
    out.push({ geometry: sub, material: mats[grp.materialIndex ?? 0]! });
  }
  return out;
}

/** Merge parts that share a material into one geometry each (fewer draw calls, fewer pieces to clip). */
export function mergeByMaterial(parts: Part[]): Part[] {
  const groups = new Map<THREE.Material, Part[]>();
  for (const p of parts) {
    const l = groups.get(p.material);
    if (l) l.push(p); else groups.set(p.material, [p]);
  }
  const out: Part[] = [];
  for (const [material, list] of groups) {
    const names = ATTRS.filter((n) => list.some((p) => p.geometry.getAttribute(n)));
    let total = 0;
    for (const p of list) total += p.geometry.getAttribute('position').count;
    const g = new THREE.BufferGeometry();
    for (const name of names) {
      const size = SIZE[name];
      const arr = new Float32Array(total * size);
      let off = 0;
      for (const p of list) {
        const a = p.geometry.getAttribute(name) as THREE.BufferAttribute | undefined;
        const n = p.geometry.getAttribute('position').count;
        if (a) arr.set(a.array as Float32Array, off * size);
        else if (name === 'color') arr.fill(1, off * size, (off + n) * size);
        off += n;
      }
      g.setAttribute(name, new THREE.BufferAttribute(arr, size));
    }
    out.push({ geometry: g, material });
  }
  return out;
}

/**
 * Parts for a new piece, one per material: repeated cuts leave several cap parts with the same
 * cut material (and shattering keeps every one of them), each its own draw call in the main and
 * shadow passes. Parts sharing a material are merged; a part alone with its material is copied
 * when `copy` is set (the source is shared) or taken as it is.
 */
export function partsByMaterial(parts: Part[], copy: boolean): Part[] {
  const counts = new Map<THREE.Material, number>();
  for (const p of parts) counts.set(p.material, (counts.get(p.material) ?? 0) + 1);
  if (counts.size === parts.length) return copy ? parts.map((p) => ({ geometry: p.geometry.clone(), material: p.material })) : parts;
  const out: Part[] = [];
  const shared: Part[] = [];
  for (const p of parts) {
    if (counts.get(p.material)! > 1) shared.push(p);
    else out.push(copy ? { geometry: p.geometry.clone(), material: p.material } : p);
  }
  out.push(...mergeByMaterial(shared));
  return out;
}

// ---- Cut material: the fresh cross-section glows hot, then cools ----

const coolingCuts: { m: THREE.MeshStandardMaterial; t: number }[] = [];
const restingCut = new THREE.MeshStandardMaterial({ color: 0x5b4a40, roughness: 0.95, side: THREE.DoubleSide });

/** A material for the caps of one cut; it glows and cools over ~2 s. */
export function freshCutMaterial(hot = new THREE.Color(1.0, 0.42, 0.12)): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ color: 0x5b4a40, roughness: 0.9, emissive: hot, emissiveIntensity: 2.4, side: THREE.DoubleSide });
  m.userData['cutGlow'] = true;
  coolingCuts.push({ m, t: 0 });
  return m;
}

/** Whether `m` is the cap material of one cut (see freshCutMaterial). */
export function isCutGlow(m: THREE.Material): boolean {
  return m.userData['cutGlow'] === true;
}

/** Cool every fresh cut down; call once per frame. */
export function coolCuts(dt: number): void {
  for (let i = coolingCuts.length - 1; i >= 0; i--) {
    const c = coolingCuts[i]!;
    c.t += dt;
    const k = Math.exp(-c.t * 2.2);
    c.m.emissiveIntensity = 2.4 * k;
    if (k < 0.02) { c.m.emissiveIntensity = 0; coolingCuts.splice(i, 1); }
  }
}

export function restingCutMaterial(): THREE.Material { return restingCut; }

// ---- Exact clipping ----

const EPS = 1e-5;

/** Points where the plane crossed triangles, as segments (x0,y0,z0,x1,y1,z1 each). */
type Segments = number[];

interface Channel { name: AttrName; size: number; src: Float32Array; a: Float32Array; b: Float32Array }

function clipGeometry(g: THREE.BufferGeometry, plane: THREE.Plane, segs: Segments): [THREE.BufferGeometry | null, THREE.BufferGeometry | null] {
  const posArr = (g.getAttribute('position') as THREE.BufferAttribute).array as Float32Array;
  const n = posArr.length / 3;
  const nx = plane.normal.x, ny = plane.normal.y, nz = plane.normal.z, c = plane.constant;
  const d = new Float32Array(n);
  for (let i = 0; i < n; i++) d[i] = posArr[i * 3]! * nx + posArr[i * 3 + 1]! * ny + posArr[i * 3 + 2]! * nz + c;
  // Pass 1: classify triangles (1 = A, 2 = B, 3 = both) and size the outputs.
  const tri = n / 3;
  const side = new Uint8Array(tri);
  let capA = 0, capB = 0;
  for (let t = 0; t < tri; t++) {
    const d0 = d[t * 3]!, d1 = d[t * 3 + 1]!, d2 = d[t * 3 + 2]!;
    const pos = d0 > EPS || d1 > EPS || d2 > EPS, neg = d0 < -EPS || d1 < -EPS || d2 < -EPS;
    const sd = !neg ? 1 : !pos ? 2 : 3;
    side[t] = sd;
    if (sd === 1) capA += 3; else if (sd === 2) capB += 3; else { capA += 6; capB += 6; }
  }
  if (capB === 0) return [g, null];
  if (capA === 0) return [null, g];
  // An edge lying in the plane between two one-sided triangles is reported by neither of them
  // through the split path, so the one-sided triangles emit it here, snapped onto the plane as
  // the split path does. Only for parts that are actually split, so a part merely resting on the
  // plane adds no cap outline.
  for (let t = 0; t < tri; t++) {
    const on: number[] = [];
    for (let e = 0; e < 3; e++) if (Math.abs(d[t * 3 + e]!) <= EPS) on.push(t * 3 + e);
    if (on.length !== 2) continue;
    for (const i of on) {
      const f = d[i]! / plane.normal.lengthSq();
      segs.push(posArr[i * 3]! - f * nx, posArr[i * 3 + 1]! - f * ny, posArr[i * 3 + 2]! - f * nz);
    }
  }
  const chans: Channel[] = [];
  for (const name of ATTRS) {
    const at = g.getAttribute(name) as THREE.BufferAttribute | undefined;
    if (!at) continue;
    const size = SIZE[name];
    chans.push({ name, size, src: at.array as Float32Array, a: new Float32Array(capA * size), b: new Float32Array(capB * size) });
  }
  let wA = 0, wB = 0;
  // Runs of whole triangles on one side are copied in one go.
  let runStart = 0, runSide = 0;
  const flush = (end: number): void => {
    if (runSide === 0 || end <= runStart) return;
    const v0 = runStart * 3, v1 = end * 3;
    for (const ch of chans) {
      if (runSide === 1) ch.a.set(ch.src.subarray(v0 * ch.size, v1 * ch.size), wA * ch.size);
      else ch.b.set(ch.src.subarray(v0 * ch.size, v1 * ch.size), wB * ch.size);
    }
    if (runSide === 1) wA += v1 - v0; else wB += v1 - v0;
  };
  // Scratch for one clipped triangle: up to 5 vertices (3 corners + 2 crossings).
  const lv: Float32Array[] = chans.map((ch) => new Float32Array(5 * ch.size));
  const polyA: number[] = [], polyB: number[] = [], cut: number[] = [];
  const emit = (poly: number[], toA: boolean): void => {
    for (let k = 1; k + 1 < poly.length; k++) {
      const vs = [poly[0]!, poly[k]!, poly[k + 1]!];
      for (const v of vs) {
        chans.forEach((ch, ci) => {
          const dst = toA ? ch.a : ch.b, at = (toA ? wA : wB) * ch.size, s = lv[ci]!;
          for (let q = 0; q < ch.size; q++) dst[at + q] = s[v * ch.size + q]!;
        });
        if (toA) wA++; else wB++;
      }
    }
  };
  for (let t = 0; t < tri; t++) {
    const sd = side[t]!;
    if (sd !== 3) {
      if (sd !== runSide) { flush(t); runStart = t; runSide = sd; }
      continue;
    }
    flush(t); runSide = 0; runStart = t + 1;
    let count = 0;
    polyA.length = 0; polyB.length = 0; cut.length = 0;
    for (let e = 0; e < 3; e++) {
      const i = t * 3 + e, j = t * 3 + ((e + 1) % 3);
      const di = d[i]!, dj = d[j]!;
      chans.forEach((ch, ci) => { const s = lv[ci]!; for (let q = 0; q < ch.size; q++) s[count * ch.size + q] = ch.src[i * ch.size + q]!; });
      const vi = count++;
      if (Math.abs(di) <= EPS) {
        // Snap a tolerance-band vertex onto the plane so both sides get it exactly on the cut.
        const s = lv[0]!, f = di / plane.normal.lengthSq();
        s[vi * 3] = s[vi * 3]! - f * nx; s[vi * 3 + 1] = s[vi * 3 + 1]! - f * ny; s[vi * 3 + 2] = s[vi * 3 + 2]! - f * nz;
      }
      if (di >= -EPS) polyA.push(vi);
      if (di <= EPS) polyB.push(vi);
      if (Math.abs(di) <= EPS) cut.push(vi);
      if ((di > EPS && dj < -EPS) || (di < -EPS && dj > EPS)) {
        const k = di / (di - dj);
        chans.forEach((ch, ci) => {
          const s = lv[ci]!;
          for (let q = 0; q < ch.size; q++) { const x = ch.src[i * ch.size + q]!; s[count * ch.size + q] = x + (ch.src[j * ch.size + q]! - x) * k; }
        });
        const vx = count++;
        polyA.push(vx); polyB.push(vx); cut.push(vx);
      }
    }
    emit(polyA, true);
    emit(polyB, false);
    if (cut.length >= 2) {
      const p = lv[0]!, a = cut[0]!, b = cut[1]!;
      segs.push(p[a * 3]!, p[a * 3 + 1]!, p[a * 3 + 2]!, p[b * 3]!, p[b * 3 + 1]!, p[b * 3 + 2]!);
    }
  }
  flush(tri);
  const build = (toA: boolean): THREE.BufferGeometry | null => {
    const count = toA ? wA : wB;
    if (count === 0) return null;
    const out = new THREE.BufferGeometry();
    for (const ch of chans) out.setAttribute(ch.name, new THREE.BufferAttribute((toA ? ch.a : ch.b).slice(0, count * ch.size), ch.size));
    return out;
  };
  return [build(true), build(false)];
}

/**
 * Caps over the cross-section the cut segments outline. Segments are welded
 * into closed loops; loops nested inside others are holes (a cut through a
 * hollow house gives a ring of wall, not a lid), and each outline with its
 * holes is triangulated with earcut. Open chains (from meshes that are not
 * closed) get no cap.
 */
function capGeometries(segs: Segments, plane: THREE.Plane): [THREE.BufferGeometry | null, THREE.BufferGeometry | null] {
  const nSeg = segs.length / 6;
  if (nSeg === 0) return [null, null];
  const Q = 200; // 5 mm weld grid
  const keyOf = (i: number): string => `${Math.round(segs[i]! * Q)},${Math.round(segs[i + 1]! * Q)},${Math.round(segs[i + 2]! * Q)}`;
  const ids = new Map<string, number>();
  const pts: number[] = [];
  const idOf = (i: number): number => {
    const k = keyOf(i);
    let id = ids.get(k);
    if (id === undefined) { id = pts.length / 3; ids.set(k, id); pts.push(segs[i]!, segs[i + 1]!, segs[i + 2]!); }
    return id;
  };
  // Undirected edge graph between welded points.
  const adj = new Map<number, number[]>();
  const edges = new Set<string>();
  for (let s = 0; s < nSeg; s++) {
    const a = idOf(s * 6), b = idOf(s * 6 + 3);
    if (a === b) continue;
    const ek = a < b ? `${a},${b}` : `${b},${a}`;
    if (edges.has(ek)) continue;
    edges.add(ek);
    (adj.get(a) ?? adj.set(a, []).get(a)!).push(b);
    (adj.get(b) ?? adj.set(b, []).get(b)!).push(a);
  }
  // Walk closed loops.
  const used = new Set<string>();
  const loops: number[][] = [];
  for (const ek of edges) {
    if (used.has(ek)) continue;
    const [s0, s1] = ek.split(',').map(Number) as [number, number];
    used.add(ek);
    const loop = [s0, s1];
    let prev = s0, cur = s1;
    for (let guard = 0; guard < edges.size; guard++) {
      if (cur === s0) break;
      let next = -1;
      for (const nb of adj.get(cur) ?? []) {
        const k = cur < nb ? `${cur},${nb}` : `${nb},${cur}`;
        if (nb === prev || used.has(k)) continue;
        next = nb; used.add(k); break;
      }
      if (next < 0) break;
      loop.push(next);
      prev = cur; cur = next;
    }
    if (cur === s0 && loop.length >= 4) { loop.pop(); loops.push(loop); }
  }
  if (loops.length === 0) return [null, null];

  const n = plane.normal;
  const u = new THREE.Vector3(), v = new THREE.Vector3();
  u.copy(Math.abs(n.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0)).cross(n).normalize();
  v.crossVectors(n, u);
  const p = new THREE.Vector3();
  const flat = (i: number): THREE.Vector2 => {
    p.set(pts[i * 3]!, pts[i * 3 + 1]!, pts[i * 3 + 2]!);
    return new THREE.Vector2(p.dot(u), p.dot(v));
  };
  const rings = loops.map((ids2) => {
    const ring = ids2.map(flat);
    let area = 0;
    for (let k = 0; k < ring.length; k++) { const a = ring[k]!, b = ring[(k + 1) % ring.length]!; area += a.x * b.y - b.x * a.y; }
    return { ids: ids2, ring, area: Math.abs(area) * 0.5 };
  }).filter((r) => r.area >= 4e-4);
  const inside = (q: THREE.Vector2, ring: THREE.Vector2[]): boolean => {
    let c = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const a = ring[i]!, b = ring[j]!;
      if ((a.y > q.y) !== (b.y > q.y) && q.x < ((b.x - a.x) * (q.y - a.y)) / (b.y - a.y) + a.x) c = !c;
    }
    return c;
  };
  // Nesting depth: even = outline, odd = hole in the smallest loop around it.
  const parentOf = rings.map((r, i) => {
    let best = -1, depth = 0;
    for (let j = 0; j < rings.length; j++) {
      if (j === i || rings[j]!.area <= r.area || !inside(r.ring[0]!, rings[j]!.ring)) continue;
      depth++;
      if (best < 0 || rings[j]!.area < rings[best]!.area) best = j;
    }
    return { best, hole: depth % 2 === 1 };
  });
  const posA: number[] = [], posB: number[] = [], uvs: number[] = [];
  rings.forEach((r, i) => {
    if (parentOf[i]!.hole) return;
    const holes = rings.filter((_, j) => parentOf[j]!.hole && parentOf[j]!.best === i);
    const ids2 = [...r.ids, ...holes.flatMap((h) => h.ids)];
    const all = [...r.ring, ...holes.flatMap((h) => h.ring)];
    const tris = THREE.ShapeUtils.triangulateShape(r.ring.map((q) => q.clone()), holes.map((h) => h.ring.map((q) => q.clone())));
    for (const t of tris) {
      let [a, b, c] = t as [number, number, number];
      const pa = all[a]!, pb = all[b]!, pc = all[c]!;
      // Counter-clockwise around +n faces piece B (the negative side) outward.
      if ((pb.x - pa.x) * (pc.y - pa.y) - (pb.y - pa.y) * (pc.x - pa.x) < 0) [b, c] = [c, b];
      for (const k of [a, b, c]) posB.push(pts[ids2[k]! * 3]!, pts[ids2[k]! * 3 + 1]!, pts[ids2[k]! * 3 + 2]!);
      for (const k of [a, c, b]) posA.push(pts[ids2[k]! * 3]!, pts[ids2[k]! * 3 + 1]!, pts[ids2[k]! * 3 + 2]!);
      for (const k of [a, b, c]) uvs.push(all[k]!.x / 1.75, all[k]!.y / 1.75);
    }
  });
  if (posA.length === 0) return [null, null];
  const make = (pos: number[], normal: THREE.Vector3): THREE.BufferGeometry => {
    const g = new THREE.BufferGeometry();
    const count = pos.length / 3;
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
    const nrm = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) { nrm[i * 3] = normal.x; nrm[i * 3 + 1] = normal.y; nrm[i * 3 + 2] = normal.z; }
    g.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
    g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(uvs), 2));
    return g;
  };
  return [make(posA, n.clone().negate()), make(posB, n.clone())];
}

/**
 * Split parts by a plane. The first result is the side the normal points to.
 * Caps use `cap` (pass null for none).
 */
export function splitParts(parts: Part[], plane: THREE.Plane, cap: THREE.Material | null = restingCut): [Part[], Part[]] {
  const a: Part[] = [], b: Part[] = [];
  const segs: Segments = [];
  const open: Segments = [];
  for (const p of parts) {
    // Every solid's boundary edges on the plane (including earlier caps) make up the new cross-section.
    // Open leaf cards (material.userData.card) are cut without adding to it.
    const [ga, gb] = clipGeometry(p.geometry, plane, isCard(p.material) ? open : segs);
    if (ga) a.push({ geometry: ga, material: p.material });
    if (gb) b.push({ geometry: gb, material: p.material });
  }
  if (cap && a.length && b.length) {
    const [ca, cb] = capGeometries(segs, plane);
    if (ca) a.push({ geometry: ca, material: cap });
    if (cb) b.push({ geometry: cb, material: cap });
  }
  return [a, b];
}

export function vertexCount(parts: Part[]): number {
  return parts.reduce((n, p) => n + p.geometry.getAttribute('position').count, 0);
}

export function centroidOf(parts: Part[]): THREE.Vector3 {
  const c = new THREE.Vector3();
  let n = 0;
  for (const p of parts) {
    const pos = p.geometry.getAttribute('position').array as Float32Array;
    for (let i = 0; i < pos.length; i += 3) { c.x += pos[i]!; c.y += pos[i + 1]!; c.z += pos[i + 2]!; }
    n += pos.length / 3;
  }
  return n ? c.divideScalar(n) : c;
}

export function boundsOf(parts: Part[], out = new THREE.Box3()): THREE.Box3 {
  out.makeEmpty();
  let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
  for (const p of parts) {
    const pos = p.geometry.getAttribute('position').array as Float32Array;
    for (let i = 0; i < pos.length; i += 3) {
      const x = pos[i]!, y = pos[i + 1]!, z = pos[i + 2]!;
      if (x < x0) x0 = x; if (x > x1) x1 = x;
      if (y < y0) y0 = y; if (y > y1) y1 = y;
      if (z < z0) z0 = z; if (z > z1) z1 = z;
    }
  }
  if (x0 <= x1) { out.min.set(x0, y0, z0); out.max.set(x1, y1, z1); }
  return out;
}

/** Split into roughly `count` pieces with planes through each piece's middle. */
export function shatterParts(parts: Part[], count: number, bias?: THREE.Vector3, cap: THREE.Material | null = restingCut): Part[][] {
  const pieces: { parts: Part[]; box: THREE.Box3; size: number }[] = [];
  const add = (ps: Part[]): void => { const box = boundsOf(ps); pieces.push({ parts: ps, box, size: box.getSize(tmpV).lengthSq() }); };
  add(parts);
  let guard = 0;
  while (pieces.length < count && guard++ < count * 4) {
    pieces.sort((x, y) => y.size - x.size);
    const big = pieces[0]!;
    if (vertexCount(big.parts) < 24) break;
    const centre = big.box.getCenter(new THREE.Vector3());
    const size = big.box.getSize(new THREE.Vector3());
    // Cut across the longest axis more often, so pieces come out chunky rather than as slivers.
    const normal = new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize();
    normal.x *= 0.4 + size.x; normal.y *= 0.4 + size.y; normal.z *= 0.4 + size.z;
    normal.normalize();
    if (bias && Math.random() < 0.5) normal.lerp(bias, 0.6).normalize();
    const jitter = size.clone().multiplyScalar(0.25).multiply(new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5));
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal, centre.add(jitter));
    const [a, b] = splitParts(big.parts, plane, cap);
    if (vertexCount(a) < 9 || vertexCount(b) < 9) continue;
    pieces.shift();
    add(a); add(b);
  }
  return pieces.map((p) => p.parts);
}
const tmpV = new THREE.Vector3();

const HULL_DIRS: THREE.Vector3[] = (() => {
  const dirs: THREE.Vector3[] = [];
  for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) for (let z = -1; z <= 1; z++) if (x || y || z) dirs.push(new THREE.Vector3(x, y, z).normalize());
  return dirs;
})();

/** Thin double-sided cards (tree leaves): cut without caps and left out of colliders. */
export function isCard(m: THREE.Material): boolean {
  return m.userData['card'] === true;
}

/**
 * Points for a convex hull collider: the extreme vertex in 26 directions plus an
 * even sample. Leaf cards are left out when there is anything solid, so a tree
 * collides with its trunk and branches rather than a cone around its crown.
 */
/** Most vertices hullPoints searches for extremes. */
const HULL_SCAN = 6000;

export function hullPoints(all: Part[], max = 64): Float32Array {
  const solid = all.filter((p) => !isCard(p.material));
  // A leafy piece holding only a twig collides with its leaves too, so it does not sink into the ground.
  const parts = solid.length < all.length && solid.length && vertexCount(solid) >= 12
    && boundsOf(solid).getSize(new THREE.Vector3()).length() > 0.4 * boundsOf(all).getSize(new THREE.Vector3()).length() ? solid : all;
  const pts: number[] = [];
  const total = vertexCount(parts);
  const stride = Math.max(1, Math.floor(total / max));
  // Big pieces (a house half is ~30k vertices) search their extremes over an even subset of
  // vertices: the hull barely changes, and the search no longer stalls the frame that breaks them.
  const scan = Math.max(1, Math.floor(total / HULL_SCAN));
  // HULL_DIRS[25 - j] is -HULL_DIRS[j], so one dot product per pair finds both extremes: the
  // farthest point along the opposite direction is the one with the smallest dot here. Zero
  // components are left out of the sums; the values and the first-wins ties are what the full
  // 26-direction search gives.
  const n3 = HULL_N3, n2 = HULL_N2, s3 = -HULL_N3, s2 = -HULL_N2;
  const hi = HULL_HI.fill(-Infinity), lo = HULL_LO.fill(Infinity), at = HULL_AT;
  let i = 0;
  for (const p of parts) {
    const pos = p.geometry.getAttribute('position').array as Float32Array;
    for (let k = 0; k < pos.length; k += 3, i++) {
      const x = pos[k]!, y = pos[k + 1]!, z = pos[k + 2]!;
      if (i % stride === 0) pts.push(x, y, z);
      if (scan > 1 && i % scan !== 0) continue;
      let d: number;
      d = x * n3 + y * n3 + z * n3;
      if (d > hi[0]!) { hi[0] = d; at[0] = x; at[1] = y; at[2] = z; }
      if (d < lo[0]!) { lo[0] = d; at[75] = x; at[76] = y; at[77] = z; }
      d = x * n2 + y * n2;
      if (d > hi[1]!) { hi[1] = d; at[3] = x; at[4] = y; at[5] = z; }
      if (d < lo[1]!) { lo[1] = d; at[72] = x; at[73] = y; at[74] = z; }
      d = x * n3 + y * n3 + z * s3;
      if (d > hi[2]!) { hi[2] = d; at[6] = x; at[7] = y; at[8] = z; }
      if (d < lo[2]!) { lo[2] = d; at[69] = x; at[70] = y; at[71] = z; }
      d = x * n2 + z * n2;
      if (d > hi[3]!) { hi[3] = d; at[9] = x; at[10] = y; at[11] = z; }
      if (d < lo[3]!) { lo[3] = d; at[66] = x; at[67] = y; at[68] = z; }
      d = -x;
      if (d > hi[4]!) { hi[4] = d; at[12] = x; at[13] = y; at[14] = z; }
      if (d < lo[4]!) { lo[4] = d; at[63] = x; at[64] = y; at[65] = z; }
      d = x * n2 + z * s2;
      if (d > hi[5]!) { hi[5] = d; at[15] = x; at[16] = y; at[17] = z; }
      if (d < lo[5]!) { lo[5] = d; at[60] = x; at[61] = y; at[62] = z; }
      d = x * n3 + y * s3 + z * n3;
      if (d > hi[6]!) { hi[6] = d; at[18] = x; at[19] = y; at[20] = z; }
      if (d < lo[6]!) { lo[6] = d; at[57] = x; at[58] = y; at[59] = z; }
      d = x * n2 + y * s2;
      if (d > hi[7]!) { hi[7] = d; at[21] = x; at[22] = y; at[23] = z; }
      if (d < lo[7]!) { lo[7] = d; at[54] = x; at[55] = y; at[56] = z; }
      d = x * n3 + y * s3 + z * s3;
      if (d > hi[8]!) { hi[8] = d; at[24] = x; at[25] = y; at[26] = z; }
      if (d < lo[8]!) { lo[8] = d; at[51] = x; at[52] = y; at[53] = z; }
      d = y * n2 + z * n2;
      if (d > hi[9]!) { hi[9] = d; at[27] = x; at[28] = y; at[29] = z; }
      if (d < lo[9]!) { lo[9] = d; at[48] = x; at[49] = y; at[50] = z; }
      d = -y;
      if (d > hi[10]!) { hi[10] = d; at[30] = x; at[31] = y; at[32] = z; }
      if (d < lo[10]!) { lo[10] = d; at[45] = x; at[46] = y; at[47] = z; }
      d = y * n2 + z * s2;
      if (d > hi[11]!) { hi[11] = d; at[33] = x; at[34] = y; at[35] = z; }
      if (d < lo[11]!) { lo[11] = d; at[42] = x; at[43] = y; at[44] = z; }
      d = -z;
      if (d > hi[12]!) { hi[12] = d; at[36] = x; at[37] = y; at[38] = z; }
      if (d < lo[12]!) { lo[12] = d; at[39] = x; at[40] = y; at[41] = z; }
    }
  }
  // Neighbouring directions often share an extreme vertex; repeated points only trouble the hull builder.
  const extremes: number[] = [];
  for (let j = 0; j < 26; j++) {
    if ((j < 13 ? hi[j]! : lo[25 - j]!) === (j < 13 ? -Infinity : Infinity)) continue;
    const bx = at[j * 3]!, by = at[j * 3 + 1]!, bz = at[j * 3 + 2]!;
    let seen = false;
    for (let k = 0; k < extremes.length && !seen; k += 3) seen = extremes[k] === bx && extremes[k + 1] === by && extremes[k + 2] === bz;
    if (!seen) extremes.push(bx, by, bz);
  }
  pts.push(...extremes);
  return new Float32Array(pts);
}

const HULL_N3 = HULL_DIRS[0]!.x, HULL_N2 = HULL_DIRS[1]!.x;
const HULL_HI = new Float64Array(13), HULL_LO = new Float64Array(13), HULL_AT = new Float64Array(78);

export function translateParts(parts: Part[], by: THREE.Vector3): void {
  for (const p of parts) translateGeometry(p.geometry, by.x, by.y, by.z);
}

const TR_M = new THREE.Matrix4(), TR_N = new THREE.Matrix3();
const plainVec3 = (a: THREE.BufferAttribute | THREE.InterleavedBufferAttribute | undefined): a is THREE.BufferAttribute =>
  !!a && !(a as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute && a.itemSize === 3 && !a.normalized && a.array instanceof Float32Array;

/**
 * `geometry.translate(x, y, z)`, bit for bit, without three's Vector3 round trip per vertex: the
 * same matrix, the same arithmetic in the same order, and the normals renormalised as it does.
 */
export function translateGeometry(g: THREE.BufferGeometry, x: number, y: number, z: number): void {
  const pos = g.getAttribute('position'), nrm = g.getAttribute('normal');
  if (!plainVec3(pos) || (nrm && !plainVec3(nrm)) || g.getAttribute('tangent')) { g.translate(x, y, z); return; }
  const m = TR_M.makeTranslation(x, y, z).elements;
  const a = pos.array as Float32Array;
  for (let i = 0, l = pos.count * 3; i < l; i += 3) {
    const px = a[i]!, py = a[i + 1]!, pz = a[i + 2]!;
    const w = 1 / (m[3]! * px + m[7]! * py + m[11]! * pz + m[15]!);
    a[i] = (m[0]! * px + m[4]! * py + m[8]! * pz + m[12]!) * w;
    a[i + 1] = (m[1]! * px + m[5]! * py + m[9]! * pz + m[13]!) * w;
    a[i + 2] = (m[2]! * px + m[6]! * py + m[10]! * pz + m[14]!) * w;
  }
  pos.needsUpdate = true;
  if (nrm) {
    const e = TR_N.getNormalMatrix(TR_M).elements;
    const b = nrm.array as Float32Array;
    for (let i = 0, l = nrm.count * 3; i < l; i += 3) {
      const nx = b[i]!, ny = b[i + 1]!, nz = b[i + 2]!;
      const vx = e[0]! * nx + e[3]! * ny + e[6]! * nz, vy = e[1]! * nx + e[4]! * ny + e[7]! * nz, vz = e[2]! * nx + e[5]! * ny + e[8]! * nz;
      const k = 1 / (Math.sqrt(vx * vx + vy * vy + vz * vz) || 1);
      b[i] = vx * k; b[i + 1] = vy * k; b[i + 2] = vz * k;
    }
    nrm.needsUpdate = true;
  }
  if (g.boundingBox !== null) g.computeBoundingBox();
  if (g.boundingSphere !== null) computeSphere(g);
}

/**
 * `geometry.computeBoundingSphere()`, bit for bit, reading the positions straight from their array
 * instead of through a Vector3 per vertex, twice. Debris computes one for every new piece.
 */
export function computeSphere(g: THREE.BufferGeometry): void {
  const pos = g.getAttribute('position');
  if (!plainVec3(pos) || g.morphAttributes['position']) { g.computeBoundingSphere(); return; }
  const a = pos.array as Float32Array, l = pos.count * 3;
  // Box3.setFromBufferAttribute: Math.min/max as expandByPoint does (they differ from < on -0 and NaN).
  let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
  for (let i = 0; i < l; i += 3) {
    const x = a[i]!, y = a[i + 1]!, z = a[i + 2]!;
    x0 = Math.min(x0, x); y0 = Math.min(y0, y); z0 = Math.min(z0, z);
    x1 = Math.max(x1, x); y1 = Math.max(y1, y); z1 = Math.max(z1, z);
  }
  const sphere = g.boundingSphere ??= new THREE.Sphere();
  // Box3.getCenter: an empty box (max < min on any axis) centres at the origin.
  const empty = x1 < x0 || y1 < y0 || z1 < z0;
  const cx = empty ? 0 : (x0 + x1) * 0.5, cy = empty ? 0 : (y0 + y1) * 0.5, cz = empty ? 0 : (z0 + z1) * 0.5;
  sphere.center.set(cx, cy, cz);
  let r2 = 0;
  for (let i = 0; i < l; i += 3) {
    const dx = cx - a[i]!, dy = cy - a[i + 1]!, dz = cz - a[i + 2]!;
    r2 = Math.max(r2, dx * dx + dy * dy + dz * dz);
  }
  sphere.radius = Math.sqrt(r2);
}

const doubleSided = new Map<string, THREE.Material>();
export function shardMaterial(m: THREE.Material): THREE.Material {
  if (m.side === THREE.DoubleSide) return m;
  let d = doubleSided.get(m.uuid);
  if (!d) {
    d = m.clone();
    d.side = THREE.DoubleSide;
    // Keep any shader patch (trim atlas) the source material carries.
    d.onBeforeCompile = m.onBeforeCompile;
    d.customProgramCacheKey = m.customProgramCacheKey;
    doubleSided.set(m.uuid, d);
  }
  return d;
}
