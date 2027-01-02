import * as THREE from 'three';
import { type Part, isCutGlow, shardMaterial } from './slice.ts';
import { patchValleyStandardMaterial } from './render/valley-bounce.ts';

/**
 * Draws every chunk through a handful of BatchedMeshes, one per material (and shadow
 * setting), instead of one mesh per part. A barrage leaves a thousand pieces in the air
 * and fading out: as plain meshes that was up to 7000 draw calls a frame (main pass and
 * shadow pass) and the frame rate went with them. A batch is one multi-draw per pass.
 *
 * The glowing caps of fresh cuts each own a material (each cools on its own clock), so
 * they share one batch instead, with each cap's glow carried as its instance colour.
 */

/** Where one part of a chunk is drawn. */
export interface Slot {
  batch: Batch;
  geometry: number;
  instance: number;
  vertices: number;
  /** The cut-cap material whose glow this instance shows, while it is still cooling. */
  glow: THREE.MeshStandardMaterial | null;
}

interface Batch {
  mesh: THREE.BatchedMesh;
  /** Vertices of the geometries still in the batch (the rest of the used space is holes). */
  live: number;
  /** Vertex capacity of the batch's buffers. */
  capacity: number;
  /** Frames since a piece was last added. */
  quiet: number;
}

const MIN_VERTICES = 1 << 11;
const MIN_INSTANCES = 64;
/** Frames a batch must go without new pieces before its spare room is given back (about 2 s). */
const QUIET_FRAMES = 120;

/** The shared material of every glowing cut cap: the cap's emissive comes from its instance colour. */
function cutBatchMaterial(): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ color: 0x5b4a40, roughness: 0.9, side: THREE.DoubleSide });
  m.onBeforeCompile = (sh) => {
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <color_fragment>', '')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n\ttotalEmissiveRadiance = vColor.rgb;');
  };
  m.customProgramCacheKey = () => 'chunk-cut-glow';
  return patchValleyStandardMaterial(m);
}

const glowColour = new THREE.Color();
function glowOf(m: THREE.MeshStandardMaterial): THREE.Color {
  return glowColour.copy(m.emissive).multiplyScalar(m.emissiveIntensity);
}

export class ChunkBatches {
  private batches = new Map<string, Batch>();
  private readonly cutMaterial = cutBatchMaterial();
  /** Instances showing a cut that is still cooling. */
  private glowing: Slot[] = [];

  private readonly parent: THREE.Object3D;

  constructor(parent: THREE.Object3D) {
    this.parent = parent;
  }

  /** Put a chunk's parts into their batches; returns where each one went. */
  add(parts: Part[], castShadow: boolean): Slot[] {
    const slots: Slot[] = [];
    for (const p of parts) {
      const glow = isCutGlow(p.material) ? p.material as THREE.MeshStandardMaterial : null;
      const material = glow ? this.cutMaterial : shardMaterial(p.material);
      const batch = this.batchFor(material, castShadow, p.geometry);
      const vertices = p.geometry.getAttribute('position').count;
      this.room(batch, vertices);
      const geometry = batch.mesh.addGeometry(p.geometry);
      if (batch.mesh.instanceCount >= batch.mesh.maxInstanceCount) batch.mesh.setInstanceCount(batch.mesh.maxInstanceCount * 2);
      const instance = batch.mesh.addInstance(geometry);
      batch.live += vertices;
      batch.quiet = 0;
      const slot: Slot = { batch, geometry, instance, vertices, glow };
      if (glow) {
        batch.mesh.setColorAt(instance, glowOf(glow));
        if (glow.emissiveIntensity > 0) this.glowing.push(slot);
      }
      slots.push(slot);
    }
    return slots;
  }

  remove(slots: Slot[]): void {
    for (const s of slots) {
      s.batch.mesh.deleteInstance(s.instance);
      s.batch.mesh.deleteGeometry(s.geometry);
      s.batch.live -= s.vertices;
      s.glow = null;
    }
  }

  /** Copy a chunk's current local matrix to its instances. */
  place(slots: Slot[], matrix: THREE.Matrix4): void {
    for (const s of slots) s.batch.mesh.setMatrixAt(s.instance, matrix);
  }

  /** Follow the cooling of the cut caps and give back room debris no longer needs; call once a frame. */
  update(): void {
    for (let i = this.glowing.length - 1; i >= 0; i--) {
      const s = this.glowing[i]!;
      if (!s.glow) { this.glowing.splice(i, 1); continue; }
      s.batch.mesh.setColorAt(s.instance, glowOf(s.glow));
      if (s.glow.emissiveIntensity === 0) { s.glow = null; this.glowing.splice(i, 1); }
    }
    // A batch grows to twice its peak, and the debris of a big fight is a lot of vertices. Once a
    // batch has had nothing added for a while, fit it to what is live plus an eighth (one batch a
    // frame). Without this the batches kept the peak of every fight: hundreds of MB on an 8 GB machine.
    let trimmed = false;
    for (const b of this.batches.values()) {
      if (b.quiet < QUIET_FRAMES) { b.quiet++; continue; }
      const fit = Math.max(MIN_VERTICES, Math.ceil(b.live * 1.125));
      if (trimmed || b.capacity <= fit * 1.25) continue;
      b.mesh.optimize();
      b.capacity = fit;
      b.mesh.setGeometrySize(b.capacity, b.capacity * 2);
      trimmed = true;
    }
  }

  /** Batches for every material a piece can be drawn with, so their programs can be compiled up front. */
  warm(materials: Iterable<THREE.Material>, geometry: THREE.BufferGeometry, at: THREE.Vector3): THREE.Object3D[] {
    const out: THREE.Object3D[] = [];
    const matrix = new THREE.Matrix4().makeTranslation(at.x, at.y, at.z);
    const mats = new Set<THREE.Material>([this.cutMaterial]);
    for (const m of materials) mats.add(isCutGlow(m) ? this.cutMaterial : shardMaterial(m));
    for (const m of mats) for (const castShadow of [true, false]) {
      const mesh = new THREE.BatchedMesh(1, geometry.getAttribute('position').count, undefined, m);
      mesh.addInstance(mesh.addGeometry(geometry));
      mesh.setMatrixAt(0, matrix);
      if (m === this.cutMaterial) mesh.setColorAt(0, new THREE.Color(0, 0, 0));
      mesh.castShadow = castShadow;
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      out.push(mesh);
    }
    return out;
  }

  private batchFor(material: THREE.Material, castShadow: boolean, g: THREE.BufferGeometry): Batch {
    const layout = Object.keys(g.attributes).sort().map((k) => `${k}${g.getAttribute(k).itemSize}`).join(',');
    const key = `${material.uuid}|${castShadow ? 1 : 0}|${layout}`;
    let b = this.batches.get(key);
    if (!b) {
      const mesh = new THREE.BatchedMesh(MIN_INSTANCES, MIN_VERTICES, undefined, material);
      mesh.castShadow = castShadow;
      mesh.receiveShadow = true;
      // The batch's own bounds go stale as pieces move; each instance is culled on its own.
      mesh.frustumCulled = false;
      mesh.name = `chunks:${material.name || material.type}`;
      mesh.updateMatrix();
      mesh.updateMatrixWorld(true);
      mesh.matrixAutoUpdate = false;
      mesh.matrixWorldAutoUpdate = false;
      this.parent.add(mesh);
      b = { mesh, live: 0, capacity: MIN_VERTICES, quiet: 0 };
      this.batches.set(key, b);
    }
    return b;
  }

  /** Make space for `vertices` more: close the holes left by removed pieces, or grow. */
  private room(b: Batch, vertices: number): void {
    const mesh = b.mesh;
    if (mesh.unusedVertexCount >= vertices) return;
    mesh.optimize();
    // Mostly holes: compacting is enough. Otherwise grow to twice what is live, so this stays rare.
    if (b.live + vertices <= b.capacity / 2) return;
    b.capacity = Math.max(MIN_VERTICES, 2 * (b.live + vertices));
    mesh.setGeometrySize(b.capacity, b.capacity * 2);
  }
}
