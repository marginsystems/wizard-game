import * as THREE from 'three';
import type { HandFrame } from './hand/tracker.ts';
import type { Pose } from './hand/gestures.ts';
import { Spring } from './util.ts';

const BONES: [number, number][] = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [0, 17], [17, 18], [18, 19], [19, 20],
];

const POSE_RGB: Record<Pose, THREE.Color> = {
  open: new THREE.Color(1.9, 0.95, 3.4),
  fist: new THREE.Color(3.2, 1.5, 0.4),
  point: new THREE.Color(3.4, 0.9, 0.35),
  pinch: new THREE.Color(0.55, 1.8, 3.6),
  peace: new THREE.Color(3.8, 2.8, 0.45),
  horns: new THREE.Color(0.95, 2.3, 4.2),
  thumb: new THREE.Color(2.6, 0.85, 4.6),
  other: new THREE.Color(1.6, 1.9, 2.8),
};

const DEPTH = 0.72;
const HAND_SCALE = 1.5;

/** A spectral hand in front of the first-person camera that mirrors the real one. */
export class MagicHand {
  readonly group = new THREE.Group();
  private joints: THREE.InstancedMesh;
  private bones: THREE.InstancedMesh;
  private glow: THREE.Sprite;
  private runeRing: THREE.Mesh;
  private runeRingMat: THREE.MeshBasicMaterial;
  private jointMat: THREE.MeshBasicMaterial;
  private boneMat: THREE.MeshBasicMaterial;
  private glowMat: THREE.SpriteMaterial;
  private pts: THREE.Vector3[] = Array.from({ length: 21 }, () => new THREE.Vector3());
  private smoothed: THREE.Vector3[] = Array.from({ length: 21 }, () => new THREE.Vector3());
  private opacity = new Spring(0, 140, 22);
  private colour = new THREE.Color().copy(POSE_RGB.other);
  private charge = 0;
  private spin = 0;
  private hasPose = false;

  constructor(camera: THREE.Camera) {
    this.jointMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, blending: THREE.AdditiveBlending, depthTest: false, depthWrite: false });
    this.boneMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, blending: THREE.AdditiveBlending, depthTest: false, depthWrite: false });
    this.joints = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 12, 8), this.jointMat, 21);
    const cyl = new THREE.CylinderGeometry(1, 1, 1, 8, 1, true);
    cyl.translate(0, 0.5, 0);
    this.bones = new THREE.InstancedMesh(cyl, this.boneMat, BONES.length);
    this.glowMat = new THREE.SpriteMaterial({ map: glowTexture(), color: 0xffffff, transparent: true, blending: THREE.AdditiveBlending, depthTest: false, depthWrite: false });
    this.glow = new THREE.Sprite(this.glowMat);
    this.runeRingMat = new THREE.MeshBasicMaterial({
      map: runeRingTexture(),
      color: 0xffffff,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.runeRing = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.runeRingMat);
    for (const o of [this.joints, this.bones, this.glow, this.runeRing]) { o.frustumCulled = false; o.renderOrder = 50; }
    this.group.add(this.bones, this.joints, this.glow, this.runeRing);
    this.group.visible = false;
    camera.add(this.group);
  }

  /** Charge 0..1 brightens the hand as it speeds up. */
  update(frame: HandFrame | null, pose: Pose, charge: number, show: boolean, camera: THREE.PerspectiveCamera, dt: number): void {
    this.opacity.target = show && frame ? 1 : 0;
    const o = Math.max(0, Math.min(1, this.opacity.update(dt)));
    this.group.visible = o > 0.01;
    if (!this.group.visible) { this.hasPose = false; return; }
    this.charge += (charge - this.charge) * (1 - Math.exp(-12 * dt));
    this.colour.lerp(POSE_RGB[pose], 1 - Math.exp(-10 * dt));

    if (frame) {
      let px = 0, py = 0;
      for (const i of [0, 5, 9, 13, 17]) { px += frame.image[i]!.x; py += frame.image[i]!.y; }
      px /= 5; py /= 5;
      const hy = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * DEPTH, hx = hy * camera.aspect;
      const cx = (px - 0.5) * 2 * hx * 0.9, cy = -(py - 0.5) * 2 * hy * 0.9 - 0.04;
      for (let i = 0; i < 21; i++) {
        const w = frame.world[i]!;
        this.pts[i]!.set(cx + w.x * HAND_SCALE, cy - w.y * HAND_SCALE, -DEPTH + w.z * HAND_SCALE);
      }
      const k = this.hasPose ? 1 - Math.exp(-40 * dt) : 1;
      for (let i = 0; i < 21; i++) this.smoothed[i]!.lerp(this.pts[i]!, k);
      this.hasPose = true;
    }

    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), d = new THREE.Vector3();
    const tips = new Set([4, 8, 12, 16, 20]);
    for (let i = 0; i < 21; i++) {
      const r = (tips.has(i) ? 0.0085 : 0.0068) * HAND_SCALE * (1 + this.charge * 0.5);
      m.compose(this.smoothed[i]!, q.identity(), new THREE.Vector3(r, r, r));
      this.joints.setMatrixAt(i, m);
    }
    BONES.forEach(([a, b], i) => {
      d.subVectors(this.smoothed[b]!, this.smoothed[a]!);
      const len = d.length();
      q.setFromUnitVectors(up, d.normalize());
      const r = 0.0034 * HAND_SCALE * (1 + this.charge * 0.6);
      m.compose(this.smoothed[a]!, q, new THREE.Vector3(r, len, r));
      this.bones.setMatrixAt(i, m);
    });
    this.joints.instanceMatrix.needsUpdate = true;
    this.bones.instanceMatrix.needsUpdate = true;

    const bright = 0.55 + this.charge * 1.2;
    this.jointMat.color.copy(this.colour).multiplyScalar(bright * 1.3);
    this.boneMat.color.copy(this.colour).multiplyScalar(bright * 0.8);
    this.jointMat.opacity = this.boneMat.opacity = o;
    const palm = this.palmLocal(new THREE.Vector3());
    this.glow.position.copy(palm);
    this.glow.scale.setScalar(0.12 + this.charge * 0.22);
    this.glowMat.color.copy(this.colour).multiplyScalar(0.35 + this.charge * 0.9);
    this.glowMat.opacity = o;

    // Rotating arcane rune ring hovering over the spectral palm when a spell pose is primed!
    const primed = pose !== 'other';
    this.spin += dt * (1.2 + this.charge * 6.5);
    this.runeRing.position.copy(palm).add(new THREE.Vector3(0, 0, -0.02));
    this.runeRing.rotation.set(0, 0, this.spin);
    const ringScale = (primed ? 0.14 : 0.08) + this.charge * 0.14;
    this.runeRing.scale.setScalar(ringScale);
    this.runeRingMat.color.copy(this.colour).multiplyScalar(0.55 + this.charge * 0.85);
    this.runeRingMat.opacity = o * (primed ? 0.42 + this.charge * 0.55 : 0.12);
  }

  private palmLocal(out: THREE.Vector3): THREE.Vector3 {
    out.set(0, 0, 0);
    for (const i of [0, 5, 9, 13, 17]) out.add(this.smoothed[i]!);
    return out.multiplyScalar(1 / 5);
  }

  visible(): boolean { return this.group.visible && this.hasPose; }

  palmWorld(out = new THREE.Vector3()): THREE.Vector3 {
    return this.group.localToWorld(this.palmLocal(out));
  }

  tipWorld(i: number, out = new THREE.Vector3()): THREE.Vector3 {
    return this.group.localToWorld(out.copy(this.smoothed[i]!));
  }
}

function glowTexture(): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.3, 'rgba(255,255,255,0.45)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(c);
}

function runeRingTexture(): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  const cx = 64, cy = 64;
  g.strokeStyle = 'rgba(255,255,255,0.92)';
  g.lineWidth = 2.6;
  g.beginPath(); g.arc(cx, cy, 52, 0, Math.PI * 2); g.stroke();
  g.lineWidth = 1.4;
  g.setLineDash([8, 6]);
  g.beginPath(); g.arc(cx, cy, 42, 0, Math.PI * 2); g.stroke();
  g.setLineDash([]);
  // Subtle arcane ticks around the ring
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    const r0 = i % 3 === 0 ? 44 : 47;
    g.beginPath();
    g.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
    g.lineTo(cx + Math.cos(a) * 56, cy + Math.sin(a) * 56);
    g.stroke();
  }
  return new THREE.CanvasTexture(c);
}
