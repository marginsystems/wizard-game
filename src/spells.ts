import * as THREE from 'three';
import { RAPIER, type Physics } from './physics.ts';
import type { Destructibles, Prop } from './destructibles.ts';
import type { Chunk, Chunks } from './chunks.ts';
import type { Effects } from './fx/effects.ts';
import { randomInSphere } from './fx/effects.ts';
import type { Sfx } from './audio.ts';
import type { SpellKind } from './hand/gestures.ts';
import { heightAt } from './world/terrain.ts';
import { type Kit, piece } from './world/kit.ts';
import { partsOf, shatterParts } from './slice.ts';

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

export const SPELL_INFO: Record<SpellKind, { name: string; colour: string; cooldown: number }> = {
  cleave: { name: 'Cleave', colour: '#8fd8ff', cooldown: 0.28 },
  fireball: { name: 'Fireball', colour: '#ff9b4d', cooldown: 0.35 },
  push: { name: 'Force Push', colour: '#c9a2ff', cooldown: 0.6 },
  meteor: { name: 'Meteor', colour: '#ffcf6a', cooldown: 1.1 },
};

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
  private active: Active[] = [];
  private arc = arcGeometry(2.1, 3.3, Math.PI * 0.95);
  private meteorRock: THREE.Object3D;

  constructor(private scene: THREE.Scene, private physics: Physics, private props: Destructibles, private chunks: Chunks, private fx: Effects, private sfx: Sfx, kit: Kit, private playerCollider: () => RAPIER.Collider) {
    this.meteorRock = piece(kit, 'Rock_B');
  }

  cast(c: CastRequest): void {
    if (c.spell === 'cleave') this.cleave(c);
    else if (c.spell === 'fireball') this.fireball(c);
    else if (c.spell === 'push') this.push(c);
    else this.meteor(c);
  }

  update(dt: number): void {
    this.active = this.active.filter((a) => a.update(dt));
  }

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
    const mat = new THREE.ShaderMaterial({
      vertexShader: SLASH_VERT, fragmentShader: SLASH_FRAG,
      uniforms: { uColour: { value: new THREE.Color(0.6, 1.6, 3.6) }, uAlpha: { value: 1 } },
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(this.arc, mat);
    mesh.quaternion.setFromRotationMatrix(basis).premultiply(tilt);
    const start = plane.projectPoint(c.origin, new THREE.Vector3());
    const centre = start.clone().addScaledVector(fwd, -2.2);
    mesh.position.copy(centre);
    mesh.renderOrder = 12;
    this.scene.add(mesh);
    const glow = mesh.clone();
    glow.material = mat.clone();
    (glow.material as THREE.ShaderMaterial).uniforms['uColour']!.value = new THREE.Color(0.3, 0.5, 1.6);
    glow.scale.setScalar(1.25);
    mesh.add(glow);
    glow.position.set(0, 0, 0);
    glow.quaternion.identity();
    this.slashLine(c);

    this.sfx.whoosh(0.45, 2400, 380, 0.9, 1.2);
    this.sfx.shimmer(660, 0.08, 0.5);
    this.fx.shake(0.22);
    this.fx.punch(0.25, 0.6, 0, 0.12);

    const hit = new Set<Prop>();
    const done = new Set<number>();
    const speed = 52;
    const range = 48 * power;
    let travelled = 0, t = 0;
    const eye = c.eye.clone();
    this.active.push({
      update: (dt) => {
        t += dt;
        const step = speed * dt;
        travelled += step;
        mesh.position.addScaledVector(fwd, step);
        // Grow with distance so the blade keeps its size on screen.
        const grow = 1 + travelled / 9;
        mesh.scale.setScalar(grow * power);
        const alpha = Math.min(1, t * 20) * (1 - Math.max(0, (travelled - range * 0.7) / (range * 0.3)));
        mat.uniforms['uAlpha']!.value = alpha;
        (glow.material as THREE.ShaderMaterial).uniforms['uAlpha']!.value = alpha * 0.5;
        const reach = 3.3 * grow * power;
        const front = tmp.copy(mesh.position).sub(eye).dot(fwd) + reach;
        const edgeCentre = tmp2.copy(mesh.position).addScaledVector(fwd, reach * 0.75);
        for (let i = 0; i < 3; i++) {
          const a = (Math.random() - 0.5) * Math.PI * 0.9;
          const p = mesh.position.clone().addScaledVector(fwd, Math.cos(a) * reach).addScaledVector(swipe, Math.sin(a) * reach);
          this.fx.glow.spawn({ pos: p, vel: fwd.clone().multiplyScalar(6).add(randomInSphere(new THREE.Vector3(), 2)), life: 0.35, size: 0.35, sizeEnd: 0, colour: new THREE.Color(0.8, 1.8, 3.5), drag: 3 });
        }
        const dv = fwd.clone().setY(0).normalize().multiplyScalar(7 * power).addScaledVector(swipe, 5 * power).add(new THREE.Vector3(0, 2, 0));
        // Buildings and loose pieces: cut exactly along the plane once the blade reaches them.
        let cutsThisFrame = 0;
        for (const ch of this.chunks.near(edgeCentre, reach * 1.6 + 6)) {
          if (done.has(ch.id) || cutsThisFrame >= 3) continue;
          const p = this.chunks.centre(ch);
          if (Math.abs(plane.distanceToPoint(p)) > ch.radius) continue;
          const rel = p.clone().sub(eye);
          const depth = rel.dot(fwd);
          if (depth - ch.radius > front || depth + ch.radius < 0.5) continue;
          if (Math.abs(p.clone().sub(mesh.position).dot(swipe)) > reach * 1.6 + ch.radius) continue;
          done.add(ch.id);
          // Pieces fall sideways across the view rather than away from it.
          const pieces = this.chunks.cut(ch, plane, swipe.clone().multiplyScalar(1.3 * power).add(new THREE.Vector3(0, 0.2, 0)), 0.6 * power, swipe);
          if (!pieces) continue;
          cutsThisFrame++;
          for (const n of pieces) done.add(n.id);
          const big = ch.extent > 4;
          this.fx.freeze(big ? 0.08 : 0.04);
          this.fx.shake(big ? 0.45 : 0.12);
          if (big) this.fx.punch(0.35, 0.8, 0.05, 0.15);
        }
        // Props in the blade's path.
        for (const b of this.props.bodiesNear(edgeCentre, reach * 1.05)) {
          if (b.kind === 'chunk') continue;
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
    const mat = new THREE.ShaderMaterial({
      vertexShader: SLASH_VERT,
      fragmentShader: /* glsl */ `
        uniform float uReveal;
        uniform float uAlpha;
        varying vec2 vUv;
        void main() {
          float across = 1.0 - abs(vUv.y - 0.5) * 2.0;
          float head = smoothstep(uReveal, uReveal - 0.08, vUv.x);
          float tail = smoothstep(0.0, 0.35, vUv.x);
          vec3 c = mix(vec3(0.5, 1.2, 3.0), vec3(3.0), pow(across, 3.0));
          gl_FragColor = vec4(c, across * head * tail * uAlpha);
        }`,
      uniforms: { uReveal: { value: 0 }, uAlpha: { value: 1 } },
      transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    });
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
    const list = this.chunks.near(at, radius).sort((a, b) => this.chunks.centre(a).distanceTo(at) - this.chunks.centre(b).distanceTo(at));
    for (const ch of list) {
      const centre = this.chunks.centre(ch);
      const off = centre.clone().sub(at);
      const d = Math.max(0, off.length() - ch.radius * 0.5);
      const fall = 1 - Math.min(1, d / radius);
      const dir = off.normalize();
      dir.y = Math.abs(dir.y) + 0.6;
      dir.normalize();
      const dv = dir.multiplyScalar((6 + 12 * fall) * (burst / 12));
      if (ch.extent > 3.5) {
        if (carves >= maxCarves) continue;
        carves++;
        this.chunks.carve(ch, at, hole, Math.random() * Math.PI, dv.multiplyScalar(0.4), burst, Math.round(5 + hole.length() * 0.8));
      } else if (ch.extent > 0.6 && fall > 0.35 && Math.random() < 0.7) {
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
    const vel = dir.clone().multiplyScalar(44);
    const core = new THREE.Mesh(new THREE.SphereGeometry(0.32 * power, 20, 14), new THREE.MeshBasicMaterial({ color: new THREE.Color(6, 3, 1.2) }));
    const shell = new THREE.Mesh(new THREE.SphereGeometry(0.55 * power, 20, 14), new THREE.MeshBasicMaterial({ color: new THREE.Color(3, 0.8, 0.12), transparent: true, opacity: 0.55, blending: THREE.AdditiveBlending, depthWrite: false }));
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
          this.explode(explodeAt, 6.5 * power, 1);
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
    this.fx.shake(0.55 * strength);
    this.fx.freeze(0.07);
    this.fx.punch(0.5, 0.9, 0.06, 0.22);
    this.sfx.boom(0.9 * strength, at);
    this.breakChunks(at, radius * 1.3, new THREE.Vector3(2.3, 2.3, 2.3).multiplyScalar(radius / 6.5), 9 * strength, 2);
    for (const b of this.props.bodiesNear(at, radius * 1.6)) {
      if (b.kind === 'chunk') continue;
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
    const range = 20 * power;
    const coneCos = Math.cos(THREE.MathUtils.degToRad(38));
    this.sfx.whoosh(0.7, 180, 900, 1, 0.6);
    this.sfx.boom(0.45);
    this.fx.shake(0.4);
    this.fx.punch(0.9, 1.4, 0, 0.3);
    this.fx.freeze(0.05);
    for (let i = 0; i < 3; i++) {
      setTimeout(() => this.fx.ring(origin.clone().addScaledVector(fwd, 1.5 + i * 1.2), fwd, new THREE.Color(1.2, 0.9, 2.6), 0.3, 7 + i * 3, 0.45 + i * 0.1, 0.18), i * 60);
    }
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
          if (struck.has(b) || b.kind === 'chunk') continue;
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
          if (ch.fixed || shoved.has(ch.id)) continue;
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
    // Warning marker on the ground.
    this.fx.ring(target.clone().setY(target.y + 0.1), new THREE.Vector3(0, 1, 0), new THREE.Color(3, 1.2, 0.3), 4.5, 4.4, 0.65, 0.08);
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
        this.impact(target, 9 * power);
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
    this.fx.shake(1);
    this.fx.freeze(0.12);
    this.fx.punch(0.9, 1.5, 0.16, 0.45);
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
      if (b.kind === 'chunk') continue;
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
          if (hopped.has(b)) continue;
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
}
