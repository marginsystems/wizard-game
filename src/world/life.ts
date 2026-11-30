import * as THREE from 'three';
import { heightAt } from './terrain.ts';
import { mulberry32 } from '../util.ts';

interface Butterfly {
  root: THREE.Group;
  leftWing: THREE.Mesh;
  rightWing: THREE.Mesh;
  cx: number;
  cz: number;
  radius: number;
  speed: number;
  phase: number;
  flapSpeed: number;
  baseH: number;
}

interface Bird {
  root: THREE.Group;
  leftWing: THREE.Mesh;
  rightWing: THREE.Mesh;
  cx: number;
  cz: number;
  radius: number;
  alt: number;
  speed: number;
  phase: number;
  flapPhase: number;
}

/**
 * Ambient valley life: fluttering colorful butterflies over the wildflowers
 * and soaring birds circling lazily over the village, windmill and ruins.
 */
export class ValleyLife {
  readonly group = new THREE.Group();
  private butterflies: Butterfly[] = [];
  private birds: Bird[] = [];
  private t = 0;

  constructor() {
    this.group.name = 'valley-life';
    const rand = mulberry32(777);

    // ---- Butterflies over the meadow wildflowers ----
    const wingGeo = new THREE.PlaneGeometry(0.11, 0.14);
    wingGeo.translate(0.055, 0, 0);
    const wingGeoR = new THREE.PlaneGeometry(0.11, 0.14);
    wingGeoR.translate(-0.055, 0, 0);
    const palette = [0x66c8ff, 0xffd95a, 0xffffff, 0xc996ff, 0xff94b4];
    const mats = palette.map((c) => new THREE.MeshBasicMaterial({ color: c, side: THREE.DoubleSide }));

    for (let i = 0; i < 28; i++) {
      const mat = mats[i % mats.length]!;
      const root = new THREE.Group();
      const leftWing = new THREE.Mesh(wingGeo, mat);
      const rightWing = new THREE.Mesh(wingGeoR, mat);
      root.add(leftWing, rightWing);
      const cx = (rand() - 0.5) * 62;
      const cz = 8 + (rand() - 0.5) * 58;
      this.group.add(root);
      this.butterflies.push({
        root, leftWing, rightWing,
        cx, cz,
        radius: 1.6 + rand() * 3.4,
        speed: (0.45 + rand() * 0.55) * (rand() < 0.5 ? 1 : -1),
        phase: rand() * Math.PI * 2,
        flapSpeed: 13 + rand() * 6,
        baseH: 0.75 + rand() * 1.4,
      });
    }

    // ---- Soaring valley birds high above the tower & windmill ----
    const bWingL = new THREE.PlaneGeometry(0.55, 0.22);
    bWingL.translate(0.275, 0, 0);
    bWingL.rotateX(-Math.PI / 2);
    const bWingR = new THREE.PlaneGeometry(0.55, 0.22);
    bWingR.translate(-0.275, 0, 0);
    bWingR.rotateX(-Math.PI / 2);
    const birdMat = new THREE.MeshBasicMaterial({ color: 0xf4f8ff, side: THREE.DoubleSide });

    for (let i = 0; i < 9; i++) {
      const root = new THREE.Group();
      const leftWing = new THREE.Mesh(bWingL, birdMat);
      const rightWing = new THREE.Mesh(bWingR, birdMat);
      root.add(leftWing, rightWing);
      root.scale.setScalar(0.85 + rand() * 0.45);
      this.group.add(root);
      this.birds.push({
        root, leftWing, rightWing,
        cx: -6 + (rand() - 0.5) * 45,
        cz: -10 + (rand() - 0.5) * 45,
        radius: 22 + rand() * 34,
        alt: 24 + rand() * 22,
        speed: (0.14 + rand() * 0.11) * (i % 2 ? 1 : -1),
        phase: rand() * Math.PI * 2,
        flapPhase: rand() * Math.PI * 2,
      });
    }
  }

  update(dt: number): void {
    this.t += dt;
    for (const b of this.butterflies) {
      const a = this.t * b.speed + b.phase;
      const x = b.cx + Math.cos(a) * b.radius + Math.sin(a * 2.1) * 0.6;
      const z = b.cz + Math.sin(a) * b.radius + Math.cos(a * 1.7) * 0.6;
      const y = heightAt(x, z) + b.baseH + Math.sin(this.t * 2.6 + b.phase) * 0.35;
      const dx = -Math.sin(a) * b.speed;
      const dz = Math.cos(a) * b.speed;
      b.root.position.set(x, y, z);
      b.root.rotation.y = Math.atan2(dx, dz);
      b.root.rotation.x = 0.25;
      const flap = Math.sin(this.t * b.flapSpeed + b.phase) * 1.05;
      b.leftWing.rotation.y = flap;
      b.rightWing.rotation.y = -flap;
    }
    for (const bird of this.birds) {
      const a = this.t * bird.speed + bird.phase;
      const x = bird.cx + Math.cos(a) * bird.radius;
      const z = bird.cz + Math.sin(a) * bird.radius;
      const y = bird.alt + Math.sin(this.t * 0.7 + bird.phase) * 2.4;
      const tx = -Math.sin(a) * bird.speed;
      const tz = Math.cos(a) * bird.speed;
      bird.root.position.set(x, y, z);
      bird.root.rotation.y = Math.atan2(tx, tz);
      bird.root.rotation.z = bird.speed > 0 ? -0.18 : 0.18;
      // Alternating glide & soft wingbeat!
      const cycle = Math.sin(this.t * 0.55 + bird.flapPhase);
      const flap = cycle > 0.1 ? Math.sin(this.t * 7.5 + bird.flapPhase) * 0.48 : 0.12;
      bird.leftWing.rotation.z = flap;
      bird.rightWing.rotation.z = -flap;
    }
  }
}
