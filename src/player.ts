import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RAPIER, type Physics } from './physics.ts';
import type { Input } from './input.ts';
import { clamp, damp, Spring } from './util.ts';
import { heightAt } from './world/terrain.ts';

const SPAWN_X = 0, SPAWN_Z = 36;

/**
 * The wizard: the Movement Lab hero rig with a pointed hat and a staff, a Rapier
 * kinematic capsule, and a camera that springs between third and first person.
 */

const HALF_HEIGHT = 0.55;
const RADIUS = 0.33;
const WALK = 4.6;
const RUN = 8.4;
const JUMP = 9.2;
const GRAVITY = 26;
const HEIGHT = 1.8;

const UPPER = /spine00[23]|neck|head|shoulder|upper_arm|forearm|hand|f_|thumb/i;

type Loco = 'idle' | 'walk' | 'jog' | 'sprint' | 'air';
export type CastAnim = 'cleave' | 'fireball' | 'push' | 'meteor';

interface LocoPair { lower: THREE.AnimationAction; upper: THREE.AnimationAction; weight: number }

export class Player {
  readonly root = new THREE.Group();
  readonly position = new THREE.Vector3(SPAWN_X, heightAt(SPAWN_X, SPAWN_Z) + 1.2, SPAWN_Z);
  readonly velocity = new THREE.Vector3();
  yaw = 0;
  /** Movement from the hand (strafe right, forward), each -1..1. */
  handMove = { strafe: 0, forward: 0 };
  /** View turn rates from the hand, rad/s (yaw left, pitch up). */
  handLook = { yaw: 0, pitch: 0 };
  pitch = -0.08;
  grounded = false;
  /** 0 = third person, 1 = first person. */
  readonly view = new Spring(0, 120, 20);
  firstPerson = false;

  private model!: THREE.Object3D;
  private mixer!: THREE.AnimationMixer;
  private loco = new Map<Loco, LocoPair>();
  private castAction: THREE.AnimationAction | null = null;
  private castActions = new Map<CastAnim, THREE.AnimationAction>();
  private castWeight = 0;
  private castUntil = 0;
  private time = 0;
  private facing = Math.PI;
  private staffTip = new THREE.Object3D();
  private crystal!: THREE.Mesh;
  private crystalMat!: THREE.MeshStandardMaterial;
  private body!: RAPIER.RigidBody;
  collider!: RAPIER.Collider;
  private controller!: RAPIER.KinematicCharacterController;
  private camDist = new Spring(4.2, 140, 22);
  private bob = 0;
  private lastCameraSubject = this.position.clone();
  private travelLens = 0;
  private reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  private landKick = 0;
  private headBone: THREE.Object3D | null = null;
  private wasGrounded = true;

  constructor(private physics: Physics) {}

  async load(): Promise<void> {
    const gltf = await new GLTFLoader().loadAsync('assets/character.glb');
    this.model = gltf.scene;
    const box = new THREE.Box3().setFromObject(this.model, true);
    const s = HEIGHT / Math.max(0.01, box.max.y - box.min.y);
    this.model.scale.setScalar(s);
    this.model.position.y = -box.min.y * s;
    this.model.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        o.castShadow = true;
        o.receiveShadow = true;
        o.frustumCulled = false;
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        for (const m of mats) {
          if (m instanceof THREE.MeshStandardMaterial && m.name === 'M_Char') {
            // Robe tint: the hero's coat in wizard violet.
            m.color.setRGB(0.62, 0.52, 0.95, THREE.SRGBColorSpace);
          }
        }
      }
    });
    this.root.add(this.model);

    this.mixer = new THREE.AnimationMixer(this.model);
    const clip = (name: string): THREE.AnimationClip => {
      const c = THREE.AnimationClip.findByName(gltf.animations, name);
      if (!c) throw new Error(`Animation ${name} missing`);
      // Keep the character in place: drop root translation.
      c.tracks = c.tracks.filter((t) => !/^root\.position/.test(t.name));
      return c;
    };
    const split = (c: THREE.AnimationClip): [THREE.AnimationClip, THREE.AnimationClip] => [
      new THREE.AnimationClip(c.name + '_lower', c.duration, c.tracks.filter((t) => !UPPER.test(t.name))),
      new THREE.AnimationClip(c.name + '_upper', c.duration, c.tracks.filter((t) => UPPER.test(t.name))),
    ];
    const locoClips: Record<Loco, string> = { idle: 'Idle_Loop', walk: 'Walk_Loop', jog: 'Jog_Fwd_Loop', sprint: 'Sprint_Loop', air: 'Jump_Loop' };
    for (const [k, name] of Object.entries(locoClips) as [Loco, string][]) {
      const [lo, up] = split(clip(name));
      const lower = this.mixer.clipAction(lo), upper = this.mixer.clipAction(up);
      for (const a of [lower, upper]) { a.play(); a.setEffectiveWeight(k === 'idle' ? 1 : 0); }
      this.loco.set(k, { lower, upper, weight: k === 'idle' ? 1 : 0 });
    }
    const castClips: Record<CastAnim, string> = { cleave: 'Sword_Attack', fireball: 'Spell_Simple_Shoot', push: 'Spell_Simple_Shoot', meteor: 'Punch_Cross' };
    for (const [k, name] of Object.entries(castClips) as [CastAnim, string][]) {
      const [, up] = split(clip(name));
      const a = this.mixer.clipAction(up);
      a.setLoop(THREE.LoopOnce, 1);
      a.clampWhenFinished = true;
      this.castActions.set(k, a);
    }

    this.dressUp();
    this.createBody();
  }

  private bone(pattern: RegExp): THREE.Object3D | null {
    let found: THREE.Object3D | null = null;
    this.model.traverse((o) => { if (!found && (o as THREE.Bone).isBone && pattern.test(o.name)) found = o; });
    return found;
  }

  private dressUp(): void {
    this.model.updateMatrixWorld(true);
    const ws = new THREE.Vector3();
    // Hat on the head bone.
    const head = this.bone(/DEF-head/);
    this.headBone = head;
    if (head) {
      head.getWorldScale(ws);
      const hat = new THREE.Group();
      const felt = new THREE.MeshStandardMaterial({ color: new THREE.Color().setRGB(0.3, 0.2, 0.62, THREE.SRGBColorSpace), roughness: 0.85 });
      const band = new THREE.MeshStandardMaterial({ color: new THREE.Color().setRGB(0.95, 0.75, 0.3, THREE.SRGBColorSpace), roughness: 0.4, metalness: 0.6 });
      const brim = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.32, 0.03, 32), felt);
      const cone = new THREE.Mesh(new THREE.ConeGeometry(0.16, 0.5, 24, 6, true), felt);
      // Bend the cone tip back a little.
      const p = cone.geometry.getAttribute('position') as THREE.BufferAttribute;
      for (let i = 0; i < p.count; i++) {
        const t = (p.getY(i) + 0.25) / 0.5;
        p.setZ(i, p.getZ(i) - t * t * 0.14);
      }
      cone.geometry.computeVertexNormals();
      cone.position.y = 0.26;
      const ring = new THREE.Mesh(new THREE.CylinderGeometry(0.165, 0.17, 0.05, 24, 1, true), band);
      ring.position.y = 0.04;
      hat.add(brim, cone, ring);
      hat.traverse((o) => { if (o instanceof THREE.Mesh) o.castShadow = true; });
      hat.scale.setScalar(1 / ws.x);
      hat.position.set(0, 0.17 / ws.x, 0.01 / ws.x);
      hat.rotation.x = -0.12;
      head.add(hat);
    }
    // Staff in the right hand.
    const hand = this.bone(/DEF-hand\.?R$/) ?? this.bone(/hand.*R/);
    if (hand) {
      hand.getWorldScale(ws);
      const staff = new THREE.Group();
      const wood = new THREE.MeshStandardMaterial({ color: new THREE.Color().setRGB(0.36, 0.22, 0.12, THREE.SRGBColorSpace), roughness: 0.8 });
      const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.03, 1.55, 10), wood);
      shaft.position.y = 0.25;
      const claw = new THREE.Mesh(new THREE.TorusGeometry(0.06, 0.014, 8, 16, Math.PI * 1.5), wood);
      claw.position.y = 1.04;
      claw.rotation.z = Math.PI * 0.75;
      this.crystalMat = new THREE.MeshStandardMaterial({ color: 0x9fe4ff, emissive: 0x5ecbff, emissiveIntensity: 3, roughness: 0.2, metalness: 0.1 });
      this.crystal = new THREE.Mesh(new THREE.OctahedronGeometry(0.055, 0), this.crystalMat);
      this.crystal.position.y = 1.08;
      this.crystal.scale.y = 1.5;
      this.staffTip.position.y = 1.08;
      staff.add(shaft, claw, this.crystal, this.staffTip);
      staff.traverse((o) => { if (o instanceof THREE.Mesh) o.castShadow = true; });
      staff.scale.setScalar(1 / ws.x);
      // The hand bone's +y runs along the fingers; the staff points the other way, crystal up.
      staff.rotation.x = Math.PI;
      staff.position.set(0, 0.07 / ws.x, 0.02 / ws.x);
      hand.add(staff);
    }
  }

  private createBody(): void {
    const w = this.physics.world;
    this.body = w.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(this.position.x, this.position.y, this.position.z));
    this.collider = w.createCollider(RAPIER.ColliderDesc.capsule(HALF_HEIGHT, RADIUS), this.body);
    this.controller = w.createCharacterController(0.03);
    this.controller.enableAutostep(0.45, 0.25, true);
    this.controller.enableSnapToGround(0.4);
    this.controller.setMaxSlopeClimbAngle(THREE.MathUtils.degToRad(52));
    this.controller.setApplyImpulsesToDynamicBodies(true);
    this.controller.setCharacterMass(70);
  }

  toggleView(): void {
    this.firstPerson = !this.firstPerson;
    this.view.target = this.firstPerson ? 1 : 0;
  }

  cast(kind: CastAnim): void {
    const a = this.castActions.get(kind);
    if (!a) return;
    if (this.castAction && this.castAction !== a) this.castAction.stop();
    a.reset();
    a.timeScale = kind === 'cleave' ? 1.6 : 1.3;
    a.setEffectiveWeight(1);
    a.play();
    this.castAction = a;
    this.castUntil = this.time + a.getClip().duration / a.timeScale * 0.8;
    this.facing = this.yaw;
    this.crystalMat.emissiveIntensity = 14;
  }

  /** World position spells come from in third person. */
  staffTipWorld(out = new THREE.Vector3()): THREE.Vector3 {
    return this.staffTip.getWorldPosition(out);
  }

  feet(out = new THREE.Vector3()): THREE.Vector3 {
    return out.copy(this.position).setY(this.position.y - HALF_HEIGHT - RADIUS);
  }

  update(dt: number, input: Input | null, lookEnabled: boolean): void {
    this.time += dt;
    if (input && lookEnabled) {
      this.yaw -= input.dx * 0.0024;
      this.pitch = clamp(this.pitch - input.dy * 0.0022, -1.25, 1.1);
    }

    // Wish direction from keys, relative to the camera yaw.
    const f = new THREE.Vector3(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    const r = new THREE.Vector3(-f.z, 0, f.x);
    const wish = new THREE.Vector3();
    if (input) {
      if (input.keys.has('KeyW')) wish.add(f);
      if (input.keys.has('KeyS')) wish.sub(f);
      if (input.keys.has('KeyD')) wish.add(r);
      if (input.keys.has('KeyA')) wish.sub(r);
      this.yaw += this.handLook.yaw * dt;
      this.pitch = clamp(this.pitch + this.handLook.pitch * dt, -1.25, 1.1);
      wish.addScaledVector(f, this.handMove.forward).addScaledVector(r, this.handMove.strafe);
    }
    // Hand steering eases in and out, so tiny leftovers do not count as walking.
    const moving = wish.lengthSq() > 0.02;
    if (!moving) wish.set(0, 0, 0);
    else if (wish.lengthSq() > 1) wish.normalize();
    const run = input?.keys.has('ShiftLeft') || input?.keys.has('ShiftRight');
    const speed = run ? RUN : WALK;
    const accel = this.grounded ? 14 : 3;
    this.velocity.x = damp(this.velocity.x, wish.x * speed, accel, dt);
    this.velocity.z = damp(this.velocity.z, wish.z * speed, accel, dt);
    if (this.grounded) {
      this.velocity.y = -2;
      if (input?.wasPressed('Space')) { this.velocity.y = JUMP; this.grounded = false; }
    } else this.velocity.y -= GRAVITY * dt;

    const desired = this.velocity.clone().multiplyScalar(dt);
    this.controller.computeColliderMovement(this.collider, desired, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS);
    const m = this.controller.computedMovement();
    this.position.x += m.x; this.position.y += m.y; this.position.z += m.z;
    if (this.position.y < heightAt(this.position.x, this.position.z) - 20) this.position.set(SPAWN_X, heightAt(SPAWN_X, SPAWN_Z) + 2, SPAWN_Z);
    this.body.setNextKinematicTranslation(this.position);
    this.grounded = this.controller.computedGrounded();
    if (this.grounded && !this.wasGrounded) this.landKick = 1;
    this.wasGrounded = this.grounded;
    if (this.grounded && this.velocity.y > 0) this.velocity.y = 0;

    // Face where we move, or where we aim while casting / in first person.
    const casting = this.time < this.castUntil;
    if (casting || this.firstPerson) this.facing = this.yaw + Math.PI;
    else if (moving) this.facing = Math.atan2(wish.x, wish.z);
    const cur = this.root.rotation.y;
    let delta = this.facing - cur;
    delta = Math.atan2(Math.sin(delta), Math.cos(delta));
    this.root.rotation.y = cur + delta * (1 - Math.exp(-14 * dt));
    this.root.position.copy(this.feet());

    this.animate(dt, moving, !!run, casting);
    this.crystalMat.emissiveIntensity = damp(this.crystalMat.emissiveIntensity, 3 + Math.sin(this.time * 3) * 0.8, 5, dt);
    this.crystal.rotation.y += dt * 1.8;
  }

  private animate(dt: number, moving: boolean, run: boolean, casting: boolean): void {
    const hs = Math.hypot(this.velocity.x, this.velocity.z);
    const target: Record<Loco, number> = { idle: 0, walk: 0, jog: 0, sprint: 0, air: 0 };
    if (!this.grounded) target.air = 1;
    else if (!moving && hs < 0.6) target.idle = 1;
    else if (run && hs > 6) target.sprint = 1;
    else if (hs > 3.2) target.jog = 1;
    else target.walk = 1;
    this.castWeight = damp(this.castWeight, casting ? 1 : 0, casting ? 22 : 7, dt);
    for (const [k, pair] of this.loco) {
      pair.weight = damp(pair.weight, target[k], 10, dt);
      pair.lower.setEffectiveWeight(pair.weight);
      pair.upper.setEffectiveWeight(pair.weight * (1 - this.castWeight));
    }
    if (this.castAction) this.castAction.setEffectiveWeight(this.castWeight);
    this.mixer.update(dt);
  }

  /** Place the camera: shoulder view, first person, or anywhere between. */
  updateCamera(camera: THREE.PerspectiveCamera, dt: number, shakeOffset: THREE.Vector3, shakeRot: THREE.Euler, fovKick: number): number {
    const v = this.view.update(dt);
    const t = clamp(v, 0, 1);
    const hs = Math.hypot(this.velocity.x, this.velocity.z);
    this.bob += dt * (this.grounded ? hs * 1.7 : 0);
    this.landKick = damp(this.landKick, 0, 8, dt);
    const dir = new THREE.Vector3(-Math.sin(this.yaw) * Math.cos(this.pitch), Math.sin(this.pitch), -Math.cos(this.yaw) * Math.cos(this.pitch));
    const right = new THREE.Vector3(Math.cos(this.yaw), 0, -Math.sin(this.yaw));

    const eye = this.feet().add(new THREE.Vector3(0, 1.64, 0));
    eye.y += Math.sin(this.bob) * 0.035 * t * Math.min(1, hs / 4) - this.landKick * 0.12 * t;
    eye.addScaledVector(right, Math.cos(this.bob * 0.5) * 0.03 * t * Math.min(1, hs / 4));
    eye.addScaledVector(dir, 0.12 * t);

    const pivot = this.feet().add(new THREE.Vector3(0, 1.62, 0)).addScaledVector(right, 0.6);
    // Keep the shoulder camera out of walls.
    let dist = 4.3;
    const ray = new RAPIER.Ray(pivot, { x: -dir.x, y: -dir.y, z: -dir.z });
    const hit = this.physics.world.castRay(ray, dist + 0.3, true, RAPIER.QueryFilterFlags.EXCLUDE_DYNAMIC | RAPIER.QueryFilterFlags.EXCLUDE_KINEMATIC);
    if (hit) dist = Math.max(0.8, hit.timeOfImpact - 0.3);
    this.camDist.target = dist;
    if (this.camDist.value > dist) this.camDist.value = dist;
    const d = this.camDist.update(dt);
    const third = pivot.clone().addScaledVector(dir, -d);

    camera.position.lerpVectors(third, eye, t).add(shakeOffset);
    camera.quaternion.setFromEuler(new THREE.Euler(this.pitch + shakeRot.x, this.yaw + shakeRot.y, shakeRot.z, 'YXZ'));
    // Measure horizontal distance actually covered so a blocked player settles back to rest.
    const distance = Math.hypot(this.position.x - this.lastCameraSubject.x, this.position.z - this.lastCameraSubject.z);
    this.lastCameraSubject.copy(this.position);
    const speed = dt > 0 && distance < RUN * dt * 1.5 ? distance / dt : 0;
    const travel = THREE.MathUtils.smoothstep(speed, 0.5, RUN);
    this.travelLens = this.reducedMotion.matches ? 0 : damp(this.travelLens, travel, travel > this.travelLens ? 3.5 : 5.5, dt);
    camera.fov = 68 + t * 6 + this.travelLens * (3.8 + t) + fovKick * 14;
    camera.updateProjectionMatrix();

    // Hide the body once the camera is inside the head.
    this.model.visible = t < 0.55;
    void this.headBone;
    return this.travelLens;
  }
}
