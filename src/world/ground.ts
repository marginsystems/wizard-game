import * as THREE from 'three';
import { RAPIER, type Physics } from '../physics.ts';
import { TERRAIN_SEGMENTS, TERRAIN_SIZE, syncTexture, type Terrain } from './terrain.ts';
import { type Crater, type SlashGash, craterDelta, craters, distToSlash, slashes } from './crater-field.ts';

/**
 * The ground as something spells can dig into. The physics collider is split
 * into tiles so a crater or Cleave trench only rebuilds the few tiles it touches;
 * the render mesh, its colours and the grass field are updated in place. R puts it back.
 */

const TILE = 20;
const MAX_CRATERS = 10;
const MAX_SLASHES = 10;
const HALF = TERRAIN_SIZE / 2;
const STEP = TERRAIN_SIZE / TERRAIN_SEGMENTS;
const RES = TERRAIN_SEGMENTS + 1;

const scorched = new THREE.Color().setRGB(0.1, 0.075, 0.06, THREE.SRGBColorSpace);
const ember = new THREE.Color().setRGB(0.55, 0.16, 0.04, THREE.SRGBColorSpace);
const arcaneCleft = new THREE.Color().setRGB(0.28, 0.88, 1.35, THREE.SRGBColorSpace);
const dirt = new THREE.Color().setRGB(0.4, 0.29, 0.19, THREE.SRGBColorSpace);

export class Ground {
  private tiles: (RAPIER.RigidBody | null)[] = [];
  private tilesPerRow = Math.ceil(TERRAIN_SEGMENTS / TILE);
  private baseY: Float32Array;
  private baseColour: Float32Array;
  private baseFar: Float32Array;
  private baseField: Float32Array;
  private pos: THREE.BufferAttribute;
  private colour: THREE.BufferAttribute;
  private far: THREE.BufferAttribute;

  constructor(private physics: Physics, private terrain: Terrain) {
    const geo = terrain.mesh.geometry as THREE.BufferGeometry;
    this.pos = geo.getAttribute('position') as THREE.BufferAttribute;
    this.colour = geo.getAttribute('color') as THREE.BufferAttribute;
    this.far = geo.getAttribute('farColor') as THREE.BufferAttribute;
    this.baseY = new Float32Array(this.pos.count);
    for (let i = 0; i < this.pos.count; i++) this.baseY[i] = this.pos.getY(i);
    this.baseColour = new Float32Array(this.colour.array as Float32Array);
    this.baseFar = new Float32Array(this.far.array as Float32Array);
    this.baseField = new Float32Array(terrain.field);
    for (let t = 0; t < this.tilesPerRow * this.tilesPerRow; t++) this.tiles.push(null);
    for (let t = 0; t < this.tiles.length; t++) this.buildTile(t);
  }

  private buildTile(t: number): void {
    const old = this.tiles[t];
    if (old) this.physics.world.removeRigidBody(old);
    const ti = t % this.tilesPerRow, tj = Math.floor(t / this.tilesPerRow);
    const i0 = ti * TILE, j0 = tj * TILE;
    const i1 = Math.min(TERRAIN_SEGMENTS, i0 + TILE), j1 = Math.min(TERRAIN_SEGMENTS, j0 + TILE);
    const w = i1 - i0 + 1, h = j1 - j0 + 1;
    const verts = new Float32Array(w * h * 3);
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      const src = (j0 + j) * RES + (i0 + i), dst = (j * w + i) * 3;
      verts[dst] = this.pos.getX(src); verts[dst + 1] = this.pos.getY(src); verts[dst + 2] = this.pos.getZ(src);
    }
    const idx = new Uint32Array((w - 1) * (h - 1) * 6);
    let k = 0;
    for (let j = 0; j < h - 1; j++) for (let i = 0; i < w - 1; i++) {
      const a = j * w + i, b = (j + 1) * w + i, c = (j + 1) * w + i + 1, d = j * w + i + 1;
      idx[k++] = a; idx[k++] = b; idx[k++] = d;
      idx[k++] = b; idx[k++] = c; idx[k++] = d;
    }
    const body = this.physics.world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
    this.physics.world.createCollider(RAPIER.ColliderDesc.trimesh(verts, idx).setFriction(0.9), body);
    this.tiles[t] = body;
  }

  /** Dig a crater: bowl, raised rim, scorched soil, no grass inside. */
  addCrater(x: number, z: number, r: number, depth: number): void {
    const c: Crater = { x, z, r, depth, rim: r * 0.14 };
    if (craters.length >= MAX_CRATERS) {
      // Evicting the oldest crater: rebuild from the base so its dent, scorch and height field go too.
      // Replay the kept craters and the new one, then finish the whole terrain once.
      const keep = craters.slice(1);
      this.restore();
      for (const k of keep) { craters.push(k); this.apply(k); }
      craters.push(c);
      this.apply(c);
      this.finish(0, 0, TERRAIN_SEGMENTS, TERRAIN_SEGMENTS);
      return;
    }
    craters.push(c);
    this.finish(...this.apply(c));
  }

  /** Carve an earth-rending Cleave trench directly through the ground along segment A->B! */
  addSlash(ax: number, az: number, bx: number, bz: number, width = 1.9, depth = 1.85): void {
    const s: SlashGash = { ax, az, bx, bz, width, depth };
    if (slashes.length >= MAX_SLASHES) {
      const keepC = craters.slice();
      const keepS = slashes.slice(1);
      this.restore();
      for (const k of keepC) { craters.push(k); this.apply(k); }
      for (const k of keepS) { slashes.push(k); this.applySlash(k); }
      slashes.push(s);
      this.applySlash(s);
      this.finish(0, 0, TERRAIN_SEGMENTS, TERRAIN_SEGMENTS);
      return;
    }
    slashes.push(s);
    this.finish(...this.applySlash(s));
  }

  /** Fill every crater and Cleave trench back in. */
  reset(): void {
    if (craters.length === 0 && slashes.length === 0) return;
    this.restore();
    this.finish(0, 0, TERRAIN_SEGMENTS, TERRAIN_SEGMENTS);
  }

  /** Back to the layout ground (heights, colours, grass), without finishing. */
  private restore(): void {
    craters.length = 0;
    slashes.length = 0;
    for (let i = 0; i < this.pos.count; i++) this.pos.setY(i, this.baseY[i]!);
    (this.colour.array as Float32Array).set(this.baseColour);
    (this.far.array as Float32Array).set(this.baseFar);
    this.terrain.field.set(this.baseField);
  }

  private applySlash(s: SlashGash): [number, number, number, number] {
    const pad = s.width * 2.5;
    const x0 = Math.min(s.ax, s.bx) - pad, x1 = Math.max(s.ax, s.bx) + pad;
    const z0 = Math.min(s.az, s.bz) - pad, z1 = Math.max(s.az, s.bz) + pad;
    const i0 = Math.max(0, Math.floor((x0 + HALF) / STEP)), i1 = Math.min(TERRAIN_SEGMENTS, Math.ceil((x1 + HALF) / STEP));
    const j0 = Math.max(0, Math.floor((z0 + HALF) / STEP)), j1 = Math.min(TERRAIN_SEGMENTS, Math.ceil((z1 + HALF) / STEP));
    const col = this.colour.array as Float32Array;
    const far = this.far.array as Float32Array;
    const field = this.terrain.field;
    const tmp = new THREE.Color();
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const v = j * RES + i;
      const x = this.pos.getX(v), z = this.pos.getZ(v);
      const y = this.baseY[v]! + craterDelta(x, z);
      this.pos.setY(v, y);
      field[v * 2] = y;
      const { dist, t } = distToSlash(x, z, s);
      const taper = Math.sin(t * Math.PI);
      const d = dist / Math.max(0.25, s.width * (0.45 + 0.55 * Math.sqrt(taper)));
      if (d < 1.9 && taper > 0.02) {
        const rimDirt = Math.exp(-(((d - 1.1) / 0.42) ** 2)) * taper;
        for (const arr of [col, far]) {
          tmp.setRGB(arr[v * 3]!, arr[v * 3 + 1]!, arr[v * 3 + 2]!);
          tmp.lerp(dirt, rimDirt * 0.9);
          if (d < 1.05) tmp.lerp(scorched, Math.min(1, (1.05 - d) * 2.2) * 0.88 * taper);
          if (d < 0.45) tmp.lerp(arcaneCleft, (0.45 - d) * 1.45 * taper);
          arr[v * 3] = tmp.r; arr[v * 3 + 1] = tmp.g; arr[v * 3 + 2] = tmp.b;
        }
        if (d < 1.15) field[v * 2 + 1] = 0;
        else if (d < 1.7) field[v * 2 + 1] = Math.min(field[v * 2 + 1]!, (d - 1.15) / 0.55);
      }
    }
    return [i0, j0, i1, j1];
  }

  /** Dig one crater into the arrays (no finish); returns the grid range it touched. */
  private apply(fresh: Crater): [number, number, number, number] {
    const x0 = fresh.x - fresh.r * 2.2, z0 = fresh.z - fresh.r * 2.2, x1 = fresh.x + fresh.r * 2.2, z1 = fresh.z + fresh.r * 2.2;
    const i0 = Math.max(0, Math.floor((x0 + HALF) / STEP)), i1 = Math.min(TERRAIN_SEGMENTS, Math.ceil((x1 + HALF) / STEP));
    const j0 = Math.max(0, Math.floor((z0 + HALF) / STEP)), j1 = Math.min(TERRAIN_SEGMENTS, Math.ceil((z1 + HALF) / STEP));
    const col = this.colour.array as Float32Array;
    const far = this.far.array as Float32Array;
    const field = this.terrain.field;
    const tmp = new THREE.Color();
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const v = j * RES + i;
      const x = this.pos.getX(v), z = this.pos.getZ(v);
      const y = this.baseY[v]! + craterDelta(x, z);
      this.pos.setY(v, y);
      field[v * 2] = y;
      // Colour only from the new crater, on top of what is there. Near and far (distance) colours both get it.
      const d = Math.hypot(x - fresh.x, z - fresh.z) / fresh.r;
      if (d < 1.9) {
        const rimDirt = Math.exp(-(((d - 1.05) / 0.45) ** 2));
        for (const arr of [col, far]) {
          tmp.setRGB(arr[v * 3]!, arr[v * 3 + 1]!, arr[v * 3 + 2]!);
          tmp.lerp(dirt, rimDirt * 0.85);
          if (d < 1.05) tmp.lerp(scorched, Math.min(1, (1.05 - d) * 2.2) * 0.92);
          if (d < 0.45) tmp.lerp(ember, (0.45 - d) * 1.2);
          arr[v * 3] = tmp.r; arr[v * 3 + 1] = tmp.g; arr[v * 3 + 2] = tmp.b;
        }
        if (d < 1.25) field[v * 2 + 1] = 0;
        else if (d < 1.7) field[v * 2 + 1] = Math.min(field[v * 2 + 1]!, (d - 1.25) / 0.45);
      }
    }
    return [i0, j0, i1, j1];
  }

  private finish(i0: number, j0: number, i1: number, j1: number): void {
    const geo = this.terrain.mesh.geometry as THREE.BufferGeometry;
    this.pos.needsUpdate = true;
    this.colour.needsUpdate = true;
    this.far.needsUpdate = true;
    // Fast local normal recompute over ONLY the touched vertices (avoids 80ms full-terrain stall on Cleave/Meteor!)
    const nor = geo.getAttribute('normal') as THREE.BufferAttribute | undefined;
    if (nor && (i1 - i0 < TERRAIN_SEGMENTS || j1 - j0 < TERRAIN_SEGMENTS)) {
      const ni0 = Math.max(1, i0 - 1), ni1 = Math.min(TERRAIN_SEGMENTS - 1, i1 + 1);
      const nj0 = Math.max(1, j0 - 1), nj1 = Math.min(TERRAIN_SEGMENTS - 1, j1 + 1);
      const inv2Step = 1 / (2 * STEP);
      for (let j = nj0; j <= nj1; j++) for (let i = ni0; i <= ni1; i++) {
        const v = j * RES + i;
        const dhx = (this.pos.getY(v + 1) - this.pos.getY(v - 1)) * inv2Step;
        const dhz = (this.pos.getY(v + RES) - this.pos.getY(v - RES)) * inv2Step;
        const len = Math.hypot(-dhx, 1, -dhz);
        nor.setXYZ(v, -dhx / len, 1 / len, -dhz / len);
      }
      nor.needsUpdate = true;
    } else {
      geo.computeVertexNormals();
    }
    syncTexture(this.terrain.field, this.terrain.heightTexture);
    const t0i = Math.floor(Math.max(0, i0 - 1) / TILE), t1i = Math.floor(Math.min(TERRAIN_SEGMENTS - 1, i1) / TILE);
    const t0j = Math.floor(Math.max(0, j0 - 1) / TILE), t1j = Math.floor(Math.min(TERRAIN_SEGMENTS - 1, j1) / TILE);
    for (let tj = t0j; tj <= t1j; tj++) for (let ti = t0i; ti <= t1i; ti++) this.buildTile(tj * this.tilesPerRow + ti);
  }
}
