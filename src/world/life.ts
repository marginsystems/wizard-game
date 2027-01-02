import * as THREE from 'three';
import { heightAt, STREAM } from './terrain.ts';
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

interface Dragonfly {
  streamIdx: number;
  drift: number;
  speed: number;
  phase: number;
  alt: number;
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
  offsetX: number;
  offsetY: number;
  offsetZ: number;
}

const _m = new THREE.Matrix4();
const _p = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _qWing = new THREE.Quaternion();
const _qTmp = new THREE.Quaternion();
const _e = new THREE.Euler();
const _s = new THREE.Vector3();
const _axisY = new THREE.Vector3(0, 1, 0);
const _axisZ = new THREE.Vector3(0, 0, 1);

const PALETTES: Record<'meadow' | 'mars' | 'aether', number[]> = {
  meadow: [0x78ceff, 0xffe066, 0xfff8f0, 0xd4a4ff, 0xffa4be],
  mars: [0xff8a3d, 0xffd25a, 0xff5a42, 0xffaa64, 0xffe48a],
  aether: [0x48f5ff, 0xe86bff, 0x6bffb8, 0x9b80ff, 0xffffff],
};

/** Sculpted swept-wing realistic bird wing silhouette (tapered outer primary feathers!). */
function makeBirdWing(side: 1 | -1): THREE.BufferGeometry {
  const s = side;
  const pos = new Float32Array([
    // Inner shoulder triangle
    0, 0, 0.14,
    0, 0, -0.14,
    s * 0.34, 0.04, 0.04,
    // Inner trailing fill
    0, 0, -0.14,
    s * 0.32, 0.01, -0.12,
    s * 0.34, 0.04, 0.04,
    // Outer swept primary feather tip
    s * 0.34, 0.04, 0.04,
    s * 0.32, 0.01, -0.12,
    s * 0.72, -0.02, -0.18,
  ]);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.computeVertexNormals();
  return g;
}

/** Tapered slender bird fuselage silhouette (head + body + forked tail). */
function makeBirdBody(): THREE.BufferGeometry {
  const pos = new Float32Array([
    // Top profile
    0, 0.02, 0.28,
    -0.045, 0, 0.02,
    0.045, 0, 0.02,
    // Rear body to tail
    -0.045, 0, 0.02,
    0, 0, -0.26,
    0.045, 0, 0.02,
    // Forked swallowtail
    0, 0, -0.16,
    -0.09, 0.01, -0.34,
    0, 0, -0.25,
    0, 0, -0.16,
    0, 0, -0.25,
    0.09, 0.01, -0.34,
  ]);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.computeVertexNormals();
  return g;
}

/**
 * Instanced realistic valley wildlife in just 7 GPU draw calls:
 *  - 24 sculpted swept-wing birds soaring & banking in 3 natural valley flocks
 *  - 14 shimmering iridescent dragonflies darting over the sparkling stream
 *  - 28 sunlit meadow butterflies fluttering above wildflowers
 */
export class ValleyLife {
  readonly group = new THREE.Group();
  private butterflies: Butterfly[] = [];
  private dragonflies: Dragonfly[] = [];
  private birds: Bird[] = [];
  private bfL: THREE.InstancedMesh;
  private bfR: THREE.InstancedMesh;
  private dfBody: THREE.InstancedMesh;
  private dfWings: THREE.InstancedMesh;
  private bdBody: THREE.InstancedMesh;
  private bdL: THREE.InstancedMesh;
  private bdR: THREE.InstancedMesh;
  private birdMat: THREE.MeshBasicMaterial;
  private dfMat: THREE.MeshStandardMaterial;
  private t = 0;

  constructor() {
    this.group.name = 'valley-life';
    const rand = mulberry32(777);

    // ---- 28 Instanced Butterflies (2 draw calls) ----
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

    // ---- 14 Iridescent Stream Dragonflies (2 draw calls) ----
    this.dfMat = new THREE.MeshStandardMaterial({
      color: 0x38d8ff, emissive: 0x1680b8, emissiveIntensity: 0.7, roughness: 0.2, metalness: 0.7,
    });
    const dfWingMat = new THREE.MeshBasicMaterial({
      color: 0xd8f8ff, transparent: true, opacity: 0.52, side: THREE.DoubleSide, depthWrite: false,
    });
    const bodyG = new THREE.CylinderGeometry(0.012, 0.008, 0.22, 5);
    bodyG.rotateX(Math.PI / 2);
    const dfWingG = new THREE.PlaneGeometry(0.24, 0.055);
    dfWingG.rotateX(-Math.PI / 2);
    this.dfBody = new THREE.InstancedMesh(bodyG, this.dfMat, 14);
    this.dfWings = new THREE.InstancedMesh(dfWingG, dfWingMat, 14);
    this.dfBody.frustumCulled = this.dfWings.frustumCulled = false;
    for (let i = 0; i < 14; i++) {
      this.dragonflies.push({
        streamIdx: Math.floor(rand() * Math.max(1, STREAM.length - 4)) + 2,
        drift: 1.5 + rand() * 3.5,
        speed: 0.9 + rand() * 1.1,
        phase: rand() * Math.PI * 2,
        alt: 0.35 + rand() * 0.85,
      });
    }
    this.group.add(this.dfBody, this.dfWings);

    // ---- 24 Sculpted Flocking Birds in 3 Thermal Flocks (3 draw calls!) ----
    this.birdMat = new THREE.MeshBasicMaterial({ color: 0x262d38, side: THREE.DoubleSide });
    this.bdBody = new THREE.InstancedMesh(makeBirdBody(), this.birdMat, 24);
    this.bdL = new THREE.InstancedMesh(makeBirdWing(1), this.birdMat, 24);
    this.bdR = new THREE.InstancedMesh(makeBirdWing(-1), this.birdMat, 24);
    this.bdBody.frustumCulled = this.bdL.frustumCulled = this.bdR.frustumCulled = false;

    const flocks: { cx: number; cz: number; r: number; alt: number; speed: number; count: number }[] = [
      { cx: -8, cz: -18, r: 28, alt: 22, speed: 0.22, count: 9 },   // Mid-altitude village flock
      { cx: 14, cz: -36, r: 44, alt: 36, speed: -0.16, count: 8 },  // High thermal flock near ruins & citadel
      { cx: -26, cz: 4, r: 24, alt: 16, speed: 0.26, count: 7 },    // Low gliding flock over windmill & stream
    ];
    for (const fl of flocks) {
      const basePhase = rand() * Math.PI * 2;
      for (let i = 0; i < fl.count; i++) {
        // Natural V / cluster stagger inside each flock!
        const rank = i - (fl.count - 1) / 2;
        this.birds.push({
          cx: fl.cx,
          cz: fl.cz,
          radius: fl.r + Math.abs(rank) * 1.4 + (rand() - 0.5) * 2.5,
          alt: fl.alt + (rand() - 0.5) * 4.5,
          speed: fl.speed,
          phase: basePhase - Math.abs(rank) * 0.048 + (rand() - 0.5) * 0.03,
          flapPhase: rand() * Math.PI * 2,
          scale: 0.85 + rand() * 0.45,
          offsetX: rank * 1.35,
          offsetY: (rand() - 0.5) * 1.8,
          offsetZ: Math.abs(rank) * 0.9,
        });
      }
    }
    this.group.add(this.bdBody, this.bdL, this.bdR);
    this.setPlanet('meadow');
  }

  setPlanet(planet: 'meadow' | 'mars' | 'aether'): void {
    const pal = PALETTES[planet];
    const c = new THREE.Color();
    for (let i = 0; i < this.butterflies.length; i++) {
      c.setHex(pal[i % pal.length]!);
      if (planet !== 'meadow') c.multiplyScalar(1.8);
      this.bfL.setColorAt(i, c);
      this.bfR.setColorAt(i, c);
    }
    if (this.bfL.instanceColor) this.bfL.instanceColor.needsUpdate = true;
    if (this.bfR.instanceColor) this.bfR.instanceColor.needsUpdate = true;
    // Realistic dark feathered silhouettes against sunlit meadow sky; luminous on alien planets!
    this.birdMat.color.setHex(planet === 'mars' ? 0x3b1812 : planet === 'aether' ? 0x8ef8ff : 0x222a36);
    this.dfMat.color.setHex(planet === 'mars' ? 0xff9438 : planet === 'aether' ? 0xf278ff : 0x38d8ff);
    this.dfMat.emissive.setHex(planet === 'mars' ? 0xc24410 : planet === 'aether' ? 0x9b28e8 : 0x1680b8);
  }

  update(dt: number): void {
    this.t += dt;
    _s.set(1, 1, 1);

    // Butterflies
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

      _qWing.setFromAxisAngle(_axisY, flap);
      _qTmp.multiplyQuaternions(_q, _qWing);
      _m.compose(_p, _qTmp, _s);
      this.bfL.setMatrixAt(i, _m);

      _qWing.setFromAxisAngle(_axisY, -flap);
      _qTmp.multiplyQuaternions(_q, _qWing);
      _m.compose(_p, _qTmp, _s);
      this.bfR.setMatrixAt(i, _m);
    }
    this.bfL.instanceMatrix.needsUpdate = true;
    this.bfR.instanceMatrix.needsUpdate = true;

    // Iridescent stream dragonflies darting & hovering!
    for (let i = 0; i < this.dragonflies.length; i++) {
      const df = this.dragonflies[i]!;
      const sp = STREAM[df.streamIdx]!;
      const a = this.t * df.speed + df.phase;
      // Figure-8 darting pattern with brief realistic dragonfly hover pauses!
      const dart = a + Math.sin(a * 2) * 0.35;
      const x = sp[0] + Math.cos(dart) * df.drift;
      const z = sp[1] + Math.sin(dart * 2) * (df.drift * 0.55);
      const y = heightAt(x, z) + df.alt + Math.sin(this.t * 5.2 + df.phase) * 0.14;
      const dx = -Math.sin(dart) * df.drift;
      const dz = Math.cos(dart * 2) * df.drift * 1.1;
      _p.set(x, y, z);
      _e.set(0, Math.atan2(dx, dz), 0, 'YXZ');
      _q.setFromEuler(_e);
      _m.compose(_p, _q, _s);
      this.dfBody.setMatrixAt(i, _m);
      // High-frequency buzzing wing blur!
      _qWing.setFromAxisAngle(_axisZ, Math.sin(this.t * 48 + df.phase) * 0.32);
      _qTmp.multiplyQuaternions(_q, _qWing);
      _m.compose(_p, _qTmp, _s);
      this.dfWings.setMatrixAt(i, _m);
    }
    this.dfBody.instanceMatrix.needsUpdate = true;
    this.dfWings.instanceMatrix.needsUpdate = true;

    // 24 Realistic Swept-Wing Flocking Birds!
    for (let i = 0; i < this.birds.length; i++) {
      const bird = this.birds[i]!;
      const a = this.t * bird.speed + bird.phase;
      const x = bird.cx + Math.cos(a) * bird.radius;
      const z = bird.cz + Math.sin(a) * bird.radius;
      const y = bird.alt + bird.offsetY + Math.sin(this.t * 0.75 + bird.phase) * 2.2;
      const yaw = Math.atan2(-Math.sin(a) * bird.speed, Math.cos(a) * bird.speed);
      const bank = bird.speed > 0 ? -0.24 : 0.24;
      // Alternating organic soar-glide & wingbeat bursts!
      const cycle = Math.sin(this.t * 0.65 + bird.flapPhase);
      const flap = cycle > -0.05 ? Math.sin(this.t * 8.4 + bird.flapPhase) * 0.58 : 0.14;
      _p.set(x, y, z);
      _s.setScalar(bird.scale);
      _e.set(0, yaw, bank, 'YXZ');
      _q.setFromEuler(_e);

      _m.compose(_p, _q, _s);
      this.bdBody.setMatrixAt(i, _m);

      _qWing.setFromAxisAngle(_axisZ, flap);
      _qTmp.multiplyQuaternions(_q, _qWing);
      _m.compose(_p, _qTmp, _s);
      this.bdL.setMatrixAt(i, _m);

      _qWing.setFromAxisAngle(_axisZ, -flap);
      _qTmp.multiplyQuaternions(_q, _qWing);
      _m.compose(_p, _qTmp, _s);
      this.bdR.setMatrixAt(i, _m);
    }
    this.bdBody.instanceMatrix.needsUpdate = true;
    this.bdL.instanceMatrix.needsUpdate = true;
    this.bdR.instanceMatrix.needsUpdate = true;
  }
}
