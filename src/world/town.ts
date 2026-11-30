import * as THREE from 'three';
import { type Kit, KitInstancer, paintedCell, pieceBox } from './kit.ts';
import { clearGrass, heightAt, pathDistance, type Terrain } from './terrain.ts';
import type { Physics } from '../physics.ts';
import { mulberry32 } from '../util.ts';
import { KitCollector, type Placer } from './blueprint.ts';
import { mergeByMaterial, partsOf } from '../slice.ts';
import type { Blueprint } from '../chunks.ts';

/**
 * The village: Gothic houses assembled from the Movement Lab wall kit (2 m wall
 * pieces, 4 m storeys, battlements), a keep, a watchtower, a forest ring and rocks.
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
  { cx: -16, cz: -15, w: 8, d: 6, storeys: 2, roof: 'gable', door: 's', timber: 'brace', roofColour: 0xa8432c, porch: true },
  { cx: 15, cz: -17, w: 10, d: 6, storeys: 2, roof: 'battlement', door: 's', stone: true, turret: 'ne' },
  { cx: -21, cz: 13, w: 6, d: 8, storeys: 1, roof: 'gable', door: 'n', roofColour: 0x4f5c78 },
  { cx: 19, cz: 15, w: 8, d: 6, storeys: 1, roof: 'gable', door: 'n', timber: 'studs', roofColour: 0x9b3a2a, porch: true },
  { cx: 0, cz: -46, w: 14, d: 12, storeys: 3, roof: 'battlement', door: 's', stone: true, turret: 'nw' },
  { cx: -35, cz: -27, w: 6, d: 6, storeys: 2, roof: 'gable', door: 's', roofColour: 0x6d3b2a },
  { cx: 37, cz: -25, w: 8, d: 8, storeys: 2, roof: 'gable', door: 's', timber: 'brace', roofColour: 0xb0502f },
  { cx: -40, cz: 6, w: 8, d: 6, storeys: 1, roof: 'battlement', door: 'n', stone: true },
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

const TREE_KINDS = ['Forest_Oak_A', 'Forest_Oak_B', 'Forest_Oak_C', 'Forest_Pine_A', 'Forest_Pine_B', 'Forest_Pine_C', 'Forest_Willow_A', 'Forest_Autumn_A', 'Forest_Oak_A', 'Forest_Oak_B'];
const ROCK_KINDS = ['Rock_A', 'Rock_B', 'Rock_C', 'Rock_D'];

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

  // Watchtower, fountain, well and lamps: static landmarks.
  const landmark = (name: string, x: number, z: number, ry: number, scale = 1, collider: 'box' | 'cyl' | 'breakable' = 'box'): void => {
    const y = heightAt(x, z) - 0.05;
    if (collider === 'breakable') {
      const col = new KitCollector(kit);
      col.place(name, x, y, z, ry, scale);
      blueprint(name, col, null, true);
    } else inst.place(name, x, y, z, ry, scale);
    const b = pieceBox(kit, name);
    const size = b.getSize(new THREE.Vector3()).multiplyScalar(scale);
    const centre = b.getCenter(new THREE.Vector3()).multiplyScalar(scale);
    if (collider === 'breakable') { /* the chunk brings its own collider */ }
    else if (collider === 'cyl') physics.addStaticCylinder(x + centre.x, y + centre.y, z + centre.z, size.y / 2, Math.max(size.x, size.z) / 2 * 0.9);
    else physics.addStaticBox(x + centre.x, y + centre.y, z + centre.z, size.x / 2 * 0.9, size.y / 2, size.z / 2 * 0.9, ry);
    footprints.push({ cx: x, cz: z, hw: size.x / 2 + 0.8, hd: size.z / 2 + 0.8 });
    clearGrass(terrain, x, z, size.x / 2 * 0.8, size.z / 2 * 0.8, ry);
  };
  landmark('Watchtower', 26, -48, 0.3, 1, 'breakable');
  landmark('Fountain_Gothic', 0, -2, 0, 1, 'cyl');
  landmark('Well_Stone', -9, 27, 0, 1, 'cyl');
  landmark('Monument', -30, -48, 0.6, 1, 'breakable');
  for (const [x, z] of [[8, 6], [-8, 6], [8, -10], [-8, -10]] as const) {
    inst.place('Lamp_Gothic', x, heightAt(x, z), z, 0);
    physics.addStaticCylinder(x, heightAt(x, z) + 1.5, z, 1.5, 0.15);
  }

  const blocked = (x: number, z: number, margin: number): boolean => {
    for (const f of footprints) if (Math.abs(x - f.cx) < f.hw + margin && Math.abs(z - f.cz) < f.hd + margin) return true;
    return false;
  };

  // Forest ring and scattered trees.
  let trees = 0;
  for (let tries = 0; tries < 9000 && trees < 520; tries++) {
    const a = rand() * Math.PI * 2;
    const r = 34 + Math.pow(rand(), 0.7) * 150;
    const x = Math.cos(a) * r, z = Math.sin(a) * r;
    const dens = THREE.MathUtils.smoothstep(r, 45, 95);
    if (rand() > 0.12 + dens * 0.88) continue;
    if (blocked(x, z, 3) || pathDistance(x, z) < 4.5) continue;
    if (Math.hypot(x, z - 34) < 14) continue;
    const kind = r > 110 && rand() < 0.6 ? `Forest_Pine_${'ABC'[Math.floor(rand() * 3)]}` : TREE_KINDS[Math.floor(rand() * TREE_KINDS.length)]!;
    const s = 1.3 + rand() * 0.9;
    const y = heightAt(x, z) - 0.1;
    inst.place(kind, x, y, z, rand() * Math.PI * 2, s);
    if (r < 120) physics.addStaticCylinder(x, y + 3, z, 3, 0.38 * s);
    trees++;
  }
  // Big hero oaks framing the village, like the meadow trees in the reference.
  for (const [x, z, s] of [[-26, 30, 2.4], [24, 34, 2.1], [-30, -6, 2.2], [30, 2, 2.6], [-12, -60, 2.3], [44, -40, 2.4], [-48, 18, 2.5]] as const) {
    if (blocked(x, z, 3)) continue;
    const y = heightAt(x, z) - 0.1;
    inst.place(rand() < 0.5 ? 'Forest_Oak_A' : 'Forest_Oak_C', x, y, z, rand() * 6.28, s);
    physics.addStaticCylinder(x, y + 3, z, 3, 0.4 * s);
    footprints.push({ cx: x, cz: z, hw: 1.2 * s, hd: 1.2 * s });
  }

  // Rocks.
  for (let i = 0; i < 90; i++) {
    const a = rand() * Math.PI * 2, r = 26 + rand() * 150;
    const x = Math.cos(a) * r, z = Math.sin(a) * r;
    if (blocked(x, z, 2) || pathDistance(x, z) < 3) continue;
    const kind = ROCK_KINDS[i % ROCK_KINDS.length]!;
    const s = 0.6 + rand() * (r > 80 ? 2.2 : 1.1);
    const y = heightAt(x, z) - 0.15 * s;
    const ry = rand() * Math.PI * 2;
    inst.place(kind, x, y, z, ry, s);
    if (r < 120) {
      const b = pieceBox(kit, kind), size = b.getSize(new THREE.Vector3()).multiplyScalar(s), c = b.getCenter(new THREE.Vector3()).multiplyScalar(s);
      physics.addStaticBox(x, y + c.y, z, size.x * 0.4, size.y * 0.45, size.z * 0.4, ry);
    }
  }

  // Bushes and mushrooms near the forest edge for texture.
  for (let i = 0; i < 160; i++) {
    const a = rand() * Math.PI * 2, r = 30 + rand() * 90;
    const x = Math.cos(a) * r, z = Math.sin(a) * r;
    if (blocked(x, z, 1.5) || pathDistance(x, z) < 2.5) continue;
    inst.place(rand() < 0.75 ? 'Bush_Round' : 'Mushroom_Cluster', x, heightAt(x, z) - 0.05, z, rand() * 6.28, 0.8 + rand() * 0.8);
  }

  group.add(inst.build());
  group.add(extras);
  return { group, footprints, blocked, buildings };
}
