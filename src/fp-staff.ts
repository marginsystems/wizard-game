import * as THREE from 'three';
import type { SpellKind } from './hand/gestures.ts';
import { clamp, damp, Spring } from './util.ts';
import { cloneSharedTexture, sharedPicture } from './downloads.ts';

const SPELL_GLOW: Record<SpellKind | 'idle', THREE.Color> = {
  idle: new THREE.Color(0.55, 0.88, 1.0),
  cleave: new THREE.Color(0.45, 0.92, 1.0),
  fireball: new THREE.Color(1.0, 0.48, 0.14),
  push: new THREE.Color(0.75, 0.55, 1.0),
  meteor: new THREE.Color(1.0, 0.72, 0.22),
  zenith: new THREE.Color(1.0, 0.88, 0.28),
  bolt: new THREE.Color(0.58, 0.88, 1.0),
  blackhole: new THREE.Color(0.76, 0.36, 1.0),
};

let sharedBarkTex: THREE.Texture | null = null;
let sharedBarkSource: THREE.Texture['source'] | null = null;
function getBarkTexture(): THREE.Texture {
  const base = sharedPicture('Bark_TwistedTree');
  if (base && (!sharedBarkTex || sharedBarkSource !== base.source)) {
    sharedBarkTex = cloneSharedTexture('Bark_TwistedTree', 'assets/nature/Bark_TwistedTree.webp', 2, 6);
    sharedBarkSource = base.source;
  } else if (!sharedBarkTex) {
    sharedBarkTex = cloneSharedTexture('Bark_TwistedTree', 'assets/nature/Bark_TwistedTree.webp', 2, 6);
    sharedBarkSource = null;
  }
  return sharedBarkTex;
}

/**
 * High-detail gnarled wooden wizard staff with real bark grain texture, ornate gold filigree
 * claw cradle, braided leather grip, and a crisp faceted prism crystal.
 */
export function buildStylizedStaff(): { group: THREE.Group; crystal: THREE.Mesh; crystalMat: THREE.MeshStandardMaterial; halo: THREE.Mesh; haloMat: THREE.MeshBasicMaterial; tip: THREE.Object3D } {
  const group = new THREE.Group();
  const barkTex = getBarkTexture();

  const woodMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color().setRGB(0.62, 0.46, 0.34, THREE.SRGBColorSpace),
    map: barkTex,
    bumpMap: barkTex,
    bumpScale: 0.028,
    roughness: 0.84,
    metalness: 0.04,
  });
  const barkDarkMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color().setRGB(0.38, 0.26, 0.18, THREE.SRGBColorSpace),
    map: barkTex,
    bumpMap: barkTex,
    bumpScale: 0.02,
    roughness: 0.90,
  });
  const leatherMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color().setRGB(0.24, 0.13, 0.28, THREE.SRGBColorSpace),
    roughness: 0.72,
    metalness: 0.08,
  });
  const goldMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color().setRGB(0.94, 0.76, 0.36, THREE.SRGBColorSpace),
    roughness: 0.26,
    metalness: 0.84,
  });

  // Main gnarled shaft curving into a graceful spiral crook cradling the crystal (smooth 20-seg cross-section).
  const shaftCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0.0, -0.78, 0.0),
    new THREE.Vector3(0.015, -0.32, 0.01),
    new THREE.Vector3(-0.012, 0.12, -0.015),
    new THREE.Vector3(0.018, 0.48, 0.01),
    new THREE.Vector3(-0.02, 0.72, 0.025),
    new THREE.Vector3(-0.11, 0.87, 0.01),
    new THREE.Vector3(-0.13, 1.03, -0.01),
    new THREE.Vector3(-0.03, 1.15, -0.015),
    new THREE.Vector3(0.095, 1.11, 0.0),
    new THREE.Vector3(0.115, 0.99, 0.015),
  ]);
  const radialSegs = 18;
  const shaftGeo = new THREE.TubeGeometry(shaftCurve, 52, 0.036, radialSegs, false);
  // Taper radius gently from thicker carved base to slender spiral tip with organic wood ridges.
  const pos = shaftGeo.attributes['position'] as THREE.BufferAttribute;
  const center = new THREE.Vector3();
  const v = new THREE.Vector3();
  for (let i = 0; i <= 52; i++) {
    const t = i / 52;
    shaftCurve.getPointAt(t, center);
    const scale = t < 0.65 ? 1.16 - t * 0.18 : 1.04 - (t - 0.65) * 1.38;
    for (let j = 0; j <= radialSegs; j++) {
      const idx = i * (radialSegs + 1) + j;
      const ridge = 1 + 0.055 * Math.sin(j * 3 + t * 14);
      v.fromBufferAttribute(pos, idx).sub(center).multiplyScalar(Math.max(0.36, scale) * ridge).add(center);
      pos.setXYZ(idx, v.x, v.y, v.z);
    }
  }
  shaftGeo.computeVertexNormals();
  const shaft = new THREE.Mesh(shaftGeo, woodMat);
  shaft.castShadow = true;
  group.add(shaft);

  // Two intertwined wooden root-tendrils & gilded vine wrap cradling the gem!
  const twigCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-0.015, 0.66, 0.02),
    new THREE.Vector3(0.068, 0.78, 0.042),
    new THREE.Vector3(0.095, 0.90, 0.02),
  ]);
  group.add(new THREE.Mesh(new THREE.TubeGeometry(twigCurve, 18, 0.012, 10, false), barkDarkMat));
  const twigCurve2 = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0.012, 0.64, -0.022),
    new THREE.Vector3(-0.065, 0.79, -0.045),
    new THREE.Vector3(-0.088, 0.93, -0.015),
  ]);
  group.add(new THREE.Mesh(new THREE.TubeGeometry(twigCurve2, 18, 0.010, 10, false), barkDarkMat));

  // Braided leather grip + stacked ornamental gold collars & pommel cap.
  const grip = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.037, 0.26, 20), leatherMat);
  grip.position.set(0.0, 0.1, -0.005);
  group.add(grip);
  for (let i = 0; i < 5; i++) {
    const strap = new THREE.Mesh(new THREE.TorusGeometry(0.037, 0.0045, 8, 24), goldMat);
    strap.rotation.set(Math.PI / 2 + 0.18, 0, i * 0.5);
    strap.position.set(0, -0.01 + i * 0.055, -0.005);
    group.add(strap);
  }
  for (const y of [-0.03, 0.23, 0.63, 0.72]) {
    const ring = new THREE.Mesh(new THREE.TorusGeometry(y > 0.6 ? 0.038 : 0.036, 0.0075, 10, 24), goldMat);
    ring.rotation.x = Math.PI / 2;
    ring.position.set(0, y, 0);
    group.add(ring);
  }

  // Floating faceted prism crystal inside the crook (balanced emissive so facets stay razor-sharp — zero whiteout!).
  const tip = new THREE.Object3D();
  tip.position.set(-0.01, 0.99, 0.0);
  group.add(tip);

  // Delicate ornate gilded cradle ring beneath the crystal.
  const cradleRing = new THREE.Mesh(new THREE.TorusGeometry(0.056, 0.0055, 8, 28), goldMat);
  cradleRing.rotation.x = Math.PI / 2;
  cradleRing.position.set(-0.01, 0.87, 0);
  group.add(cradleRing);

  const crystalMat = new THREE.MeshStandardMaterial({
    color: 0x2298e8,
    emissive: 0x1068c8,
    emissiveIntensity: 0.48,
    roughness: 0.08,
    metalness: 0.36,
    flatShading: true,
  });
  const crystal = new THREE.Mesh(new THREE.OctahedronGeometry(0.068, 1), crystalMat);
  crystal.scale.set(0.84, 1.48, 0.84);
  crystal.position.copy(tip.position);
  group.add(crystal);

  // Subtle luminous inner gem heart (deep sapphire-cyan tint so facets read razor-sharp!).
  const core = new THREE.Mesh(
    new THREE.OctahedronGeometry(0.028, 0),
    new THREE.MeshBasicMaterial({ color: 0x46b8f5 }),
  );
  core.scale.set(0.82, 1.35, 0.82);
  crystal.add(core);

  // Thin crisp gilded arcane astrolabe halo orbiting the crystal.
  const haloMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(0.55, 1.15, 1.65),
    transparent: true,
    opacity: 0.55,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const halo = new THREE.Mesh(new THREE.RingGeometry(0.095, 0.106, 40), haloMat);
  halo.position.copy(tip.position);
  group.add(halo);

  return { group, crystal, crystalMat, halo, haloMat, tip };
}

/**
 * First-person wizard staff attached to the camera with spring-damped bob,
 * turn sway, landing weight, charge energy, and per-spell cast animations.
 */
export class FirstPersonStaff {
  readonly root = new THREE.Group();
  private pivot = new THREE.Group();
  private crystal: THREE.Mesh;
  private crystalMat: THREE.MeshStandardMaterial;
  private halo: THREE.Mesh;
  private haloMat: THREE.MeshBasicMaterial;
  private tip: THREE.Object3D;

  private showSpring = new Spring(0, 140, 20);
  private swayX = 0;
  private swayY = 0;
  private lastYaw = 0;
  private lastPitch = 0;
  private time = 0;
  private bob = 0;

  private castSpell: SpellKind | null = null;
  private castT = 1;
  private castDur = 0.4;
  private slashDir = new THREE.Vector2(1, 0);
  private glowCol = new THREE.Color().copy(SPELL_GLOW.idle);

  constructor(camera: THREE.Camera) {
    const built = buildStylizedStaff();
    this.crystal = built.crystal;
    this.crystalMat = built.crystalMat;
    this.halo = built.halo;
    this.haloMat = built.haloMat;
    this.tip = built.tip;

    // Orient nicely in lower-right foreground like Small Magic!
    built.group.scale.setScalar(0.56);
    built.group.position.set(0, -0.34, 0);
    built.group.rotation.set(0.18, -0.25, 0.12);
    built.group.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        o.castShadow = false;
        o.receiveShadow = false;
        o.frustumCulled = false;
      }
    });
    this.pivot.add(built.group);
    this.root.add(this.pivot);

    this.root.visible = false;
    camera.add(this.root);
  }

  triggerCast(spell: SpellKind, screenDir?: { x: number; y: number }): void {
    this.castSpell = spell;
    this.castT = 0;
    this.castDur = spell === 'cleave' ? 0.36 : spell === 'meteor' ? 0.55 : spell === 'zenith' ? 0.65 : 0.42;
    if (screenDir) {
      const l = Math.hypot(screenDir.x, screenDir.y) || 1;
      this.slashDir.set(screenDir.x / l, screenDir.y / l);
    }
    this.crystalMat.emissiveIntensity = 4.2;
  }

  tipWorld(out = new THREE.Vector3()): THREE.Vector3 {
    this.root.updateMatrixWorld(true);
    return this.tip.getWorldPosition(out);
  }

  update(
    dt: number,
    show: boolean,
    yaw: number,
    pitch: number,
    moveSpeed: number,
    grounded: boolean,
    landKick: number,
    readySpell: SpellKind | null,
    charge: number,
    drawingCut: boolean,
    zenithCharge: number,
  ): void {
    this.time += dt;
    this.showSpring.target = show ? 1 : 0;
    const vis = clamp(this.showSpring.update(dt), 0, 1);
    this.root.visible = vis > 0.02;
    if (!this.root.visible) {
      this.lastYaw = yaw;
      this.lastPitch = pitch;
      return;
    }

    // Turn inertia sway.
    let dyaw = yaw - this.lastYaw;
    dyaw = Math.atan2(Math.sin(dyaw), Math.cos(dyaw));
    const dpitch = pitch - this.lastPitch;
    this.lastYaw = yaw;
    this.lastPitch = pitch;
    this.swayX = damp(this.swayX, clamp(dyaw * 4.5, -0.14, 0.14), 10, dt);
    this.swayY = damp(this.swayY, clamp(dpitch * 3.5, -0.1, 0.1), 10, dt);

    // Footstep bob.
    const speedNorm = clamp(moveSpeed / 7.5, 0, 1);
    this.bob += dt * (grounded ? 5.5 + speedNorm * 6.5 : 1.5);
    const bobX = Math.cos(this.bob * 0.5) * 0.022 * speedNorm;
    const bobY = Math.abs(Math.sin(this.bob * 0.5)) * -0.024 * speedNorm + Math.sin(this.time * 2.1) * 0.006;

    // Base first-person rest pose (right side of screen, crystal & crook prominently framed like Small Magic).
    let px = 0.44 + bobX + this.swayX;
    let py = -0.22 + bobY - this.swayY - landKick * 0.075 - (1 - vis) * 0.42;
    let pz = -0.68;
    let rx = 0.06 - this.swayY * 0.7;
    let ry = -0.1 + this.swayX * 0.8;
    let rz = 0.12 - this.swayX * 0.6;

    // Drawing a precision Cleave cut: pull staff slightly right & energized.
    if (drawingCut) {
      px += 0.06;
      py += 0.04;
      pz += 0.06;
      rz -= 0.25;
      rx += 0.12;
    }

    // Charging Zenith: lift staff triumphantly toward center-top as the sun grows!
    if (zenithCharge > 0.01) {
      const zc = clamp(zenithCharge, 0, 1);
      const ease = 1 - (1 - zc) * (1 - zc);
      const vib = Math.sin(this.time * 55) * 0.008 * zc;
      px = THREE.MathUtils.lerp(px, 0.22, ease) + vib;
      py = THREE.MathUtils.lerp(py, -0.02, ease) + Math.cos(this.time * 48) * 0.008 * zc;
      pz = THREE.MathUtils.lerp(pz, -0.74, ease);
      rx = THREE.MathUtils.lerp(rx, -0.28, ease);
      rz = THREE.MathUtils.lerp(rz, 0.02, ease);
    }

    // Active cast animation curves.
    if (this.castSpell && this.castT < 1) {
      this.castT = Math.min(1, this.castT + dt / this.castDur);
      const k = this.castT;
      const snap = Math.sin(Math.min(1, k * 2.4) * Math.PI);
      const recoil = Math.sin(k * Math.PI) * Math.exp(-k * 2.2);
      if (this.castSpell === 'cleave') {
        // Dramatic diagonal slash sweep across screen!
        const sweep = k < 0.28 ? -k / 0.28 : -1 + ((k - 0.28) / 0.72) * 2.2;
        const env = Math.sin(k * Math.PI);
        px += this.slashDir.x * sweep * 0.28 * env;
        py -= this.slashDir.y * sweep * 0.18 * env;
        pz -= 0.16 * snap;
        rz += -this.slashDir.x * sweep * 0.95 * env;
        rx -= 0.35 * snap;
      } else if (this.castSpell === 'fireball') {
        pz -= 0.22 * recoil;
        py += 0.05 * recoil;
        rx -= 0.32 * recoil;
      } else if (this.castSpell === 'push') {
        px -= 0.14 * recoil;
        pz -= 0.26 * recoil;
        ry += 0.45 * recoil;
        rx -= 0.24 * recoil;
      } else if (this.castSpell === 'meteor') {
        const hoist = k < 0.35 ? k / 0.35 : 1 - (k - 0.35) / 0.65;
        const slam = k > 0.35 ? Math.sin(((k - 0.35) / 0.65) * Math.PI) : 0;
        py += hoist * 0.18 - slam * 0.22;
        pz -= slam * 0.16;
        rx += hoist * 0.35 - slam * 0.65;
      } else if (this.castSpell === 'zenith') {
        pz -= 0.26 * recoil;
        py -= 0.12 * recoil;
        rx -= 0.55 * recoil;
      } else if (this.castSpell === 'bolt') {
        // Snappy forward electric jab with high-frequency spark shudder!
        const jitter = Math.sin(this.time * 90) * 0.015 * (1 - k);
        px += jitter;
        py += 0.06 * recoil + jitter * 0.6;
        pz -= 0.24 * recoil;
        rx -= 0.4 * recoil;
      } else if (this.castSpell === 'blackhole') {
        // Hypnotic circular staff twirl as the event horizon tears open!
        const env = Math.sin(k * Math.PI);
        px += Math.cos(k * Math.PI * 2) * 0.14 * env;
        py += Math.sin(k * Math.PI * 2) * 0.12 * env;
        pz -= 0.18 * env;
        rz += Math.sin(k * Math.PI * 2) * 0.55 * env;
      }
      if (this.castT >= 1) this.castSpell = null;
    }

    this.pivot.position.set(px, py, pz);
    this.pivot.rotation.set(rx, ry, rz);

    // Crystal glow color & lively spin (crisp vibrant facets without clipping to flat white!).
    const activeKey: SpellKind | 'idle' = zenithCharge > 0.02 ? 'zenith' : drawingCut ? 'cleave' : this.castSpell ?? readySpell ?? 'idle';
    this.glowCol.lerp(SPELL_GLOW[activeKey], 1 - Math.exp(-9 * dt));
    const energy = Math.max(charge, zenithCharge, drawingCut ? 0.8 : 0);
    this.crystalMat.color.copy(this.glowCol).multiplyScalar(0.68);
    this.crystalMat.emissive.copy(this.glowCol);
    this.crystalMat.emissiveIntensity = damp(
      this.crystalMat.emissiveIntensity,
      0.46 + energy * 1.35 + Math.sin(this.time * 4) * 0.12,
      7,
      dt,
    );
    this.crystal.rotation.y += dt * (2.2 + energy * 10);
    this.crystal.rotation.x = Math.sin(this.time * 2.5) * 0.12;
    this.crystal.position.y = this.tip.position.y + Math.sin(this.time * 3.2) * 0.014;

    this.haloMat.color.copy(this.glowCol).multiplyScalar(1.05 + energy * 1.35);
    this.haloMat.opacity = 0.36 + energy * 0.42;
    this.halo.rotation.z += dt * (1.8 + energy * 8);
    this.halo.rotation.x = Math.PI * 0.36 + Math.sin(this.time * 1.9) * 0.25;
    this.halo.scale.setScalar(1 + energy * 0.55 + Math.sin(this.time * 6) * 0.05);
  }
}
