import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { RAPIER, type Physics } from './physics.ts';
import type { Input } from './input.ts';
import { clamp, damp, Spring } from './util.ts';
import { heightAt } from './world/terrain.ts';
import { buildStylizedStaff } from './fp-staff.ts';
import type { SpellKind } from './hand/gestures.ts';
import { REMIX } from './remix.config.ts';

const SPAWN_X = 0, SPAWN_Z = 36;

/**
 * The wizard: the Movement Lab hero rig with a pointed hat and a curved staff,
 * a Rapier kinematic capsule, full jump/cast/levitation animations, and a camera
 * that springs between third and first person.
 */

const HALF_HEIGHT = 0.55;
const RADIUS = 0.33;
const { walkSpeed: WALK, runSpeed: RUN, jumpSpeed: JUMP, gravity: GRAVITY } = REMIX.player;
const HEIGHT = 1.8;
/** Lowest the follow camera goes over the ground, in metres: just over the tallest grass. */
const CAMERA_CLEARANCE = 0.95;
/** Upper bound on portrait vertical FOV so tall phones gain horizontal sightlines without fisheye distortion. */
export const PORTRAIT_MAX_FOV = 84;

/**
 * Adapt vertical FOV for portrait viewports (`aspect < 1`) while leaving desktop / landscape
 * (`aspect >= 1`) and invalid aspects 100% unchanged. Uses equal-area geometric scaling
 * (`tan(base/2) / sqrt(aspect)`) capped at `PORTRAIT_MAX_FOV` (84 degrees).
 */
export function fitPortraitFov(baseFov: number, aspect: number): number {
  if (!Number.isFinite(baseFov) || baseFov <= 0 || baseFov >= 180) return baseFov;
  if (!Number.isFinite(aspect) || aspect <= 0 || aspect >= 1) return baseFov;
  const halfRad = (baseFov * Math.PI) / 360;
  const widened = (2 * Math.atan(Math.tan(halfRad) / Math.sqrt(aspect)) * 180) / Math.PI;
  return Math.max(baseFov, Math.min(PORTRAIT_MAX_FOV, widened));
}

const UPPER = /spine00[23]|neck|head|shoulder|upper_arm|forearm|hand|f_|thumb/i;

type Loco = 'idle' | 'walk' | 'jog' | 'sprint' | 'air';
export type CastAnim = SpellKind;

const SPELL_HEX: Record<SpellKind, number> = {
  cleave: 0x6ce0ff,
  fireball: 0xff7b2e,
  push: 0xc295ff,
  meteor: 0xffb838,
  zenith: 0xffe44d,
  bolt: 0x8be4ff,
  blackhole: 0xc26eff,
};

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
  /** Planetary gravity multiplier (1.0 Earth Meadow, 0.68 Mars, 0.56 Aetheria). */
  gravityScale = REMIX.worlds.meadow.gravity;
  /** Called when the player bumps into blocking props so resting barrels/fences give way cleanly. */
  onBump: ((pos: THREE.Vector3, dir: THREE.Vector3) => void) | null = null;
  private stuckTime = 0;

  private model!: THREE.Object3D;
  private mixer!: THREE.AnimationMixer;
  private loco = new Map<Loco, LocoPair>();
  private castAction: THREE.AnimationAction | null = null;
  private castActions = new Map<CastAnim, THREE.AnimationAction>();
  private chargeAction: THREE.AnimationAction | null = null;
  private landAction: THREE.AnimationAction | null = null;
  private castWeight = 0;
  private chargeWeight = 0;
  private castUntil = 0;
  private time = 0;
  private facing = Math.PI;
  private staffTip = new THREE.Object3D();
  private crystal!: THREE.Mesh;
  private crystalMat!: THREE.MeshStandardMaterial;
  private staffHalo!: THREE.Mesh;
  private staffHaloMat!: THREE.MeshBasicMaterial;
  private staffGlowCol = new THREE.Color(0x6ce0ff);
  private levitateRing!: THREE.Mesh;
  private levitateRingMat!: THREE.MeshBasicMaterial;
  private body!: RAPIER.RigidBody;
  collider!: RAPIER.Collider;
  private controller!: RAPIER.KinematicCharacterController;
  private camDist = new Spring(4.2, 140, 22);
  private bob = 0;
  private lastCameraSubject = this.position.clone();
  private travelLens = 0;
  private strafeRoll = 0;
  private reducedMotion: MediaQueryList | null =
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)')
      : null;
  landKick = 0;
  /** True while rising/hovering to charge Zenith. */
  levitating = false;
  private levitateHeight = 0;
  private featherFallUntil = 0;
  private chargingZenith = false;
  private headBone: THREE.Object3D | null = null;
  private wasGrounded = true;
  private physics: Physics;
  private readonly _moveForward = new THREE.Vector3();
  private readonly _moveRight = new THREE.Vector3();
  private readonly _moveWish = new THREE.Vector3();
  private readonly _moveDesired = new THREE.Vector3();
  private readonly _camDir = new THREE.Vector3();
  private readonly _camRight = new THREE.Vector3();
  private readonly _camEye = new THREE.Vector3();
  private readonly _camPivot = new THREE.Vector3();
  private readonly _camThird = new THREE.Vector3();
  private readonly _camEuler = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly _rayOrigin = { x: 0, y: 0, z: 0 };
  private readonly _rayDir = { x: 0, y: 0, z: -1 };
  private readonly _camRay = new RAPIER.Ray(this._rayOrigin, this._rayDir);
  private _cameraBaseFov = 68;

  constructor(physics: Physics) {
    this.physics = physics;
  }

  /** Start the download before anything else is ready, then hand it to load(). tools/slim-character.mjs made the file. */
  static fetchModel(onBytes?: (loaded: number) => void): Promise<GLTF> {
    return new GLTFLoader().loadAsync('assets/character.glb', (e) => onBytes?.(e.loaded));
  }

  async load(model: Promise<GLTF>): Promise<void> {
    const gltf = await model;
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
            m.color.setRGB(...REMIX.player.robeColor, THREE.SRGBColorSpace);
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
    const castClips: Record<CastAnim, string> = {
      cleave: 'Sword_Attack',
      fireball: 'Spell_Simple_Shoot',
      push: 'Push_Loop',
      meteor: 'Punch_Cross',
      zenith: 'Spell_Simple_Shoot',
      bolt: 'Spell_Simple_Shoot',
      blackhole: 'Spell_Simple_Shoot',
    };
    for (const [k, name] of Object.entries(castClips) as [CastAnim, string][]) {
      const [, up] = split(clip(name));
      const a = this.mixer.clipAction(up);
      a.setLoop(THREE.LoopOnce, 1);
      a.clampWhenFinished = true;
      this.castActions.set(k, a);
    }
    {
      const [, up] = split(clip('Spell_Simple_Idle_Loop'));
      this.chargeAction = this.mixer.clipAction(up);
      this.chargeAction.play();
      this.chargeAction.setEffectiveWeight(0);
    }
    {
      const [lo] = split(clip('Jump_Land'));
      this.landAction = this.mixer.clipAction(lo);
      this.landAction.setLoop(THREE.LoopOnce, 1);
      this.landAction.clampWhenFinished = false;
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
      const felt = new THREE.MeshStandardMaterial({ color: new THREE.Color().setRGB(...REMIX.player.hatColor, THREE.SRGBColorSpace), roughness: 0.85 });
      const band = new THREE.MeshStandardMaterial({ color: new THREE.Color().setRGB(...REMIX.player.hatBandColor, THREE.SRGBColorSpace), roughness: 0.4, metalness: 0.6 });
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
    // Stylized gnarled wizard staff in the right hand.
    const hand = this.bone(/DEF-hand\.?R$/) ?? this.bone(/hand.*R/);
    if (hand) {
      hand.getWorldScale(ws);
      const built = buildStylizedStaff();
      this.crystal = built.crystal;
      this.crystalMat = built.crystalMat;
      this.staffHalo = built.halo;
      this.staffHaloMat = built.haloMat;
      this.staffTip = built.tip;
      const staff = built.group;
      staff.scale.setScalar(1.02 / ws.x);
      // The hand bone's +y runs along the fingers; the staff points the other way, crystal up.
      staff.rotation.x = Math.PI;
      staff.position.set(0, 0.08 / ws.x, 0.02 / ws.x);
      hand.add(staff);
    }
    // Glowing golden levitation ring beneath the wizard's feet when casting Zenith.
    this.levitateRingMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(3.2, 2.2, 0.45),
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.levitateRing = new THREE.Mesh(new THREE.RingGeometry(0.65, 1.05, 32), this.levitateRingMat);
    this.levitateRing.rotation.x = -Math.PI / 2;
    this.levitateRing.position.y = 0.08;
    this.root.add(this.levitateRing);
  }

  private createBody(): void {
    const w = this.physics.world;
    this.body = w.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(this.position.x, this.position.y, this.position.z));
    this.collider = w.createCollider(RAPIER.ColliderDesc.capsule(HALF_HEIGHT, RADIUS), this.body);
    this.controller = w.createCharacterController(0.03);
    this.controller.enableAutostep(0.78, 0.18, true);
    this.controller.enableSnapToGround(0.5);
    this.controller.setMaxSlopeClimbAngle(THREE.MathUtils.degToRad(62));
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
    a.timeScale = kind === 'cleave' ? 1.65 : kind === 'push' ? 1.5 : 1.3;
    a.setEffectiveWeight(1);
    a.play();
    this.castAction = a;
    this.castUntil = this.time + a.getClip().duration / a.timeScale * 0.78;
    this.facing = this.yaw + Math.PI;
    this.staffGlowCol.setHex(SPELL_HEX[kind]);
    this.crystalMat.emissiveIntensity = 15;
    if (kind === 'zenith') {
      this.levitating = false;
      this.chargingZenith = false;
      this.featherFallUntil = this.time + 2.8;
    }
  }

  /** Levitate smoothly skyward while charging Zenith (0..1); release triggers cushioned feather-fall. */
  setZenithCharge(charge: number): void {
    const active = charge > 0.02;
    if (active && !this.levitating) {
      this.levitateHeight = Math.max(this.position.y, heightAt(this.position.x, this.position.z) + 1.5);
    } else if (!active && this.levitating) {
      this.featherFallUntil = Math.max(this.featherFallUntil, this.time + 2.6);
    }
    this.levitating = active;
    this.chargingZenith = active;
    if (active) {
      this.levitateHeight = heightAt(this.position.x, this.position.z) + 3.2 + charge * 13.5;
      this.staffGlowCol.setHex(SPELL_HEX.zenith);
    }
  }

  setStaffSpell(spell: SpellKind | null): void {
    if (spell) this.staffGlowCol.setHex(SPELL_HEX[spell]);
  }

  /** Launch the wizard upward/outward (e.g. giant bouncy fairy mushroom or Guardian slam). */
  launch(vel: THREE.Vector3, featherSec = 2.6): void {
    this.velocity.copy(vel);
    this.grounded = false;
    this.wasGrounded = false;
    if (featherSec > 0) this.featherFallUntil = Math.max(this.featherFallUntil, this.time + featherSec);
  }

  horizSpeed(): number {
    return Math.hypot(this.velocity.x, this.velocity.z);
  }

  /** World position spells come from in third person. */
  staffTipWorld(out = new THREE.Vector3()): THREE.Vector3 {
    return this.staffTip.getWorldPosition(out);
  }

  /** Last unadapted vertical base FOV computed by updateCamera(), for viewport resize synchronization. */
  cameraBaseFov(): number {
    return this._cameraBaseFov;
  }

  private feetInto(out: THREE.Vector3): THREE.Vector3 {
    return out.set(this.position.x, this.position.y - HALF_HEIGHT - RADIUS, this.position.z);
  }

  feet(out = new THREE.Vector3()): THREE.Vector3 {
    return this.feetInto(out);
  }

  update(dt: number, input: Input | null, lookEnabled: boolean): void {
    this.time += dt;
    if (input && lookEnabled) {
      this.yaw -= input.dx * 0.0024;
      this.pitch = clamp(this.pitch - input.dy * 0.0022, -1.25, 1.1);
    }

    // Wish direction from keys, relative to the camera yaw.
    const f = this._moveForward.set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    const r = this._moveRight.set(-f.z, 0, f.x);
    const wish = this._moveWish.set(0, 0, 0);
    if (input) {
      if (input.held('KeyW', 'ArrowUp')) wish.add(f);
      if (input.held('KeyS', 'ArrowDown')) wish.sub(f);
      if (input.held('KeyD', 'ArrowRight')) wish.add(r);
      if (input.held('KeyA', 'ArrowLeft')) wish.sub(r);
      this.yaw += this.handLook.yaw * dt;
      this.pitch = clamp(this.pitch + this.handLook.pitch * dt, -1.25, 1.1);
      wish.addScaledVector(f, this.handMove.forward).addScaledVector(r, this.handMove.strafe);
    }
    // Hand steering eases in and out, so tiny leftovers do not count as walking.
    const moving = wish.lengthSq() > 0.02;
    if (!moving) wish.set(0, 0, 0);
    else if (wish.lengthSq() > 1) wish.normalize();
    const run = input?.keys.has('ShiftLeft') || input?.keys.has('ShiftRight') || this.handMove.forward > 0.88;
    const strafeInput = (input?.held('KeyD', 'ArrowRight') ? 1 : 0) - (input?.held('KeyA', 'ArrowLeft') ? 1 : 0) + this.handMove.strafe;
    this.strafeRoll = this.reducedMotion?.matches ? 0 : damp(this.strafeRoll, -strafeInput * 0.022, 8, dt);
    const speed = this.levitating ? WALK * 1.15 : run ? RUN : WALK;
    const accel = this.grounded ? 14 : this.levitating ? 6 : 3.5;
    this.velocity.x = damp(this.velocity.x, wish.x * speed, accel, dt);
    this.velocity.z = damp(this.velocity.z, wish.z * speed, accel, dt);
    if (this.levitating) {
      const targetY = this.levitateHeight + Math.sin(this.time * 3.2) * 0.25;
      this.velocity.y = damp(this.velocity.y, (targetY - this.position.y) * 3.8, 6, dt);
      this.grounded = false;
    } else if (this.grounded) {
      this.velocity.y = -2;
      if (input?.wasPressed('Space')) { this.velocity.y = JUMP; this.grounded = false; }
    } else {
      const g = (this.time < this.featherFallUntil ? GRAVITY * 0.34 : GRAVITY) * this.gravityScale;
      this.velocity.y = Math.max(this.time < this.featherFallUntil ? -7.5 : -45, this.velocity.y - g * dt);
    }

    const desired = this._moveDesired.copy(this.velocity).multiplyScalar(dt);
    this.controller.computeColliderMovement(this.collider, desired, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS);
    const m = this.controller.computedMovement();
    this.position.x += m.x; this.position.y += m.y; this.position.z += m.z;
    // Auto-unstuck & prop-shove: if moving forward gets snagged on a resting prop, fence, or seam, knock props aside and smoothly clear!
    const wantH = Math.hypot(desired.x, desired.z);
    const gotH = Math.hypot(m.x, m.z);
    if (moving && wantH > 0.005 && gotH < wantH * 0.22) {
      this.onBump?.(this.position, wish);
      this.stuckTime += dt;
      if (this.stuckTime > 0.16) {
        // Gently slide over low obstructions / un-wedge from any fixed edge so the player NEVER gets stuck!
        const slide = Math.min(wantH, speed * dt * 0.72);
        this.position.x += wish.x * slide;
        this.position.z += wish.z * slide;
        const floorY = heightAt(this.position.x, this.position.z) + HALF_HEIGHT + RADIUS + 0.04;
        if (this.position.y < floorY) this.position.y = floorY;
      }
    } else {
      this.stuckTime = 0;
    }
    const minGroundY = heightAt(this.position.x, this.position.z) + HALF_HEIGHT + RADIUS - 0.15;
    if (this.position.y < minGroundY - 2) this.position.y = minGroundY + 0.35;
    this.body.setNextKinematicTranslation(this.position);
    this.grounded = !this.levitating && this.controller.computedGrounded();
    if (this.grounded && !this.wasGrounded) {
      this.landKick = 1;
      if (this.landAction) { this.landAction.reset().setEffectiveWeight(0.65).play(); }
    }
    this.wasGrounded = this.grounded;
    if (this.grounded && this.velocity.y > 0) this.velocity.y = 0;

    // Face where we move, or where we aim while casting / charging / in first person.
    const casting = this.time < this.castUntil;
    if (casting || this.chargingZenith || this.firstPerson) this.facing = this.yaw + Math.PI;
    else if (moving) this.facing = Math.atan2(wish.x, wish.z);
    const cur = this.root.rotation.y;
    let delta = this.facing - cur;
    delta = Math.atan2(Math.sin(delta), Math.cos(delta));
    this.root.rotation.y = cur + delta * (1 - Math.exp(-14 * dt));
    this.feetInto(this.root.position);

    this.animate(dt, moving, !!run, casting);
    this.crystalMat.color.lerp(this.staffGlowCol, 1 - Math.exp(-8 * dt));
    this.crystalMat.emissive.lerp(this.staffGlowCol, 1 - Math.exp(-8 * dt));
    this.crystalMat.emissiveIntensity = damp(this.crystalMat.emissiveIntensity, (this.chargingZenith ? 10 : 3.2) + Math.sin(this.time * 3.4) * 0.8, 5, dt);
    this.crystal.rotation.y += dt * (this.chargingZenith ? 9 : 2.2);
    if (this.staffHalo) {
      this.staffHalo.rotation.z += dt * (this.chargingZenith ? 7 : 1.8);
      this.staffHalo.rotation.x = Math.PI * 0.35 + Math.sin(this.time * 2) * 0.25;
      this.staffHaloMat.color.copy(this.crystalMat.emissive).multiplyScalar(2.6);
    }
    if (this.levitateRing) {
      const ringAlpha = damp(this.levitateRingMat.opacity, this.levitating ? 0.88 : this.time < this.featherFallUntil && !this.grounded ? 0.35 : 0, 7, dt);
      this.levitateRingMat.opacity = ringAlpha;
      this.levitateRing.visible = ringAlpha > 0.02;
      this.levitateRing.rotation.z += dt * 2.4;
      this.levitateRing.scale.setScalar(1 + Math.sin(this.time * 6) * 0.08);
    }
  }

  private animate(dt: number, moving: boolean, run: boolean, casting: boolean): void {
    const hs = Math.hypot(this.velocity.x, this.velocity.z);
    let active: Loco = 'walk';
    if (!this.grounded) active = 'air';
    else if (!moving && hs < 0.6) active = 'idle';
    else if (run && hs > 6) active = 'sprint';
    else if (hs > 3.2) active = 'jog';
    this.castWeight = damp(this.castWeight, casting ? 1 : 0, casting ? 22 : 7, dt);
    this.chargeWeight = damp(this.chargeWeight, this.chargingZenith && !casting ? 1 : 0, 10, dt);
    const upperOverride = Math.min(1, this.castWeight + this.chargeWeight);
    for (const [k, pair] of this.loco) {
      pair.weight = damp(pair.weight, k === active ? 1 : 0, 10, dt);
      pair.lower.setEffectiveWeight(pair.weight);
      pair.upper.setEffectiveWeight(pair.weight * (1 - upperOverride));
    }
    if (this.castAction) this.castAction.setEffectiveWeight(this.castWeight);
    if (this.chargeAction) this.chargeAction.setEffectiveWeight(this.chargeWeight * (1 - this.castWeight));
    this.mixer.update(dt);
  }

  /** Place the camera: shoulder view, first person, or anywhere between. */
  updateCamera(camera: THREE.PerspectiveCamera, dt: number, shakeOffset: THREE.Vector3, shakeRot: THREE.Euler, fovKick: number): number {
    const v = this.view.update(dt);
    const t = clamp(v, 0, 1);
    const hs = Math.hypot(this.velocity.x, this.velocity.z);
    this.bob += dt * (this.grounded ? hs * 1.7 : 0);
    this.landKick = damp(this.landKick, 0, 8, dt);
    const cosPitch = Math.cos(this.pitch);
    const sinYaw = Math.sin(this.yaw);
    const cosYaw = Math.cos(this.yaw);
    const dir = this._camDir.set(-sinYaw * cosPitch, Math.sin(this.pitch), -cosYaw * cosPitch);
    const right = this._camRight.set(cosYaw, 0, -sinYaw);

    const eye = this.feetInto(this._camEye);
    eye.y += 1.64 + Math.sin(this.bob) * 0.035 * t * Math.min(1, hs / 4) - this.landKick * 0.12 * t;
    eye.addScaledVector(right, Math.cos(this.bob * 0.5) * 0.03 * t * Math.min(1, hs / 4));
    eye.addScaledVector(dir, 0.12 * t);

    const pivot = this.feetInto(this._camPivot);
    pivot.y += 1.62;
    pivot.addScaledVector(right, this.levitating ? 0.25 : 0.6);
    // Pull back dramatically in third person during Zenith levitation so the blazing sun frames the scene!
    let dist = this.levitating ? 6.8 : 4.3;
    this._rayOrigin.x = pivot.x;
    this._rayOrigin.y = pivot.y;
    this._rayOrigin.z = pivot.z;
    this._rayDir.x = -dir.x;
    this._rayDir.y = -dir.y;
    this._rayDir.z = -dir.z;
    const hit = this.physics.world.castRay(this._camRay, dist + 0.3, true, RAPIER.QueryFilterFlags.EXCLUDE_DYNAMIC | RAPIER.QueryFilterFlags.EXCLUDE_KINEMATIC);
    if (hit) dist = Math.max(0.8, hit.timeOfImpact - 0.3);
    this.camDist.target = dist;
    if (this.camDist.value > dist) this.camDist.value = dist;
    const d = this.camDist.update(dt);
    const third = this._camThird.copy(pivot).addScaledVector(dir, -d);
    // Looking up swings the camera down behind the player: keep it above the meadow, not in among the blades.
    third.y = Math.max(third.y, heightAt(third.x, third.z) + CAMERA_CLEARANCE);

    camera.position.lerpVectors(third, eye, t).add(shakeOffset);
    this._camEuler.set(this.pitch + shakeRot.x, this.yaw + shakeRot.y, shakeRot.z + this.strafeRoll * t, 'YXZ');
    camera.quaternion.setFromEuler(this._camEuler);
    // Measure horizontal distance actually covered so a blocked player settles back to rest.
    const distance = Math.hypot(this.position.x - this.lastCameraSubject.x, this.position.z - this.lastCameraSubject.z);
    this.lastCameraSubject.copy(this.position);
    const speed = dt > 0 && distance < RUN * dt * 1.5 ? distance / dt : 0;
    const travel = THREE.MathUtils.smoothstep(speed, 0.5, RUN);
    this.travelLens = this.reducedMotion?.matches ? 0 : damp(this.travelLens, travel, travel > this.travelLens ? 3.5 : 5.5, dt);
    const baseFov = 68 + t * 6 + this.travelLens * (3.8 + t) + fovKick * 14;
    this._cameraBaseFov = baseFov;
    const nextFov = fitPortraitFov(baseFov, camera.aspect);
    if (Math.abs(camera.fov - nextFov) > 1e-4) {
      camera.fov = nextFov;
      camera.updateProjectionMatrix();
    }

    // Hide the body once the camera is inside the head.
    if (this.model) this.model.visible = t < 0.55;
    void this.headBone;
    return this.travelLens;
  }
}
