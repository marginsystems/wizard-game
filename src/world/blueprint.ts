import * as THREE from 'three';
import { type Kit, piece } from './kit.ts';
import { meshParts, type Part } from '../slice.ts';

/** Anything kit pieces can be placed into (the global instancer, or one building's collector). */
export interface Placer {
  place(name: string, x: number, y: number, z: number, ry?: number, scale?: THREE.Vector3 | number): void;
}

/**
 * Collects kit placements as plain world-space parts instead of instances, so
 * one building becomes one mesh that can be cut exactly.
 */
export class KitCollector implements Placer {
  private kit: Kit;
  parts: Part[] = [];

  constructor(kit: Kit) { this.kit = kit; }

  place(name: string, x: number, y: number, z: number, ry = 0, scale: THREE.Vector3 | number = 1): void {
    const s = typeof scale === 'number' ? new THREE.Vector3(scale, scale, scale) : scale;
    const root = new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), ry), s);
    const p = piece(this.kit, name);
    p.updateMatrixWorld(true);
    p.traverse((o) => {
      if (o instanceof THREE.Mesh) this.parts.push(...meshParts(o, new THREE.Matrix4().multiplyMatrices(root, o.matrixWorld)));
    });
  }
}
