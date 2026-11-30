import * as THREE from 'three';
import { type Kit, KitInstancer, paintedCell, pieceBox } from './kit.ts';
import { clearGrass, heightAt, type Terrain } from './terrain.ts';
import type { Physics } from '../physics.ts';
import { mulberry32 } from '../util.ts';
import { KitCollector, type Placer } from './blueprint.ts';
import { mergeByMaterial, partsOf } from '../slice.ts';
import type { Blueprint } from '../chunks.ts';

/**
 * The hamlet: a half-timbered cottage and a stone house assembled from the Movement
 * Lab wall kit (2 m wall pieces, 4 m storeys), the kit's stone watchtower and a well.
 * Trees, bushes and rocks are scattered separately (scatter.ts).
 */

const STOREY = 4;
const PIECE = 2;
const ROOF_BASE_ABOVE_WALLS = 0.3;
const MERLON_PERIOD = 1.2;
const PINNACLE_HALF = 0.25;
const TURRET_OFFSET = 0.75;

type Corner = 'ne' | 'nw' | 'se' | 'sw';

interface House {
  cx: number;
  cz: number;
  w: number;
  d: number;
  storeys: number;
  roof: 'gable' | 'battlement';
  door: 'n' | 's';
  stone?: boolean;
  timber?: 'studs' | 'brace';
  turret?: Corner;
  roofColour?: number;
  porch?: boolean;
}

const HOUSES: House[] = [
  // The cottage the spawn path leads to, like the reference's half-timbered house.
  { cx: -9, cz: -13, w: 8, d: 6, storeys: 1, roof: 'gable', door: 's', timber: 'studs', roofColour: 0xb23a26, porch: true },
  // A stone house half hidden in the trees on the left.
  { cx: -46, cz: -30, w: 6, d: 6, storeys: 2, roof: 'gable', door: 's', stone: true, roofColour: 0x5a6a8a },
];

export interface Footprint { cx: number; cz: number; hw: number; hd: number }

export interface Town {
  group: THREE.Group;
  footprints: Footprint[];
  /** Spots where destructibles should not be placed. */
  blocked(x: number, z: number, margin: number): boolean;
  /** Buildings that can be cut and broken (they are not part of `group`). */
  buildings: Blueprint[];
}

interface WallSet { plain: string; alt?: string; window?: string; lit?: string; door?: string; fill: string }

function wallSet(h: House, storey: number): WallSet {
  if (storey > 0) {
    const plain = h.timber === 'studs' ? 'Wall_2m_Upper_Studs' : h.timber === 'brace' ? 'Wall_2m_Upper_Brace' : 'Wall_2m_Upper';
    return { plain, window: 'Wall_2m_Upper_Window', fill: 'Wall_Fill_1m_Upper' };
  }
  if (h.stone) return { plain: 'Wall_2m_Stone', window: 'Wall_2m_Stone_Window', door: 'Wall_2m_Stone_Door', fill: 'Wall_Fill_1m_Stone' };
  const plain = h.timber === 'studs' ? 'Wall_2m_Studs' : h.timber === 'brace' ? 'Wall_2m_Brace' : 'Wall_2m';
  return { plain, window: 'Wall_2m_Window', lit: 'Wall_2m_Window_Lit', door: 'Wall_2m_Door', fill: 'Wall_Fill_1m' };
}

function merlonsAlong(from: number, to: number): number[] {
  const n = Math.floor((to - from + 1e-6) / MERLON_PERIOD);
  const cell = (to - from) / Math.max(1, n);
  return Array.from({ length: n }, (_, i) => from + cell * (i + 0.5));
}

function buildHouse(kit: Kit, inst: Placer, h: House, baseY: number, rand: () => number, extras: THREE.Group): number {
  const { cx, cz, w, d } = h;
  const x0 = cx - w / 2, x1 = cx + w / 2, z0 = cz - d / 2, z1 = cz + d / 2;
  const wallTop = h.storeys * STOREY;
  const put = (name: string, x: number, y: number, z: number, ry: number, sx = 1, sz = 1): void => {
    inst.place(name, x, baseY + y, z, ry, new THREE.Vector3(sx, 1, sz));
  };

  const run = (sx0: number, sz0: number, dx: number, dz: number, L: number, ry: number, y: number, set: WallSet, doorAt: number | null): void => {
    const at = (name: string, off: number, width: number, sx = 1): void => put(name, sx0 + dx * (off + width / 2), y, sz0 + dz * (off + width / 2), ry, sx);
    const fill = (from: number, len: number): void => {
      const n = Math.floor((len + 1e-6) / PIECE), rem = len - n * PIECE;
      let off = from;
      if (rem > 0.01) { at(set.fill, off, rem, rem); off += rem; }
      for (let i = 0; i < n; i++, off += PIECE) {
        const windowed = i % 2 === 0 && set.window;
        at(windowed ? (set.lit && rand() < 0.4 ? set.lit : set.window!) : set.plain, off, PIECE);
      }
    };
    if (doorAt == null || !set.door) { fill(0, L); return; }
    fill(0, doorAt - 1);
    at(set.door, doorAt - 1, PIECE);
    fill(doorAt + 1, L - doorAt - 1);
  };

  for (let s = 0; s < h.storeys; s++) {
    const y = s * STOREY, set = wallSet(h, s);
    run(x0 + 0.5, z0, 1, 0, w - 1, 0, y, set, !s && h.door === 'n' ? w / 2 - 0.5 : null);
    run(x1 - 0.5, z1, -1, 0, w - 1, Math.PI, y, set, !s && h.door === 's' ? w / 2 - 0.5 : null);
    run(x0, z1 - 0.5, 0, -1, d - 1, Math.PI / 2, y, set, null);
    run(x1, z0 + 0.5, 0, 1, d - 1, -Math.PI / 2, y, set, null);
    for (const [px, pz] of [[x0 + 0.25, z0 + 0.25], [x1 - 0.25, z0 + 0.25], [x0 + 0.25, z1 - 0.25], [x1 - 0.25, z1 - 0.25]] as const) {
      put(s ? 'Corner_Pillar_Upper' : 'Corner_Pillar', px, y, pz, 0);
    }
  }
  if (h.porch) {
    if (h.door === 'n') put('Porch_Hood', cx, 0, z0, 0);
    else put('Porch_Hood', cx, 0, z1, Math.PI);
  }

  let height = wallTop + 1.6;
  if (h.turret) {
    const sx = h.turret.endsWith('w') ? -1 : 1, sz = h.turret.startsWith('n') ? -1 : 1;
    const tx = cx + sx * (w / 2 + TURRET_OFFSET), tz = cz + sz * (d / 2 + TURRET_OFFSET);
    const count = h.storeys + 1;
    for (let s = 0; s < count; s++) put(s === 0 ? 'Turret_Storey' : 'Turret_Storey_Upper', tx, s * STOREY, tz, 0);
    put('Turret_Cap', tx, count * STOREY, tz, 0);
    height = Math.max(height, count * STOREY + 3);
  }

  if (h.roof === 'battlement') {
    const nx = Math.ceil(w / PIECE), nz = Math.ceil(d / PIECE), tx = w / nx, tz = d / nz;
    for (let i = 0; i < nx; i++) for (let j = 0; j < nz; j++) {
      put('Roof_Slab_Tile', x0 + tx * (i + 0.5), wallTop - ((i + j) % 2 ? 0.004 : 0), z0 + tz * (j + 0.5), 0, (tx + 0.04) / 2, (tz + 0.04) / 2);
    }
    const top = wallTop + ROOF_BASE_ABOVE_WALLS;
    const parapet: WallSet = { plain: 'Roof_Parapet_2m', fill: 'Roof_Parapet_1m' };
    run(x0 + 0.5, z0, 1, 0, w - 1, 0, top, parapet, null);
    run(x1 - 0.5, z1, -1, 0, w - 1, Math.PI, top, parapet, null);
    run(x0, z1 - 0.5, 0, -1, d - 1, Math.PI / 2, top, parapet, null);
    run(x1, z0 + 0.5, 0, 1, d - 1, -Math.PI / 2, top, parapet, null);
    const corner = 2 * PINNACLE_HALF, inset = 0.15;
    for (const z of [z0 + inset, z1 - inset]) for (const x of merlonsAlong(x0 + corner, x1 - corner)) put('Roof_Merlon', x, top, z, z > cz ? Math.PI : 0);
    for (const x of [x0 + inset, x1 - inset]) for (const z of merlonsAlong(z0 + corner, z1 - corner)) put('Roof_Merlon', x, top, z, x > cx ? -Math.PI / 2 : Math.PI / 2);
    for (const x of [x0 + PINNACLE_HALF, x1 - PINNACLE_HALF]) for (const z of [z0 + PINNACLE_HALF, z1 - PINNACLE_HALF]) put('Roof_Parapet_Corner', x, top, z, 0);
  } else {
    height = Math.max(height, wallTop + gableRoof(kit, h, baseY + wallTop, extras));
    put('Chimney_Tall', cx + (w > d ? w * 0.28 : 0), wallTop, cz + (w > d ? 0 : d * 0.28), 0);
  }
  return height;
}

const roofMaterials = new Map<string, THREE.Material>();

function cellGeometry(geo: THREE.BufferGeometry, uv: THREE.Vector2, colour: THREE.Color): THREE.BufferGeometry {
  const g = geo.index ? geo.toNonIndexed() : geo;
  const n = g.getAttribute('position').count;
  const uvs = new Float32Array(n * 2), cols = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    uvs[i * 2] = uv.x; uvs[i * 2 + 1] = uv.y;
    cols[i * 3] = colour.r; cols[i * 3 + 1] = colour.g; cols[i * 3 + 2] = colour.b;
  }
  g.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  return g;
}

/** A pitched roof over the long axis, in the kit's painted roof-tile cell. Returns the ridge height above the wall top. */
function gableRoof(kit: Kit, h: House, wallTopY: number, extras: THREE.Group): number {
  const tile = paintedCell(kit, 'Roof_Slope_2m') ?? paintedCell(kit, 'Roof_Slab_Tile');
  const plaster = paintedCell(kit, 'Wall_2m');
  if (!tile || !plaster) return 0;
  const alongX = h.w >= h.d;
  const long = alongX ? h.w : h.d, short = alongX ? h.d : h.w;
  const pitch = THREE.MathUtils.degToRad(42);
  const over = 0.45;
  const halfSpan = short / 2 + over;
  const rise = Math.tan(pitch) * halfSpan;
  const slabW = halfSpan / Math.cos(pitch) + 0.08;
  const roofColour = new THREE.Color().setHex(h.roofColour ?? 0xa04030, THREE.SRGBColorSpace);
  const key = 'roof';
  let mat = roofMaterials.get(key);
  if (!mat) { mat = tile.material; roofMaterials.set(key, mat); }
  const baseLift = 0.12;
  for (const side of [-1, 1]) {
    const geo = cellGeometry(new THREE.BoxGeometry(long + over * 2, 0.2, slabW), tile.uv, roofColour);
    const m = new THREE.Mesh(geo, mat);
    m.castShadow = m.receiveShadow = true;
    m.position.set(h.cx, wallTopY + rise / 2 + baseLift - over * Math.tan(pitch), h.cz);
    if (alongX) {
      m.position.z += side * halfSpan / 2;
      m.rotation.x = side * pitch;
    } else {
      m.rotation.y = Math.PI / 2;
      m.position.x += side * halfSpan / 2;
      m.rotation.x = side * pitch;
      m.rotation.order = 'YXZ';
    }
    extras.add(m);
  }
  // Gable ends: plaster triangles filling the wall up to the ridge.
  const plasterColour = new THREE.Color().setRGB(0.86, 0.8, 0.68, THREE.SRGBColorSpace);
  const gRise = Math.tan(pitch) * (short / 2);
  const shape = new THREE.Shape([new THREE.Vector2(-short / 2, 0), new THREE.Vector2(short / 2, 0), new THREE.Vector2(0, gRise)]);
  for (const end of [-1, 1]) {
    const geo = cellGeometry(new THREE.ExtrudeGeometry(shape, { depth: 0.3, bevelEnabled: false }), plaster.uv, plasterColour);
    const m = new THREE.Mesh(geo, plaster.material);
    m.castShadow = m.receiveShadow = true;
    if (alongX) {
      m.rotation.y = Math.PI / 2;
      m.position.set(h.cx + end * (long / 2 - 0.15) - 0.15, wallTopY, h.cz);
    } else {
      m.position.set(h.cx, wallTopY, h.cz + end * (long / 2 - 0.15) - 0.15);
    }
    extras.add(m);
  }
  return gRise + 0.3;
}

/** A round stone tower with a crenellated top and a pennant, textured with the kit's stone cell. */
function stoneTower(kit: Kit, x: number, z: number, extras: THREE.Group): { y: number; radius: number } {
  const stone = paintedCell(kit, 'Wall_2m_Stone') ?? paintedCell(kit, 'Wall_2m');
  const radius = 3, height = 13;
  let y = Infinity;
  for (let a = 0; a < 8; a++) y = Math.min(y, heightAt(x + Math.cos(a) * radius, z + Math.sin(a) * radius));
  y -= 0.3;
  if (!stone) return { y, radius };
  const col = new THREE.Color().setRGB(0.56, 0.54, 0.5, THREE.SRGBColorSpace);
  const dark = new THREE.MeshLambertMaterial({ color: new THREE.Color().setRGB(0.1, 0.08, 0.07, THREE.SRGBColorSpace) });
  const add = (geo: THREE.BufferGeometry, px: number, py: number, pz: number, ry = 0, mat: THREE.Material = stone.material): void => {
    const m = new THREE.Mesh(mat === stone.material ? cellGeometry(geo, stone.uv, col) : geo, mat);
    m.position.set(px, py, pz);
    m.rotation.y = ry;
    m.castShadow = m.receiveShadow = true;
    extras.add(m);
  };
  add(new THREE.CylinderGeometry(radius * 0.94, radius * 1.06, height, 32), x, y + height / 2, z);
  // Corbelled ledge, parapet and merlons.
  add(new THREE.CylinderGeometry(radius * 1.16, radius * 0.96, 0.9, 32), x, y + height + 0.45, z);
  add(new THREE.CylinderGeometry(radius * 1.16, radius * 1.16, 0.8, 32), x, y + height + 1.3, z);
  const merlons = 12;
  for (let i = 0; i < merlons; i++) {
    const a = (i / merlons) * Math.PI * 2;
    add(new THREE.BoxGeometry(0.95, 0.85, 0.55), x + Math.cos(a) * radius * 1.12, y + height + 2.1, z + Math.sin(a) * radius * 1.12, -a + Math.PI / 2);
  }
  // Slit windows and a door facing the valley.
  for (const [h, a] of [[4, 0.2], [8.5, -0.5], [8.5, 1.3], [11, 0.6]] as const) {
    const ang = Math.PI / 2 + a;
    add(new THREE.BoxGeometry(0.42, 1.2, 0.3), x + Math.cos(ang) * radius * 0.97, y + h, z + Math.sin(ang) * radius * 0.97, -ang + Math.PI / 2, dark);
  }
  add(new THREE.BoxGeometry(1.3, 2.3, 0.4), x + Math.cos(1.75) * radius, y + 1.4, z + Math.sin(1.75) * radius, -1.75 + Math.PI / 2, dark);
  // Pennant.
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 3.2, 6), dark);
  pole.position.set(x, y + height + 2.9, z);
  extras.add(pole);
  const flag = new THREE.Mesh(new THREE.PlaneGeometry(1.5, 0.9), new THREE.MeshLambertMaterial({ color: new THREE.Color().setRGB(0.78, 0.12, 0.1, THREE.SRGBColorSpace), side: THREE.DoubleSide }));
  flag.position.set(x + 0.75, y + height + 3.95, z);
  flag.castShadow = true;
  extras.add(flag);
  return { y, radius };
}

export function buildTown(kit: Kit, terrain: Terrain, physics: Physics): Town {
  const group = new THREE.Group();
  group.name = 'town';
  const inst = new KitInstancer(kit);
  const extras = new THREE.Group();
  const rand = mulberry32(7);
  const footprints: Footprint[] = [];
  const buildings: Blueprint[] = [];
  const blueprint = (name: string, col: KitCollector, extra: THREE.Object3D | null, stone: boolean): void => {
    const parts = [...col.parts, ...(extra ? partsOf(extra, new THREE.Matrix4()) : [])];
    const colour = stone ? new THREE.Color(0.55, 0.52, 0.48) : new THREE.Color(0.7, 0.6, 0.48);
    buildings.push({ name, parts: mergeByMaterial(parts), stuff: stone ? 'stone' : 'wood', colour });
  };

  for (const h of HOUSES) {
    const xs = [h.cx - h.w / 2, h.cx + h.w / 2], zs = [h.cz - h.d / 2, h.cz + h.d / 2];
    let base = Infinity;
    for (const x of xs) for (const z of zs) base = Math.min(base, heightAt(x, z));
    base -= 0.05;
    // Each house is collected into its own breakable mesh (colliders come with it).
    const col = new KitCollector(kit);
    const own = new THREE.Group();
    buildHouse(kit, col, h, base, rand, own);
    blueprint(`house ${h.cx},${h.cz}`, col, own, !!h.stone);
    const hw = h.w / 2, hd = h.d / 2;
    footprints.push({ cx: h.cx, cz: h.cz, hw: hw + (h.turret ? 2.4 : 0.6), hd: hd + (h.turret ? 2.4 : 0.6) });
    clearGrass(terrain, h.cx, h.cz, hw + 0.2, hd + 0.2);
  }

  // The stone tower behind the cottage, and a well: static landmarks.
  const landmark = (name: string, x: number, z: number, ry: number, scale = 1, collider: 'box' | 'cyl' | 'breakable' = 'box'): void => {
    const b = pieceBox(kit, name);
    const size = b.getSize(new THREE.Vector3()).multiplyScalar(scale);
    const centre = b.getCenter(new THREE.Vector3()).multiplyScalar(scale);
    let y = Infinity;
    for (const dx of [-0.5, 0.5]) for (const dz of [-0.5, 0.5]) y = Math.min(y, heightAt(x + dx * size.x, z + dz * size.z));
    y -= 0.05;
    if (collider === 'breakable') {
      const col = new KitCollector(kit);
      col.place(name, x, y, z, ry, scale);
      blueprint(name, col, null, true);
    } else inst.place(name, x, y, z, ry, scale);
    if (collider === 'breakable') { /* the chunk brings its own hull collider */ } else if (collider === 'cyl') physics.addStaticCylinder(x + centre.x, y + centre.y, z + centre.z, size.y / 2, Math.max(size.x, size.z) / 2 * 0.9);
    else physics.addStaticBox(x + centre.x, y + centre.y, z + centre.z, size.x / 2 * 0.9, size.y / 2, size.z / 2 * 0.9, ry);
    footprints.push({ cx: x, cz: z, hw: size.x / 2 + 0.8, hd: size.z / 2 + 0.8 });
    clearGrass(terrain, x, z, size.x / 2 * 0.8, size.z / 2 * 0.8, ry);
  };
  // The stone tower and the well break like the houses: each is one cuttable mesh with a hull collider.
  const tower = new THREE.Group();
  stoneTower(kit, -20, -24, tower);
  blueprint('stone tower', new KitCollector(kit), tower, true);
  footprints.push({ cx: -20, cz: -24, hw: 4.2, hd: 4.2 });
  clearGrass(terrain, -20, -24, 3.2, 3.2);
  landmark('Well_Stone', 0, -12, 0, 1, 'breakable');

  const blocked = (x: number, z: number, margin: number): boolean => {
    for (const f of footprints) if (Math.abs(x - f.cx) < f.hw + margin && Math.abs(z - f.cz) < f.hd + margin) return true;
    return false;
  };

  group.add(inst.build());
  group.add(extras);
  return { group, footprints, blocked, buildings };
}
