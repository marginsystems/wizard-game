import * as THREE from 'three';
import { heightAt } from './terrain.ts';
import { mulberry32 } from '../util.ts';

interface Butterfly {
  cx: number;
  cz: number;
  radius: number;
  speed: number;
  phase: number;
  flapSpeed: number;
  baseH: number;
}

interface Bird {
  cx: number;
  cz: number;
  radius: number;
  alt: number;
  speed: number;
  phase: number;
  flapPhase: number;
  scale: number;
}

const _m = new THREE.Matrix4();
const _p = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _qWing = new THREE.Quaternion();
const _e = new THREE.Euler();
const _s = new THREE.Vector3();

const PALETTES: Record<'meadow' | 'mars' | 'aether', number[]> = {
  meadow: [0x66c8ff, 0xffd95a, 0xffffff, 0xc996ff, 0xff94b4],
  mars: [0xff8a3d, 0xffd25a, 0xff5a42, 0xffaa64, 0xffe48a],
  aether: [0x48f5ff, 0xe86bff, 0x6bffb8, 0x9b80ff, 0xffffff],
};

/**
 * Instanced ambient valley life: 28 butterflies + 9 soaring birds in just 4 GPU draw calls!
 * Automatically adapts colors when warping between planets!
 */
export class ValleyLife {
  readonly group = new THREE.Group();
  private butterflies: Butterfly[] = [];
  private birds: Bird[] = [];
  private bfL: THREE.InstancedMesh;
  private bfR: THREE.InstancedMesh;
  private bdL: THREE.InstancedMesh;
  private bdR: THREE.InstancedMesh;
  private birdMat: THREE.MeshBasicMaterial;
  private t = 0;

  constructor() {
    this.group.name = 'valley-life';
    const rand = mulberry32(777);

    // ---- 28 Instanced Butterflies (2 draw calls total!) ----
    const wingGeo = new THREE.PlaneGeometry(0.11, 0.14);
    wingGeo.translate(0.055, 0, 0);
    const wingGeoR = new THREE.PlaneGeometry(0.11, 0.14);
    wingGeoR.translate(-0.055, 0, 0);
    const bfMat = new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide });
    this.bfL = new THREE.InstancedMesh(wingGeo, bfMat, 28);
    this.bfR = new THREE.InstancedMesh(wingGeoR, bfMat, 28);
    this.bfL.frustumCulled = this.bfR.frustumCulled = false;

    for (let i = 0; i < 28; i++) {
      this.butterflies.push({
        cx: (rand() - 0.5) * 62,
        cz: 8 + (rand() - 0.5) * 58,
        radius: 1.6 + rand() * 3.4,
        speed: (0.45 + rand() * 0.55) * (rand() < 0.5 ? 1 : -1),
        phase: rand() * Math.PI * 2,
        flapSpeed: 13 + rand() * 6,
        baseH: 0.75 + rand() * 1.4,
      });
    }
    this.group.add(this.bfL, this.bfR);

    // ---- 9 Instanced Soaring Birds (2 draw calls total!) ----
    const bWingL = new THREE.PlaneGeometry(0.55, 0.22);
    bWingL.translate(0.275, 0, 0);
    bWingL.rotateX(-Math.PI / 2);
    const bWingR = new THREE.PlaneGeometry(0.55, 0.22);
    bWingR.translate(-0.275, 0, 0);
    bWingR.rotateX(-Math.PI / 2);
    this.birdMat = new THREE.MeshBasicMaterial({ color: 0xf4f8ff, side: THREE.DoubleSide });
    this.bdL = new THREE.InstancedMesh(bWingL, this.birdMat, 9);
    this.bdR = new THREE.InstancedMesh(bWingR, this.birdMat, 9);
    this.bdL.frustumCulled = this.bdR.frustumCulled = false;

    for (let i = 0; i < 9; i++) {
      this.birds.push({
        cx: -6 + (rand() - 0.5) * 45,
        cz: -10 + (rand() - 0.5) * 45,
        radius: 22 + rand() * 34,
        alt: 24 + rand() * 22,
        speed: (0.14 + rand() * 0.11) * (i % 2 ? 1 : -1),
        phase: rand() * Math.PI * 2,
        flapPhase: rand() * Math.PI * 2,
        scale: 0.85 + rand() * 0.45,
      });
    }
    this.group.add(this.bdL, this.bdR);
    this.setPlanet('meadow');
  }

  setPlanet(planet: 'meadow' | 'mars' | 'aether'): void {
    const pal = PALETTES[planet];
    const c = new THREE.Color();
    for (let i = 0; i < this.butterflies.length; i++) {
      c.setHex(pal[i % pal.length]!);
      if (planet !== 'meadow') c.multiplyScalar(1.8); // Extra bloom glow on alien worlds!
      this.bfL.setColorAt(i, c);
      this.bfR.setColorAt(i, c);
    }
    if (this.bfL.instanceColor) this.bfL.instanceColor.needsUpdate = true;
    if (this.bfR.instanceColor) this.bfR.instanceColor.needsUpdate = true;
    this.birdMat.color.setHex(planet === 'mars' ? 0xffcaa0 : planet === 'aether' ? 0x9ef8ff : 0xf4f8ff);
  }

  update(dt: number): void {
    this.t += dt;
    _s.set(1, 1, 1);
    for (let i = 0; i < this.butterflies.length; i++) {
      const b = this.butterflies[i]!;
      const a = this.t * b.speed + b.phase;
      const x = b.cx + Math.cos(a) * b.radius + Math.sin(a * 2.1) * 0.6;
      const z = b.cz + Math.sin(a) * b.radius + Math.cos(a * 1.7) * 0.6;
      const y = heightAt(x, z) + b.baseH + Math.sin(this.t * 2.6 + b.phase) * 0.35;
      const yaw = Math.atan2(-Math.sin(a) * b.speed, Math.cos(a) * b.speed);
      const flap = Math.sin(this.t * b.flapSpeed + b.phase) * 1.05;
      _p.set(x, y, z);
      _e.set(0.25, yaw, 0, 'YXZ');
      _q.setFromEuler(_e);

      _qWing.setFromAxisAngle(new THREE.Vector3(0, 1, 0), flap);
      _m.compose(_p, _q.clone().multiply(_qWing), _s);
      this.bfL.setMatrixAt(i, _m);

      _qWing.setFromAxisAngle(new THREE.Vector3(0, 1, 0), -flap);
      _m.compose(_p, _q.clone().multiply(_qWing), _s);
      this.bfR.setMatrixAt(i, _m);
    }
    this.bfL.instanceMatrix.needsUpdate = true;
    this.bfR.instanceMatrix.needsUpdate = true;

    for (let i = 0; i < this.birds.length; i++) {
      const bird = this.birds[i]!;
      const a = this.t * bird.speed + bird.phase;
      const x = bird.cx + Math.cos(a) * bird.radius;
      const z = bird.cz + Math.sin(a) * bird.radius;
      const y = bird.alt + Math.sin(this.t * 0.7 + bird.phase) * 2.4;
      const yaw = Math.atan2(-Math.sin(a) * bird.speed, Math.cos(a) * bird.speed);
      const bank = bird.speed > 0 ? -0.18 : 0.18;
      const cycle = Math.sin(this.t * 0.55 + bird.flapPhase);
      const flap = cycle > 0.1 ? Math.sin(this.t * 7.5 + bird.flapPhase) * 0.48 : 0.12;
      _p.set(x, y, z);
      _s.setScalar(bird.scale);
      _e.set(0, yaw, bank, 'YXZ');
      _q.setFromEuler(_e);

      _qWing.setFromAxisAngle(new THREE.Vector3(0, 0, 1), flap);
      _m.compose(_p, _q.clone().multiply(_qWing), _s);
      this.bdL.setMatrixAt(i, _m);

      _qWing.setFromAxisAngle(new THREE.Vector3(0, 0, 1), -flap);
      _m.compose(_p, _q.clone().multiply(_qWing), _s);
      this.bdR.setMatrixAt(i, _m);
    }
    this.bdL.instanceMatrix.needsUpdate = true;
    this.bdR.instanceMatrix.needsUpdate = true;
  }
}
