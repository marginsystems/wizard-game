import * as THREE from 'three';
import { RAPIER, type Body, type Physics } from './physics.ts';
import { type Kit, piece, pieceBox } from './world/kit.ts';
import { centroidOf, freshCutMaterial, partsOf, shatterParts, splitParts, type Part } from './slice.ts';
import type { Chunks } from './chunks.ts';
import { heightAt, PATHS, pathDistance, STREAM_HALF_WIDTH, streamInfo } from './world/terrain.ts';
import { mulberry32, Spring } from './util.ts';
import type { Effects } from './fx/effects.ts';
import type { Sfx } from './audio.ts';
import { REMIX } from './remix.config.ts';

/**
 * Props that fly, split and shatter. Each prop is a sleeping Rapier body until a
 * spell wakes it. Broken props respawn at home with a spring pop.
 */

interface Template {
  name: string;
  parts: Part[];
  box: THREE.Box3;
  size: THREE.Vector3;
  centre: THREE.Vector3;
  colour: THREE.Color;
  material: 'wood' | 'stone' | 'straw' | 'metal';
}

export interface Prop {
  template: Template;
  home: THREE.Vector3;
  homeRot: number;
  object: THREE.Group;
  body: Body | null;
  alive: boolean;
  /** True while untouched since spawn: uses a fixed Rapier body so slopes never tip or creep it. */
  resting: boolean;
  respawnAt: number;
  lastHit: number;
  pop: Spring;
  /** Slot in its template's instanced batch. */
  slot: number;
  /** Drawn by the batch (resting, asleep) rather than by its own meshes. */
  batched: boolean;
  /** Waiting in the break queue to shatter (see Destructibles.shatter). */
  breakPending: boolean;
}

/** One instanced mesh per sub-mesh of a template; resting props draw through these. */
interface Batch { mesh: THREE.InstancedMesh; local: THREE.Matrix4 }

interface Shard { body: Body; dieAt: number; born: number; fading: boolean; scale: number }

const MATERIAL_OF: Record<string, Template['material']> = {
  Barrel: 'wood', Barrel_Stack: 'wood', Crate_Old: 'wood', Cart_Broken: 'wood', Signpost: 'wood', Bench_Wood: 'wood',
  Fence_Wood: 'wood', Woodpile: 'wood', Trough: 'wood', Scarecrow: 'straw', Haystack: 'straw', Hay_Bales: 'straw',
  Sack_Pile: 'straw', Wall_Field_Stone: 'stone', Tombstone_Round: 'stone', Tombstone_Celtic: 'stone', Tombstone_Lancet: 'stone',
  Chapel_Pillar_Broken: 'stone', Fence_Iron: 'metal', Coffin: 'wood',
  Lamp_Gothic: 'metal', Fence_Pillar: 'stone', Stump: 'wood', Log_Fallen: 'wood', Boulder_Mossy: 'stone',
  Bell_Fallen: 'metal', Chapel_Rubble: 'stone', Rock_A: 'stone', Rock_B: 'stone', Rock_C: 'stone', Rock_D: 'stone',
};

const DENSITY: Record<Template['material'], number> = { wood: 0.45, stone: 1.6, straw: 0.25, metal: 2 };

const RESPAWN_SECONDS = REMIX.town.propRespawnSeconds;
const HIDDEN = new THREE.Matrix4().makeScale(0, 0, 0);
const _m = new THREE.Matrix4();
const DISTURBED_RESPAWN_SECONDS = 24;
/**
 * Milliseconds per frame spent shattering props. A crate is ~9k vertices and takes a few ms to
 * break; a meteor landing on a crate pyramid used to break them all in one 60+ ms frame. Past
 * the budget the rest wait a frame or two in a queue (the first break of a frame always runs).
 */
const BREAK_BUDGET_MS = 6;

interface PendingBreak { p: Prop; dv: THREE.Vector3; burst: number; count: number }

export class Destructibles {
  props: Prop[] = [];
  private shards: Shard[] = [];
  private templates = new Map<string, Template>();
  readonly group = new THREE.Group();
  private time = 0;
  /** Wood crack sounds are rate limited so a big blast is not a wall of noise. */
  private lastCrack = 0;
  /**
   * Resting props are drawn as instances, one draw per template sub-mesh, instead
   * of one draw per mesh per prop. A prop leaves its batch the moment it wakes,
   * pops or breaks, and rejoins once it is asleep again.
   */
  private batches = new Map<string, Batch[]>();
  private batchedProps = 0;
  private breakQueue: PendingBreak[] = [];
  /** Milliseconds of prop shattering done this frame. */
  private breakSpent = 0;

  private kit: Kit;
  private physics: Physics;
  private fx: Effects;
  private sfx: Sfx;
  private chunks: Chunks;

  constructor(kit: Kit, physics: Physics, fx: Effects, sfx: Sfx, chunks: Chunks) {
    this.kit = kit;
    this.physics = physics;
    this.fx = fx;
    this.sfx = sfx;
    this.chunks = chunks;
    this.group.name = 'destructibles';
    this.group.updateMatrix();
    this.group.matrixAutoUpdate = false;
  }

  private template(name: string): Template {
    let t = this.templates.get(name);
    if (t) return t;
    const box = pieceBox(this.kit, name).clone();
    const parts = partsOf(piece(this.kit, name));
    const colour = new THREE.Color(), tmp = new THREE.Color();
    let n = 0;
    for (const p of parts) {
      const c = p.geometry.getAttribute('color') as THREE.BufferAttribute | undefined;
      const base = (p.material as THREE.MeshStandardMaterial).color ?? new THREE.Color(1, 1, 1);
      const count = p.geometry.getAttribute('position').count;
      const step = Math.max(1, Math.floor(count / 50));
      for (let i = 0; i < count; i += step) {
        if (c) tmp.setRGB(c.getX(i), c.getY(i), c.getZ(i)); else tmp.set(1, 1, 1);
        tmp.multiply(base);
        colour.add(tmp);
        n++;
      }
    }
    colour.multiplyScalar(1 / Math.max(1, n));
    t = { name, parts, box, size: box.getSize(new THREE.Vector3()), centre: box.getCenter(new THREE.Vector3()), colour, material: MATERIAL_OF[name] ?? 'wood' };
    this.templates.set(name, t);
    return t;
  }

  /** A prop's size as placed (unrotated), for laying pieces out without overlap. */
  sizeOf(name: string): THREE.Vector3 { return this.template(name).size; }

  add(name: string, x: number, z: number, rotY: number, y?: number): Prop {
    const template = this.template(name);
    const object = new THREE.Group();
    const src = piece(this.kit, name).clone();
    object.add(src);
    src.traverse((o) => { if (o instanceof THREE.Mesh) { o.castShadow = true; o.receiveShadow = true; } });
    // Seat on the lowest terrain corner under the footprint so nothing floats on a slope.
    let groundY = heightAt(x, z);
    if (y === undefined) {
      const rx = template.size.x * 0.35, rz = template.size.z * 0.35;
      const c = Math.cos(rotY), s = Math.sin(rotY);
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
        const wx = x + sx * rx * c - sz * rz * s;
        const wz = z + sx * rx * s + sz * rz * c;
        groundY = Math.min(groundY, heightAt(wx, wz));
      }
    }
    const home = new THREE.Vector3(x, y ?? groundY - template.box.min.y - 0.01, z);
    const prop: Prop = { template, home, homeRot: rotY, object, body: null, alive: true, resting: true, respawnAt: 0, lastHit: -1e9, pop: new Spring(1, 210, 14), slot: -1, batched: false, breakPending: false };
    this.group.add(object);
    this.spawnBody(prop, true);
    this.props.push(prop);
    return prop;
  }

  /** Stack props in a pyramid. */
  pyramid(name: string, x: number, z: number, rows: number, rotY = 0): void {
    const t = this.template(name);
    const w = t.size.x + 0.04, h = t.size.y + 0.01;
    const ax = new THREE.Vector3(Math.cos(rotY), 0, -Math.sin(rotY));
    const ground = heightAt(x, z);
    for (let r = 0; r < rows; r++) {
      const n = rows - r;
      for (let i = 0; i < n; i++) {
        const off = (i - (n - 1) / 2) * w;
        this.add(name, x + ax.x * off, z + ax.z * off, rotY, ground - t.box.min.y + r * h);
      }
    }
  }

  private spawnBody(p: Prop, resting = true): void {
    const t = p.template;
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), p.homeRot);
    const pos = resting ? p.home : p.object.position;
    const rot = resting ? q : p.object.quaternion;
    const desc = resting
      ? RAPIER.RigidBodyDesc.fixed().setTranslation(pos.x, pos.y, pos.z).setRotation(rot)
      : RAPIER.RigidBodyDesc.dynamic().setTranslation(pos.x, pos.y, pos.z).setRotation(rot).setCanSleep(true).setAngularDamping(0.42).setLinearDamping(0.06);
    const rb = this.physics.world.createRigidBody(desc);
    const hx = Math.max(0.05, t.size.x / 2), hy = Math.max(0.05, t.size.y / 2), hz = Math.max(0.05, t.size.z / 2);
    const col = RAPIER.ColliderDesc.cuboid(hx * 0.94, hy * 0.98, hz * 0.94).setTranslation(t.centre.x, t.centre.y, t.centre.z).setDensity(DENSITY[t.material]).setFriction(0.8).setRestitution(0.08);
    this.physics.world.createCollider(col, rb);
    p.resting = resting;
    p.body = this.physics.register({ body: rb, object: p.object, kind: 'prop', ref: p });
    p.object.position.copy(pos);
    p.object.quaternion.copy(rot);
    p.object.matrixAutoUpdate = true;
    p.object.matrixWorldAutoUpdate = true;
    p.object.updateMatrix();
    p.object.userData['synced'] = resting;
  }

  /** Promote a resting (fixed) prop to a live dynamic body IN-PLACE, waking stacked neighbours too. */
  wake(p: Prop, cascade = true): void {
    if (!p.alive || !p.resting || !p.body) return;
    this.unbatch(p);
    p.resting = false;
    const rb = p.body.body;
    rb.setBodyType(RAPIER.RigidBodyType.Dynamic, true);
    rb.setLinearDamping(0.06);
    rb.setAngularDamping(0.42);
    rb.recomputeMassPropertiesFromColliders();
    rb.wakeUp();
    p.object.userData['synced'] = false;
    p.lastHit = this.time;
    if (cascade) this.wakeNear(p.object.position, 2.8);
  }

  /** True while this physics body is still registered in the Rapier world. */
  isLive(b: Body): boolean {
    return this.physics.bodies.has(b);
  }

  /** Wake any resting props stacked on or directly touching a disturbed spot. */
  wakeNear(centre: THREE.Vector3, radius: number): void {
    const r2 = radius * radius;
    for (const other of this.props) {
      if (!other.alive || !other.resting) continue;
      if (other.object.position.distanceToSquared(centre) <= r2) {
        this.wake(other, false);
      }
    }
  }

  /** Gently push aside any resting/loose props the player bumps into so they never trap movement! */
  bumpNear(centre: THREE.Vector3, dir: THREE.Vector3, radius = 1.7): void {
    const r2 = radius * radius;
    for (const p of this.props) {
      if (!p.alive || !p.body) continue;
      const dx = p.object.position.x - centre.x;
      const dz = p.object.position.z - centre.z;
      if (dx * dx + dz * dz > r2) continue;
      if (p.resting) this.wake(p, false);
      if (!p.body) continue;
      const out = new THREE.Vector3(dx, 0.25, dz).normalize().addScaledVector(dir, 0.8).normalize();
      this.push(p.body, out.multiplyScalar(3.4), 0.7);
    }
  }

  private removeBody(p: Prop): void {
    if (p.body) this.physics.remove(p.body);
    p.body = null;
  }

  /** Every live body (props and shards) whose centre is within radius. */
  bodiesNear(centre: THREE.Vector3, radius: number): Body[] {
    const out: Body[] = [];
    const r2 = radius * radius;
    for (const b of this.physics.bodies) {
      const t = b.body.translation();
      const dx = t.x - centre.x, dy = t.y - centre.y, dz = t.z - centre.z;
      if (dx * dx + dy * dy + dz * dz < r2) out.push(b);
    }
    return out;
  }

  /** World-space centre of a body's mass (for directions). */
  centreOf(b: Body, out = new THREE.Vector3()): THREE.Vector3 {
    if (!this.physics.bodies.has(b)) return out.copy(b.object.position);
    const c = b.body.worldCom();
    return out.set(c.x, c.y, c.z);
  }

  /** Change a body's velocity by dv (mass independent), with some spin. */
  push(b: Body, dv: THREE.Vector3, spin = 1): void {
    if (b.kind === 'prop') {
      const p = b.ref as Prop;
      // Already hit hard enough to break; it shatters within a frame or two, so do not fling it first.
      if (p.breakPending) return;
      if (p.resting) this.wake(p, true);
      if (!p.body) return;
      b = p.body;
      p.lastHit = this.time;
    }
    const m = b.body.mass();
    if (m <= 0) return;
    b.body.wakeUp();
    b.body.applyImpulse({ x: dv.x * m, y: dv.y * m, z: dv.z * m }, true);
    const s = spin * Math.min(6, dv.length() * 0.4);
    b.body.setAngvel({ x: b.body.angvel().x + (Math.random() - 0.5) * s, y: b.body.angvel().y + (Math.random() - 0.5) * s, z: b.body.angvel().z + (Math.random() - 0.5) * s }, true);
  }

  /** Break a prop into shards that fly with dv plus an outward burst (now, or within a few frames). */
  shatter(p: Prop, dv: THREE.Vector3, burst: number, count = 7): void {
    if (!p.alive || !p.body || p.breakPending) return;
    if (this.breakSpent >= BREAK_BUDGET_MS) {
      p.breakPending = true;
      this.breakQueue.push({ p, dv: dv.clone(), burst, count });
      return;
    }
    const t = performance.now();
    this.shatterNow(p, dv, burst, count);
    this.breakSpent += performance.now() - t;
  }

  /** Run queued breaks until this frame's budget is spent. */
  private drainBreaks(): void {
    this.breakSpent = 0;
    while (this.breakQueue.length && this.breakSpent < BREAK_BUDGET_MS) {
      const b = this.breakQueue.shift()!;
      b.p.breakPending = false;
      this.shatter(b.p, b.dv, b.burst, b.count);
    }
  }

  private shatterNow(p: Prop, dv: THREE.Vector3, burst: number, count: number): void {
    if (!p.alive || !p.body) return;
    const lin = p.resting ? { x: 0, y: 0, z: 0 } : p.body.body.linvel();
    const base = new THREE.Vector3(lin.x, lin.y, lin.z).add(dv);
    p.object.updateMatrixWorld(true);
    const matrix = p.object.matrixWorld.clone();
    const rot = p.object.quaternion.clone();
    const pieces = shatterParts(p.template.parts, count, undefined, freshCutMaterial());
    const centre = p.template.centre;
    const wakePos = p.object.position.clone();
    this.retire(p);
    this.wakeNear(wakePos, 2.8);
    for (const parts of pieces) this.spawnShard(p.template, parts, matrix, rot, centre, base, burst);
    this.impactFx(p, Math.min(1, dv.length() / 18));
    this.sfx.breakBuilding(p.template.material, Math.min(1, dv.length() / 18), p.object.position);
  }

  /** Cut a prop in two along a world plane; halves fly apart along the plane normal. */
  slice(p: Prop, plane: THREE.Plane, dv: THREE.Vector3, apart: number): void {
    if (!p.alive || !p.body) return;
    p.object.updateMatrixWorld(true);
    const matrix = p.object.matrixWorld.clone();
    const inv = matrix.clone().invert();
    const local = plane.clone().applyMatrix4(inv);
    const [a, b] = splitParts(p.template.parts, local, freshCutMaterial(new THREE.Color(0.55, 0.85, 1.6)));
    if (a.length === 0 || b.length === 0) { this.shatter(p, dv, apart, 4); return; }
    const lin = p.resting ? { x: 0, y: 0, z: 0 } : p.body.body.linvel();
    const base = new THREE.Vector3(lin.x, lin.y, lin.z).add(dv);
    const rot = p.object.quaternion.clone();
    const wakePos = p.object.position.clone();
    this.retire(p);
    this.wakeNear(wakePos, 2.8);
    const n = plane.normal;
    this.spawnShard(p.template, a, matrix, rot, null, base.clone().addScaledVector(n, apart), 0.4, 8);
    this.spawnShard(p.template, b, matrix, rot, null, base.clone().addScaledVector(n, -apart), 0.4, 8);
    this.sfx.slashHit(p.template.material, p.object.position);
    this.impactFx(p, 0.7);
  }

  private retire(p: Prop): void {
    p.alive = false;
    p.respawnAt = this.time + RESPAWN_SECONDS;
    this.removeBody(p);
    this.unbatch(p);
    p.object.visible = false;
    p.object.matrixAutoUpdate = false;
    p.object.matrixWorldAutoUpdate = false;
  }

  /** (Re)build the instanced batches; runs whenever props were added. */
  private buildBatches(): void {
    for (const list of this.batches.values()) for (const b of list) { this.group.remove(b.mesh); b.mesh.dispose(); }
    this.batches.clear();
    const byName = new Map<string, Prop[]>();
    for (const p of this.props) {
      const list = byName.get(p.template.name) ?? [];
      p.slot = list.length;
      p.batched = false;
      p.object.visible = p.alive;
      p.object.matrixAutoUpdate = p.alive;
      p.object.matrixWorldAutoUpdate = p.alive;
      list.push(p);
      byName.set(p.template.name, list);
    }
    for (const [name, props] of byName) {
      const root = new THREE.Group();
      root.add(piece(this.kit, name).clone());
      root.updateMatrixWorld(true);
      const list: Batch[] = [];
      root.traverse((o) => {
        if (!(o instanceof THREE.Mesh)) return;
        const mesh = new THREE.InstancedMesh(o.geometry, o.material, props.length);
        mesh.name = `props:${name}`;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.raycast = () => {};
        mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        for (let i = 0; i < props.length; i++) mesh.setMatrixAt(i, HIDDEN);
        mesh.updateMatrix();
        mesh.updateMatrixWorld(true);
        mesh.matrixAutoUpdate = false;
        mesh.matrixWorldAutoUpdate = false;
        this.group.add(mesh);
        list.push({ mesh, local: o.matrixWorld.clone() });
      });
      this.batches.set(name, list);
    }
    this.batchedProps = this.props.length;
  }

  private batch(p: Prop): void {
    const list = this.batches.get(p.template.name);
    if (!list || p.slot < 0) return;
    p.object.updateMatrix();
    for (const b of list) {
      b.mesh.setMatrixAt(p.slot, _m.multiplyMatrices(p.object.matrix, b.local));
      b.mesh.instanceMatrix.needsUpdate = true;
      b.mesh.boundingSphere = null;
    }
    p.batched = true;
    p.object.visible = false;
    p.object.matrixAutoUpdate = false;
    p.object.matrixWorldAutoUpdate = false;
  }

  private unbatch(p: Prop): void {
    if (!p.batched) return;
    for (const b of this.batches.get(p.template.name) ?? []) {
      b.mesh.setMatrixAt(p.slot, HIDDEN);
      b.mesh.instanceMatrix.needsUpdate = true;
      b.mesh.boundingSphere = null;
    }
    p.batched = false;
    p.object.visible = p.alive;
    p.object.matrixAutoUpdate = p.alive;
    p.object.matrixWorldAutoUpdate = p.alive;
  }

  /** Move props in and out of the batches to match their physics state. */
  private syncBatches(): void {
    if (this.batchedProps !== this.props.length) this.buildBatches();
    for (const p of this.props) {
      const rest = p.alive && !!p.body && (p.resting || p.body.body.isSleeping()) && p.pop.value === 1 && p.pop.velocity === 0;
      if (rest && !p.batched) this.batch(p);
      else if (!rest && p.batched) this.unbatch(p);
    }
  }

  private impactFx(p: Prop, strength: number): void {
    const at = p.object.position.clone().add(p.template.centre.clone().applyQuaternion(p.object.quaternion));
    const chipColour = p.template.colour.clone().multiplyScalar(0.9);
    this.fx.chips(at, chipColour, 18 + Math.round(strength * 20), 5 + strength * 6);
    this.fx.dust(at, Math.max(0.6, p.template.size.length() * 0.35), 6, p.template.material === 'straw' ? new THREE.Color(0.72, 0.62, 0.32) : undefined);
    if (this.time - this.lastCrack > 0.05) {
      this.lastCrack = this.time;
      this.sfx.crack(p.template.material, strength, at);
    }
  }

  /** Pieces become chunks, so they can be cut again in the air. */
  private spawnShard(t: Template, parts: Part[], matrix: THREE.Matrix4, rot: THREE.Quaternion, burstCentre: THREE.Vector3 | null, base: THREE.Vector3, burst: number, life = 6 + Math.random() * 3): void {
    const c = centroidOf(parts);
    const out = burstCentre ? c.clone().sub(burstCentre).applyQuaternion(rot).normalize() : new THREE.Vector3();
    const v = base.clone().addScaledVector(out, burst * (0.6 + Math.random() * 0.8));
    v.x += (Math.random() - 0.5) * burst * 0.4;
    v.y += Math.random() * burst * 0.3;
    v.z += (Math.random() - 0.5) * burst * 0.4;
    const angvel = new THREE.Vector3((Math.random() - 0.5) * 14, (Math.random() - 0.5) * 14, (Math.random() - 0.5) * 14);
    this.chunks.spawn(parts, matrix, { stuff: t.material, colour: t.colour, owner: 'prop', vel: v, angvel, life });
  }

  /** Put everything back where it started. */
  resetAll(): void {
    for (const b of this.breakQueue) b.p.breakPending = false;
    this.breakQueue.length = 0;
    for (const p of this.props) {
      if (p.alive && p.resting) continue;
      if (p.alive && p.body && p.body.body.isSleeping() && p.body.object.position.distanceToSquared(p.home) < 0.01) continue;
      p.respawnAt = this.time + Math.random() * 0.4;
      if (p.alive) {
        this.removeBody(p);
        p.alive = false;
        this.unbatch(p);
        p.object.visible = false;
        p.object.matrixAutoUpdate = false;
        p.object.matrixWorldAutoUpdate = false;
      }
    }
    for (const s of this.shards) s.dieAt = Math.min(s.dieAt, this.time + Math.random() * 0.3);
  }

  update(dt: number, playerPos?: THREE.Vector3): void {
    this.time += dt;
    this.drainBreaks();
    for (let i = this.shards.length - 1; i >= 0; i--) {
      const s = this.shards[i]!;
      if (this.time > s.dieAt) {
        s.fading = true;
        s.scale -= dt * 2.4;
        const k = Math.max(0, s.scale);
        s.body.object.scale.setScalar(k * k * (3 - 2 * k));
        if (s.scale <= 0) {
          this.physics.remove(s.body);
          this.group.remove(s.body.object);
          s.body.object.traverse((o) => { if (o instanceof THREE.Mesh) o.geometry.dispose(); });
          this.shards.splice(i, 1);
        }
      }
      // Anything that fell through the world goes away.
      else if (s.body.object.position.y < -30) s.dieAt = this.time;
    }

    for (const p of this.props) {
      if (!p.alive) {
        if (this.time >= p.respawnAt) {
          // Never respawn a fixed prop right on top of the player (prevents getting wedged!).
          if (playerPos && (p.home.x - playerPos.x) ** 2 + (p.home.z - playerPos.z) ** 2 < 6.25) {
            p.respawnAt = this.time + 1.5;
            continue;
          }
          p.alive = true;
          p.object.visible = true;
          p.object.matrixAutoUpdate = true;
          p.object.matrixWorldAutoUpdate = true;
          p.pop.value = 0.01;
          p.pop.velocity = 0;
          p.pop.target = 1;
          this.spawnBody(p);
          this.fx.sparks(p.home.clone().add(new THREE.Vector3(0, p.template.size.y / 2, 0)), new THREE.Color(1.2, 1.6, 2.6), 14, 2.5, 0.22, -1);
        }
        continue;
      }
      if (p.pop.value !== 1 || p.pop.velocity !== 0) {
        const v = p.pop.update(dt);
        p.object.children[0]!.scale.setScalar(Math.max(0.01, v));
        if (Math.abs(v - 1) < 0.002 && Math.abs(p.pop.velocity) < 0.01) { p.pop.value = 1; p.pop.velocity = 0; p.object.children[0]!.scale.setScalar(1); }
      }
      // Props knocked away (or into the void) come home after a while.
      const away = p.object.position.distanceToSquared(p.home) > 1 || p.object.position.y < -20;
      if (away && this.time - p.lastHit > DISTURBED_RESPAWN_SECONDS && p.body?.body.isSleeping()) {
        this.retire(p);
        p.respawnAt = this.time + 0.2;
      }
    }
    this.syncBatches();
  }
}

/** Where everything breakable sits: a training yard below the spawn rise and the cottage yard. */
export function placeDestructibles(d: Destructibles, blocked: (x: number, z: number, m: number) => boolean): void {
  const rand = mulberry32(99);
  const ok = (x: number, z: number): boolean =>
    !blocked(x, z, 0.4) && pathDistance(x, z) > 1.8 && streamInfo(x, z).d > STREAM_HALF_WIDTH + 1.5;
  // Training yard on the meadow to the right of the spawn path, out of the view down to the hamlet.
  d.pyramid('Crate_Old', 16, 26, 4, -0.15);
  d.pyramid('Crate_Old', 24, 20, 3, 0.1);
  d.pyramid('Barrel', 20, 31, 3, 0.4);
  for (let i = 0; i < 6; i++) d.add('Barrel', 12 + (i % 3) * 0.9, 20 + Math.floor(i / 3) * 0.9, rand() * 6);
  d.add('Signpost', -1.6, 4.5, 0.2);
  // Scarecrow targets down the right-hand meadow.
  for (let i = 0; i < 5; i++) d.add('Scarecrow', 20 + i * 3.5, 12 - i * 2.5, rand() * 0.6 - 0.3);
  // The cottage yard.
  d.add('Hay_Bales', -17, -5, 0.3);
  d.add('Haystack', -21, -9, 0);
  d.add('Woodpile', -3.2, -15, Math.PI / 2);
  d.add('Sack_Pile', -14, -8.5, 0.9);
  d.add('Barrel_Stack', -14.5, -16, 0.6);
  d.add('Cart_Broken', -15, 0, 0.7);
  d.add('Bench_Wood', 2.6, -12, -Math.PI / 2);
  d.add('Trough', -4, -8.5, 0.2);
  // A garden fence in front of the cottage, open where the path comes in.
  for (const x of [-17, -14.9, -12.8, -3.6, -1.5]) d.add('Fence_Wood', x, -7.2, 0);
  // Field-stone walls along the east path.
  // Spaced by the piece's own length so neighbours never start overlapping
  // (overlapping bodies shove each other apart as soon as anything wakes them).
  const wallStep = d.sizeOf('Wall_Field_Stone').x + 0.12;
  for (let i = 0; i < 7; i++) {
    const x = 6 + i * wallStep * Math.cos(0.42), z = -2 - i * wallStep * Math.sin(0.42);
    if (ok(x, z)) d.add('Wall_Field_Stone', x, z, 0.42);
  }
  // Loose barrels and crates around the cottage and the yard.
  for (let i = 0; i < 16; i++) {
    const a = rand() * Math.PI * 2, r = 6 + rand() * 7;
    const x = -9 + Math.cos(a) * r, z = -12 + Math.sin(a) * r;
    if (!ok(x, z)) continue;
    d.add(rand() < 0.5 ? 'Barrel' : 'Crate_Old', x, z, rand() * 6);
  }
  placeMore(d, blocked);
}

/**
 * The rest of the village and the meadow: a market by the well, lamps and fences
 * along the spawn path, a woodcutter's yard, a hay field, a small graveyard and
 * clusters of barrels, crates, logs and boulders dotted around the play area.
 * Every spot is checked against buildings, trees, paths, the stream and the spawn.
 */
function placeMore(d: Destructibles, blocked: (x: number, z: number, m: number) => boolean): void {
  const rand = mulberry32(4242);
  const taken: { x: number; z: number; r: number }[] = [];
  /** Free ground for a prop of radius r, at least `fromPath` off the path centre line. */
  const free = (x: number, z: number, r = 0.8, fromPath = 2): boolean =>
    !blocked(x, z, r * 0.6) && pathDistance(x, z) > fromPath + r * 0.5 && streamInfo(x, z).d > STREAM_HALF_WIDTH + 1.5 + r
    && Math.hypot(x, z - 36) > 7 && !taken.some((t) => Math.hypot(t.x - x, t.z - z) < t.r + r);
  const put = (name: string, x: number, z: number, ry: number, r = 0.8, fromPath = 2): boolean => {
    if (!free(x, z, r, fromPath)) return false;
    d.add(name, x, z, ry);
    taken.push({ x, z, r });
    return true;
  };
  /** A loose pile: `n` props of the given kinds jittered around a centre. */
  const cluster = (names: string[], cx: number, cz: number, n: number, spread: number, r = 0.6): void => {
    for (let i = 0, tries = 0; i < n && tries < n * 6; tries++) {
      const a = rand() * Math.PI * 2, k = spread * Math.sqrt(rand());
      if (put(names[Math.floor(rand() * names.length)]!, cx + Math.cos(a) * k, cz + Math.sin(a) * k, rand() * 6.28, r)) i++;
    }
  };
  const pyramid = (name: string, x: number, z: number, rows: number, ry: number, r: number): void => {
    if (!free(x, z, r)) return;
    d.pyramid(name, x, z, rows, ry);
    taken.push({ x, z, r });
  };

  // Market by the well: crate stacks, barrel rows, sacks, a cart and a bench.
  pyramid('Crate_Old', 3.5, -19.5, 3, 0.2, 2);
  pyramid('Barrel', 8, -16.5, 2, -0.3, 1.2);
  for (let i = 0; i < 6; i++) put('Barrel', 6.2 + (i % 3) * 0.85, -21.2 + Math.floor(i / 3) * 0.85, rand() * 6, 0.45);
  put('Cart_Broken', 10.5, -21, 2.4, 1.4);
  put('Barrel_Stack', 1.2, -22.5, 0.4, 1);
  put('Trough', 4, -15.5, 0, 0.9);
  put('Bench_Wood', 6, -24.2, Math.PI, 0.9);
  for (const [x, z] of [[1.5, -17.6], [5.4, -23], [9, -18.6]] as const) put('Sack_Pile', x, z, rand() * 6.28, 0.6);
  cluster(['Crate_Old', 'Barrel', 'Sack_Pile'], 6, -19, 8, 6);

  // Lamps, barrels and a fence along the path down from the spawn rise.
  const path = PATHS[0]!;
  let run = 0, nextLamp = 6, nextFence = 0, fenceLeft = 14, nextPile = 4;
  for (let i = 1; i < path.length; i++) {
    const [ax, az] = path[i - 1]!, [bx, bz] = path[i]!;
    const seg = Math.hypot(bx - ax, bz - az);
    if (bz > 32 || bz < -2) continue;
    run += seg;
    const tx = (bx - ax) / seg, tz = (bz - az) / seg;
    // Perpendicular: +1 is the right-hand side walking down to the hamlet.
    const side = (k: number, off: number): [number, number] => [bx - tz * off * k, bz + tx * off * k];
    const along = Math.atan2(-tz, tx);
    if (run >= nextLamp) {
      const k = Math.floor(nextLamp / 11) % 2 ? 1 : -1;
      const [x, z] = side(k, 2.3);
      put('Lamp_Gothic', x, z, along, 0.4, 1.6);
      nextLamp += 11;
    }
    if (run >= nextFence && fenceLeft > 0) {
      const [x, z] = side(1, 3.4);
      if (put('Fence_Wood', x, z, along, 0.9, 2)) fenceLeft--;
      nextFence = run + 2.05;
    }
    if (run >= nextPile) {
      const [x, z] = side(-1, 3.6 + rand());
      cluster(rand() < 0.5 ? ['Barrel'] : ['Crate_Old', 'Barrel'], x, z, 2 + Math.floor(rand() * 2), 1.2, 0.5);
      nextPile += 9 + rand() * 4;
    }
  }

  // Woodcutter's yard along the east path.
  pyramid('Crate_Old', 22, -24, 2, 0.5, 1.3);
  put('Woodpile', 19, -21.5, 0.6, 0.9);
  put('Woodpile', 20.6, -20.4, 0.6, 0.9);
  put('Log_Fallen', 24.5, -20.5, 0.9, 1.9);
  put('Stump', 18, -25, 0, 1);
  put('Stump', 25.5, -26, 1.1, 1);
  cluster(['Barrel', 'Crate_Old'], 21, -27.5, 4, 1.8, 0.5);

  // A hay field off the west path.
  for (const [x, z, ry] of [[-38, -1, 0.3], [-44, 3, 1.2], [-33, 5, 2], [-46, -5, 0.8]] as const) put('Haystack', x, z, ry, 1.4);
  for (let i = 0; i < 5; i++) put('Hay_Bales', -40 + i * 2.1, 6.5 - i * 0.6, -0.28, 1);
  put('Scarecrow', -40, 2.5, 0.4, 1);
  put('Cart_Broken', -31, -1, 2.2, 1.4);
  cluster(['Sack_Pile', 'Hay_Bales'], -36, 1, 3, 2.5, 0.7);

  // A small graveyard between the stone tower and the stone house.
  const gx = -30, gz = -28;
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
    const kinds = ['Tombstone_Round', 'Tombstone_Celtic', 'Tombstone_Lancet'];
    put(kinds[(r + c) % 3]!, gx - 2 + c * 2, gz - 2 + r * 2.2, (rand() - 0.5) * 0.25, 0.5);
  }
  for (let i = 0; i < 3; i++) put('Fence_Iron', gx - 2.1 + i * 2.05, gz + 3.6, 0, 0.9);
  for (let i = 0; i < 2; i++) put('Fence_Iron', gx - 4, gz - 1.4 + i * 2.05, Math.PI / 2, 0.9);
  put('Fence_Pillar', gx - 4, gz + 3.6, 0, 0.4);
  put('Lamp_Gothic', gx + 3.6, gz + 3.8, 0, 0.4);
  put('Coffin', gx + 4, gz - 0.5, 1.4, 1);
  put('Chapel_Pillar_Broken', gx + 2, gz - 5.5, 0.6, 1.6);
  put('Chapel_Rubble', gx + 4.5, gz - 3.5, 0.2, 0.9);
  put('Bell_Fallen', gx - 3.5, gz - 4.5, 2, 0.8);

  // Clusters dotted through the meadow and around the hamlet, so something is always in reach.
  const kinds: [string[], number, number][] = [
    [['Barrel'], 3, 1.4], [['Crate_Old'], 3, 1.4], [['Crate_Old', 'Barrel'], 4, 1.8], [['Sack_Pile', 'Barrel'], 3, 1.4],
    [['Log_Fallen'], 1, 0.5], [['Stump'], 1, 0.5], [['Boulder_Mossy'], 1, 0.5], [['Rock_A', 'Rock_B', 'Rock_C', 'Rock_D'], 2, 1.6],
    [['Woodpile'], 1, 0.5], [['Hay_Bales'], 2, 1.6],
  ];
  for (let placed = 0, tries = 0; placed < 22 && tries < 600; tries++) {
    const x = -10 + (rand() - 0.5) * 100, z = 4 + (rand() - 0.5) * 90;
    if (!free(x, z, 2.2, 3)) continue;
    const [names, n, spread] = kinds[placed % kinds.length]!;
    const big = names[0] === 'Log_Fallen' || names[0] === 'Boulder_Mossy';
    if (n === 1) put(names[0]!, x, z, rand() * 6.28, big ? 1.9 : 1);
    else cluster(names, x, z, n, spread, 0.6);
    placed++;
  }
}
