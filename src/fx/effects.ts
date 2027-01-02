import * as THREE from 'three';
import { ParticleSystem } from './particles.ts';
import type { Post } from './post.ts';
import { MAX_BLASTS, type FieldUniforms } from '../world/grass.ts';
import { Spring } from '../util.ts';
import { heightAt } from '../world/terrain.ts';

const rand = (a: number, b: number): number => a + Math.random() * (b - a);
const v3 = new THREE.Vector3();

export function randomInSphere(out: THREE.Vector3, r = 1): THREE.Vector3 {
  do out.set(rand(-1, 1), rand(-1, 1), rand(-1, 1)); while (out.lengthSq() > 1);
  return out.multiplyScalar(r);
}

interface Ring { mesh: THREE.Mesh; t: number; life: number; r0: number; r1: number; mat: THREE.ShaderMaterial; spin?: number }
interface Flash { light: THREE.PointLight; t: number; life: number; peak: number }
interface Decal { mesh: THREE.Mesh; t: number; life: number }
interface Blast { v: THREE.Vector4; t: number; life: number; r0: number; r1: number; strength: number }

const SIGIL_FRAG = /* glsl */ `
  uniform vec3 uColour;
  uniform float uAlpha;
  uniform float uTime;
  varying vec2 vUv;
  float sdSegment(vec2 p, vec2 a, vec2 b) {
    vec2 pa = p - a, ba = b - a;
    float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
    return length(pa - ba * h);
  }
  void main() {
    vec2 p = (vUv - 0.5) * 2.0;
    float r = length(p);
    if (r > 1.0) discard;
    float a = atan(p.y, p.x);
    // Concentric arcane rings
    float outerRing = smoothstep(0.032, 0.008, abs(r - 0.94));
    float midRing = smoothstep(0.025, 0.006, abs(r - 0.78));
    float innerRing = smoothstep(0.025, 0.006, abs(r - 0.46));
    float coreRing = smoothstep(0.022, 0.005, abs(r - 0.22));
    // Runic notches around the outer band (0.78..0.94)
    float runeBand = smoothstep(0.79, 0.81, r) * smoothstep(0.93, 0.91, r);
    float ticks = smoothstep(0.3, 0.7, sin(a * 24.0 + uTime * 2.2) * cos(a * 12.0 - r * 28.0));
    float runes = runeBand * ticks * 0.9;
    // Dual counter-rotating 6-point hexagram star inside midRing
    float rot1 = a + uTime * 0.65;
    float rot2 = a - uTime * 0.55;
    vec2 p1 = vec2(cos(rot1), sin(rot1)) * r;
    vec2 p2 = vec2(cos(rot2), sin(rot2)) * r;
    float star = 0.0;
    for (int i = 0; i < 3; i++) {
      float th = float(i) * 2.0943951;
      float th2 = th + 2.0943951;
      vec2 v0 = vec2(cos(th), sin(th)) * 0.76;
      vec2 v1 = vec2(cos(th2), sin(th2)) * 0.76;
      star = max(star, smoothstep(0.024, 0.006, sdSegment(p1, v0, v1)));
      vec2 u0 = vec2(cos(th + 1.0471975), sin(th + 1.0471975)) * 0.76;
      vec2 u1 = vec2(cos(th2 + 1.0471975), sin(th2 + 1.0471975)) * 0.76;
      star = max(star, smoothstep(0.024, 0.006, sdSegment(p2, u0, u1)));
    }
    // Inner glowing mandala petals
    float petal = smoothstep(0.022, 0.006, abs(r - (0.34 + 0.09 * cos(a * 8.0 - uTime * 1.4))));
    float fill = (1.0 - smoothstep(0.0, 0.95, r)) * 0.16;
    float glow = outerRing * 1.35 + midRing * 1.1 + innerRing + coreRing + runes + star * 1.15 + petal * 0.85 + fill;
    vec3 col = mix(uColour, vec3(1.8, 1.7, 1.3), clamp(outerRing + star * 0.5, 0.0, 1.0));
    gl_FragColor = vec4(col, clamp(glow, 0.0, 1.4) * uAlpha);
  }
`;

const RING_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
`;
const RING_FRAG = /* glsl */ `
  uniform vec3 uColour;
  uniform float uAlpha;
  uniform float uThickness;
  varying vec2 vUv;
  void main() {
    float r = length(vUv - 0.5) * 2.0;
    float band = smoothstep(1.0 - uThickness, 1.0 - uThickness * 0.4, r) * smoothstep(1.0, 0.94, r);
    float inner = smoothstep(1.0 - uThickness * 2.5, 1.0, r) * 0.25;
    gl_FragColor = vec4(uColour, (band + inner) * uAlpha);
  }
`;

/**
 * Screen shake, hitstop, flashes, shockwave rings, scorch marks and the grass
 * blasts. Everything that makes a hit feel like a hit.
 */
export class Effects {
  glow = new ParticleSystem(5000, 'glow');
  smoke = new ParticleSystem(2400, 'smoke');
  private sx = new Spring(0, 175, 18);
  private sy = new Spring(0, 165, 17);
  private sr = new Spring(0, 145, 16);
  private fovSpring = new Spring(0, 130, 15);
  private hitstop = 0;
  private bulletTimer = 0;
  private bulletScale = 0.38;
  private slowMoTarget = 0;
  private slowMo = 0;
  private motionBlur = 0;
  private wetLensAmt = 0.22;
  private solarGlowTarget = 0;
  private solarGlow = 0;
  private warpTarget = 0;
  private warp = 0;
  private elapsed = 0;
  private flashes: Flash[] = [];
  private rings: Ring[] = [];
  private decals: Decal[] = [];
  private blasts: Blast[] = [];
  private zoom = 0;
  private aberration = 0;
  private screenFlash = 0;
  private flashCol = new THREE.Color(1, 0.92, 0.75);
  readonly fogTint = new THREE.Color(0.55, 0.45, 0.85);
  fogBoost = 0;
  fogBlend = 0;
  readonly shakeOffset = new THREE.Vector3();
  readonly shakeRot = new THREE.Euler();
  private scene: THREE.Scene;
  private post: Post;
  private field: FieldUniforms;
  private scorchTexture: THREE.Texture;

  constructor(scene: THREE.Scene, post: Post, field: FieldUniforms) {
    this.scene = scene;
    this.post = post;
    this.field = field;
    scene.add(this.glow.points, this.smoke.points);
    // Keep flash light pool lean (3 PointLights) so PBR fragment shaders stay fast at 60 FPS!
    for (let i = 0; i < 3; i++) {
      const light = new THREE.PointLight(0xffaa55, 0, 22, 1.6);
      light.visible = true;
      scene.add(light);
      this.flashes.push({ light, t: 1, life: 1, peak: 0 });
    }
    this.scorchTexture = makeScorchTexture();
  }

  /** Silky iOS-spring camera recoil impulse (gentle, elastic, zero harsh jitter!). */
  shake(amount: number): void {
    const a = Math.min(1.0, Math.max(0, amount));
    const dir = Math.random() < 0.5 ? 1 : -1;
    this.sx.velocity += dir * a * 0.42;
    this.sy.velocity -= a * 0.55;
    this.sr.velocity += dir * a * 0.14;
  }

  /** Distance-attenuated spring settle for collapsing buildings & distant blasts. */
  shakeAt(pos: THREE.Vector3, listener: THREE.Vector3, amount: number, reach = 42): void {
    const d = pos.distanceTo(listener);
    if (d >= reach) return;
    const fall = 1 - d / reach;
    this.shake(amount * fall * fall * 0.75);
  }

  /** Swell a subtle colored atmospheric fog mist whenever a dramatic spell or Black Hole fires! */
  fogBurst(densityBoost: number, colour: THREE.ColorRepresentation = 0x8a72c8, blend = 0.45): void {
    this.fogBoost = Math.min(0.022, Math.max(this.fogBoost, densityBoost));
    this.fogBlend = Math.min(0.75, Math.max(this.fogBlend, blend));
    this.fogTint.set(colour);
  }

  /** Splash glistening refractive water droplets onto the camera lens (slowly beads & dries). */
  splashLens(amount = 0.9): void { this.wetLensAmt = Math.min(1.0, Math.max(this.wetLensAmt, amount)); }

  /** Relativistic Black Hole portal warp tunnel strength (0..1). */
  setWarp(amount: number): void { this.warpTarget = Math.max(0, Math.min(1, amount)); }

  freeze(seconds: number): void { this.hitstop = Math.max(this.hitstop, seconds * 0.45); }

  /** Smooth cinematic bullet-time glide (great for Cleave slices & heavy impacts — makes physics feel ultra-smooth!). */
  bulletTime(seconds: number, scale = 0.36): void {
    this.bulletTimer = Math.max(this.bulletTimer, seconds);
    this.bulletScale = Math.min(this.bulletScale, scale);
  }

  /** Smooth time dilation (0 = normal, 1 = precision Cleave slow-mo). */
  setSlowMo(amount: number): void { this.slowMoTarget = Math.max(0, Math.min(1, amount)); }

  /** Warm golden screen-edge radiance while charging Zenith. */
  setSolarGlow(amount: number): void { this.solarGlowTarget = Math.max(0, Math.min(1, amount)); }

  /** Game time scale: slows smoothly for Cleave precision aiming, bullet-time slices, or heavy impacts. */
  timeScale(): number {
    const hitScale = this.hitstop > 0 ? 0.32 : 1;
    const bullet = this.bulletTimer > 0 ? this.bulletScale : 1;
    const slowScale = 1 - this.slowMo * 0.82; // down to 0.18x while aiming Cleave!
    return Math.min(hitScale, bullet, slowScale);
  }

  punch(zoom: number, aberration: number, flash = 0, fov = 0, colour?: THREE.ColorRepresentation): void {
    this.zoom = Math.max(this.zoom, zoom * 0.65);
    this.aberration = Math.max(this.aberration, aberration * 0.55);
    if (flash >= this.screenFlash && colour !== undefined) this.flashCol.set(colour);
    this.screenFlash = Math.max(this.screenFlash, flash * 0.85);
    this.fovSpring.velocity += fov * 3.8;
  }

  fov(): number { return Math.max(-0.12, Math.min(0.45, this.fovSpring.value)); }

  light(pos: THREE.Vector3, colour: THREE.ColorRepresentation, intensity: number, life: number, distance = 22): void {
    let f = this.flashes.find((x) => x.t >= x.life) ?? this.flashes.reduce((a, b) => (a.t / a.life > b.t / b.life ? a : b));
    f.light.position.copy(pos);
    f.light.color.set(colour);
    f.light.distance = distance;
    f.t = 0; f.life = life; f.peak = intensity;
  }

  /** A light that follows something; returns a handle to move it and release it. */
  attachLight(colour: THREE.ColorRepresentation, intensity: number, distance = 14): { set(p: THREE.Vector3): void; release(): void } {
    const f = this.flashes.find((x) => x.t >= x.life) ?? this.flashes[0]!;
    f.light.color.set(colour);
    f.light.distance = distance;
    f.t = 0; f.life = 1e9; f.peak = intensity;
    return {
      set: (p) => f.light.position.copy(p),
      release: () => { f.t = 1; f.life = 1; f.light.intensity = 0; },
    };
  }

  /** One material of each kind the blast effects create on the fly, for shader warm-up at load. */
  warmMaterials(): THREE.Material[] {
    return [this.ringMaterial(new THREE.Color(), 0.25), this.createSigil().mat, this.scorchMaterial()];
  }

  private ringMaterial(colour: THREE.ColorRepresentation, thickness: number): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      vertexShader: RING_VERT,
      fragmentShader: RING_FRAG,
      uniforms: { uColour: { value: new THREE.Color(colour) }, uAlpha: { value: 1 }, uThickness: { value: thickness } },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });
  }

  ring(pos: THREE.Vector3, normal: THREE.Vector3, colour: THREE.ColorRepresentation, r0: number, r1: number, life: number, thickness = 0.25): void {
    const mat = this.ringMaterial(colour, thickness);
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat);
    mesh.position.copy(pos);
    mesh.lookAt(v3.copy(pos).add(normal));
    mesh.renderOrder = 11;
    this.scene.add(mesh);
    this.rings.push({ mesh, t: 0, life, r0, r1, mat });
  }

  /** Create a reusable live rotating arcane magic circle mesh (for Zenith & Meteor targeting). */
  createSigil(colour: THREE.ColorRepresentation = new THREE.Color(3.2, 2.2, 0.35)): { mesh: THREE.Mesh; mat: THREE.ShaderMaterial } {
    const mat = new THREE.ShaderMaterial({
      vertexShader: RING_VERT,
      fragmentShader: SIGIL_FRAG,
      uniforms: { uColour: { value: new THREE.Color(colour) }, uAlpha: { value: 1 }, uTime: { value: 0 } },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat);
    mesh.rotation.x = -Math.PI / 2;
    mesh.renderOrder = 11;
    return { mesh, mat };
  }

  /** One-shot expanding rotating arcane sigil on the ground. */
  sigil(pos: THREE.Vector3, colour: THREE.ColorRepresentation, r0: number, r1: number, life: number): void {
    const { mesh, mat } = this.createSigil(colour);
    mesh.position.copy(pos);
    this.scene.add(mesh);
    this.rings.push({ mesh, t: 0, life, r0, r1, mat, spin: 0.9 });
  }

  private scorchMaterial(): THREE.MeshBasicMaterial {
    return new THREE.MeshBasicMaterial({ map: this.scorchTexture, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, opacity: 0.85 });
  }

  scorch(pos: THREE.Vector3, radius: number): void {
    const mat = this.scorchMaterial();
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(radius * 2, radius * 2), mat);
    mesh.rotation.x = -Math.PI / 2;
    mesh.rotation.z = Math.random() * 6.28;
    mesh.position.set(pos.x, heightAt(pos.x, pos.z) + 0.06, pos.z);
    this.scene.add(mesh);
    this.decals.push({ mesh, t: 0, life: 14 });
    if (this.decals.length > 24) this.decals[0]!.t = Math.max(this.decals[0]!.t, this.decals[0]!.life - 1);
  }

  /** Flatten grass outward from a point. */
  blast(x: number, z: number, radius: number, strength: number, life = 1.6): void {
    let slot = this.blasts.length < MAX_BLASTS ? null : this.blasts.reduce((a, b) => (a.t / a.life > b.t / b.life ? a : b));
    if (!slot) {
      slot = { v: this.field.uBlasts.value[this.blasts.length]!, t: 0, life, r0: radius * 0.3, r1: radius, strength };
      this.blasts.push(slot);
    }
    slot.v.set(x, z, radius * 0.3, strength);
    slot.t = 0; slot.life = life; slot.r0 = radius * 0.3; slot.r1 = radius; slot.strength = strength;
  }

  // ---- canned bursts -------------------------------------------------------

  sparks(pos: THREE.Vector3, colour: THREE.Color, count: number, speed: number, size = 0.35, gravity = 6): void {
    for (let i = 0; i < count; i++) {
      this.glow.spawn({
        pos, vel: randomInSphere(new THREE.Vector3(), speed), life: rand(0.25, 0.7),
        size: size * rand(0.6, 1.3), sizeEnd: 0, colour, gravity, drag: 2.2,
      });
    }
  }

  fireBurst(pos: THREE.Vector3, radius: number): void {
    const hot = new THREE.Color(3, 1.9, 0.9), mid = new THREE.Color(2.4, 0.75, 0.15), dark = new THREE.Color(0.6, 0.12, 0.02);
    for (let i = 0; i < 110 * radius / 4; i++) {
      const dir = randomInSphere(new THREE.Vector3(), 1);
      this.glow.spawn({
        pos: v3.copy(pos).addScaledVector(dir, radius * 0.2), vel: dir.multiplyScalar(radius * rand(2, 5)), life: rand(0.35, 0.9),
        size: radius * rand(0.5, 1.1), sizeEnd: radius * 0.1, colour: Math.random() < 0.4 ? hot : mid, colourEnd: dark, gravity: -3, drag: 3.2,
      });
    }
    for (let i = 0; i < 22 * radius / 4; i++) {
      const dir = randomInSphere(new THREE.Vector3(), 1);
      dir.y = Math.abs(dir.y) * 0.7 + 0.3;
      const grey = rand(0.1, 0.2);
      this.smoke.spawn({
        pos: v3.copy(pos).addScaledVector(dir, radius * 0.4), vel: dir.multiplyScalar(radius * rand(1, 2.4)), life: rand(1.2, 2.4),
        size: radius * rand(0.5, 0.9), sizeEnd: radius * 1.5, colour: new THREE.Color(grey, grey * 0.95, grey * 0.9), alpha: 0.38, gravity: -1.4, drag: 1.6,
      });
    }
    this.sparks(pos, new THREE.Color(4, 2.2, 0.8), Math.round(60 * radius / 4), radius * 6, 0.25, 9);
  }

  dust(pos: THREE.Vector3, radius: number, count: number, colour = new THREE.Color(0.55, 0.47, 0.36)): void {
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const dir = new THREE.Vector3(Math.cos(a), rand(0.05, 0.5), Math.sin(a));
      this.smoke.spawn({
        pos: v3.copy(pos).addScaledVector(dir, radius * rand(0.1, 0.5)), vel: dir.multiplyScalar(radius * rand(1.5, 4)), life: rand(1, 2.2),
        size: radius * rand(0.35, 0.7), sizeEnd: radius * 1.1, colour, alpha: 0.5, gravity: -0.4, drag: 2.4,
      });
    }
  }

  chips(pos: THREE.Vector3, colour: THREE.Color, count: number, speed: number): void {
    for (let i = 0; i < count; i++) {
      this.smoke.spawn({
        pos, vel: randomInSphere(new THREE.Vector3(), speed).add(new THREE.Vector3(0, speed * 0.5, 0)), life: rand(0.6, 1.3),
        size: rand(0.08, 0.18), sizeEnd: 0.05, colour, alpha: 1, gravity: 14, drag: 0.6,
      });
    }
  }

  // ---- per frame -----------------------------------------------------------

  update(realDt: number, dt: number, camera: THREE.Camera): void {
    this.elapsed += realDt;
    this.hitstop = Math.max(0, this.hitstop - realDt);
    if (this.bulletTimer > 0) {
      this.bulletTimer = Math.max(0, this.bulletTimer - realDt);
      if (this.bulletTimer === 0) this.bulletScale = 0.42;
    }
    this.slowMo += (this.slowMoTarget - this.slowMo) * (1 - Math.exp(-realDt * (this.slowMoTarget > this.slowMo ? 14 : 18)));
    this.solarGlow += (this.solarGlowTarget - this.solarGlow) * (1 - Math.exp(-realDt * 8));
    this.warp += (this.warpTarget - this.warp) * (1 - Math.exp(-realDt * (this.warpTarget > this.warp ? 10 : 5.5)));
    this.glow.update(dt);
    this.smoke.update(dt);

    // Dynamic GPU temporal frame-blending / motion blur: enabled ONLY during slow-mo, Cleave bullet-time,
    // heavy impacts, or dimensional warps (skips an entire full-screen pass during normal exploration for max FPS!).
    const wantBlur = Math.min(
      0.62,
      this.slowMo * 0.38 + (this.bulletTimer > 0 ? 0.44 : 0) + this.zoom * 0.30 + this.warp * 0.52,
    );
    this.motionBlur += (wantBlur - this.motionBlur) * (1 - Math.exp(-realDt * 12));
    const blurOn = this.motionBlur > 0.08;
    this.post.setAfterimage(blurOn, blurOn ? Math.min(0.68, 0.14 + this.motionBlur) : 0, realDt);

    // Silky iOS-27 spring camera recoil (fluid elastic settle, gently clamped — never nauseating!)
    const ox = Math.max(-0.075, Math.min(0.075, this.sx.update(realDt)));
    const oy = Math.max(-0.085, Math.min(0.085, this.sy.update(realDt)));
    const rr = Math.max(-0.016, Math.min(0.016, this.sr.update(realDt)));
    this.fovSpring.update(realDt);
    this.shakeOffset.set(ox, oy, Math.abs(oy) * -0.18);
    this.shakeRot.set(oy * 0.14, ox * -0.09, rr);

    // Smooth atmospheric event fog dissipation!
    this.fogBoost *= Math.exp(-realDt * 1.45);
    this.fogBlend *= Math.exp(-realDt * 1.35);

    this.zoom = Math.max(0, this.zoom - realDt * 3.0);
    this.aberration = Math.max(0, this.aberration - realDt * 3.2);
    this.screenFlash = Math.max(0, this.screenFlash - realDt * 3.8);
    // Slowly dry camera lens droplets back down to a whisper-subtle morning mist sheen (0.14).
    this.wetLensAmt += (0.14 - this.wetLensAmt) * (1 - Math.exp(-realDt * 0.45));

    const u = this.post.impact.uniforms;
    u['uZoom']!.value = this.zoom;
    u['uAberration']!.value = this.aberration;
    u['uFlash']!.value = this.screenFlash;
    (u['uFlashColour']!.value as THREE.Color).copy(this.flashCol);
    u['uTimeSlow']!.value = this.slowMo;
    u['uSolarGlow']!.value = this.solarGlow;
    u['uWarp']!.value = this.warp;
    u['uTime']!.value = this.elapsed;
    u['uWetLens']!.value = this.wetLensAmt;

    for (const f of this.flashes) {
      if (f.t >= f.life) { f.light.intensity = 0; continue; }
      f.t += dt;
      const k = 1 - Math.min(1, f.t / f.life);
      f.light.intensity = f.peak * (f.life > 1e8 ? 1 : k * k);
    }

    for (let i = this.rings.length - 1; i >= 0; i--) {
      const r = this.rings[i]!;
      r.t += dt;
      const k = Math.min(1, r.t / r.life);
      const e = 1 - Math.pow(1 - k, 3);
      r.mesh.scale.setScalar(r.r0 + (r.r1 - r.r0) * e);
      if (r.spin) r.mat.uniforms['uTime']!.value = r.t * r.spin * 2.5;
      r.mat.uniforms['uAlpha']!.value = (1 - k) * (1 - k) * 1.6;
      if (k >= 1) {
        this.scene.remove(r.mesh);
        r.mesh.geometry.dispose();
        r.mat.dispose();
        this.rings.splice(i, 1);
      }
    }

    for (let i = this.decals.length - 1; i >= 0; i--) {
      const d = this.decals[i]!;
      d.t += dt;
      const fade = 1 - Math.max(0, (d.t - (d.life - 3)) / 3);
      (d.mesh.material as THREE.MeshBasicMaterial).opacity = 0.85 * fade;
      if (d.t >= d.life) {
        this.scene.remove(d.mesh);
        d.mesh.geometry.dispose();
        (d.mesh.material as THREE.Material).dispose();
        this.decals.splice(i, 1);
      }
    }

    for (const b of this.blasts) {
      b.t += dt;
      const k = Math.min(1, b.t / b.life);
      const grow = 1 - Math.pow(1 - Math.min(1, k * 4), 3);
      b.v.z = b.r0 + (b.r1 - b.r0) * grow;
      // Blades spring back with a little overshoot.
      b.v.w = b.strength * Math.max(0, (1 - k) * Math.cos(k * 2.2)) ;
    }
    void camera;
  }

  dispose(): void {
    this.scorchTexture.dispose();
  }
}

function makeScorchTexture(): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(64, 64, 4, 64, 64, 62);
  grad.addColorStop(0, 'rgba(10,6,4,0.95)');
  grad.addColorStop(0.45, 'rgba(25,14,8,0.75)');
  grad.addColorStop(1, 'rgba(30,20,10,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  for (let i = 0; i < 26; i++) {
    const a = Math.random() * Math.PI * 2, r = 20 + Math.random() * 38;
    g.fillStyle = `rgba(15,8,4,${0.2 + Math.random() * 0.3})`;
    g.beginPath();
    g.arc(64 + Math.cos(a) * r, 64 + Math.sin(a) * r, 3 + Math.random() * 7, 0, Math.PI * 2);
    g.fill();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
