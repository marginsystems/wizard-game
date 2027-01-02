import * as THREE from 'three';
import { RAPIER, type Body, type Physics } from './physics.ts';
import { ChunkBatches, type Slot } from './chunk-batches.ts';
import { type Part, areaOf, boundsOf, computeSphere, freshCutMaterial, hullPoints, isCard, partsByMaterial, partsOf, restingCutMaterial, shardMaterial, shatterParts, splitParts, translateGeometry, vertexCount } from './slice.ts';
import type { Effects } from './fx/effects.ts';
import type { Sfx } from './audio.ts';
import { heightAt } from './world/terrain.ts';

/**
 * Everything that can be cut and broken after it first breaks: whole buildings
 * (fixed until cut loose), the halves and rubble they turn into, and the
 * pieces of props. Every chunk keeps its mesh as plain parts, so any chunk can
 * be cut again exactly along a plane, Fruit Ninja style.
 */

export type Stuff = 'wood' | 'stone' | 'straw' | 'metal';

const DENSITY: Record<Stuff, number> = { wood: 0.45, stone: 0.9, straw: 0.25, metal: 2 };
const MAX_DYNAMIC = 140;
/** Loose pieces smaller than this (bounds diagonal, m) count as small debris. */
const DEBRIS_EXTENT = 1.2;
/** A loose piece slower than these (m/s, rad/s) for SETTLE_SECONDS is put to sleep. */
const SETTLE_SPEED = 0.25, SETTLE_SPIN = 0.6, SETTLE_SECONDS = 0.5;

export interface Chunk {
  id: number;
  name?: string;
  /** Geometry in the object's local frame (centred on its bounds). */
  parts: Part[];
  /** The pose physics and the fades move; the parts are drawn through the batches at its matrix. */
  object: THREE.Group;
  /** Where the parts are drawn (see ChunkBatches). */
  slots: Slot[];
  /** The pose was copied to the batches while the chunk was at rest, so it need not be again. */
  placedAtRest: boolean;
  body: Body;
  fixed: boolean;
  stuff: Stuff;
  colour: THREE.Color;
  /** Bounding-sphere radius around the object's origin. */
  radius: number;
  /** Diagonal of the local bounds. */
  extent: number;
  born: number;
  dieAt: number;
  /** Seconds into the fade-out, or -1 while alive. */
  fading: number;
  /** How many times this material has broken already. */
  gen: number;
  owner: 'building' | 'prop';
  lastSpeed: number;
  /** Seconds this loose piece has been nearly still (it is put to sleep after SETTLE_SECONDS). */
  still: number;
  alive: boolean;
  slipUntil: number;
  /** Brief hover-suspension after a Cleave cut before sliding & tumbling down. */
  hangUntil: number;
  hangVel?: THREE.Vector3;
  hangAngvel?: THREE.Vector3;
  /** The building it is a piece of. */
  from?: Blueprint;
  /** Its surface, once somebody asked how much of the building stands. */
  area?: number;
}

export interface Blueprint {
  name: string;
  /** World-space parts, merged by material. */
  parts: Part[];
  stuff: Stuff;
  colour: THREE.Color;
}

export interface SpawnOptions {
  name?: string;
  fixed?: boolean;
  stuff: Stuff;
  colour: THREE.Color;
  owner: Chunk['owner'];
  gen?: number;
  vel?: THREE.Vector3;
  angvel?: THREE.Vector3;
  life?: number;
  /** Seconds of near-zero friction, so a cut-off top slides off its stump. */
  slip?: number;
  /** Seconds to hover dramatically before applying vel/gravity. */
  hang?: number;
  /**
   * The parts were made for this chunk (fresh from a split of a chunk being retired), so take
   * them as they are instead of copying every vertex of them again.
   */
  owned?: boolean;
  /** The bounds of `parts`, when the caller has already worked them out. */
  bounds?: THREE.Box3;
  /** The building the parts belong to. */
  from?: Blueprint;
}

const up = new THREE.Vector3(0, 1, 0);
let nextId = 1;

interface Snap { t: THREE.Vector3; lv: THREE.Vector3; av: THREE.Vector3; fixed: boolean }

/** A building's parts as spawn prepares them (centred, bounded) and its hull points, computed once. */
interface Prepared { parts: Part[]; centre: THREE.Vector3; size: THREE.Vector3; extent: number; radius: number; hull: Float32Array }

export class Chunks {
  readonly group = new THREE.Group();
  readonly list: Chunk[] = [];
  /** Optional hook fired whenever chunks are cut/shattered (for destruction combo feedback). */
  onBreak: ((pieces: number, at: THREE.Vector3) => void) | null = null;
  /** Optional hook fired when a heavy chunk slams into the ground (for camera rumble). */
  onCollapse: ((at: THREE.Vector3, extent: number) => void) | null = null;
  /** Goes up whenever something that stands is built, cut or broken away. */
  stoodChanges = 0;
  private byBody = new Map<Body, Chunk>();
  private time = 0;
  private blueprints: Blueprint[] = [];
  private lastCrack = 0;
  private prepared = new WeakMap<Part[], Prepared>();
  /** The blueprint each standing original building was made from. */
  private madeFrom = new Map<Chunk, Blueprint>();
  private wholeAreas = new Map<Blueprint, number>();
  /** Heavy breaks per frame are limited so a chain reaction cannot stall a frame. */
  private breaksThisFrame = 0;
  private physics: Physics;
  private fx: Effects;
  private sfx: Sfx;
  private batches = new ChunkBatches(this.group);

  constructor(physics: Physics, fx: Effects, sfx: Sfx) {
    this.physics = physics;
    this.fx = fx;
    this.sfx = sfx;
    this.group.name = 'chunks';
    this.group.updateMatrix();
    this.group.matrixAutoUpdate = false;
  }

  // ---- Buildings ----

  addBuildings(blueprints: Blueprint[]): void {
    this.blueprints.push(...blueprints);
    for (const b of blueprints) this.madeFrom.set(this.spawn(b.parts, new THREE.Matrix4(), { name: b.name, fixed: true, stuff: b.stuff, colour: b.colour, owner: 'building', from: b }), b);
  }

  /** True if the named original building chunk is still standing intact. */
  hasIntact(name: string): boolean {
    return this.list.some((c) => c.alive && c.fixed && c.name === name);
  }

  /** The surface of a whole building, in square metres. */
  whole(b: Blueprint): number {
    let area = this.wholeAreas.get(b);
    if (area === undefined) this.wholeAreas.set(b, area = areaOf(b.parts));
    return area;
  }

  /** The surface of what is left standing of it. */
  standing(b: Blueprint): number {
    let area = 0;
    for (const c of this.list) {
      if (c.from !== b || !c.fixed || !c.alive) continue;
      if (this.madeFrom.has(c)) return this.whole(b);
      area += c.area ??= areaOf(c.parts);
    }
    return area;
  }

  /** Put every building back and clear their rubble. Buildings still standing whole are kept, not made again. */
  rebuild(): void {
    const intact = new Map<Blueprint, Chunk>();
    for (const c of [...this.list]) {
      const b = this.madeFrom.get(c);
      if (b && c.alive && c.fixed && !intact.has(b)) intact.set(b, c);
      else this.retire(c);
    }
    // Retiring leaves pieces already fading out in the list to finish their fade; keep them, in order.
    const fading = this.list.filter((c) => !c.alive);
    this.list.length = 0;
    this.list.push(...fading);
    this.madeFrom.clear();
    for (const b of this.blueprints) {
      const kept = intact.get(b);
      const c = kept ?? this.spawn(b.parts, new THREE.Matrix4(), { name: b.name, fixed: true, stuff: b.stuff, colour: b.colour, owner: 'building', from: b });
      if (kept) { kept.born = this.time; kept.lastSpeed = 0; kept.still = 0; this.list.push(kept); }
      this.madeFrom.set(c, b);
      c.object.scale.setScalar(0.001);
      c.fading = -2; // grows back in update()
    }
  }

  /**
   * Compile every material a piece can be drawn with (the double-sided shard version of each
   * building, tree and prop material, plus the cut caps) up front, in the real scene so the
   * programs match its lights, fog and shadows. Otherwise the first break of each material
   * compiles a shader mid-fight, which stalls a frame for hundreds of milliseconds.
   * Call once the scene is complete. Include the blast effects as plain meshes and the meteor
   * as a real shadow caster for the same compile and draw.
   */
  async prewarm(
    scene: THREE.Scene, camera: THREE.Camera, materials: Iterable<THREE.Material>,
    asIs: THREE.Material[], objects: THREE.Object3D[], compileAndDraw: () => Promise<void>,
  ): Promise<void> {
    const mats = new Set<THREE.Material>([freshCutMaterial(), restingCutMaterial(), ...asIs]);
    for (const m of materials) mats.add(shardMaterial(m));
    for (const b of this.blueprints) for (const p of b.parts) mats.add(shardMaterial(p.material));
    const geo = new THREE.BoxGeometry(0.01, 0.01, 0.01);
    geo.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(geo.getAttribute('position').count * 3).fill(1), 3));
    const warm = new THREE.Group();
    camera.updateMatrixWorld();
    const at = camera.getWorldPosition(new THREE.Vector3()).addScaledVector(camera.getWorldDirection(new THREE.Vector3()), 1);
    // Pieces are drawn through batches, so warm the batched programs; blast effects as plain meshes.
    for (const m of asIs) for (const castShadow of [true, false]) {
      const mesh = new THREE.Mesh(geo, m);
      mesh.position.copy(at);
      mesh.castShadow = castShadow;
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      warm.add(mesh);
    }
    const shardMats = [...mats].filter((m) => !asIs.includes(m));
    const batched = this.batches.warm(shardMats, geo, at);
    warm.add(...batched);
    const warmAt = new THREE.Vector3(0, 0, -6).applyMatrix4(camera.matrixWorld);
    for (const o of objects) {
      o.position.copy(warmAt);
      o.traverse((m) => { m.frustumCulled = false; });
      warm.add(o);
    }
    scene.add(warm);
    try {
      await compileAndDraw();
    } finally {
      scene.remove(warm);
      for (const b of batched) (b as THREE.BatchedMesh).dispose();
      geo.dispose();
    }
    // The materials are deliberately never disposed: disposing the last user of a program deletes
    // it, and the next ring or break would compile it all over again.
  }

  // ---- Spawning ----

  /** Make a chunk from parts placed in the world by `frame` (the parts are copied unless `owned`). */
  spawn(parts: Part[], frame: THREE.Matrix4, o: SpawnOptions): Chunk {
    const prep = o.fixed && o.name !== undefined && !o.owned ? this.prepare(parts) : null;
    let own: Part[], c: THREE.Vector3, extent: number, radius: number, size: THREE.Vector3;
    if (prep) {
      own = prep.parts.map((p) => ({ geometry: p.geometry.clone(), material: p.material }));
      c = prep.centre.clone();
      extent = prep.extent;
      radius = prep.radius;
      size = prep.size.clone();
    } else {
      own = partsByMaterial(parts, !o.owned);
      // Cut and carve already measured these parts; the box is reused when they come through as they are.
      const box = own === parts && o.bounds ? o.bounds : boundsOf(own);
      c = box.getCenter(new THREE.Vector3());
      for (const p of own) translateGeometry(p.geometry, -c.x, -c.y, -c.z);
      extent = box.getSize(new THREE.Vector3()).length();
      size = box.getSize(new THREE.Vector3());
      radius = 0;
      for (const p of own) { computeSphere(p.geometry); radius = Math.max(radius, p.geometry.boundingSphere!.center.length() + p.geometry.boundingSphere!.radius); }
    }
    const pos = new THREE.Vector3(), rot = new THREE.Quaternion(), scl = new THREE.Vector3();
    frame.decompose(pos, rot, scl);
    const world = c.clone().applyMatrix4(frame);
    // Small debris does not cast shadows: hundreds of extra shadow-map draws for specks nobody sees.
    const slots = this.batches.add(own, o.fixed || extent >= DEBRIS_EXTENT * 0.75);
    const object = new THREE.Group();
    object.position.copy(world);
    object.quaternion.copy(rot);

    // Small debris spins down sooner, so it settles (and sleeps) instead of rolling for seconds.
    const desc = o.fixed ? RAPIER.RigidBodyDesc.fixed()
      : RAPIER.RigidBodyDesc.dynamic().setLinearDamping(0.04).setAngularDamping(extent < DEBRIS_EXTENT ? 0.8 : 0.45).setCcdEnabled(extent < 1.5);
    desc.setTranslation(world.x, world.y, world.z).setRotation(rot);
    const rb = this.physics.world.createRigidBody(desc);
    // Contact cost grows with hull faces: small pieces get coarse hulls nobody can tell apart.
    const pts = prep ? prep.hull : hullPoints(own, o.fixed || extent > 3 ? 48 : extent > DEBRIS_EXTENT ? 24 : 12);
    const material = (d: RAPIER.ColliderDesc): RAPIER.ColliderDesc => d.setDensity(DENSITY[o.stuff]).setFriction(o.slip ? 0.15 : 0.9).setRestitution(0.03);
    const boxCollider = (): RAPIER.ColliderDesc => material(RAPIER.ColliderDesc.cuboid(Math.max(0.05, size.x / 2), Math.max(0.05, size.y / 2), Math.max(0.05, size.z / 2)));
    try {
      const hull = pts.length >= 12 ? RAPIER.ColliderDesc.convexHull(pts) : null;
      this.physics.world.createCollider(hull ? material(hull) : boxCollider(), rb);
    } catch {
      // Rapier cannot always build a hull from a sliver's points, and rejects it only here. That
      // used to throw out of the frame loop and freeze the game; a box is a fine stand-in.
      this.physics.world.createCollider(boxCollider(), rb);
    }
    if (!o.fixed) {
      if (o.hang && o.hang > 0) {
        // Dramatic Cleave suspension: tiny lift off the cut seam, zero gravity until hangUntil!
        rb.setGravityScale(0.02, true);
        rb.setLinvel({ x: (o.vel?.x ?? 0) * 0.08, y: 0.42, z: (o.vel?.z ?? 0) * 0.08 }, true);
        rb.setAngvel({ x: (o.angvel?.x ?? 0) * 0.1, y: (o.angvel?.y ?? 0) * 0.1, z: (o.angvel?.z ?? 0) * 0.1 }, true);
      } else {
        if (o.vel) rb.setLinvel({ x: o.vel.x, y: o.vel.y, z: o.vel.z }, true);
        if (o.angvel) rb.setAngvel({ x: o.angvel.x, y: o.angvel.y, z: o.angvel.z }, true);
      }
    }
    const body = this.physics.register({ body: rb, object, kind: 'chunk', ref: null });
    const life = o.fixed ? Infinity : o.life ?? (extent > 4 ? 12 + Math.random() * 4 : extent > 1.5 ? 7 + Math.random() * 3 : 3.5 + Math.random() * 2.5);
    const chunk: Chunk = {
      id: nextId++, name: o.name, parts: own, object, slots, placedAtRest: false, body, fixed: !!o.fixed, stuff: o.stuff, colour: o.colour, radius, extent,
      born: this.time, dieAt: this.time + life, fading: -1, gen: o.gen ?? 0, owner: o.owner, lastSpeed: o.vel?.length() ?? 0, still: 0, alive: true,
      slipUntil: o.slip ? this.time + o.slip : 0,
      hangUntil: !o.fixed && o.hang ? this.time + o.hang : 0,
      hangVel: !o.fixed && o.hang ? o.vel?.clone() : undefined,
      hangAngvel: !o.fixed && o.hang ? o.angvel?.clone() : undefined,
      from: o.from,
    };
    if (chunk.fixed) this.stoodChanges++;
    body.ref = chunk;
    this.list.push(chunk);
    this.byBody.set(body, chunk);
    this.cap();
    return chunk;
  }

  /** What spawn derives from a building's parts, worked out the first time and kept for rebuilds. */
  private prepare(parts: Part[]): Prepared {
    const known = this.prepared.get(parts);
    if (known) return known;
    const own = partsByMaterial(parts, true);
    const box = boundsOf(own);
    const centre = box.getCenter(new THREE.Vector3());
    for (const p of own) translateGeometry(p.geometry, -centre.x, -centre.y, -centre.z);
    let radius = 0;
    for (const p of own) { computeSphere(p.geometry); radius = Math.max(radius, p.geometry.boundingSphere!.center.length() + p.geometry.boundingSphere!.radius); }
    const prep: Prepared = { parts: own, centre, size: box.getSize(new THREE.Vector3()), extent: box.getSize(new THREE.Vector3()).length(), radius, hull: hullPoints(own, 48) };
    this.prepared.set(parts, prep);
    return prep;
  }

  /** Turn a live scene Object3D (e.g. windmill sails) into a tumbling dynamic physics chunk. */
  spawnObject(obj: THREE.Object3D, stuff: Stuff, colour: THREE.Color, vel: THREE.Vector3, angvel: THREE.Vector3): Chunk | null {
    obj.updateMatrixWorld(true);
    const parts = partsOf(obj, new THREE.Matrix4());
    if (parts.length === 0) return null;
    return this.spawn(parts, new THREE.Matrix4(), { fixed: false, stuff, colour, owner: 'building', vel, angvel, life: 12 });
  }
  private cap(): void {
    let dynamic = 0;
    for (const c of this.list) if (!c.fixed && c.fading < 0) dynamic++;
    if (dynamic <= MAX_DYNAMIC) return;
    const victims = this.list.filter((c) => !c.fixed && c.fading < 0).sort((a, b) => a.extent - b.extent || a.born - b.born);
    for (let i = 0; i < dynamic - MAX_DYNAMIC; i++) victims[i]!.dieAt = this.time;
  }

  chunkOf(b: Body): Chunk | undefined { return this.byBody.get(b); }

  /** World matrix of a chunk's current pose (from physics, not the interpolated mesh). */
  private frameOf(c: Chunk): THREE.Matrix4 {
    const t = c.body.body.translation(), r = c.body.body.rotation();
    return new THREE.Matrix4().compose(new THREE.Vector3(t.x, t.y, t.z), new THREE.Quaternion(r.x, r.y, r.z, r.w), new THREE.Vector3(1, 1, 1));
  }

  centre(c: Chunk): THREE.Vector3 {
    if (!c.alive) return c.object.position.clone();
    const t = c.body.body.translation();
    return new THREE.Vector3(t.x, t.y, t.z);
  }

  /** Live chunks whose bounding sphere reaches into the sphere. */
  near(p: THREE.Vector3, radius: number): Chunk[] {
    const out: Chunk[] = [];
    for (const c of this.list) {
      if (!c.alive || c.fading !== -1) continue;
      const t = c.body.body.translation();
      const dx = t.x - p.x, dy = t.y - p.y, dz = t.z - p.z;
      const r = radius + c.radius;
      if (dx * dx + dy * dy + dz * dz < r * r) out.push(c);
    }
    return out;
  }

  /** Motion of a chunk, read before its body is removed. */
  private snap(c: Chunk): Snap {
    const rb = c.body.body, t = rb.translation(), lv = rb.linvel(), av = rb.angvel();
    return { t: new THREE.Vector3(t.x, t.y, t.z), lv: new THREE.Vector3(lv.x, lv.y, lv.z), av: new THREE.Vector3(av.x, av.y, av.z), fixed: c.fixed };
  }

  /** Velocity of a point riding on a chunk. */
  private pointVelocity(s: Snap, p: THREE.Vector3): THREE.Vector3 {
    if (s.fixed) return new THREE.Vector3();
    return s.lv.clone().add(s.av.clone().cross(p.clone().sub(s.t)));
  }

  private grounded(parts: Part[], frame: THREE.Matrix4, bounds?: THREE.Box3): boolean {
    const box = (bounds ? bounds.clone() : boundsOf(parts)).applyMatrix4(frame);
    const c = box.getCenter(new THREE.Vector3());
    const ground = Math.min(heightAt(c.x, c.z), heightAt(box.min.x, box.min.z), heightAt(box.max.x, box.max.z));
    return box.min.y < ground + 0.45;
  }

  private volume(bounds: THREE.Box3): number {
    const s = bounds.getSize(new THREE.Vector3());
    return Math.max(1e-4, s.x * s.y * s.z);
  }

  // ---- Breaking ----

  /**
   * Cut a chunk in two along a world plane. A cut through a standing building
   * leaves the grounded stump standing; whatever is cut loose slides and falls.
   * Returns the new chunks, or null when the plane missed the mesh.
   */
  cut(c: Chunk, plane: THREE.Plane, dv: THREE.Vector3, apart: number, swipe?: THREE.Vector3): Chunk[] | null {
    if (!c.alive) return null;
    const frame = this.frameOf(c);
    const inv = frame.clone().invert();
    const local = plane.clone().applyMatrix4(inv);
    const glow = freshCutMaterial(new THREE.Color(0.55, 0.85, 1.6));
    const [a, b] = splitParts(c.parts, local, glow);
    if (vertexCount(a) < 9 || vertexCount(b) < 9) return null;
    const sn = this.snap(c);
    this.retire(c);
    const n = plane.normal;
    const out: Chunk[] = [];
    const boxA = boundsOf(a), boxB = boundsOf(b);
    const va = this.volume(boxA), vb = this.volume(boxB);
    const aGround = c.fixed && this.grounded(a, frame, boxA), bGround = c.fixed && this.grounded(b, frame, boxB);
    const horizontal = Math.abs(n.y) > 0.55;
    // Which halves stay planted.
    let aFixed = false, bFixed = false;
    if (c.fixed) {
      if (horizontal) {
        // The lower half (opposite the normal's up side) is the stump.
        if (n.y > 0) bFixed = bGround; else aFixed = aGround;
      } else {
        const share = va / (va + vb);
        if (share < 0.3) bFixed = bGround;
        else if (share > 0.7) aFixed = aGround;
        // Otherwise both halves topple apart.
      }
    }
    const centreOfMass = sn.t;
    for (const [parts, sign, fixed, vol, box] of [[a, 1, aFixed, va, boxA], [b, -1, bFixed, vb, boxB]] as const) {
      const mid = box.getCenter(new THREE.Vector3()).applyMatrix4(frame);
      const inherit = this.pointVelocity(sn, mid);
      // Big pieces get a gentler shove; small ones fly.
      const size = box.getSize(new THREE.Vector3()).length();
      const k = Math.min(1, 3 / Math.max(1, size));
      const vel = inherit.addScaledVector(dv, k).addScaledVector(n, sign * apart * (0.4 + 0.6 * k));
      let angvel = new THREE.Vector3();
      if (c.fixed && !fixed) {
        if (horizontal) {
          // The loose top slides down the slope of the cut (or along the swipe when
          // the cut is level) and tips over the edge, across the player's view.
          const downhill = up.clone().negate().addScaledVector(n, n.y).setY(0);
          const slide = downhill.lengthSq() > 0.04 ? downhill : (swipe ?? dv).clone().setY(0);
          if (slide.lengthSq() < 0.01) slide.set(1, 0, 0);
          slide.normalize();
          // A small push only: gravity and the slope of the cut do the rest.
          vel.addScaledVector(slide, 2.6 + 1.4 * k).add(new THREE.Vector3(0, 0.4, 0));
          angvel = new THREE.Vector3().crossVectors(up, slide).multiplyScalar(0.45 + 0.45 * k);
        } else {
          // Halves fall away from the cut like a split log.
          const away = n.clone().setY(0).normalize().multiplyScalar(sign);
          angvel = new THREE.Vector3().crossVectors(up, away).multiplyScalar(0.4 + 0.3 * k);
          vel.addScaledVector(away, 0.9).add(new THREE.Vector3(0, 0.2, 0));
        }
      } else if (!fixed) {
        angvel = sn.av.clone()
          .add(new THREE.Vector3((Math.random() - 0.5) * 1.6, (Math.random() - 0.5) * 1.6, (Math.random() - 0.5) * 1.6).multiplyScalar(k));
      }
      void vol;
      const shouldHang = c.fixed && !fixed && size > 1.8;
      out.push(this.spawn(parts, frame, {
        fixed, stuff: c.stuff, colour: c.colour, owner: c.owner, gen: c.gen + 1, vel, angvel,
        slip: c.fixed && !fixed ? 1.15 : 0,
        hang: shouldHang ? 0.18 : 0,
        owned: true, bounds: box, from: c.from,
      }));
    }
    // Sparks and dust along the ENTIRE cut seam (not just a single center point).
    const at = plane.projectPoint(centreOfMass, new THREE.Vector3());
    const alongAxis = swipe ? swipe.clone().normalize() : new THREE.Vector3(1, 0, 0);
    const span = Math.min(6, c.extent * 0.45);
    for (let s = -2; s <= 2; s++) {
      const pt = at.clone().addScaledVector(alongAxis, (s / 2) * span);
      this.fx.sparks(pt, new THREE.Color(1.0, 2.3, 4.0), 10, 11, 0.36);
      if (s % 2 === 0) this.fx.dust(pt, Math.min(3.2, c.extent * 0.2), 6, this.dustColour(c));
    }
    this.crack(c.stuff, 1.0, at);
    this.onBreak?.(out.length, at);
    if (c.fixed) this.dropUnsupportedAbove(centreOfMass, Math.max(4.4, c.radius * 1.4), dv);
    return out;
  }

  /**
   * Any fixed elevated chunk (like stone ruin lintels resting on columns) loses
   * its support when the chunk beneath it is cut or blasted away!
   */
  private dropUnsupportedAbove(at: THREE.Vector3, reach: number, impulse: THREE.Vector3): void {
    const victims: Chunk[] = [];
    for (const ch of this.list) {
      if (!ch.alive || !ch.fixed) continue;
      const p = this.centre(ch);
      if (p.y < at.y + 0.5) continue;
      if (Math.hypot(p.x - at.x, p.z - at.z) > reach + ch.radius * 0.6) continue;
      const frame = this.frameOf(ch);
      if (this.grounded(ch.parts, frame)) continue;
      victims.push(ch);
    }
    for (const ch of victims) {
      const frame = this.frameOf(ch);
      const p = this.centre(ch);
      const parts = ch.parts.map((pt) => ({ geometry: pt.geometry.clone(), material: pt.material }));
      const stuff = ch.stuff, colour = ch.colour, owner = ch.owner, gen = ch.gen;
      this.retire(ch);
      const tilt = new THREE.Vector3((Math.random() - 0.5) * 1.6, (Math.random() - 0.5) * 0.8, (Math.random() - 0.5) * 1.6);
      const vel = impulse.clone().multiplyScalar(0.25).add(new THREE.Vector3((Math.random() - 0.5) * 1.4, -0.4, (Math.random() - 0.5) * 1.4));
      this.spawn(parts, frame, { fixed: false, stuff, colour, owner, gen: gen + 1, vel, angvel: tilt, hang: 0.22, owned: true });
      this.fx.dust(p, 2.2, 8, this.dustColour(ch));
    }
  }

  /** Break a chunk into `count` pieces that burst away from `from`. */
  shatter(c: Chunk, from: THREE.Vector3, count: number, dv: THREE.Vector3, burst: number): Chunk[] {
    if (!c.alive) return [];
    const frame = this.frameOf(c);
    const pieces = shatterParts(c.parts, count, undefined, freshCutMaterial());
    const sn = this.snap(c);
    this.retire(c);
    const out: Chunk[] = [];
    for (const parts of pieces) out.push(this.spawnFlying(c, sn, parts, frame, from, dv, burst));
    this.fx.chips(sn.t, c.colour, 20, 6 + burst * 0.5);
    this.fx.dust(sn.t, Math.min(5, c.extent * 0.35), 14, this.dustColour(c));
    this.crack(c.stuff, 1, sn.t);
    this.onBreak?.(out.length, sn.t);
    return out;
  }

  private spawnFlying(c: Chunk, sn: Snap, parts: Part[], frame: THREE.Matrix4, from: THREE.Vector3, dv: THREE.Vector3, burst: number): Chunk {
    const bounds = boundsOf(parts);
    const mid = bounds.getCenter(new THREE.Vector3()).applyMatrix4(frame);
    const out = mid.clone().sub(from);
    const d = out.length();
    out.normalize();
    out.y = Math.abs(out.y) * 0.6 + 0.4;
    out.normalize();
    const near = 1 / (1 + d * 0.15);
    const vel = this.pointVelocity(sn, mid).add(dv).addScaledVector(out, burst * (0.5 + Math.random() * 0.7) * near);
    vel.x += (Math.random() - 0.5) * burst * 0.12;
    vel.z += (Math.random() - 0.5) * burst * 0.12;
    // Heavy pieces tumble, they do not pinwheel.
    const spin = 1.2 + burst * 0.18;
    const angvel = new THREE.Vector3((Math.random() - 0.5) * spin, (Math.random() - 0.5) * spin, (Math.random() - 0.5) * spin);
    return this.spawn(parts, frame, { stuff: c.stuff, colour: c.colour, owner: c.owner, gen: c.gen + 1, vel, angvel, owned: true, bounds });
  }

  /**
   * Blow a hole: the box of half-size `half` around `at` is cut out of the chunk
   * and shattered outward; the rest stays as separate pieces, and any piece
   * that no longer touches the ground falls.
   */
  carve(c: Chunk, at: THREE.Vector3, half: THREE.Vector3, yaw: number, dv: THREE.Vector3, burst: number, count: number): Chunk[] {
    if (!c.alive) return [];
    const frame = this.frameOf(c);
    const inv = frame.clone().invert();
    const rot = new THREE.Quaternion().setFromAxisAngle(up, yaw);
    const axes = [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 1, 0)].map((v) => v.applyQuaternion(rot));
    const halves = [half.x, half.z, half.y];
    const glow = freshCutMaterial();
    let inside = c.parts;
    const rest: Part[][] = [];
    let carvedAny = false;
    for (let i = 0; i < 3; i++) for (const s of [1, -1]) {
      const n = axes[i]!.clone().multiplyScalar(s);
      const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(n, at.clone().addScaledVector(n, halves[i]!)).applyMatrix4(inv);
      const [outside, inner] = splitParts(inside, plane, glow);
      if (vertexCount(inner) < 9) { inside = []; break; }
      if (vertexCount(outside) >= 9) { rest.push(outside); carvedAny = true; }
      inside = inner;
    }
    if (vertexCount(inside) < 9) return [];
    if (!carvedAny && c.extent > 6) {
      // The box swallowed a whole big chunk: still break it, just in more pieces.
      count = Math.max(count, 10);
    }
    const sn = this.snap(c);
    this.retire(c);
    const out: Chunk[] = [];
    for (const parts of rest) {
      const bounds = boundsOf(parts);
      const fixed = c.fixed && this.grounded(parts, frame, bounds);
      const vel = fixed ? undefined : this.pointVelocity(sn, bounds.getCenter(new THREE.Vector3()).applyMatrix4(frame)).addScaledVector(dv, 0.15);
      out.push(this.spawn(parts, frame, { fixed, stuff: c.stuff, colour: c.colour, owner: c.owner, gen: c.gen + 1, vel, owned: true, bounds, from: c.from }));
    }
    for (const parts of shatterParts(inside, count, undefined, glow)) out.push(this.spawnFlying(c, sn, parts, frame, at, dv, burst));
    this.fx.chips(at, c.colour, 40, 8 + burst * 0.4);
    this.fx.dust(at, Math.min(6, half.length()), 24, this.dustColour(c));
    this.crack(c.stuff, 1, at);
    this.onBreak?.(out.length, at);
    if (c.fixed) this.dropUnsupportedAbove(at, Math.max(4.5, half.length() * 1.5), dv);
    return out;
  }

  /** Shove a loose chunk (fixed ones do not move). */
  push(c: Chunk, dv: THREE.Vector3, spin = 1): void {
    if (c.fixed || !c.alive) return;
    const rb = c.body.body;
    const m = rb.mass();
    rb.wakeUp();
    rb.applyImpulse({ x: dv.x * m, y: dv.y * m, z: dv.z * m }, true);
    const s = spin * Math.min(6, dv.length() * 0.4);
    const av = rb.angvel();
    rb.setAngvel({ x: av.x + (Math.random() - 0.5) * s, y: av.y + (Math.random() - 0.5) * s, z: av.z + (Math.random() - 0.5) * s }, true);
  }

  private dustColour(c: Chunk): THREE.Color {
    return c.stuff === 'straw' ? new THREE.Color(0.72, 0.62, 0.32) : c.colour.clone().lerp(new THREE.Color(0.62, 0.58, 0.52), 0.6);
  }

  private crack(stuff: Stuff, strength: number, at: THREE.Vector3): void {
    if (this.time - this.lastCrack < 0.05) return;
    this.lastCrack = this.time;
    this.sfx.crack(stuff, strength, at);
  }

  private retire(c: Chunk): void {
    this.madeFrom.delete(c);
    if (!c.alive) return;
    c.alive = false;
    if (c.fixed) this.stoodChanges++;
    this.physics.remove(c.body);
    this.byBody.delete(c.body);
    this.batches.remove(c.slots);
    for (const p of c.parts) p.geometry.dispose();
    const i = this.list.indexOf(c);
    if (i >= 0) this.list.splice(i, 1);
  }

  // ---- Per frame ----

  /** Copy every chunk's pose to the batches; call once a frame, after everything has moved, before rendering. */
  draw(): void {
    for (const c of this.list) {
      // Standing buildings and sleeping pieces keep their pose: copy it once.
      const rest = c.alive && c.fading === -1 && c.object.userData['synced'] === true;
      if (rest && c.placedAtRest) continue;
      c.placedAtRest = rest;
      c.object.updateMatrix();
      this.batches.place(c.slots, c.object.matrix);
    }
    this.batches.update();
  }

  update(dt: number): void {
    this.time += dt;
    this.breaksThisFrame = 0;
    for (let i = this.list.length - 1; i >= 0; i--) {
      const c = this.list[i];
      if (!c) continue;
      // Rebuilt buildings grow back with a quick overshoot.
      if (c.fading === -2) {
        const t = (this.time - c.born) / 0.7;
        const k = t >= 1 ? 1 : 1 + Math.sin(t * Math.PI * 1.5) * Math.exp(-t * 4) * 0.12 - (1 - t) ** 3;
        c.object.scale.setScalar(Math.max(0.001, k));
        if (t >= 1) { c.object.scale.setScalar(1); c.fading = -1; }
        continue;
      }
      if (c.fading >= 0) {
        c.fading += dt;
        const big = c.extent > 2.5;
        if (big) {
          // Large rubble sinks into the ground in a cloud of dust.
          c.object.position.y -= dt * (0.4 + c.fading * 1.6);
          if (Math.random() < dt * 12) this.fx.dust(c.object.position.clone().setY(heightAt(c.object.position.x, c.object.position.z) + 0.3), Math.min(3, c.extent * 0.3), 3, this.dustColour(c));
        } else {
          const k = Math.max(0, 1 - c.fading / 0.5);
          c.object.scale.setScalar(k * k * (3 - 2 * k) + 1e-3);
        }
        if (c.fading > (big ? 2.2 : 0.5)) {
          this.batches.remove(c.slots);
          for (const p of c.parts) p.geometry.dispose();
          this.list.splice(i, 1);
        }
        continue;
      }
      if (c.fixed) continue;
      const rb = c.body.body;
      if (c.hangUntil && this.time >= c.hangUntil) {
        c.hangUntil = 0;
        rb.setGravityScale(1, true);
        rb.wakeUp();
        if (c.hangVel) rb.setLinvel({ x: c.hangVel.x, y: c.hangVel.y, z: c.hangVel.z }, true);
        if (c.hangAngvel) rb.setAngvel({ x: c.hangAngvel.x, y: c.hangAngvel.y, z: c.hangAngvel.z }, true);
        c.hangVel = undefined;
        c.hangAngvel = undefined;
      }
      if (c.slipUntil && this.time > c.slipUntil) {
        c.slipUntil = 0;
        for (let k = 0; k < rb.numColliders(); k++) rb.collider(k).setFriction(0.85);
      }
      const t = rb.translation();
      if (t.y < -30) c.dieAt = this.time;
      if (this.time >= c.dieAt) {
        // Fade out: stop simulating and let the mesh go.
        c.alive = false;
        this.physics.remove(c.body);
        this.byBody.delete(c.body);
        c.fading = 0;
        continue;
      }
      // Big pieces that slam into something crumble with heavy ground dust & camera rumble!
      const v = rb.linvel();
      const speed = Math.hypot(v.x, v.y, v.z);
      if (c.extent > 2.2 && c.gen < 4 && this.time - c.born > 0.2 && c.lastSpeed - speed > 8.0 && this.breaksThisFrame < 1 && !c.parts.some((p) => isCard(p.material))) {
        this.breaksThisFrame++;
        const at = this.centre(c);
        const groundY = heightAt(at.x, at.z);
        this.fx.ring(new THREE.Vector3(at.x, groundY + 0.16, at.z), up, new THREE.Color(1.0, 0.92, 0.78), 0.5, Math.min(9, c.extent * 1.3), 0.55, 0.24);
        this.fx.blast(at.x, at.z, Math.min(10, c.extent * 1.6), 0.9, 1.1);
        this.onCollapse?.(at, c.extent);
        this.shatter(c, at.clone().setY(at.y - c.extent * 0.3), Math.min(9, Math.max(3, Math.round(c.extent * 0.9))), new THREE.Vector3(v.x, v.y, v.z).multiplyScalar(0.25), 3.8);
        continue;
      }
      // Pieces landing hard clatter and puff ground dust.
      if (c.lastSpeed - speed > 4 && c.lastSpeed > 5) {
        const at = this.centre(c);
        this.sfx.debris(at, Math.min(1, (c.lastSpeed - speed) / 10), 0, c.stuff);
        if (c.extent > 1.8) {
          this.fx.dust(at.clone().setY(heightAt(at.x, at.z) + 0.2), Math.min(3.5, c.extent * 0.4), 7, this.dustColour(c));
          this.onCollapse?.(at, c.extent * 0.5);
        }
      }
      c.lastSpeed = speed;
      // Rapier waits two seconds before it lets a slow body sleep, and pieces rocking on a slope
      // can stay awake for their whole life. Settle them sooner: a sleeping body costs nothing.
      if (speed < SETTLE_SPEED && !c.hangUntil && !rb.isSleeping()) {
        const w = rb.angvel();
        if (Math.hypot(w.x, w.y, w.z) < SETTLE_SPIN) {
          c.still += dt;
          if (c.still > SETTLE_SECONDS) { rb.sleep(); c.still = 0; }
        } else c.still = 0;
      } else c.still = 0;
    }
  }
}
