import * as THREE from 'three';

/**
 * Cuts meshes into pieces by planes. Each triangle goes to the side its
 * centroid is on, so pieces keep the object's real surface (no caps; the
 * materials of pieces are double-sided so the hollow inside reads as shadow).
 */

export interface Part {
  geometry: THREE.BufferGeometry;
  material: THREE.Material;
}

const ATTRS = ['position', 'normal', 'uv', 'color'] as const;

/** Flatten an object's meshes into non-indexed parts in the object's local frame. */
export function partsOf(root: THREE.Object3D): Part[] {
  root.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const parts: Part[] = [];
  root.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    const m = new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld);
    let g = (o.geometry as THREE.BufferGeometry).clone();
    g.applyMatrix4(m);
    if (g.index) g = g.toNonIndexed();
    for (const name of Object.keys(g.attributes)) if (!(ATTRS as readonly string[]).includes(name)) g.deleteAttribute(name);
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    if (mats.length === 1 || g.groups.length === 0) {
      parts.push({ geometry: g, material: mats[0]! });
      return;
    }
    for (const grp of g.groups) {
      const sub = new THREE.BufferGeometry();
      for (const name of Object.keys(g.attributes)) {
        const a = g.getAttribute(name) as THREE.BufferAttribute;
        sub.setAttribute(name, new THREE.BufferAttribute((a.array as Float32Array).slice(grp.start * a.itemSize, (grp.start + grp.count) * a.itemSize), a.itemSize, a.normalized));
      }
      parts.push({ geometry: sub, material: mats[grp.materialIndex ?? 0]! });
    }
  });
  return parts;
}

function splitGeometry(g: THREE.BufferGeometry, plane: THREE.Plane): [THREE.BufferGeometry | null, THREE.BufferGeometry | null] {
  const pos = g.getAttribute('position') as THREE.BufferAttribute;
  const tri = pos.count / 3;
  const sides = new Uint8Array(tri);
  let nA = 0;
  const c = new THREE.Vector3();
  for (let t = 0; t < tri; t++) {
    c.set(
      (pos.getX(t * 3) + pos.getX(t * 3 + 1) + pos.getX(t * 3 + 2)) / 3,
      (pos.getY(t * 3) + pos.getY(t * 3 + 1) + pos.getY(t * 3 + 2)) / 3,
      (pos.getZ(t * 3) + pos.getZ(t * 3 + 1) + pos.getZ(t * 3 + 2)) / 3,
    );
    sides[t] = plane.distanceToPoint(c) >= 0 ? 1 : 0;
    nA += sides[t]!;
  }
  const build = (want: number, count: number): THREE.BufferGeometry | null => {
    if (count === 0) return null;
    const out = new THREE.BufferGeometry();
    for (const name of Object.keys(g.attributes)) {
      const a = g.getAttribute(name) as THREE.BufferAttribute;
      // Keep the source array type and normalisation: kit vertex colours are normalised uint16.
      const src = a.array as Float32Array, size = a.itemSize * 3;
      const dst = new (src.constructor as Float32ArrayConstructor)(count * size);
      let k = 0;
      for (let t = 0; t < tri; t++) if (sides[t] === want) { dst.set(src.subarray(t * size, t * size + size), k); k += size; }
      out.setAttribute(name, new THREE.BufferAttribute(dst, a.itemSize, a.normalized));
    }
    return out;
  };
  return [build(1, nA), build(0, tri - nA)];
}

export function splitParts(parts: Part[], plane: THREE.Plane): [Part[], Part[]] {
  const a: Part[] = [], b: Part[] = [];
  for (const p of parts) {
    const [ga, gb] = splitGeometry(p.geometry, plane);
    if (ga) a.push({ geometry: ga, material: p.material });
    if (gb) b.push({ geometry: gb, material: p.material });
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
    const pos = p.geometry.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) { c.x += pos.getX(i); c.y += pos.getY(i); c.z += pos.getZ(i); }
    n += pos.count;
  }
  return n ? c.divideScalar(n) : c;
}

/** Split into roughly `count` shards with random planes through each piece's centre. */
export function shatterParts(parts: Part[], count: number, bias?: THREE.Vector3): Part[][] {
  const pieces: Part[][] = [parts];
  let guard = 0;
  while (pieces.length < count && guard++ < count * 4) {
    pieces.sort((x, y) => vertexCount(y) - vertexCount(x));
    const big = pieces[0]!;
    if (vertexCount(big) < 24) break;
    const centre = centroidOf(big);
    const normal = new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize();
    if (bias && Math.random() < 0.5) normal.lerp(bias, 0.6).normalize();
    const jitter = new THREE.Vector3((Math.random() - 0.5) * 0.15, (Math.random() - 0.5) * 0.15, (Math.random() - 0.5) * 0.15);
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal, centre.add(jitter));
    const [a, b] = splitParts(big, plane);
    if (vertexCount(a) < 9 || vertexCount(b) < 9) continue;
    pieces.shift();
    pieces.push(a, b);
  }
  return pieces;
}

/** Hull points for a physics collider, subsampled. */
export function hullPoints(parts: Part[], max = 48): Float32Array {
  const pts: number[] = [];
  const total = vertexCount(parts);
  const stride = Math.max(1, Math.floor(total / max));
  let i = 0;
  for (const p of parts) {
    const pos = p.geometry.getAttribute('position') as THREE.BufferAttribute;
    for (let k = 0; k < pos.count; k++, i++) if (i % stride === 0) pts.push(pos.getX(k), pos.getY(k), pos.getZ(k));
  }
  return new Float32Array(pts);
}

export function translateParts(parts: Part[], by: THREE.Vector3): void {
  for (const p of parts) p.geometry.translate(by.x, by.y, by.z);
}

const doubleSided = new Map<string, THREE.Material>();
export function shardMaterial(m: THREE.Material): THREE.Material {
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

export function meshOfParts(parts: Part[]): THREE.Group {
  const g = new THREE.Group();
  for (const p of parts) {
    p.geometry.computeBoundingSphere();
    const m = new THREE.Mesh(p.geometry, shardMaterial(p.material));
    m.castShadow = true;
    m.receiveShadow = true;
    g.add(m);
  }
  return g;
}
