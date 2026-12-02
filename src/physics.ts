import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';

export { RAPIER };

export const FIXED_DT = 1 / 60;

export interface Body {
  body: RAPIER.RigidBody;
  object: THREE.Object3D;
  /** Called when a spell hits this body; destructibles use it to shatter. */
  kind: 'prop' | 'shard' | 'chunk';
  ref: unknown;
  /** Previous step pose, for render interpolation. */
  prevPos: THREE.Vector3;
  prevRot: THREE.Quaternion;
}

export class Physics {
  world!: RAPIER.World;
  bodies = new Set<Body>();
  private accumulator = 0;
  private byCollider = new Map<number, Body>();

  async init(): Promise<void> {
    await RAPIER.init();
    this.world = new RAPIER.World({ x: 0, y: -16, z: 0 });
    this.world.integrationParameters.numSolverIterations = 6;
  }

  addStaticTrimesh(vertices: Float32Array, indices: Uint32Array): void {
    const body = this.world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
    this.world.createCollider(RAPIER.ColliderDesc.trimesh(vertices, indices).setFriction(0.9), body);
  }

  addStaticBox(cx: number, cy: number, cz: number, hx: number, hy: number, hz: number, ry = 0): void {
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), ry);
    const body = this.world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(cx, cy, cz).setRotation(q));
    this.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setFriction(0.8), body);
  }

  addStaticCylinder(cx: number, cy: number, cz: number, halfH: number, r: number): void {
    const body = this.world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(cx, cy, cz));
    this.world.createCollider(RAPIER.ColliderDesc.cylinder(halfH, r).setFriction(0.8), body);
  }

  register(b: Omit<Body, 'prevPos' | 'prevRot'>): Body {
    const t = b.body.translation(), r = b.body.rotation();
    const full: Body = { ...b, prevPos: new THREE.Vector3(t.x, t.y, t.z), prevRot: new THREE.Quaternion(r.x, r.y, r.z, r.w) };
    this.bodies.add(full);
    for (let i = 0; i < b.body.numColliders(); i++) this.byCollider.set(b.body.collider(i).handle, full);
    return full;
  }

  remove(b: Body): void {
    if (!this.bodies.delete(b)) return;
    for (let i = 0; i < b.body.numColliders(); i++) this.byCollider.delete(b.body.collider(i).handle);
    this.world.removeRigidBody(b.body);
  }

  bodyOfCollider(handle: number): Body | undefined {
    return this.byCollider.get(handle);
  }

  /** Advance by dt seconds of game time (already scaled by hitstop/slow-mo; capped at 2 substeps to prevent CPU spiral). */
  step(dt: number, beforeStep: (h: number) => void): void {
    this.accumulator = Math.min(this.accumulator + dt, FIXED_DT * 2);
    while (this.accumulator >= FIXED_DT) {
      for (const b of this.bodies) {
        const t = b.body.translation(), r = b.body.rotation();
        b.prevPos.set(t.x, t.y, t.z);
        b.prevRot.set(r.x, r.y, r.z, r.w);
      }
      beforeStep(FIXED_DT);
      this.world.step();
      this.accumulator -= FIXED_DT;
    }
    const alpha = this.accumulator / FIXED_DT;
    const q = new THREE.Quaternion();
    for (const b of this.bodies) {
      if (b.body.isSleeping() && b.object.userData['synced']) continue;
      const t = b.body.translation(), r = b.body.rotation();
      b.object.position.set(t.x, t.y, t.z).lerp(b.prevPos, 1 - alpha);
      q.set(r.x, r.y, r.z, r.w);
      b.object.quaternion.copy(b.prevRot).slerp(q, alpha);
      b.object.userData['synced'] = b.body.isSleeping();
    }
  }
}
