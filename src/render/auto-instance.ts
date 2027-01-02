import * as THREE from 'three';

/**
 * Draws repeated small meshes (sheep legs, eyes, chicken wings, monument studs) as one instanced draw per
 * geometry and material, without changing how the game builds, animates, hides or breaks them.
 *
 * The original meshes stay where they are in the scene graph and keep moving as before; they only stop being
 * drawn themselves (their layers no longer match the camera's). Each frame, after the scene's matrices are
 * updated, every visible original copies its world matrix into its batch. Meshes whose geometries have the same
 * vertex data share a batch even when the game built a new geometry for each one.
 *
 * A mesh is left alone (drawn as before) when it is transparent (instances would lose their back-to-front order),
 * mirrored (instances share one face winding), skinned, multi-material, has its own onBeforeRender, or would be
 * the only one of its kind. A mesh whose material or geometry is swapped later, or that turns mirrored, goes back
 * to drawing itself.
 */

interface Batch {
  readonly mesh: THREE.InstancedMesh;
  readonly geometry: THREE.BufferGeometry;
  readonly material: THREE.Material;
  readonly members: THREE.Mesh[];
  /** Each member's own geometry when it joined (equal in data to the batch's, often not the same object). */
  readonly geometries: THREE.BufferGeometry[];
}

const MIN_INSTANCES = 2;
/** A layer no camera here enables: the originals stay in the scene graph but are not drawn. */
const HIDDEN_LAYER = 30;
const HIDDEN_MASK = (1 << HIDDEN_LAYER) >>> 0;

function attributeKey(geometry: THREE.BufferGeometry): string {
  const names = Object.keys(geometry.attributes).sort();
  return names.map((n) => {
    const a = geometry.getAttribute(n);
    return `${n}:${a.itemSize}:${a.count}:${(a as THREE.BufferAttribute).normalized ? 1 : 0}`;
  }).join('|') + `|i${geometry.index ? geometry.index.count : -1}|g${geometry.groups.length}|m${Object.keys(geometry.morphAttributes).length}`;
}

function hashArray(array: ArrayLike<number>): number {
  // FNV-1a over the raw values: equal data hashes equal; candidates are compared in full after.
  let h = 0x811c9dc5;
  const n = array.length;
  for (let i = 0; i < n; i++) {
    h ^= Math.fround(array[i]!) * 1e4 | 0;
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function sameArray(a: ArrayLike<number>, b: ArrayLike<number>): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i] && !(Number.isNaN(a[i]) && Number.isNaN(b[i]))) return false;
  return true;
}

function sameGeometry(a: THREE.BufferGeometry, b: THREE.BufferGeometry): boolean {
  if (a === b) return true;
  if (attributeKey(a) !== attributeKey(b)) return false;
  for (const n of Object.keys(a.attributes)) {
    if (!sameArray((a.getAttribute(n) as THREE.BufferAttribute).array, (b.getAttribute(n) as THREE.BufferAttribute).array)) return false;
  }
  if (a.index && b.index && !sameArray(a.index.array, b.index.array)) return false;
  return a.drawRange.start === b.drawRange.start && a.drawRange.count === b.drawRange.count;
}

function eligible(o: THREE.Object3D): o is THREE.Mesh {
  if (!(o instanceof THREE.Mesh) || o instanceof THREE.InstancedMesh || o instanceof THREE.SkinnedMesh || o instanceof THREE.BatchedMesh) return false;
  if (Array.isArray(o.material) || o.material.transparent) return false;
  if (o.onBeforeRender !== THREE.Object3D.prototype.onBeforeRender || o.onAfterRender !== THREE.Object3D.prototype.onAfterRender) return false;
  if (o.geometry.groups.length > 0 || Object.keys(o.geometry.morphAttributes).length > 0) return false;
  if (o.layers.mask !== 1) return false;
  return o.matrixWorld.determinant() >= 0;
}

function shownInScene(o: THREE.Object3D): boolean {
  for (let p: THREE.Object3D | null = o; p; p = p.parent) if (!p.visible) return false;
  return true;
}

export class AutoInstancer {
  /** Add to the scene. Holds the instanced draws; its own transform stays identity. */
  readonly group = new THREE.Group();
  private readonly batches: Batch[] = [];
  private readonly loose = new Set<THREE.Mesh>();
  private active = false;

  constructor(roots: readonly THREE.Object3D[]) {
    this.group.name = 'auto-instanced';
    this.group.matrixAutoUpdate = false;
    for (const r of roots) r.updateMatrixWorld(true);
    // Group candidates by material, draw flags and geometry data.
    const byKey = new Map<string, { geometry: THREE.BufferGeometry; material: THREE.Material; cast: boolean; receive: boolean; order: number; members: THREE.Mesh[] }[]>();
    for (const r of roots) {
      r.traverse((o) => {
        if (!eligible(o)) return;
        const g = o.geometry;
        const material = o.material as THREE.Material;
        const pos = g.getAttribute('position') as THREE.BufferAttribute | undefined;
        const key = `${material.uuid}|${o.castShadow ? 1 : 0}${o.receiveShadow ? 1 : 0}|${o.renderOrder}|${attributeKey(g)}|${pos ? hashArray(pos.array) : 0}`;
        let list = byKey.get(key);
        if (!list) byKey.set(key, (list = []));
        let slot = list.find((s) => sameGeometry(s.geometry, g));
        if (!slot) {
          slot = { geometry: g, material, cast: o.castShadow, receive: o.receiveShadow, order: o.renderOrder, members: [] };
          list.push(slot);
        }
        slot.members.push(o);
      });
    }
    for (const list of byKey.values()) {
      for (const s of list) {
        if (s.members.length < MIN_INSTANCES) continue;
        const mesh = new THREE.InstancedMesh(s.geometry, s.material, s.members.length);
        mesh.name = `instanced:${s.material.name || s.material.type}`;
        mesh.castShadow = s.cast;
        mesh.receiveShadow = s.receive;
        mesh.renderOrder = s.order;
        // The originals were culled one by one; these few hundred low-poly instances are drawn whole.
        mesh.frustumCulled = false;
        mesh.matrixAutoUpdate = false;
        mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        this.group.add(mesh);
        this.batches.push({ mesh, geometry: s.geometry, material: s.material, members: s.members, geometries: s.members.map((m) => m.geometry) });
      }
    }
    this.sync();
  }

  /**
   * Stop drawing the originals themselves. Until then both are drawn, so a shader warm-up compiles the programs
   * of both: a mesh that leaves its batch later does not stall on a compile.
   */
  /**
   * Run a warm-up render with the originals drawn wherever they stand (not culled), so the shader programs they
   * would have compiled during play exist up front: spells reuse some of them (a shadow program, for one).
   */
  warm(render: () => void): void {
    const culled: boolean[] = [];
    for (const b of this.batches) for (const m of b.members) { culled.push(m.frustumCulled); m.frustumCulled = false; }
    try {
      render();
    } finally {
      let i = 0;
      for (const b of this.batches) for (const m of b.members) m.frustumCulled = culled[i++]!;
    }
  }

  activate(): void {
    if (this.active) return;
    this.active = true;
    for (const b of this.batches) for (const m of b.members) m.layers.set(HIDDEN_LAYER);
  }

  /** Number of meshes now drawn through batches, and the number of batches. */
  stats(): { meshes: number; batches: number; released: number } {
    let meshes = 0;
    for (const b of this.batches) meshes += b.members.length;
    return { meshes, batches: this.batches.length, released: this.loose.size };
  }

  /** A member goes back to drawing itself. */
  private release(b: Batch, i: number): void {
    const m = b.members[i]!;
    m.layers.set(0);
    this.loose.add(m);
    b.members.splice(i, 1);
    b.geometries.splice(i, 1);
  }

  /** Copy the originals' world matrices into their batches. Call after the roots' matrices are up to date. */
  sync(): void {
    for (const b of this.batches) {
      const array = b.mesh.instanceMatrix.array as Float32Array;
      const prevCount = b.mesh.count;
      let n = 0;
      let dirty = false;
      for (let i = 0; i < b.members.length; ) {
        const m = b.members[i]!;
        if (m.material !== b.material || m.geometry !== b.geometries[i] || (this.active && m.layers.mask !== HIDDEN_MASK)) {
          this.release(b, i);
          continue;
        }
        if (!shownInScene(m)) {
          i++;
          continue;
        }
        if (m.matrixWorld.determinant() < 0) {
          this.release(b, i);
          continue;
        }
        const e = m.matrixWorld.elements;
        const off = n * 16;
        for (let k = 0; k < 16; k++) {
          const v = Math.fround(e[k]!);
          if (array[off + k] !== v) {
            array[off + k] = v;
            dirty = true;
          }
        }
        n++;
        i++;
      }
      if (n !== prevCount) dirty = true;
      b.mesh.count = n;
      b.mesh.visible = n > 0;
      if (n > 0 && dirty) b.mesh.instanceMatrix.needsUpdate = true;
    }
  }
}
