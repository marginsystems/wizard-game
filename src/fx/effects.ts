import * as THREE from 'three';
import { ParticleSystem } from './particles.ts';
import type { Post } from './post.ts';
import { MAX_BLASTS, type FieldUniforms } from '../world/grass.ts';
import { valueNoise } from '../util.ts';
import { heightAt } from '../world/terrain.ts';

const rand = (a: number, b: number): number => a + Math.random() * (b - a);
const v3 = new THREE.Vector3();

export function randomInSphere(out: THREE.Vector3, r = 1): THREE.Vector3 {
  do out.set(rand(-1, 1), rand(-1, 1), rand(-1, 1)); while (out.lengthSq() > 1);
  return out.multiplyScalar(r);
}

interface Ring { mesh: THREE.Mesh; t: number; life: number; r0: number; r1: number; mat: THREE.ShaderMaterial }
interface Flash { light: THREE.PointLight; t: number; life: number; peak: number }
interface Decal { mesh: THREE.Mesh; t: number; life: number }
interface Blast { v: THREE.Vector4; t: number; life: number; r0: number; r1: number; strength: number }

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
  glow = new ParticleSystem(9000, 'glow');
  smoke = new ParticleSystem(5000, 'smoke');
  private trauma = 0;
  private shakeTime = 0;
  private hitstop = 0;
  private flashes: Flash[] = [];
  private rings: Ring[] = [];
  private decals: Decal[] = [];
  private blasts: Blast[] = [];
  private zoom = 0;
  private aberration = 0;
  private screenFlash = 0;
  private fovKick = 0;
  readonly shakeOffset = new THREE.Vector3();
  readonly shakeRot = new THREE.Euler();
  private scorchTexture: THREE.Texture;

  constructor(private scene: THREE.Scene, private post: Post, private field: FieldUniforms) {
    scene.add(this.glow.points, this.smoke.points);
    for (let i = 0; i < 6; i++) {
      const light = new THREE.PointLight(0xffaa55, 0, 22, 1.6);
      light.visible = true;
      scene.add(light);
      this.flashes.push({ light, t: 1, life: 1, peak: 0 });
    }
    this.scorchTexture = makeScorchTexture();
  }

  /** 0..1, squared for the actual shake so small hits stay subtle. */
  shake(amount: number): void { this.trauma = Math.min(1.2, this.trauma + amount); }

  freeze(seconds: number): void { this.hitstop = Math.max(this.hitstop, seconds * 0.6); }

  /** Game time scale: near zero during hitstop, eased back out. */
  // A brief slow-down on big hits, not a freeze: a full stop reads as canned animation.
  timeScale(): number { return this.hitstop > 0 ? 0.3 : 1; }

  punch(zoom: number, aberration: number, flash = 0, fov = 0): void {
    this.zoom = Math.max(this.zoom, zoom);
    this.aberration = Math.max(this.aberration, aberration);
    this.screenFlash = Math.max(this.screenFlash, flash);
    this.fovKick = Math.max(this.fovKick, fov);
  }

  fov(): number { return this.fovKick; }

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

  ring(pos: THREE.Vector3, normal: THREE.Vector3, colour: THREE.ColorRepresentation, r0: number, r1: number, life: number, thickness = 0.25): void {
    const mat = new THREE.ShaderMaterial({
      vertexShader: RING_VERT,
      fragmentShader: RING_FRAG,
      uniforms: { uColour: { value: new THREE.Color(colour) }, uAlpha: { value: 1 }, uThickness: { value: thickness } },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat);
    mesh.position.copy(pos);
    mesh.lookAt(v3.copy(pos).add(normal));
    mesh.renderOrder = 11;
    this.scene.add(mesh);
    this.rings.push({ mesh, t: 0, life, r0, r1, mat });
  }

  scorch(pos: THREE.Vector3, radius: number): void {
    const mat = new THREE.MeshBasicMaterial({ map: this.scorchTexture, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, opacity: 0.85 });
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
    this.hitstop = Math.max(0, this.hitstop - realDt);
    this.glow.update(dt);
    this.smoke.update(dt);

    this.trauma = Math.max(0, this.trauma - realDt * 1.5);
    this.shakeTime += realDt * 28;
    const s = this.trauma * this.trauma;
    const n = (o: number): number => (valueNoise(this.shakeTime + o, o * 3.7) * 2 - 1);
    this.shakeOffset.set(n(1) * 0.32 * s, n(2) * 0.32 * s, n(3) * 0.18 * s);
    this.shakeRot.set(n(4) * 0.055 * s, n(5) * 0.055 * s, n(6) * 0.09 * s);

    this.zoom = Math.max(0, this.zoom - realDt * 3.2);
    this.aberration = Math.max(0, this.aberration - realDt * 3);
    this.screenFlash = Math.max(0, this.screenFlash - realDt * 4.5);
    this.fovKick *= Math.exp(-realDt * 6);
    const u = this.post.impact.uniforms;
    u['uZoom']!.value = this.zoom;
    u['uAberration']!.value = this.aberration + s * 0.6;
    u['uFlash']!.value = this.screenFlash;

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
