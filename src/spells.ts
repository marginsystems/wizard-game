import * as THREE from 'three';
import { RAPIER, type Physics } from './physics.ts';
import type { Destructibles, Prop } from './destructibles.ts';
import type { Chunk, Chunks } from './chunks.ts';
import type { Effects } from './fx/effects.ts';
import { randomInSphere } from './fx/effects.ts';
import type { Sfx } from './audio.ts';
import type { SpellKind } from './hand/gestures.ts';
import { heightAt, STREAM_HALF_WIDTH, streamInfo } from './world/terrain.ts';
import { type Kit, piece } from './world/kit.ts';
import { partsOf, shatterParts } from './slice.ts';
import { REMIX } from './remix.config.ts';

/**
 * The four spells. Each one is a moving effect that queries the physics world
 * as it travels, so props break where the effect actually reaches them.
 */

export interface CastRequest {
  spell: SpellKind;
  origin: THREE.Vector3;
  /** Normalised aim direction from the camera. */
  aim: THREE.Vector3;
  /** Point the crosshair is on (or far along the aim). */
  target: THREE.Vector3;
  camRight: THREE.Vector3;
  camUp: THREE.Vector3;
  /** Screen-space direction of the gesture (x right, y down). */
  screenDir: { x: number; y: number };
  power: number;
  /** The camera position. */
  eye: THREE.Vector3;
  /**
   * The cut a swipe draws: the plane through the eye that projects to the
   * swipe's line on screen, the view ray through the hand, and the swipe
   * direction in the world.
   */
  cut: { plane: THREE.Plane; ray: THREE.Vector3; along: THREE.Vector3 };
}

interface Active { update(dt: number): boolean }

const tmp = new THREE.Vector3();
const tmp2 = new THREE.Vector3();
/** Milliseconds one blast may spend shattering loose rubble (see breakChunks). */
const RUBBLE_BREAK_BUDGET_MS = 6;
/**
 * Carving a building (six exact cuts through ~30k vertices, then the pieces' hulls) takes ~10 ms,
 * and a Zenith carves up to six at once: an 85 ms frame. Carves past this budget wait for the next
 * frames, a frame's budget at a time; the blast's hit-stop covers the few frames that takes.
 */
const CARVE_BUDGET_MS = 10;

export const SPELL_INFO: Record<SpellKind, { name: string; colour: string; cooldown: number }> = REMIX.spells;

const ACCRETION_FRAG = /* glsl */ `
  uniform float uTime;
  uniform float uAlpha;
  varying vec2 vUv;
  void main() {
    vec2 p = (vUv - 0.5) * 2.0;
    float r = length(p);
    if (r < 0.34 || r > 1.0) discard;
    float ang = atan(p.y, p.x);
    float swirl1 = sin(ang * 4.0 - r * 14.0 + uTime * 5.2) * 0.5 + 0.5;
    float swirl2 = sin(ang * 9.0 + r * 22.0 - uTime * 7.8) * 0.5 + 0.5;
    float ring = smoothstep(0.34, 0.44, r) * smoothstep(1.0, 0.55, r);
    float photonRing = smoothstep(0.055, 0.0, abs(r - 0.41));
    vec3 outerCol = mix(vec3(0.42, 0.14, 1.45), vec3(0.18, 0.85, 1.65), swirl1);
    vec3 innerCol = vec3(2.8, 1.35, 3.6);
    vec3 col = mix(outerCol, innerCol, photonRing * 0.85 + swirl2 * 0.35);
    col += vec3(3.4, 2.2, 4.2) * photonRing * 0.9;
    float a = (ring * (0.45 + 0.55 * swirl1) + photonRing) * uAlpha;
    gl_FragColor = vec4(col, clamp(a, 0.0, 1.0));
  }
`;

const SOLAR_VERT = /* glsl */ `
  uniform float uTime;
  uniform float uDisplace;
  varying vec3 vNormalW;
  varying vec3 vPosL;
  varying vec3 vViewDir;
  float hash(vec3 p) {
    p = fract(p * 0.3183099 + 0.1);
    p *= 17.0;
    return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
  }
  float noise(vec3 x) {
    vec3 i = floor(x), f = fract(x);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(mix(hash(i + vec3(0,0,0)), hash(i + vec3(1,0,0)), f.x),
          mix(hash(i + vec3(0,1,0)), hash(i + vec3(1,1,0)), f.x), f.y),
      mix(mix(hash(i + vec3(0,0,1)), hash(i + vec3(1,0,1)), f.x),
          mix(hash(i + vec3(0,1,1)), hash(i + vec3(1,1,1)), f.x), f.y), f.z);
  }
  void main() {
    float n = noise(position * 2.8 + vec3(uTime * 1.4, -uTime * 1.1, uTime * 0.9));
    vec3 displaced = position + normal * (n - 0.5) * uDisplace;
    vPosL = displaced;
    vec4 wp = modelMatrix * vec4(displaced, 1.0);
    vNormalW = normalize(mat3(modelMatrix) * normal);
    vViewDir = normalize(cameraPosition - wp.xyz);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const SOLAR_FRAG = /* glsl */ `
  uniform float uTime;
  uniform float uIntensity;
  varying vec3 vNormalW;
  varying vec3 vPosL;
  varying vec3 vViewDir;
  float hash(vec3 p) {
    p = fract(p * 0.3183099 + 0.1);
    p *= 17.0;
    return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
  }
  float noise(vec3 x) {
    vec3 i = floor(x), f = fract(x);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(mix(hash(i + vec3(0,0,0)), hash(i + vec3(1,0,0)), f.x),
          mix(hash(i + vec3(0,1,0)), hash(i + vec3(1,1,0)), f.x), f.y),
      mix(mix(hash(i + vec3(0,0,1)), hash(i + vec3(1,0,1)), f.x),
          mix(hash(i + vec3(0,1,1)), hash(i + vec3(1,1,1)), f.x), f.y), f.z);
  }
  float fbm(vec3 p) {
    float v = 0.0, a = 0.5;
    for (int i = 0; i < 4; i++) { v += a * noise(p); p = p * 2.05 + vec3(1.7, -2.3, 1.1); a *= 0.5; }
    return v;
  }
  void main() {
    vec3 q = normalize(vPosL) * 3.8;
    float f = fbm(q + vec3(uTime * 0.9, -uTime * 1.2, uTime * 0.7));
    float f2 = fbm(q * 2.4 - vec3(uTime * 1.6, uTime * 0.9, -uTime * 1.2) + f * 2.1);
    float heat = clamp(f * 0.45 + f2 * 0.75, 0.0, 1.0);
    float fres = pow(max(1.0 - max(dot(normalize(vNormalW), normalize(vViewDir)), 0.0), 0.0), 2.5);
    vec3 darkMagma = vec3(0.85, 0.06, 0.01);
    vec3 deepOrange = vec3(2.4, 0.48, 0.02);
    vec3 blazingGold = vec3(4.2, 2.25, 0.28);
    vec3 col = mix(darkMagma, deepOrange, smoothstep(0.24, 0.56, heat));
    col = mix(col, blazingGold, smoothstep(0.56, 0.86, heat) + fres * 0.48);
    gl_FragColor = vec4(col * uIntensity, 1.0);
  }
`;

function createSolarMaterial(displace = 0.09, intensity = 1.0): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: SOLAR_VERT,
    fragmentShader: SOLAR_FRAG,
    uniforms: {
      uTime: { value: 0 },
      uDisplace: { value: displace },
      uIntensity: { value: intensity },
    },
  });
}

const SLASH_FRAG = /* glsl */ `
  uniform vec3 uColour;
  uniform float uAlpha;
  varying vec2 vUv;
  void main() {
    // u runs along the arc (0 = tail, 1 = leading edge), v across it.
    float edge = smoothstep(0.0, 0.25, vUv.y) * smoothstep(1.0, 0.55, vUv.y);
    float core = smoothstep(0.55, 0.95, vUv.y) * smoothstep(1.0, 0.9, vUv.y);
    float along = smoothstep(0.0, 0.5, vUv.x) * smoothstep(1.0, 0.86, vUv.x);
    vec3 c = uColour * (edge * 0.9) + vec3(1.0) * core * 2.2;
    gl_FragColor = vec4(c, (edge * 0.7 + core) * along * uAlpha);
  }
`;
const SLASH_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
`;

function slashArcMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: SLASH_VERT, fragmentShader: SLASH_FRAG,
    uniforms: { uColour: { value: new THREE.Color(0.45, 1.55, 3.3) }, uAlpha: { value: 1 } },
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
  });
}

const CLEFT_FRAG = /* glsl */ `
          uniform float uAlpha;
          varying vec2 vUv;
          void main() {
            float across = 1.0 - abs(vUv.y - 0.5) * 2.0;
            float along = sin(vUv.x * 3.14159265);
            float core = pow(max(0.0, across), 3.0) * along;
            vec3 c = mix(vec3(0.35, 1.35, 3.2), vec3(2.2, 2.8, 3.4), core);
            gl_FragColor = vec4(c, pow(max(0.0, across), 1.35) * along * uAlpha);
          }`;

function cleftMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: SLASH_VERT,
    fragmentShader: CLEFT_FRAG,
    uniforms: { uAlpha: { value: 1 } },
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
  });
}

const SLASH_LINE_FRAG = /* glsl */ `
        uniform float uReveal;
        uniform float uAlpha;
        varying vec2 vUv;
        void main() {
          float across = 1.0 - abs(vUv.y - 0.5) * 2.0;
          float head = smoothstep(uReveal, uReveal - 0.08, vUv.x);
          float tail = smoothstep(0.0, 0.35, vUv.x);
          vec3 c = mix(vec3(0.5, 1.2, 3.0), vec3(3.0), pow(across, 3.0));
          gl_FragColor = vec4(c, across * head * tail * uAlpha);
        }`;

function slashLineMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: SLASH_VERT,
    fragmentShader: SLASH_LINE_FRAG,
    uniforms: { uReveal: { value: 0 }, uAlpha: { value: 1 } },
    transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
  });
}

function holeCoreMaterial(): THREE.MeshBasicMaterial {
  return new THREE.MeshBasicMaterial({ color: 0x000000, fog: false });
}

function holeRimMaterial(): THREE.MeshBasicMaterial {
  return new THREE.MeshBasicMaterial({
    color: new THREE.Color(2.4, 1.1, 4.4),
    transparent: true,
    opacity: 0.42,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    fog: false,
    side: THREE.BackSide,
  });
}

function accretionMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: SLASH_VERT,
    fragmentShader: ACCRETION_FRAG,
    uniforms: { uTime: { value: 0 }, uAlpha: { value: 1 } },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
  });
}

function arcGeometry(inner: number, outer: number, sweep: number, segments = 40): THREE.BufferGeometry {
  const pos: number[] = [], uv: number[] = [], idx: number[] = [];
  for (let i = 0; i <= segments; i++) {
    const u = i / segments, a = -sweep / 2 + sweep * u;
    // Crescent: thicker in the middle.
    const thick = Math.sin(u * Math.PI);
    const ri = outer - (outer - inner) * (0.25 + 0.75 * thick);
    pos.push(Math.cos(a) * ri, Math.sin(a) * ri, 0, Math.cos(a) * outer, Math.sin(a) * outer, 0);
    uv.push(u, 0, u, 1);
    if (i < segments) { const b = i * 2; idx.push(b, b + 1, b + 2, b + 1, b + 3, b + 2); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  return g;
}

export class Spells {
  /** Digs a crater into the ground (set by the game). */
  onCrater: ((x: number, z: number, r: number, depth: number) => void) | null = null;
  /** Carves an earth-rending Cleave trench directly through the ground along segment A->B. */
  onSlash: ((ax: number, az: number, bx: number, bz: number, width: number, depth: number) => void) | null = null;
  /** Fired when the player pushes Force Push through a Black Hole or walks into it -> warp to another planet! */
  onBlackHoleWarp: ((pos: THREE.Vector3, swallowed: number) => void) | null = null;
  private active: Active[] = [];
  /** Building carves waiting for a frame with budget left (see CARVE_BUDGET_MS). */
  private carves: (() => void)[] = [];
  /** Buildings that already have a queued carve, so a second blast doesn't queue a second one for them. */
  private carvePending = new Set<Chunk>();
  /** Milliseconds spent carving buildings this frame, across every blast (reset in update). */
  private carveSpentMs = 0;
  private arc = arcGeometry(2.1, 3.3, Math.PI * 0.95);
  private meteorRock: THREE.Object3D;
  private activeHole: { pos: THREE.Vector3; swallowed: number; triggerWarp(): void; close(): void } | null = null;

  // Live Zenith charge visuals (blazing sun overhead + rotating golden ground sigil).
  private previewSun: THREE.Mesh;
  private previewSunMat: THREE.ShaderMaterial;
  private previewCorona: THREE.Mesh;
  private previewCoronaMat: THREE.MeshBasicMaterial;
  private previewSigil: THREE.Mesh;
  private previewSigilMat: THREE.ShaderMaterial;
  private previewLightHandle: { set(p: THREE.Vector3): void; release(): void } | null = null;
  private previewTime = 0;
  private lastPreviewSunPos = new THREE.Vector3();
  private lastPreviewRadius = 2.6;
  private previewWasActive = false;

  private scene: THREE.Scene;
  private physics: Physics;
  private props: Destructibles;
  private chunks: Chunks;
  private fx: Effects;
  private sfx: Sfx;
  private playerCollider: () => RAPIER.Collider;

  constructor(scene: THREE.Scene, physics: Physics, props: Destructibles, chunks: Chunks, fx: Effects, sfx: Sfx, kit: Kit, playerCollider: () => RAPIER.Collider) {
    this.scene = scene;
    this.physics = physics;
    this.props = props;
    this.chunks = chunks;
    this.fx = fx;
    this.sfx = sfx;
    this.playerCollider = playerCollider;
    this.meteorRock = piece(kit, 'Rock_B');
    this.previewSunMat = createSolarMaterial(0.15, 0.95);
    this.previewSun = new THREE.Mesh(new THREE.SphereGeometry(1, 36, 24), this.previewSunMat);
    this.previewSun.visible = false;
    this.previewCoronaMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(2.4, 0.72, 0.08),
      transparent: true,
      opacity: 0.34,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.BackSide,
    });
    this.previewCorona = new THREE.Mesh(new THREE.SphereGeometry(1.36, 24, 16), this.previewCoronaMat);
    this.previewSun.add(this.previewCorona);
    this.scene.add(this.previewSun);

    const sig = this.fx.createSigil(new THREE.Color(3.4, 2.3, 0.35));
    this.previewSigil = sig.mesh;
    this.previewSigilMat = sig.mat;
    this.previewSigil.visible = false;
    this.scene.add(this.previewSigil);
  }

  /** Update the live Zenith solar orb + ground magic circle while the player is charging Zenith. */
  updateZenithPreview(charge: number, sunPos: THREE.Vector3, groundTarget: THREE.Vector3, dt: number): void {
    const active = charge > 0.02;
    this.previewSun.visible = active;
    this.previewSigil.visible = active;
    if (active && !this.previewWasActive) {
      this.sfx.zenithCharge();
      this.previewLightHandle = this.fx.attachLight(0xffb845, 360, 75);
    }
    this.previewWasActive = active;
    if (!active) {
      if (this.previewLightHandle) { this.previewLightHandle.release(); this.previewLightHandle = null; }
      return;
    }
    this.previewTime += dt;
    const ease = 1 - (1 - charge) * (1 - charge);
    const radius = 0.65 + ease * 4.4;
    this.lastPreviewRadius = radius;
    this.lastPreviewSunPos.copy(sunPos);

    this.previewSun.position.copy(sunPos);
    this.previewSun.scale.setScalar(radius);
    this.previewSun.rotation.y += dt * 0.7;
    this.previewSunMat.uniforms['uTime']!.value = this.previewTime * 1.4;
    this.previewCorona.scale.setScalar(1.26 + Math.sin(this.previewTime * 12) * 0.06);
    this.previewCoronaMat.opacity = 0.35 + charge * 0.25;
    this.previewLightHandle?.set(sunPos);

    const gy = heightAt(groundTarget.x, groundTarget.z) + 0.18;
    const sigilR = 4.5 + ease * 13.5;
    this.previewSigil.position.set(groundTarget.x, gy, groundTarget.z);
    this.previewSigil.scale.setScalar(sigilR);
    this.previewSigilMat.uniforms['uTime']!.value = this.previewTime * 1.5;
    this.previewSigilMat.uniforms['uAlpha']!.value = 0.55 + charge * 0.6;

    // Swirling rising golden embers from the ground circle & sun surface!
    for (let i = 0; i < 4; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = sigilR * (0.4 + Math.random() * 0.6);
      this.fx.glow.spawn({
        pos: new THREE.Vector3(groundTarget.x + Math.cos(a) * r, gy + 0.2, groundTarget.z + Math.sin(a) * r),
        vel: new THREE.Vector3(-Math.sin(a) * 3, 5 + Math.random() * 6, Math.cos(a) * 3),
        life: 0.6 + Math.random() * 0.5,
        size: 0.45 + charge * 0.45,
        sizeEnd: 0,
        colour: new THREE.Color(4.5, 2.8, 0.5),
        drag: 1.2,
      });
    }
    for (let i = 0; i < 3; i++) {
      const dir = randomInSphere(new THREE.Vector3(), 1).normalize();
      this.fx.glow.spawn({
        pos: sunPos.clone().addScaledVector(dir, radius * 1.05),
        vel: dir.multiplyScalar(2.5 + charge * 5),
        life: 0.35 + Math.random() * 0.25,
        size: 0.55 + charge * 0.6,
        sizeEnd: 0,
        colour: new THREE.Color(5, 2.1, 0.3),
        drag: 2.2,
      });
    }
    // Subtle escalating rumble as the miniature sun grows.
    this.fx.shake(charge * 0.045);
  }

  /** Objects a spell adds to the scene as they are, for a warm-up render with shadows (their shadow programs). */
  warmObjects(): THREE.Object3D[] {
    return [this.meteorRock.clone()];
  }

  /**
   * One of each material a spell makes on the fly, so the loading warm-up compiles and draws their
   * programs; otherwise the first cast of a spell links a shader mid-frame.
   */
  warmMaterials(): THREE.Material[] {
    return [createSolarMaterial(), slashArcMaterial(), cleftMaterial(), slashLineMaterial(), holeCoreMaterial(), holeRimMaterial(), accretionMaterial()];
  }

  cast(c: CastRequest): void {
    if (c.spell === 'cleave') this.cleave(c);
    else if (c.spell === 'fireball') this.fireball(c);
    else if (c.spell === 'push') this.push(c);
    else if (c.spell === 'meteor') this.meteor(c);
    else if (c.spell === 'bolt') this.bolt(c);
    else if (c.spell === 'blackhole') this.blackhole(c);
    else this.zenith(c);
  }

  /** If the player walks or jumps right into an open Black Hole, warp them through to another planet! */
  checkHoleWalkIn(playerPos: THREE.Vector3): void {
    if (!this.activeHole) return;
    if (playerPos.distanceTo(this.activeHole.pos) < 4.2) {
      this.activeHole.triggerWarp();
    }
  }

  /** Active Black Hole world position (so creatures can get swirled in too!). */
  blackHolePos(): THREE.Vector3 | null {
    return this.activeHole ? this.activeHole.pos : null;
  }

  /** Drop carves still waiting (the valley is being rebuilt). */
  cancelCarves(): void { this.carves.length = 0; this.carvePending.clear(); }

  update(dt: number): void {
    // Carves queued earlier first: ones queued by this frame's blasts wait for the next frame.
    const start = performance.now();
    while (this.carves.length && this.carveSpentMs + performance.now() - start < CARVE_BUDGET_MS) this.carves.shift()!();
    this.carveSpentMs += performance.now() - start;
    this.active = this.active.filter((a) => a.update(dt));
  }

  /** Start of a frame, before any casts: this frame's casts, drain and later blasts share one carve budget. */
  beginFrame(): void { this.carveSpentMs = 0; }

  // ---- Cleave: a crescent blade that flies forward and cuts props in two ----

  private cleave(c: CastRequest): void {
    const power = 0.8 + c.power * 0.6;
    // The blade flies down the view ray through the hand, lying in the cut plane,
    // so what it cuts lines up with the swipe on screen.
    const fwd = c.cut.ray.clone();
    const swipe = c.cut.along.clone();
    const normal = c.cut.plane.normal.clone();
    const plane = c.cut.plane.clone();
    const basis = new THREE.Matrix4().makeBasis(fwd, swipe, normal);
    // Tilt the crescent toward the camera so it reads as a blade, not an edge-on line.
    const tilt = new THREE.Quaternion().setFromAxisAngle(swipe, 0.65);
    const mat = slashArcMaterial();
    const mesh = new THREE.Mesh(this.arc, mat);
    mesh.quaternion.setFromRotationMatrix(basis).premultiply(tilt);
    const start = plane.projectPoint(c.origin, new THREE.Vector3());
    const centre = start.clone().addScaledVector(fwd, -2.4);
    mesh.position.copy(centre);
    mesh.renderOrder = 12;
    this.scene.add(mesh);
    const glow = mesh.clone();
    glow.material = mat.clone();
    (glow.material as THREE.ShaderMaterial).uniforms['uColour']!.value = new THREE.Color(0.55, 0.35, 2.2);
    glow.scale.setScalar(1.38);
    mesh.add(glow);
    glow.position.set(0, 0, 0);
    glow.quaternion.identity();
    this.slashLine(c);

    this.sfx.whoosh(0.65, 2400, 320, 0.95, 1.25);
    this.sfx.shimmer(660, 0.08, 0.65);
    this.fx.shake(0.24);
    this.fx.punch(0.28, 0.62, 0, 0.14);
    // Smooth cinematic bullet-time glide + motion-blur frame blending as Cleave tears through matter!
    this.fx.bulletTime(0.55, 0.42);

    // ---- Earth-Rending Ground Cleave: pierce straight through the earth all the way across the valley! ----
    let groundCarved = false;
    const flatFwd = fwd.clone().setY(0);
    if (flatFwd.lengthSq() > 1e-4) flatFwd.normalize();
    else flatFwd.set(0, 0, -1);
    const carveEarth = (): void => {
      if (groundCarved) return;
      groundCarved = true;
      // Start 4m ahead of the caster and rip an epic 72m+ glowing canyon trench across the valley!
      const ax = eye.x + flatFwd.x * 4.0, az = eye.z + flatFwd.z * 4.0;
      const len = 72 * power;
      const bx = ax + flatFwd.x * len, bz = az + flatFwd.z * len;
      this.onSlash?.(ax, az, bx, bz, 2.25 * power, 2.1 * power);
      this.fx.fogBurst(0.006, 0x72ccff, 0.42);
      this.sfx.boom(0.85, new THREE.Vector3((ax + bx) * 0.5, heightAt((ax + bx) * 0.5, (az + bz) * 0.5), (az + bz) * 0.5));
      // Erupt dirt clods, dust plumes & glowing arcane fissure sparks along the full 72m ground gash!
      const steps = 20;
      const side = new THREE.Vector3(-flatFwd.z, 0, flatFwd.x);
      for (let i = 0; i <= steps; i++) {
        const u = i / steps;
        const gx = ax + (bx - ax) * u;
        const gz = az + (bz - az) * u;
        const gy = heightAt(gx, gz);
        const gp = new THREE.Vector3(gx, gy + 0.35, gz);
        this.fx.chips(gp, i % 2 ? new THREE.Color(0.32, 0.23, 0.16) : new THREE.Color(0.48, 0.45, 0.40), 2, 12);
        this.fx.sparks(gp, new THREE.Color(0.7, 2.1, 4.2), 4, 9, 0.34, 5);
        if (i % 2 === 0) {
          this.fx.smoke.spawn({
            pos: gp,
            vel: side.clone().multiplyScalar((i % 4 === 0 ? 1 : -1) * 3.0).add(new THREE.Vector3(0, 3.2, 0)),
            life: 1.35, size: 0.85, sizeEnd: 2.4,
            colour: new THREE.Color(0.56, 0.48, 0.38), alpha: 0.44, gravity: -0.3, drag: 1.8,
          });
        }
      }
      // Glowing cyan-violet arcane cleft ribbon lingering in the carved earth trench!
      const midX = (ax + bx) * 0.5, midZ = (az + bz) * 0.5;
      const gMat = cleftMaterial();
      const gGeo = new THREE.PlaneGeometry(len, 2.35 * power, 36, 1);
      gGeo.rotateX(-Math.PI / 2);
      const yaw = Math.atan2(bx - ax, bz - az) - Math.PI / 2;
      gGeo.rotateY(yaw);
      const posAttr = gGeo.attributes['position'] as THREE.BufferAttribute;
      for (let i = 0; i < posAttr.count; i++) {
        const wx = midX + posAttr.getX(i), wz = midZ + posAttr.getZ(i);
        posAttr.setY(i, heightAt(wx, wz) + 0.18);
      }
      posAttr.needsUpdate = true;
      const gMesh = new THREE.Mesh(gGeo, gMat);
      gMesh.position.set(midX, 0, midZ);
      gMesh.renderOrder = 11;
      this.scene.add(gMesh);
      let gt = 0;
      this.active.push({
        update: (dt2) => {
          gt += dt2;
          const fade = Math.max(0, 1 - gt / 4.6);
          gMat.uniforms['uAlpha']!.value = fade * fade;
          if (gt >= 4.6) { this.scene.remove(gMesh); gGeo.dispose(); gMat.dispose(); return false; }
          return true;
        },
      });
    };

    const hit = new Set<Prop>();
    const done = new Set<number>();
    const speed = 56;
    const range = 128 * power;
    let travelled = 0, t = 0;
    const eye = c.eye.clone();
    this.active.push({
      update: (dt) => {
        t += dt;
        const step = speed * dt;
        travelled += step;
        mesh.position.addScaledVector(fwd, step);
        // Dramatic sweeping crescent expansion across the valley!
        const grow = Math.min(8.5, (1 + travelled / 8.5) * 1.42);
        mesh.scale.setScalar(grow * power);
        const alpha = Math.min(1, t * 20) * (1 - Math.max(0, (travelled - range * 0.78) / (range * 0.22)));
        mat.uniforms['uAlpha']!.value = alpha;
        (glow.material as THREE.ShaderMaterial).uniforms['uAlpha']!.value = alpha * 0.55;
        const reach = 3.3 * grow * power;
        const front = tmp.copy(mesh.position).sub(eye).dot(fwd) + reach;
        const edgeCentre = tmp2.copy(mesh.position).addScaledVector(fwd, reach * 0.75);
        for (let i = 0; i < 4; i++) {
          const a = (Math.random() - 0.5) * Math.PI * 0.95;
          const p = mesh.position.clone().addScaledVector(fwd, Math.cos(a) * reach).addScaledVector(swipe, Math.sin(a) * reach);
          this.fx.glow.spawn({ pos: p, vel: fwd.clone().multiplyScalar(8).add(randomInSphere(new THREE.Vector3(), 2.5)), life: 0.42, size: 0.42, sizeEnd: 0, colour: new THREE.Color(0.55, 1.55, 3.2), drag: 2.6 });
        }
        const dv = fwd.clone().setY(0).normalize().multiplyScalar(7.5 * power).addScaledVector(swipe, 5.5 * power).add(new THREE.Vector3(0, 2.2, 0));
        // Trigger ground-piercing 72m canyon trench whenever the blade sweeps near the valley floor!
        if (!groundCarved && travelled > 3.0 && edgeCentre.y - reach * 0.85 < heightAt(edgeCentre.x, edgeCentre.z) + 5.5) {
          carveEarth();
        }
        // Buildings and loose pieces: cut at most 1 structure per frame during smooth slow-mo (zero CPU stutter!).
        let cutsThisFrame = 0;
        for (const ch of this.chunks.near(edgeCentre, reach * 1.6 + 6)) {
          if (!ch.alive || done.has(ch.id) || cutsThisFrame >= 1) continue;
          const p = this.chunks.centre(ch);
          if (Math.abs(plane.distanceToPoint(p)) > ch.radius) continue;
          const rel = p.clone().sub(eye);
          const depth = rel.dot(fwd);
          if (depth - ch.radius > front || depth + ch.radius < 0.5) continue;
          if (Math.abs(p.clone().sub(mesh.position).dot(swipe)) > reach * 1.6 + ch.radius) continue;
          done.add(ch.id);
          // Pieces fall sideways across the view rather than away from it.
          const pieces = this.chunks.cut(ch, plane, swipe.clone().multiplyScalar(1.4 * power).add(new THREE.Vector3(0, 0.25, 0)), 0.7 * power, swipe);
          if (!pieces) continue;
          cutsThisFrame++;
          for (const n of pieces) done.add(n.id);
          const big = ch.extent > 3.5;
          this.fx.freeze(big ? 0.085 : 0.04);
          this.fx.shake(big ? 0.52 : 0.16);
          if (big) {
            this.fx.punch(0.38, 0.65, 0.09, 0.16, 0x9be6ff);
            this.fx.fogBurst(0.0055, 0x6ec8ff, 0.35);
          }
        }
        // Props in the blade's path.
        for (const b of this.props.bodiesNear(edgeCentre, reach * 1.05)) {
          if (b.kind === 'chunk' || !this.props.isLive(b)) continue;
          const p = this.props.centreOf(b);
          if (Math.abs(plane.distanceToPoint(p)) > 1.1 * grow) continue;
          const along = tmp.copy(p).sub(mesh.position);
          if (along.dot(fwd) < -0.5) continue;
          if (b.kind === 'prop') {
            const prop = b.ref as Prop;
            if (hit.has(prop)) continue;
            hit.add(prop);
            this.props.slice(prop, plane, dv, 4.5 * power);
            this.fx.sparks(p, new THREE.Color(1.2, 2.2, 3.6), 22, 9, 0.3);
            this.fx.freeze(0.045);
            this.fx.shake(0.12);
          } else {
            this.props.push(b, dv.clone().multiplyScalar(0.6));
          }
        }
        if (Math.random() < 0.5) this.fx.blast(edgeCentre.x, edgeCentre.z, 2.4 * grow, 0.6, 0.9);
        const over = travelled > range;
        if (over) { this.scene.remove(mesh); mat.dispose(); (glow.material as THREE.Material).dispose(); }
        return !over;
      },
    });
  }

  /** The swipe drawn across the screen as a bright streak, Fruit Ninja style. */
  private slashLine(c: CastRequest): void {
    const depth = 3;
    const centre = c.eye.clone().addScaledVector(c.cut.ray, depth);
    const len = 14, width = 0.06;
    const geo = new THREE.PlaneGeometry(len, width, 1, 1);
    const mat = slashLineMaterial();
    const mesh = new THREE.Mesh(geo, mat);
    // Long axis along the swipe, facing the camera.
    const z = c.cut.ray.clone().negate();
    const x = c.cut.along.clone();
    const y = new THREE.Vector3().crossVectors(z, x).normalize();
    mesh.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
    mesh.position.copy(centre);
    mesh.renderOrder = 20;
    this.scene.add(mesh);
    let t = 0;
    this.active.push({
      update: (dt) => {
        t += dt;
        mat.uniforms['uReveal']!.value = Math.min(1.1, t / 0.07);
        mat.uniforms['uAlpha']!.value = Math.max(0, 1 - Math.max(0, t - 0.08) / 0.22);
        mesh.scale.y = 1 + t * 6;
        if (t > 0.3) { this.scene.remove(mesh); geo.dispose(); mat.dispose(); return false; }
        return true;
      },
    });
  }

  /** Blow chunks apart around a point: big ones get a hole carved out, small ones shatter. */
  private breakChunks(at: THREE.Vector3, radius: number, hole: THREE.Vector3, burst: number, maxCarves: number): void {
    let carves = 0;
    // Nearest first, so the pieces that matter break; once the blast has spent its time budget on
    // breaking, the rest of the rubble is thrown instead of shattered (dozens of shatters of
    // earlier rubble used to stack up in the one frame a meteor landed).
    const start = performance.now();
    const list = this.chunks.near(at, radius).sort((a, b) => this.chunks.centre(a).distanceTo(at) - this.chunks.centre(b).distanceTo(at));
    for (const ch of list) {
      if (!ch.alive) continue;
      const centre = this.chunks.centre(ch);
      const off = centre.clone().sub(at);
      const d = Math.max(0, off.length() - ch.radius * 0.5);
      const fall = 1 - Math.min(1, d / radius);
      const dir = off.normalize();
      dir.y = Math.abs(dir.y) + 0.6;
      dir.normalize();
      const dv = dir.multiplyScalar((6 + 12 * fall) * (burst / 12));
      if (ch.extent > 3.5) {
        if (this.carvePending.has(ch) || carves >= maxCarves) continue;
        carves++;
        const yaw = Math.random() * Math.PI, count = Math.round(5 + hole.length() * 0.8);
        const carve = (): void => { this.carvePending.delete(ch); if (ch.alive) this.chunks.carve(ch, at, hole, yaw, dv.multiplyScalar(0.4), burst, count); };
        // Buildings break now while this frame's carve budget lasts (shared by every blast this
        // frame, so a barrage can't stack ~10 ms carves), then over the next frames, in order.
        if (this.carves.length === 0 && this.carveSpentMs < CARVE_BUDGET_MS) {
          const t0 = performance.now();
          carve();
          this.carveSpentMs += performance.now() - t0;
        } else { this.carvePending.add(ch); this.carves.push(carve); }
      } else if (ch.extent > 0.6 && fall > 0.35 && Math.random() < 0.7 && performance.now() - start < RUBBLE_BREAK_BUDGET_MS) {
        this.chunks.shatter(ch, at, 3, dv, burst * 0.4);
      } else {
        this.chunks.push(ch as Chunk, dv, 2);
      }
    }
  }

  // ---- Fireball: a projectile that explodes on contact ----

  private fireball(c: CastRequest): void {
    const power = 0.85 + c.power * 0.5;
    const dir = c.target.clone().sub(c.origin).normalize();
    const pos = c.origin.clone().addScaledVector(dir, 0.4);
    const vel = dir.clone().multiplyScalar(REMIX.spellPower.fireballSpeed);
    const coreMat = createSolarMaterial(0.08, 1.05);
    const core = new THREE.Mesh(new THREE.SphereGeometry(0.38 * power, 24, 16), coreMat);
    const shell = new THREE.Mesh(new THREE.SphereGeometry(0.66 * power, 20, 14), new THREE.MeshBasicMaterial({ color: new THREE.Color(3.2, 0.9, 0.12), transparent: true, opacity: 0.48, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.BackSide }));
    core.add(shell);
    core.position.copy(pos);
    this.scene.add(core);
    const light = this.fx.attachLight(0xff8a3a, 90, 16);
    const stopHiss = this.sfx.fireLoop();
    this.sfx.whoosh(0.35, 500, 1800, 0.7, 0.9);
    this.fx.punch(0.15, 0.3, 0, 0.06);
    this.fx.shake(0.12);
    let life = 0;
    const ray = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 });
    this.active.push({
      update: (dt) => {
        life += dt;
        vel.y -= 2.5 * dt;
        const stepLen = vel.length() * dt;
        ray.origin = { x: pos.x, y: pos.y, z: pos.z };
        const n = vel.clone().normalize();
        ray.dir = { x: n.x, y: n.y, z: n.z };
        const hit = this.physics.world.castRay(ray, stepLen + 0.3, true, undefined, undefined, this.playerCollider());
        const ground = heightAt(pos.x, pos.z);
        let explodeAt: THREE.Vector3 | null = null;
        if (hit) explodeAt = pos.clone().addScaledVector(n, Math.max(0, hit.timeOfImpact - 0.1));
        else if (pos.y < ground + 0.2) explodeAt = pos.clone().setY(ground + 0.2);
        else if (life > 2.5) explodeAt = pos.clone();
        if (!explodeAt) pos.addScaledVector(vel, dt);
        core.position.copy(explodeAt ?? pos);
        coreMat.uniforms['uTime']!.value = life * 3.2;
        core.rotation.y += dt * 4.5;
        shell.scale.setScalar(1 + Math.sin(life * 40) * 0.12);
        light.set(core.position);
        // Fire trail.
        for (let i = 0; i < 6; i++) {
          this.fx.glow.spawn({ pos: core.position.clone().add(randomInSphere(new THREE.Vector3(), 0.25 * power)), vel: randomInSphere(new THREE.Vector3(), 1.5).addScaledVector(vel, -0.05), life: 0.3 + Math.random() * 0.25, size: 0.9 * power, sizeEnd: 0.1, colour: Math.random() < 0.5 ? new THREE.Color(4, 2.2, 0.8) : new THREE.Color(3, 0.7, 0.1), colourEnd: new THREE.Color(0.5, 0.08, 0.02), gravity: -2, drag: 2 });
        }
        if (Math.random() < 0.5) this.fx.smoke.spawn({ pos: core.position.clone(), vel: new THREE.Vector3(0, 1, 0), life: 1.2, size: 0.8, sizeEnd: 2, colour: new THREE.Color(0.15, 0.13, 0.12), alpha: 0.35, gravity: -1, drag: 1 });
        if (explodeAt) {
          stopHiss();
          light.release();
          this.scene.remove(core);
          core.geometry.dispose(); shell.geometry.dispose();
          (core.material as THREE.Material).dispose(); (shell.material as THREE.Material).dispose();
          this.explode(explodeAt, REMIX.spellPower.fireballRadius * power, 1);
          return false;
        }
        return true;
      },
    });
  }

  private explode(at: THREE.Vector3, radius: number, strength: number): void {
    this.fx.fireBurst(at, radius * 0.55);
    this.fx.light(at, 0xff9a40, 260 * strength, 0.6, radius * 4);
    this.fx.ring(at.clone().setY(heightAt(at.x, at.z) + 0.15), new THREE.Vector3(0, 1, 0), new THREE.Color(3, 1.4, 0.4), 0.5, radius * 1.6, 0.5, 0.3);
    this.fx.scorch(at, radius * 0.45);
    this.fx.blast(at.x, at.z, radius * 1.7, 1.4);
    this.waterSpray(at, radius * 0.9);
    this.fx.shake(0.55 * strength);
    this.fx.freeze(0.07);
    this.fx.punch(0.5, 0.9, 0.08, 0.22, 0xffaa55);
    this.fx.fogBurst(0.0045 * strength, 0xffa058, 0.3);
    this.sfx.boom(0.9 * strength, at);
    // Lingering fiery ground embers for ~2.2 seconds after detonation!
    let emberT = 0;
    const floorY = heightAt(at.x, at.z) + 0.15;
    this.active.push({
      update: (dt) => {
        emberT += dt;
        if (Math.random() < dt * 28 * (1 - emberT / 2.2)) {
          const a = Math.random() * Math.PI * 2, r = Math.random() * radius * 0.42;
          this.fx.glow.spawn({
            pos: new THREE.Vector3(at.x + Math.cos(a) * r, floorY, at.z + Math.sin(a) * r),
            vel: new THREE.Vector3((Math.random() - 0.5) * 1.5, 2.2 + Math.random() * 2.8, (Math.random() - 0.5) * 1.5),
            life: 0.45 + Math.random() * 0.4,
            size: 0.55,
            sizeEnd: 0,
            colour: Math.random() < 0.5 ? new THREE.Color(4.5, 2.2, 0.4) : new THREE.Color(3.2, 0.7, 0.1),
            drag: 1.5,
          });
        }
        return emberT < 2.2;
      },
    });
    this.breakChunks(at, radius * 1.3, new THREE.Vector3(2.3, 2.3, 2.3).multiplyScalar(radius / 6.5), 9 * strength, 2);
    for (const b of this.props.bodiesNear(at, radius * 1.6)) {
      if (b.kind === 'chunk' || !this.props.isLive(b)) continue;
      const c = this.props.centreOf(b);
      const off = c.clone().sub(at);
      const d = off.length();
      const fall = 1 - Math.min(1, d / (radius * 1.6));
      const dir = off.normalize();
      dir.y = Math.abs(dir.y) + 0.55;
      dir.normalize();
      const dv = dir.multiplyScalar((10 + 16 * fall) * strength);
      if (b.kind === 'prop' && d < radius * 0.85) this.props.shatter(b.ref as Prop, dv, 6 + 6 * fall, 6 + Math.round(fall * 4));
      else this.props.push(b, dv.multiplyScalar(0.8), 2);
    }
  }

  // ---- Force Push: a cone shockwave ----

  private push(c: CastRequest): void {
    const power = 0.9 + c.power * 0.5;
    const fwd = c.aim.clone().setY(c.aim.y * 0.5).normalize();
    const origin = c.origin.clone();
    const range = REMIX.spellPower.pushRange * power;
    const coneCos = Math.cos(THREE.MathUtils.degToRad(38));
    this.sfx.whoosh(0.7, 180, 900, 1, 0.6);
    this.sfx.boom(0.45);
    this.fx.shake(0.4);
    this.fx.punch(0.9, 1.4, 0, 0.3);
    this.fx.freeze(0.05);
    this.fx.fogBurst(0.004, 0xa882ff, 0.32);
    // Pushing Force Push toward an open Black Hole supercharges it & warps you straight through to another planet!
    if (this.activeHole) {
      const toHole = this.activeHole.pos.clone().sub(origin);
      const distHole = toHole.length();
      if (distHole < 40 && (distHole < 6 || toHole.normalize().dot(fwd) > 0.22)) {
        const hole = this.activeHole;
        setTimeout(() => hole.triggerWarp(), Math.min(220, Math.round((distHole / 52) * 1000)));
      }
    }
    for (let i = 0; i < 3; i++) {
      setTimeout(() => this.fx.ring(origin.clone().addScaledVector(fwd, 1.5 + i * 1.2), fwd, new THREE.Color(1.4, 0.95, 3.0), 0.3, 7 + i * 3, 0.45 + i * 0.1, 0.18), i * 60);
    }
    this.fx.sigil(origin.clone().addScaledVector(fwd, 1.2).setY(heightAt(origin.x, origin.z) + 0.18), new THREE.Color(1.6, 1.0, 3.2), 0.8, 5.5, 0.55);
    for (let i = 0; i < 140; i++) {
      const d = fwd.clone().add(randomInSphere(new THREE.Vector3(), 0.55)).normalize();
      this.fx.glow.spawn({ pos: origin.clone().addScaledVector(d, 1 + Math.random()), vel: d.multiplyScalar(22 + Math.random() * 20), life: 0.35 + Math.random() * 0.3, size: 0.25, sizeEnd: 0.05, colour: new THREE.Color(1.2, 1.1, 2.8), drag: 3.5 });
    }
    const feet = origin.clone().setY(heightAt(origin.x, origin.z));
    this.fx.dust(feet.addScaledVector(fwd, 3), 2.2, 26, new THREE.Color(0.6, 0.55, 0.46));
    const wave = { r: 0 };
    const struck = new Set<unknown>();
    // A wall in front of the push gets a hole blown through it.
    const ray = new RAPIER.Ray({ x: origin.x, y: origin.y, z: origin.z }, { x: fwd.x, y: fwd.y, z: fwd.z });
    const hitWall = this.physics.world.castRay(ray, range * 0.6, true, undefined, undefined, this.playerCollider());
    if (hitWall) {
      const body = this.physics.bodyOfCollider(hitWall.collider.handle);
      const ch = body && this.chunks.chunkOf(body);
      if (ch && ch.extent > 3.5) {
        const at = origin.clone().addScaledVector(fwd, hitWall.timeOfImpact + 0.6);
        const delay = hitWall.timeOfImpact / 42;
        setTimeout(() => {
          this.chunks.carve(ch, at, new THREE.Vector3(1.5, 1.7, 1.5).multiplyScalar(power), Math.atan2(fwd.x, fwd.z), fwd.clone().multiplyScalar(11 * power).add(new THREE.Vector3(0, 1.5, 0)), 6 * power, 7);
          this.fx.shake(0.35);
          this.fx.freeze(0.05);
        }, delay * 1000);
      }
    }
    const shoved = new Set<number>();
    this.active.push({
      update: (dt) => {
        wave.r += dt * 42;
        const ahead = origin.clone().addScaledVector(fwd, Math.min(wave.r, range));
        this.fx.blast(ahead.x, ahead.z, 5, 1.1, 0.8);
        for (const b of this.props.bodiesNear(origin, Math.min(wave.r, range))) {
          if (struck.has(b) || b.kind === 'chunk' || !this.props.isLive(b)) continue;
          const p = this.props.centreOf(b);
          const off = p.clone().sub(origin);
          const d = off.length();
          if (d < 0.5) continue;
          if (off.normalize().dot(fwd) < coneCos && d > 2.5) continue;
          struck.add(b);
          const fall = 1 - d / range;
          const dv = fwd.clone().multiplyScalar((14 + 20 * fall) * power).add(new THREE.Vector3(0, 5 + 5 * fall, 0));
          if (b.kind === 'prop' && d < range * 0.35 && Math.random() < 0.6) this.props.shatter(b.ref as Prop, dv, 5, 5);
          else this.props.push(b, dv, 2.5);
        }
        for (const ch of this.chunks.near(origin, Math.min(wave.r, range))) {
          if (!ch.alive || ch.fixed || shoved.has(ch.id)) continue;
          const off = this.chunks.centre(ch).sub(origin);
          const d = off.length();
          if (off.normalize().dot(fwd) < coneCos && d > 2.5) continue;
          shoved.add(ch.id);
          const fall = 1 - d / range;
          this.chunks.push(ch, fwd.clone().multiplyScalar((14 + 20 * fall) * power).add(new THREE.Vector3(0, 5 + 5 * fall, 0)), 2.5);
        }
        return wave.r < range;
      },
    });
  }

  // ---- Meteor: a burning rock falls on the crosshair ----

  private meteor(c: CastRequest): void {
    const power = 0.95 + c.power * 0.4;
    const target = c.target.clone();
    target.y = Math.max(target.y, heightAt(target.x, target.z));
    const start = target.clone().add(new THREE.Vector3(c.aim.x * -18 + 14, 70, c.aim.z * -18 - 6));
    const rock = this.meteorRock.clone();
    rock.scale.setScalar(1.6 * power);
    rock.position.copy(start);
    this.scene.add(rock);
    const glow = new THREE.Mesh(new THREE.SphereGeometry(1.6 * power, 16, 12), new THREE.MeshBasicMaterial({ color: new THREE.Color(3, 1, 0.2), transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending, depthWrite: false }));
    rock.add(glow);
    glow.scale.setScalar(1 / (1.6 * power));
    const light = this.fx.attachLight(0xff7a2a, 160, 40);
    // Warning arcane rune sigil on the ground.
    this.fx.sigil(target.clone().setY(target.y + 0.15), new THREE.Color(3.4, 1.3, 0.25), 5.6, 5.2, 0.72);
    this.sfx.whoosh(0.8, 300, 90, 1, 0.5);
    this.sfx.shimmer(220, 0.1, 0.8);
    const duration = 0.62;
    let t = 0;
    const spin = randomInSphere(new THREE.Vector3(), 4);
    this.active.push({
      update: (dt) => {
        t += dt;
        const k = Math.min(1, t / duration);
        rock.position.lerpVectors(start, target, k * k);
        rock.rotation.x += spin.x * dt; rock.rotation.y += spin.y * dt; rock.rotation.z += spin.z * dt;
        light.set(rock.position);
        for (let i = 0; i < 10; i++) {
          this.fx.glow.spawn({ pos: rock.position.clone().add(randomInSphere(new THREE.Vector3(), 1.3 * power)), vel: randomInSphere(new THREE.Vector3(), 3), life: 0.4 + Math.random() * 0.4, size: 2.2 * power, sizeEnd: 0.2, colour: Math.random() < 0.5 ? new THREE.Color(4, 2, 0.6) : new THREE.Color(3, 0.6, 0.1), colourEnd: new THREE.Color(0.4, 0.06, 0.02), gravity: -3, drag: 1.5 });
        }
        for (let i = 0; i < 3; i++) this.fx.smoke.spawn({ pos: rock.position.clone(), vel: randomInSphere(new THREE.Vector3(), 2), life: 1.8, size: 2.4, sizeEnd: 5, colour: new THREE.Color(0.12, 0.1, 0.1), alpha: 0.45, gravity: -0.5, drag: 1 });
        if (k < 1) return true;
        light.release();
        this.scene.remove(rock);
        glow.geometry.dispose(); (glow.material as THREE.Material).dispose();
        this.impact(target, REMIX.spellPower.meteorRadius * power);
        return false;
      },
    });
  }

  private impact(at: THREE.Vector3, radius: number): void {
    // A real crater: the ground is dug out and everything nearby is thrown.
    const craterR = radius * 0.95;
    this.onCrater?.(at.x, at.z, craterR, radius * 0.4);
    const floor = at.clone().setY(heightAt(at.x, at.z));
    this.fx.fireBurst(at.clone().add(new THREE.Vector3(0, 1, 0)), radius * 0.6);
    this.fx.dust(at, radius * 0.8, 90);
    this.fx.light(at.clone().add(new THREE.Vector3(0, 3, 0)), 0xffa04a, 700, 1.0, radius * 5);
    const up = new THREE.Vector3(0, 1, 0);
    this.fx.ring(at.clone().setY(at.y + 0.6), up, new THREE.Color(3.5, 1.6, 0.5), 1, radius * 2.6, 0.7, 0.25);
    this.fx.ring(at.clone().setY(at.y + 0.8), up, new THREE.Color(1.6, 1.2, 1), 1, radius * 4, 1.1, 0.12);
    this.fx.blast(at.x, at.z, radius * 3, 2.2, 2.4);
    this.waterSpray(at, radius * 1.4);
    this.fx.shake(1);
    this.fx.freeze(0.12);
    this.fx.punch(0.9, 1.5, 0.16, 0.45);
    this.fx.fogBurst(0.0085, 0xffa652, 0.42);
    this.sfx.boom(1.6, at);
    // Earth and rock sprayed out of the bowl.
    for (let i = 0; i < 70; i++) {
      const a = Math.random() * Math.PI * 2, r = Math.random() * craterR * 0.8;
      this.fx.chips(floor.clone().add(new THREE.Vector3(Math.cos(a) * r, 0.5, Math.sin(a) * r)), i % 3 ? new THREE.Color(0.3, 0.22, 0.15) : new THREE.Color(0.45, 0.42, 0.38), 1, 18);
    }
    // The meteor itself breaks into glowing boulders that tumble out.
    const rock = this.meteorRock.clone();
    rock.scale.setScalar(1.8);
    rock.updateMatrixWorld(true);
    const rockParts = partsOf(rock, new THREE.Matrix4());
    const frame = new THREE.Matrix4().makeTranslation(floor.x, floor.y + 1.2, floor.z);
    for (const parts of shatterParts(rockParts, 7)) {
      const a = Math.random() * Math.PI * 2;
      const vel = new THREE.Vector3(Math.cos(a) * (6 + Math.random() * 8), 9 + Math.random() * 9, Math.sin(a) * (6 + Math.random() * 8));
      this.chunks.spawn(parts, frame, { stuff: 'stone', colour: new THREE.Color(0.35, 0.3, 0.28), owner: 'prop', vel, angvel: randomInSphere(new THREE.Vector3(), 8), life: 9 + Math.random() * 4 });
    }
    // Buildings in reach lose a huge bite.
    this.breakChunks(at, radius * 1.7, new THREE.Vector3(radius * 0.65, radius * 0.85, radius * 0.65), 15, 3);
    // Direct blast.
    for (const b of this.props.bodiesNear(at, radius * 2.2)) {
      if (b.kind === 'chunk' || !this.props.isLive(b)) continue;
      const c = this.props.centreOf(b);
      const off = c.clone().sub(at);
      const d = off.length();
      const fall = 1 - Math.min(1, d / (radius * 2.2));
      const dir = off.setY(0).normalize();
      const dv = dir.multiplyScalar(9 + 16 * fall).add(new THREE.Vector3(0, 14 + 20 * fall, 0));
      if (b.kind === 'prop' && d < radius * 1.1) this.props.shatter(b.ref as Prop, dv, 8 + 6 * fall, 8);
      else this.props.push(b, dv, 3.5);
    }
    // A shockwave rolls out through the ground: everything further out hops.
    const hopped = new Set<unknown>();
    let wave = radius * 2.2;
    const maxR = radius * 6;
    this.active.push({
      update: (dt) => {
        const from = wave;
        wave += dt * 38;
        if (Math.random() < 0.6) this.fx.blast(at.x, at.z, wave, 1, 0.5);
        for (const b of this.props.bodiesNear(at, wave)) {
          if (hopped.has(b) || !this.props.isLive(b)) continue;
          const c = this.props.centreOf(b);
          const d = c.distanceTo(at);
          if (d < from) { hopped.add(b); continue; }
          hopped.add(b);
          const fall = 1 - Math.min(1, d / maxR);
          const out = c.clone().sub(at).setY(0).normalize();
          const dv = out.multiplyScalar(2 + 4 * fall).add(new THREE.Vector3(0, 4 + 8 * fall, 0));
          if (b.kind === 'chunk') { const ch = this.chunks.chunkOf(b); if (ch) this.chunks.push(ch, dv, 1.5); }
          else this.props.push(b, dv, 1.5);
        }
        return wave < maxR;
      },
    });
  }

  // ---- Zenith: colossal blazing miniature Sun + rotating golden magic circle ----

  private zenith(c: CastRequest): void {
    const power = 0.75 + clamp01(c.power) * 0.55;
    const target = c.target.clone();
    target.y = heightAt(target.x, target.z);
    const fromCharged = this.previewWasActive;
    this.previewSun.visible = false;
    this.previewSigil.visible = false;
    if (this.previewLightHandle) { this.previewLightHandle.release(); this.previewLightHandle = null; }
    this.previewWasActive = false;

    const sunRadius = fromCharged ? Math.max(2.6, this.lastPreviewRadius) : 4.2 * power;
    const start = fromCharged
      ? this.lastPreviewSunPos.clone()
      : target.clone().add(new THREE.Vector3(0, 22, 0));

    const sunMat = createSolarMaterial(0.17, 0.96);
    const sun = new THREE.Mesh(new THREE.SphereGeometry(1, 36, 24), sunMat);
    const coronaMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(2.5, 0.78, 0.08),
      transparent: true,
      opacity: 0.36,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.BackSide,
    });
    const corona = new THREE.Mesh(new THREE.SphereGeometry(1.38, 24, 16), coronaMat);
    sun.add(corona);
    sun.position.copy(start);
    sun.scale.setScalar(fromCharged ? sunRadius : 0.4);
    this.scene.add(sun);

    const sig = this.fx.createSigil(new THREE.Color(2.9, 1.95, 0.22));
    const sigilR = 15 * power;
    sig.mesh.position.set(target.x, target.y + 0.26, target.z);
    sig.mesh.scale.setScalar(fromCharged ? sigilR : 3);
    this.scene.add(sig.mesh);

    const light = this.fx.attachLight(0xffb840, 520 * power, 95);
    if (!fromCharged) this.sfx.zenithCharge();
    this.sfx.whoosh(0.95, 280, 70, 1.1, 0.45);
    this.fx.shake(0.35);

    const chargeDur = fromCharged ? 0.0 : 0.9;
    const fallDur = 0.62;
    let t = 0;
    this.active.push({
      update: (dt) => {
        t += dt;
        sunMat.uniforms['uTime']!.value = t * 1.8;
        sig.mat.uniforms['uTime']!.value = t * 1.8;
        sun.rotation.y += dt * 1.1;

        if (t < chargeDur) {
          const ck = t / chargeDur;
          const ease = 1 - (1 - ck) * (1 - ck);
          sun.scale.setScalar(0.5 + ease * (sunRadius - 0.5));
          sig.mesh.scale.setScalar(3 + ease * (sigilR - 3));
          sig.mat.uniforms['uAlpha']!.value = 0.45 + ck * 0.7;
          light.set(sun.position);
          for (let i = 0; i < 6; i++) {
            const a = Math.random() * Math.PI * 2;
            const r = (3 + ease * sigilR) * (0.45 + Math.random() * 0.55);
            this.fx.glow.spawn({
              pos: new THREE.Vector3(target.x + Math.cos(a) * r, target.y + 0.3, target.z + Math.sin(a) * r),
              vel: new THREE.Vector3(-Math.sin(a) * 4, 8 + Math.random() * 8, Math.cos(a) * 4),
              life: 0.65,
              size: 0.7,
              sizeEnd: 0,
              colour: new THREE.Color(5, 3, 0.5),
              drag: 1.2,
            });
          }
          return true;
        }

        const ft = t - chargeDur;
        const k = Math.min(1, ft / fallDur);
        const drop = k * k * k;
        sun.position.lerpVectors(start, target.clone().add(new THREE.Vector3(0, sunRadius * 0.35, 0)), drop);
        sun.scale.setScalar(sunRadius * (1 + k * 0.18));
        corona.scale.setScalar(1.32 + Math.sin(t * 25) * 0.08);
        sig.mesh.scale.setScalar(sigilR * (1 + k * 0.25));
        sig.mat.uniforms['uAlpha']!.value = 1.15;
        light.set(sun.position);

        // Blazing solar wake particles!
        for (let i = 0; i < 14; i++) {
          const off = randomInSphere(new THREE.Vector3(), sunRadius * 0.85);
          this.fx.glow.spawn({
            pos: sun.position.clone().add(off),
            vel: randomInSphere(new THREE.Vector3(), 5).add(new THREE.Vector3(0, 6, 0)),
            life: 0.45 + Math.random() * 0.45,
            size: 2.6 * power,
            sizeEnd: 0.2,
            colour: Math.random() < 0.5 ? new THREE.Color(6, 3.8, 1.0) : new THREE.Color(4.5, 1.4, 0.15),
            colourEnd: new THREE.Color(0.8, 0.12, 0.02),
            gravity: -4,
            drag: 1.4,
          });
        }

        if (k < 1) return true;
        light.release();
        this.scene.remove(sun, sig.mesh);
        sun.geometry.dispose(); sunMat.dispose();
        corona.geometry.dispose(); coronaMat.dispose();
        sig.mesh.geometry.dispose(); sig.mat.dispose();
        this.solarImpact(target, REMIX.spellPower.zenithRadius * power);
        return false;
      },
    });
  }

  private solarImpact(at: THREE.Vector3, radius: number): void {
    const craterR = radius * 0.88;
    this.onCrater?.(at.x, at.z, craterR, Math.min(5.2, radius * 0.34));
    const floor = at.clone().setY(heightAt(at.x, at.z));
    const up = new THREE.Vector3(0, 1, 0);

    // Cataclysmic solar fireball, rising pillar of light, triple shockwave rings & golden sigil flash.
    this.fx.fireBurst(at.clone().add(new THREE.Vector3(0, 2.5, 0)), radius * 0.78);
    this.fx.dust(at, radius * 1.1, 130, new THREE.Color(0.68, 0.54, 0.38));
    this.fx.light(at.clone().add(new THREE.Vector3(0, 8, 0)), 0xffb845, 920, 1.4, radius * 6.5);
    this.fx.sigil(at.clone().setY(at.y + 0.4), new THREE.Color(3.6, 2.2, 0.32), radius * 0.8, radius * 2.5, 1.25);
    this.fx.ring(at.clone().setY(at.y + 1.0), up, new THREE.Color(4.0, 2.3, 0.5), 1.5, radius * 3.2, 0.85, 0.28);
    this.fx.ring(at.clone().setY(at.y + 1.4), up, new THREE.Color(3.0, 1.1, 0.22), 1.5, radius * 4.8, 1.35, 0.16);
    this.fx.scorch(at, radius * 0.9);
    this.fx.blast(at.x, at.z, radius * 3.6, 2.8, 3.0);

    // Towering golden-orange solar column rising skyward!
    for (let i = 0; i < 120; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = Math.random() * radius * 0.42;
      const h = Math.random() * 14;
      this.fx.glow.spawn({
        pos: new THREE.Vector3(floor.x + Math.cos(a) * r, floor.y + h, floor.z + Math.sin(a) * r),
        vel: new THREE.Vector3(Math.cos(a) * 4, 16 + Math.random() * 24, Math.sin(a) * 4),
        life: 0.7 + Math.random() * 0.8,
        size: 3.0 + Math.random() * 2.2,
        sizeEnd: 0.4,
        colour: i % 2 ? new THREE.Color(4.5, 2.5, 0.45) : new THREE.Color(3.4, 0.95, 0.12),
        colourEnd: new THREE.Color(0.7, 0.1, 0.02),
        gravity: -5,
        drag: 1.2,
      });
    }

    this.fx.shake(1.35);
    this.fx.freeze(0.14);
    this.fx.punch(1.05, 1.1, 0.20, 0.52, 0xffd27a);
    this.sfx.zenithImpact(at);

    // Massive destruction of buildings, ruins, trees & props!
    this.breakChunks(at, radius * 1.9, new THREE.Vector3(radius * 0.8, radius * 1.1, radius * 0.8), 20, 6);
    for (const b of this.props.bodiesNear(at, radius * 2.6)) {
      if (b.kind === 'chunk' || !this.props.isLive(b)) continue;
      const c = this.props.centreOf(b);
      const off = c.clone().sub(at);
      const d = off.length();
      const fall = 1 - Math.min(1, d / (radius * 2.6));
      const dir = off.setY(0).normalize();
      const dv = dir.multiplyScalar(14 + 22 * fall).add(new THREE.Vector3(0, 18 + 26 * fall, 0));
      if (b.kind === 'prop' && d < radius * 1.35) this.props.shatter(b.ref as Prop, dv, 10 + 8 * fall, 8);
      else this.props.push(b, dv, 4.2);
    }

    // Colossal rolling seismic shockwave across the entire valley!
    const hopped = new Set<unknown>();
    let wave = radius * 2.4;
    const maxR = radius * 6.5;
    this.active.push({
      update: (dt) => {
        const from = wave;
        wave += dt * 48;
        if (Math.random() < 0.7) this.fx.blast(at.x, at.z, wave, 1.4, 0.65);
        for (const b of this.props.bodiesNear(at, wave)) {
          if (hopped.has(b) || !this.props.isLive(b)) continue;
          const c = this.props.centreOf(b);
          const d = c.distanceTo(at);
          if (d < from) { hopped.add(b); continue; }
          hopped.add(b);
          const fall = 1 - Math.min(1, d / maxR);
          const out = c.clone().sub(at).setY(0).normalize();
          const dv = out.multiplyScalar(4 + 7 * fall).add(new THREE.Vector3(0, 6 + 11 * fall, 0));
          if (b.kind === 'chunk') { const ch = this.chunks.chunkOf(b); if (ch) this.chunks.push(ch, dv, 2.2); }
          else this.props.push(b, dv, 2.2);
        }
        return wave < maxR;
      },
    });
  }

  // ---- Arcane Lightning: branching jagged chain bolt (Small Magic cover art!) ----

  private makeBoltMesh(from: THREE.Vector3, to: THREE.Vector3, jag: number, radius: number, segments = 14): THREE.Group {
    const pts: THREE.Vector3[] = [];
    const dir = to.clone().sub(from);
    const len = Math.max(0.5, dir.length());
    const n = dir.clone().divideScalar(len);
    const u = new THREE.Vector3(Math.abs(n.y) < 0.9 ? 0 : 1, Math.abs(n.y) < 0.9 ? 1 : 0, 0).cross(n).normalize();
    const v = new THREE.Vector3().crossVectors(n, u).normalize();
    for (let i = 0; i <= segments; i++) {
      const k = i / segments;
      const p = from.clone().lerp(to, k);
      if (i > 0 && i < segments) {
        const env = Math.sin(k * Math.PI);
        const amp = jag * env * Math.min(1.6, len / 14);
        p.addScaledVector(u, (Math.random() - 0.5) * 2 * amp);
        p.addScaledVector(v, (Math.random() - 0.5) * 2 * amp);
      }
      pts.push(p);
    }
    const curve = new THREE.CatmullRomCurve3(pts);
    const group = new THREE.Group();
    const core = new THREE.Mesh(
      new THREE.TubeGeometry(curve, segments * 2, radius, 6, false),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(5.5, 7.5, 11.0) }),
    );
    const glow = new THREE.Mesh(
      new THREE.TubeGeometry(curve, segments * 2, radius * 2.5, 6, false),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(0.45, 1.6, 5.2), transparent: true, opacity: 0.42, blending: THREE.AdditiveBlending, depthWrite: false }),
    );
    group.add(core, glow);

    // Forked side branches crackling off the main trunk.
    const branches = radius > 0.028 ? 5 : 1;
    for (let b = 0; b < branches; b++) {
      const idx = Math.max(2, Math.min(segments - 2, Math.floor((0.2 + Math.random() * 0.6) * segments)));
      const start = pts[idx]!;
      const end = start.clone()
        .addScaledVector(n, len * (0.12 + Math.random() * 0.18))
        .addScaledVector(u, (Math.random() - 0.5) * len * 0.34)
        .addScaledVector(v, (Math.random() - 0.5) * len * 0.34);
      const mid = start.clone().lerp(end, 0.5).add(randomInSphere(new THREE.Vector3(), jag * 0.85));
      const bCurve = new THREE.CatmullRomCurve3([start, mid, end]);
      const branch = new THREE.Mesh(
        new THREE.TubeGeometry(bCurve, 8, radius * 0.58, 5, false),
        new THREE.MeshBasicMaterial({ color: new THREE.Color(1.8, 3.8, 8.5), transparent: true, opacity: 0.78, blending: THREE.AdditiveBlending, depthWrite: false }),
      );
      group.add(branch);
    }
    return group;
  }

  private bolt(c: CastRequest): void {
    const power = 0.85 + clamp01(c.power) * 0.45;
    const hitAt = c.target.clone();
    const toTarget = hitAt.clone().sub(c.origin).normalize();
    const start = c.origin.clone().addScaledVector(toTarget, 0.35);

    // Collect up to 3 nearby chain-lightning targets around the impact point!
    const chainTargets: THREE.Vector3[] = [];
    const hitProps = new Set<Prop>();
    const blastR = 5.4 * power;

    this.sfx.lightning(hitAt);
    this.fx.light(hitAt.clone().add(new THREE.Vector3(0, 1.4, 0)), 0x8be4ff, 420 * power, 0.42, 34);
    this.fx.light(start, 0x99e8ff, 120, 0.22, 12);
    this.fx.ring(hitAt.clone().setY(heightAt(hitAt.x, hitAt.z) + 0.18), new THREE.Vector3(0, 1, 0), new THREE.Color(1.4, 3.0, 6.0), 0.4, blastR * 1.8, 0.42, 0.24);
    this.fx.sigil(hitAt.clone().setY(heightAt(hitAt.x, hitAt.z) + 0.2), new THREE.Color(1.1, 2.5, 5.2), 0.6, blastR * 1.1, 0.45);
    this.fx.sparks(hitAt, new THREE.Color(1.6, 3.4, 6.5), 65, 16, 0.32, 8);
    this.fx.dust(hitAt, 3.2, 22, new THREE.Color(0.55, 0.56, 0.62));
    this.fx.scorch(hitAt, 2.2 * power);
    this.fx.blast(hitAt.x, hitAt.z, blastR * 1.9, 1.3, 1.2);
    this.fx.shake(0.52 * power);
    this.fx.freeze(0.055);
    this.fx.punch(0.45, 0.72, 0.14, 0.18, 0xc4f0ff);

    // Carve / shatter buildings & stone monoliths right where the bolt strikes!
    this.breakChunks(hitAt, blastR * 1.25, new THREE.Vector3(2.4, 2.6, 2.4).multiplyScalar(power), 11 * power, 2);

    // Blast nearby props & collect secondary chain lightning jumps.
    for (const b of this.props.bodiesNear(hitAt, 13.5 * power)) {
      if (b.kind === 'chunk' || !this.props.isLive(b)) continue;
      const p = this.props.centreOf(b);
      const off = p.clone().sub(hitAt);
      const d = off.length();
      const dir = off.normalize();
      dir.y = Math.abs(dir.y) + 0.65;
      dir.normalize();
      if (d < blastR) {
        const dv = dir.multiplyScalar((11 + 14 * (1 - d / blastR)) * power);
        if (b.kind === 'prop') {
          const prop = b.ref as Prop;
          hitProps.add(prop);
          this.props.shatter(prop, dv, 8 * power, 7);
        } else {
          this.props.push(b, dv, 3);
        }
      } else if (chainTargets.length < 3 && b.kind === 'prop') {
        const prop = b.ref as Prop;
        if (!hitProps.has(prop)) {
          hitProps.add(prop);
          chainTargets.push(p.clone());
          const dv = dir.multiplyScalar(13 * power);
          this.props.shatter(prop, dv, 7 * power, 6);
          this.fx.sparks(p, new THREE.Color(1.4, 3.0, 6.2), 28, 12, 0.28, 8);
          this.fx.light(p, 0x8be4ff, 180, 0.25, 16);
        }
      }
    }

    // Animated flickering 3D lightning geometry (re-jags every 0.045s for 0.30s!).
    const container = new THREE.Group();
    this.scene.add(container);
    const rebuild = (): void => {
      while (container.children.length) {
        const ch = container.children.pop()!;
        ch.traverse((o) => { if (o instanceof THREE.Mesh) { o.geometry.dispose(); (o.material as THREE.Material).dispose(); } });
      }
      container.add(this.makeBoltMesh(start, hitAt, 1.25, 0.036, 18));
      for (const ct of chainTargets) {
        container.add(this.makeBoltMesh(hitAt, ct, 0.82, 0.024, 12));
      }
    };
    rebuild();
    let t = 0, nextJag = 0.045;
    this.active.push({
      update: (dt) => {
        t += dt;
        if (t >= nextJag && t < 0.24) {
          nextJag += 0.045;
          rebuild();
        }
        const fade = Math.max(0, 1 - Math.max(0, t - 0.16) / 0.16);
        container.traverse((o) => {
          if (o instanceof THREE.Mesh && o.material instanceof THREE.MeshBasicMaterial && o.material.transparent) {
            o.material.opacity = 0.58 * fade;
          }
        });
        container.scale.setScalar(0.95 + fade * 0.05);
        if (t >= 0.32) {
          container.traverse((o) => { if (o instanceof THREE.Mesh) { o.geometry.dispose(); (o.material as THREE.Material).dispose(); } });
          this.scene.remove(container);
          return false;
        }
        return true;
      },
    });
  }

  /** Chain-reaction crystalline blast triggered when shattering a volatile Arcane Crystal. */
  arcaneNova(at: THREE.Vector3, radius = 10.5): void {
    const floor = at.clone().setY(heightAt(at.x, at.z) + 0.18);
    this.fx.light(at.clone().add(new THREE.Vector3(0, 1.8, 0)), 0xd878ff, 460, 0.75, radius * 3.8);
    this.fx.ring(floor, new THREE.Vector3(0, 1, 0), new THREE.Color(3.6, 1.0, 4.8), 0.6, radius * 1.9, 0.55, 0.25);
    this.fx.ring(floor.clone().add(new THREE.Vector3(0, 0.25, 0)), new THREE.Vector3(0, 1, 0), new THREE.Color(0.9, 3.0, 5.0), 0.4, radius * 1.35, 0.42, 0.22);
    this.fx.sigil(floor, new THREE.Color(2.6, 1.1, 4.4), 1.4, radius * 0.9, 0.7);
    this.fx.sparks(at, new THREE.Color(3.8, 1.2, 5.2), 68, 16, 0.4, 8);
    this.fx.sparks(at, new THREE.Color(0.9, 3.4, 5.4), 44, 13, 0.35, 5);
    this.fx.blast(at.x, at.z, radius * 1.9, 1.6);
    this.fx.shake(0.68);
    this.fx.freeze(0.065);
    this.fx.punch(0.55, 0.95, 0.09, 0.24, 0xd896ff);
    this.fx.fogBurst(0.0075, 0xb868ff, 0.45);
    this.waterSpray(at, radius);
    this.breakChunks(at, radius * 1.25, new THREE.Vector3(2.8, 2.8, 2.8), 11, 2);
    for (const b of this.props.bodiesNear(at, radius * 1.6)) {
      if (b.kind === 'chunk' || !this.props.isLive(b)) continue;
      const c = this.props.centreOf(b);
      const off = c.clone().sub(at);
      const d = off.length();
      const fall = 1 - Math.min(1, d / (radius * 1.6));
      const dir = off.normalize();
      dir.y = Math.abs(dir.y) + 0.68;
      dir.normalize();
      const dv = dir.multiplyScalar(12 + 16 * fall);
      if (b.kind === 'prop' && d < radius * 0.95) this.props.shatter(b.ref as Prop, dv, 8 + 6 * fall, 7);
      else this.props.push(b, dv.multiplyScalar(0.9), 3);
    }
  }

  /** Tall white spray fountain whenever an explosion hits the meadow stream! */
  private waterSpray(at: THREE.Vector3, radius: number): void {
    const info = streamInfo(at.x, at.z);
    if (info.d > STREAM_HALF_WIDTH + radius * 0.55) return;
    this.sfx.splash(Math.min(1.3, 0.6 + radius * 0.06), at);
    this.fx.splashLens(0.92);
    const waterY = heightAt(at.x, at.z) + 0.3;
    const count = Math.min(55, Math.round(22 + radius * 2.5));
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = Math.random() * Math.min(3.5, radius * 0.35);
      this.fx.smoke.spawn({
        pos: new THREE.Vector3(at.x + Math.cos(a) * r, waterY, at.z + Math.sin(a) * r),
        vel: new THREE.Vector3(Math.cos(a) * (1.8 + Math.random() * 3.5), 7 + Math.random() * (6 + radius * 0.5), Math.sin(a) * (1.8 + Math.random() * 3.5)),
        life: 0.75 + Math.random() * 0.55,
        size: 0.35 + Math.random() * 0.3,
        sizeEnd: 0.9,
        colour: new THREE.Color(0.84, 0.95, 1.0),
        alpha: 0.72,
        gravity: 15,
        drag: 0.8,
      });
    }
  }

  // ---- Black Hole: swirling gravitational singularity -> push or step through to warp planets! ----

  private blackhole(c: CastRequest): void {
    // Close any previous open singularity cleanly.
    if (this.activeHole) this.activeHole.close();

    const fwd = c.aim.clone().setY(Math.max(-0.1, c.aim.y * 0.4)).normalize();
    const pos = c.eye.clone().addScaledVector(fwd, 9.5);
    pos.y = Math.max(pos.y, heightAt(pos.x, pos.z) + 2.6);

    const group = new THREE.Group();
    group.position.copy(pos);

    // Pitch-black event horizon core (fog: false so it stays deep Interstellar ink-black!)
    const coreMat = holeCoreMaterial();
    const core = new THREE.Mesh(new THREE.SphereGeometry(1.48, 28, 20), coreMat);
    core.renderOrder = 15;
    group.add(core);

    // Glowing Fresnel photon rim shell around event horizon
    const rimMat = holeRimMaterial();
    const rim = new THREE.Mesh(new THREE.SphereGeometry(1.78, 24, 16), rimMat);
    group.add(rim);

    // Swirling GLSL Relativistic Accretion Disk!
    const diskMat = accretionMaterial();
    const disk = new THREE.Mesh(new THREE.PlaneGeometry(8.6, 8.6), diskMat);
    disk.rotation.set(Math.PI * 0.42, 0.15, 0);
    disk.renderOrder = 14;
    group.add(disk);

    // Secondary perpendicular gravitational lensing ring facing the player!
    const lensMat = diskMat.clone();
    const lens = new THREE.Mesh(new THREE.PlaneGeometry(6.8, 6.8), lensMat);
    lens.lookAt(c.eye.clone().sub(pos));
    lens.renderOrder = 13;
    group.add(lens);

    group.scale.setScalar(0.05);
    this.scene.add(group);

    const light = this.fx.attachLight(0xa44dff, 280, 32);
    light.set(pos);
    this.sfx.blackHoleOpen(pos);
    this.fx.fogBurst(0.011, 0x3a1c6e, 0.58);
    this.fx.punch(0.45, 0.85, 0.07, 0.22, 0xc880ff);
    this.fx.shake(0.45);
    this.fx.sigil(pos.clone().setY(heightAt(pos.x, pos.z) + 0.16), new THREE.Color(2.2, 0.9, 4.4), 1.5, 9.5, 1.2);

    const pullR = 24;
    let t = 0;
    const duration = 9.0;
    let alive = true;
    let warped = false;

    const cleanup = (): void => {
      if (!alive) return;
      alive = false;
      if (this.activeHole === handle) this.activeHole = null;
      light.release();
      this.scene.remove(group);
      core.geometry.dispose(); coreMat.dispose();
      rim.geometry.dispose(); rimMat.dispose();
      disk.geometry.dispose(); diskMat.dispose();
      lens.geometry.dispose(); lensMat.dispose();
    };

    const handle = {
      pos,
      swallowed: 0,
      triggerWarp: () => {
        if (!alive || warped) return;
        warped = true;
        const count = handle.swallowed;
        cleanup();
        this.onBlackHoleWarp?.(pos.clone(), count);
      },
      close: cleanup,
    };
    this.activeHole = handle;

    this.active.push({
      update: (dt) => {
        if (!alive) return false;
        t += dt;
        // Silky elastic spring-in growth & gentle fade-out at end
        const openK = Math.min(1, t / 0.45);
        const springScale = openK < 1 ? 1 - Math.pow(1 - openK, 3) * Math.cos(openK * Math.PI * 1.4) : 1;
        const closeK = t > duration - 0.6 ? Math.max(0, (duration - t) / 0.6) : 1;
        const sc = Math.max(0.02, springScale * closeK * (1 + Math.sin(t * 5) * 0.04));
        group.scale.setScalar(sc);
        diskMat.uniforms['uTime']!.value = t;
        diskMat.uniforms['uAlpha']!.value = closeK;
        lensMat.uniforms['uTime']!.value = t * 1.3;
        lensMat.uniforms['uAlpha']!.value = closeK * 0.65;
        disk.rotation.z += dt * 1.6;
        rim.scale.setScalar(1 + Math.sin(t * 9) * 0.06);

        // Keep subtle cosmic mist hovering while the singularity is open!
        this.fx.fogBurst(0.0065 * closeK, 0x3b1e72, 0.35 * closeK);

        // Swirling cosmic particles pulled into the singularity!
        for (let i = 0; i < 4; i++) {
          const dir = randomInSphere(new THREE.Vector3(), 1).normalize();
          const spawnP = pos.clone().addScaledVector(dir, 5 + Math.random() * 8);
          const toCenter = pos.clone().sub(spawnP).normalize();
          const tangent = new THREE.Vector3(-toCenter.z, 0.25, toCenter.x).normalize();
          this.fx.glow.spawn({
            pos: spawnP,
            vel: toCenter.multiplyScalar(11).addScaledVector(tangent, 7),
            life: 0.48 + Math.random() * 0.25,
            size: 0.28 + Math.random() * 0.22,
            sizeEnd: 0,
            colour: Math.random() < 0.5 ? new THREE.Color(2.6, 1.0, 4.8) : new THREE.Color(0.8, 2.8, 5.2),
            drag: 0.6,
          });
        }

        // Gravitational vortex: spiral nearby props & loose chunks smoothly inward!
        for (const b of this.props.bodiesNear(pos, pullR)) {
          if (b.kind === 'chunk' || !this.props.isLive(b)) continue;
          const p = this.props.centreOf(b);
          const toH = pos.clone().sub(p);
          const d = toH.length();
          if (d < 2.2) {
            if (b.kind === 'prop') {
              handle.swallowed++;
              this.props.shatter(b.ref as Prop, toH.normalize().multiplyScalar(4), 4, 3);
            }
            continue;
          }
          const dir = toH.divideScalar(d);
          const swirl = new THREE.Vector3(-dir.z, 0.28, dir.x).normalize();
          const pull = (1 - d / pullR) * 18 * dt;
          this.props.push(b, dir.multiplyScalar(pull).addScaledVector(swirl, pull * 0.7), 1.2);
        }
        for (const ch of this.chunks.near(pos, pullR)) {
          if (!ch.alive || ch.fixed) continue;
          const p = this.chunks.centre(ch);
          const toH = pos.clone().sub(p);
          const d = toH.length();
          if (d < 2.2) { handle.swallowed++; continue; }
          const dir = toH.divideScalar(d);
          const swirl = new THREE.Vector3(-dir.z, 0.25, dir.x).normalize();
          const pull = (1 - d / pullR) * 16 * dt;
          this.chunks.push(ch, dir.multiplyScalar(pull).addScaledVector(swirl, pull * 0.65), 1.1);
        }

        if (t >= duration) {
          cleanup();
          return false;
        }
        return true;
      },
    });
  }

  /** Radiant White-Hole emergence portal on the new planet that showers cosmic debris out behind you! */
  spawnExitPortal(at: THREE.Vector3, forward: THREE.Vector3, swallowed: number): void {
    const portalPos = at.clone().addScaledVector(forward, 5.5).add(new THREE.Vector3(0, 2.6, 0));
    this.fx.light(portalPos, 0x9ef0ff, 520, 1.1, 45);
    this.fx.ring(portalPos, forward.clone().negate(), new THREE.Color(1.4, 3.6, 5.6), 0.5, 11, 0.85, 0.26);
    this.fx.ring(portalPos, forward.clone().negate(), new THREE.Color(3.6, 1.3, 5.4), 0.3, 8.2, 0.68, 0.22);
    this.fx.sparks(portalPos, new THREE.Color(1.5, 3.6, 5.8), 65, 16, 0.35, 4);
    this.fx.sparks(portalPos, new THREE.Color(3.8, 1.4, 5.2), 45, 13, 0.32, 3);
    this.fx.fogBurst(0.014, 0x7058d6, 0.6);
    // Spit out glowing cosmic rock chunks carried through the black hole onto the new planet!
    const count = Math.min(8, Math.max(4, swallowed));
    const rock = this.meteorRock.clone();
    rock.scale.setScalar(0.95);
    rock.updateMatrixWorld(true);
    const rockParts = partsOf(rock, new THREE.Matrix4());
    const frame = new THREE.Matrix4().makeTranslation(portalPos.x, portalPos.y, portalPos.z);
    for (const parts of shatterParts(rockParts, count)) {
      const vel = forward.clone().multiplyScalar(12 + Math.random() * 10).add(randomInSphere(new THREE.Vector3(), 6)).add(new THREE.Vector3(0, 4 + Math.random() * 5, 0));
      this.chunks.spawn(parts, frame, { stuff: 'stone', colour: new THREE.Color(0.55, 0.42, 0.78), owner: 'prop', vel, angvel: randomInSphere(new THREE.Vector3(), 9), life: 8 + Math.random() * 4 });
    }
  }
}

function clamp01(v: number): number { return Math.max(0, Math.min(1, v)); }
