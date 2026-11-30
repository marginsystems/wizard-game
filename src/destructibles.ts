import * as THREE from 'three';
import { RAPIER, type Body, type Physics } from './physics.ts';
import { type Kit, piece, pieceBox } from './world/kit.ts';
import { centroidOf, hullPoints, meshOfParts, partsOf, shatterParts, splitParts, type Part } from './slice.ts';
import { heightAt } from './world/terrain.ts';
import { mulberry32, Spring } from './util.ts';
import type { Effects } from './fx/effects.ts';
import type { Sfx } from './audio.ts';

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
  respawnAt: number;
  lastHit: number;
  pop: Spring;
}

interface Shard { body: Body; dieAt: number; born: number; fading: boolean; scale: number }

const MATERIAL_OF: Record<string, Template['material']> = {
  Barrel: 'wood', Barrel_Stack: 'wood', Crate_Old: 'wood', Cart_Broken: 'wood', Signpost: 'wood', Bench_Wood: 'wood',
  Fence_Wood: 'wood', Woodpile: 'wood', Trough: 'wood', Scarecrow: 'straw', Haystack: 'straw', Hay_Bales: 'straw',
  Sack_Pile: 'straw', Wall_Field_Stone: 'stone', Tombstone_Round: 'stone', Tombstone_Celtic: 'stone', Tombstone_Lancet: 'stone',
  Chapel_Pillar_Broken: 'stone', Fence_Iron: 'metal', Coffin: 'wood',
};

const DENSITY: Record<Template['material'], number> = { wood: 0.45, stone: 1.6, straw: 0.25, metal: 2 };

const MAX_SHARDS = 260;
const RESPAWN_SECONDS = 11;
const DISTURBED_RESPAWN_SECONDS = 24;

export class Destructibles {
  props: Prop[] = [];
  private shards: Shard[] = [];
  private templates = new Map<string, Template>();
  readonly group = new THREE.Group();
  private time = 0;
  /** Wood crack sounds are rate limited so a big blast is not a wall of noise. */
  private lastCrack = 0;

  constructor(private kit: Kit, private physics: Physics, private fx: Effects, private sfx: Sfx) {
    this.group.name = 'destructibles';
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

  add(name: string, x: number, z: number, rotY: number, y?: number): Prop {
    const template = this.template(name);
    const object = new THREE.Group();
    const src = piece(this.kit, name).clone();
    object.add(src);
    src.traverse((o) => { if (o instanceof THREE.Mesh) { o.castShadow = true; o.receiveShadow = true; } });
    const home = new THREE.Vector3(x, y ?? heightAt(x, z) - template.box.min.y - 0.02, z);
    const prop: Prop = { template, home, homeRot: rotY, object, body: null, alive: true, respawnAt: 0, lastHit: -1e9, pop: new Spring(1, 210, 14) };
    this.group.add(object);
    this.spawnBody(prop);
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

  private spawnBody(p: Prop): void {
    const t = p.template;
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), p.homeRot);
    const desc = RAPIER.RigidBodyDesc.dynamic().setTranslation(p.home.x, p.home.y, p.home.z).setRotation(q).setCanSleep(true).setAngularDamping(0.4).setLinearDamping(0.05);
    const rb = this.physics.world.createRigidBody(desc);
    const hx = Math.max(0.05, t.size.x / 2), hy = Math.max(0.05, t.size.y / 2), hz = Math.max(0.05, t.size.z / 2);
    const col = RAPIER.ColliderDesc.cuboid(hx * 0.96, hy, hz * 0.96).setTranslation(t.centre.x, t.centre.y, t.centre.z).setDensity(DENSITY[t.material]).setFriction(0.75).setRestitution(0.1);
    this.physics.world.createCollider(col, rb);
    rb.sleep();
    p.body = this.physics.register({ body: rb, object: p.object, kind: 'prop', ref: p });
    p.object.position.copy(p.home);
    p.object.quaternion.copy(q);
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
    const c = b.body.worldCom();
    return out.set(c.x, c.y, c.z);
  }

  /** Change a body's velocity by dv (mass independent), with some spin. */
  push(b: Body, dv: THREE.Vector3, spin = 1): void {
    const m = b.body.mass();
    b.body.wakeUp();
    b.body.applyImpulse({ x: dv.x * m, y: dv.y * m, z: dv.z * m }, true);
    const s = spin * Math.min(6, dv.length() * 0.4);
    b.body.setAngvel({ x: b.body.angvel().x + (Math.random() - 0.5) * s, y: b.body.angvel().y + (Math.random() - 0.5) * s, z: b.body.angvel().z + (Math.random() - 0.5) * s }, true);
    if (b.kind === 'prop') (b.ref as Prop).lastHit = this.time;
  }

  /** Break a prop into shards that fly with dv plus an outward burst. */
  shatter(p: Prop, dv: THREE.Vector3, burst: number, count = 7): void {
    if (!p.alive || !p.body) return;
    const lin = p.body.body.linvel();
    const base = new THREE.Vector3(lin.x, lin.y, lin.z).add(dv);
    p.object.updateMatrixWorld(true);
    const matrix = p.object.matrixWorld.clone();
    const rot = p.object.quaternion.clone();
    const pieces = shatterParts(p.template.parts, count);
    const centre = p.template.centre;
    this.retire(p);
    for (const parts of pieces) this.spawnShard(parts, matrix, rot, centre, base, burst);
    this.impactFx(p, Math.min(1, dv.length() / 18));
  }

  /** Cut a prop in two along a world plane; halves fly apart along the plane normal. */
  slice(p: Prop, plane: THREE.Plane, dv: THREE.Vector3, apart: number): void {
    if (!p.alive || !p.body) return;
    p.object.updateMatrixWorld(true);
    const matrix = p.object.matrixWorld.clone();
    const inv = matrix.clone().invert();
    const local = plane.clone().applyMatrix4(inv);
    const [a, b] = splitParts(p.template.parts, local);
    if (a.length === 0 || b.length === 0) { this.shatter(p, dv, apart, 4); return; }
    const lin = p.body.body.linvel();
    const base = new THREE.Vector3(lin.x, lin.y, lin.z).add(dv);
    const rot = p.object.quaternion.clone();
    this.retire(p);
    const n = plane.normal;
    this.spawnShard(a, matrix, rot, null, base.clone().addScaledVector(n, apart), 0.4, 8);
    this.spawnShard(b, matrix, rot, null, base.clone().addScaledVector(n, -apart), 0.4, 8);
    this.impactFx(p, 0.7);
  }

  private retire(p: Prop): void {
    p.alive = false;
    p.respawnAt = this.time + RESPAWN_SECONDS;
    this.removeBody(p);
    p.object.visible = false;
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

  private spawnShard(parts: Part[], matrix: THREE.Matrix4, rot: THREE.Quaternion, burstCentre: THREE.Vector3 | null, base: THREE.Vector3, burst: number, life = 6 + Math.random() * 3): void {
    const own = parts.map((x) => ({ geometry: x.geometry.clone(), material: x.material }));
    const c = centroidOf(own);
    for (const x of own) x.geometry.translate(-c.x, -c.y, -c.z);
    const world = c.clone().applyMatrix4(matrix);
    const obj = meshOfParts(own);
    obj.position.copy(world);
    obj.quaternion.copy(rot);
    this.group.add(obj);
    const rb = this.physics.world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic().setTranslation(world.x, world.y, world.z).setRotation(rot).setLinearDamping(0.08).setAngularDamping(0.25).setCcdEnabled(true),
    );
    const pts = hullPoints(own);
    const hull = pts.length >= 12 ? RAPIER.ColliderDesc.convexHull(pts) : null;
    const col = (hull ?? RAPIER.ColliderDesc.ball(0.12)).setDensity(0.6).setFriction(0.8).setRestitution(0.15);
    this.physics.world.createCollider(col, rb);
    const out = burstCentre ? c.clone().sub(burstCentre).applyQuaternion(rot).normalize() : new THREE.Vector3();
    const v = base.clone().addScaledVector(out, burst * (0.6 + Math.random() * 0.8));
    v.x += (Math.random() - 0.5) * burst * 0.4;
    v.y += Math.random() * burst * 0.3;
    v.z += (Math.random() - 0.5) * burst * 0.4;
    rb.setLinvel({ x: v.x, y: v.y, z: v.z }, true);
    rb.setAngvel({ x: (Math.random() - 0.5) * 14, y: (Math.random() - 0.5) * 14, z: (Math.random() - 0.5) * 14 }, true);
    const body = this.physics.register({ body: rb, object: obj, kind: 'shard', ref: null });
    this.shards.push({ body, dieAt: this.time + life, born: this.time, fading: false, scale: 1 });
    if (this.shards.length > MAX_SHARDS) {
      const oldest = this.shards.find((s) => !s.fading);
      if (oldest) oldest.dieAt = Math.min(oldest.dieAt, this.time);
    }
  }

  /** Put everything back where it started. */
  resetAll(): void {
    for (const p of this.props) {
      if (p.alive && p.body && p.body.body.isSleeping() && p.body.object.position.distanceToSquared(p.home) < 0.01) continue;
      p.respawnAt = this.time + Math.random() * 0.4;
      if (p.alive) { this.removeBody(p); p.alive = false; p.object.visible = false; }
    }
    for (const s of this.shards) s.dieAt = Math.min(s.dieAt, this.time + Math.random() * 0.3);
  }

  update(dt: number): void {
    this.time += dt;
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
          p.alive = true;
          p.object.visible = true;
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
  }
}

/** Where everything breakable sits in the village. */
export function placeDestructibles(d: Destructibles, blocked: (x: number, z: number, m: number) => boolean): void {
  const rand = mulberry32(99);
  const ok = (x: number, z: number): boolean => !blocked(x, z, 0.4);
  // Training yard in front of the spawn point.
  d.pyramid('Crate_Old', -8, 18, 4, 0.1);
  d.pyramid('Crate_Old', 9, 21, 3, -0.15);
  d.pyramid('Barrel', 13, 9, 3, 0.4);
  for (let i = 0; i < 6; i++) d.add('Barrel', 4 + (i % 3) * 0.9, 7 + Math.floor(i / 3) * 0.9, rand() * 6);
  d.add('Barrel_Stack', -13, 8, 0.6);
  d.add('Hay_Bales', 15, 3, 0.3);
  d.add('Haystack', -15, 2, 0);
  d.add('Woodpile', 12, 27, -0.4);
  d.add('Sack_Pile', -12, 24, 0.9);
  d.add('Signpost', 3.4, 31, 0.2);
  d.add('Cart_Broken', -5, -24, 0.7);
  d.add('Bench_Wood', 7.5, -1.5, -Math.PI / 2);
  d.add('Bench_Wood', -7.5, -2.5, Math.PI / 2);
  d.add('Trough', -18, -6, 0.2);
  // Scarecrow targets.
  for (let i = 0; i < 5; i++) d.add('Scarecrow', -12 + i * 6, -30 - (i % 2) * 1.5, rand() * 0.6 - 0.3);
  // Fences along the spawn path.
  for (let z = 36; z <= 52; z += 2.1) {
    d.add('Fence_Wood', -3.4, z, Math.PI / 2);
    d.add('Fence_Wood', 3.6, z, Math.PI / 2);
  }
  // Stone walls along the east road.
  for (let i = 0; i < 6; i++) {
    const x = 22 + i * 2.6, z = -9 + i * 0.6;
    if (ok(x, z)) d.add('Wall_Field_Stone', x, z, -0.2);
  }
  // A little graveyard by the keep.
  for (let i = 0; i < 8; i++) {
    const x = -24 + (i % 4) * 2.6, z = -38 + Math.floor(i / 4) * 3;
    if (ok(x, z)) d.add(['Tombstone_Round', 'Tombstone_Celtic', 'Tombstone_Lancet'][i % 3]!, x, z, rand() * 0.3 - 0.15);
  }
  // Loose barrels and crates around the village.
  for (let i = 0; i < 26; i++) {
    const a = rand() * Math.PI * 2, r = 10 + rand() * 30;
    const x = Math.cos(a) * r, z = Math.sin(a) * r;
    if (!ok(x, z) || Math.hypot(x, z - 34) < 4) continue;
    d.add(rand() < 0.5 ? 'Barrel' : 'Crate_Old', x, z, rand() * 6);
  }
}
