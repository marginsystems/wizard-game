import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { type Kit, KitInstancer, paintedCell, pieceBox } from './kit.ts';
import { clearGrass, heightAt, type Terrain } from './terrain.ts';
import type { Physics } from '../physics.ts';
import { mulberry32 } from '../util.ts';
import { REMIX } from '../remix.config.ts';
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
  { cx: -9, cz: -13, w: 8, d: 6, storeys: 1, roof: 'gable', door: 's', timber: 'studs', roofColour: REMIX.town.roofColors.cottage, porch: true },
  // A second cozy half-timbered barn/inn across the village square near the stream.
  { cx: 11, cz: -27, w: 8, d: 6, storeys: 1, roof: 'gable', door: 's', timber: 'brace', roofColour: REMIX.town.roofColors.inn, porch: true },
  // A stone house half hidden in the trees on the left.
  { cx: -46, cz: -30, w: 6, d: 6, storeys: 2, roof: 'gable', door: 's', stone: true, roofColour: REMIX.town.roofColors.stoneHouse },
];

export interface Footprint { cx: number; cz: number; hw: number; hd: number }

export interface Town {
  group: THREE.Group;
  footprints: Footprint[];
  /** Spots where destructibles should not be placed. */
  blocked(x: number, z: number, margin: number): boolean;
  /** Buildings that can be cut and broken (they are not part of `group`). */
  buildings: Blueprint[];
  /** Chimney tops for gentle rising smoke wisps. */
  chimneys: THREE.Vector3[];
  /** Spinning windmill rotor (hidden if its tower is destroyed, restored on rebuild). */
  windmillRotor: THREE.Group | null;
  windmillTowerName: string;
  /** Smoothly lights warm village lanterns & cottage glow in Sunset/Twilight and ripples watchtower banner. */
  updateAmbience(t: number, nightFactor: number, towerIntact: boolean): void;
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
  // Timber ridge beam and gable bargeboards for crisp storybook silhouette.
  const timberCol = new THREE.Color().setRGB(0.28, 0.19, 0.13, THREE.SRGBColorSpace);
  const ridgeGeo = cellGeometry(new THREE.BoxGeometry(long + over * 2 + 0.25, 0.28, 0.28), plaster.uv, timberCol);
  const ridge = new THREE.Mesh(ridgeGeo, plaster.material);
  ridge.castShadow = ridge.receiveShadow = true;
  if (alongX) {
    ridge.position.set(h.cx, wallTopY + rise + baseLift - over * Math.tan(pitch) + 0.04, h.cz);
  } else {
    ridge.rotation.y = Math.PI / 2;
    ridge.position.set(h.cx, wallTopY + rise + baseLift - over * Math.tan(pitch) + 0.04, h.cz);
  }
  extras.add(ridge);
  for (const end of [-1, 1]) {
    for (const side of [-1, 1]) {
      const bargeGeo = cellGeometry(new THREE.BoxGeometry(0.18, 0.24, slabW + 0.06), plaster.uv, timberCol);
      const b = new THREE.Mesh(bargeGeo, plaster.material);
      b.castShadow = b.receiveShadow = true;
      b.position.set(h.cx, wallTopY + rise / 2 + baseLift - over * Math.tan(pitch) - 0.02, h.cz);
      if (alongX) {
        b.position.x += end * (long / 2 + over - 0.04);
        b.position.z += side * halfSpan / 2;
        b.rotation.x = side * pitch;
      } else {
        b.rotation.y = Math.PI / 2;
        b.position.z += end * (long / 2 + over - 0.04);
        b.position.x += side * halfSpan / 2;
        b.rotation.x = side * pitch;
        b.rotation.order = 'YXZ';
      }
      extras.add(b);
    }
  }
  return gRise + 0.3;
}

/**
 * Ancient stone ruin colonnade (Small Magic inspired!): stepped dais + two rows
 * of tall cuttable stone columns + carved architrave lintels spanning their tops.
 * Every column and lintel is its own breakable Blueprint so one Cleave slices a row!
 */
function buildAncientRuins(
  kit: Kit,
  cx: number,
  cz: number,
  rotY: number,
  buildings: Blueprint[],
  footprints: Footprint[],
  terrain: Terrain,
): void {
  const stone = paintedCell(kit, 'Wall_2m_Stone') ?? paintedCell(kit, 'Wall_2m');
  if (!stone) return;
  const sandstone = new THREE.Color().setRGB(0.76, 0.71, 0.61, THREE.SRGBColorSpace);
  const warmTrim = new THREE.Color().setRGB(0.68, 0.63, 0.54, THREE.SRGBColorSpace);

  const cos = Math.cos(rotY), sin = Math.sin(rotY);
  // Matches Three.js Object3D.rotation.y: x' = x*cos + z*sin, z' = -x*sin + z*cos
  const toWorld = (lx: number, lz: number): [number, number] => [cx + lx * cos + lz * sin, cz - lx * sin + lz * cos];

  // Find lowest terrain under the dais so the foundation never floats.
  let baseY = Infinity;
  for (const lx of [-8.5, 0, 8.5]) for (const lz of [-4.5, 0, 4.5]) {
    const [wx, wz] = toWorld(lx, lz);
    baseY = Math.min(baseY, heightAt(wx, wz));
  }
  baseY -= 0.35;

  const makeBox = (w: number, h: number, d: number, col = sandstone): THREE.Mesh => {
    const m = new THREE.Mesh(cellGeometry(new THREE.BoxGeometry(w, h, d), stone.uv, col), stone.material);
    m.castShadow = m.receiveShadow = true;
    return m;
  };
  const makeCyl = (rt: number, rb: number, h: number, seg: number, col = sandstone): THREE.Mesh => {
    const m = new THREE.Mesh(cellGeometry(new THREE.CylinderGeometry(rt, rb, h, seg), stone.uv, col), stone.material);
    m.castShadow = m.receiveShadow = true;
    return m;
  };

  // Stepped dais (fixed breakable stone platform).
  const dais = new THREE.Group();
  dais.position.set(cx, baseY, cz);
  dais.rotation.y = rotY;
  const step1 = makeBox(17.2, 0.9, 9.2, warmTrim);
  step1.position.y = 0.45;
  const step2 = makeBox(15.8, 0.55, 7.8, sandstone);
  step2.position.y = 1.15;
  dais.add(step1, step2);
  dais.updateMatrixWorld(true);
  buildings.push({ name: 'ruins_dais', parts: mergeByMaterial(partsOf(dais, new THREE.Matrix4())), stuff: 'stone', colour: sandstone.clone() });

  const floorY = baseY + 1.42;
  const colXs = [-6.4, -3.2, 0, 3.2, 6.4];
  const colZs = [-2.7, 2.7];
  const colH = 6.2;

  // Individual tall columns (one back column broken half-way for picturesque ruins!).
  for (let zi = 0; zi < colZs.length; zi++) {
    const lz = colZs[zi]!;
    for (let xi = 0; xi < colXs.length; xi++) {
      const lx = colXs[xi]!;
      const broken = zi === 1 && xi === 4;
      const h = broken ? 2.9 : colH;
      const g = new THREE.Group();
      const [wx, wz] = toWorld(lx, lz);
      g.position.set(wx, floorY, wz);
      g.rotation.y = rotY;

      const plinth = makeBox(1.18, 0.48, 1.18, warmTrim);
      plinth.position.y = 0.24;
      const shaft = makeCyl(0.41, 0.48, h - 0.85, 12, sandstone);
      shaft.position.y = 0.48 + (h - 0.85) / 2;
      g.add(plinth, shaft);
      if (!broken) {
        const neck = makeCyl(0.54, 0.43, 0.26, 12, warmTrim);
        neck.position.y = h - 0.35;
        const cap = makeBox(1.24, 0.32, 1.24, warmTrim);
        cap.position.y = h - 0.14;
        g.add(neck, cap);
      }
      g.updateMatrixWorld(true);
      buildings.push({ name: `ruins_col_${zi}_${xi}`, parts: mergeByMaterial(partsOf(g, new THREE.Matrix4())), stuff: 'stone', colour: sandstone.clone() });
    }
  }

  // Heavy carved architrave lintel beams spanning between intact columns.
  for (let zi = 0; zi < colZs.length; zi++) {
    const lz = colZs[zi]!;
    const spans = zi === 0 ? [0, 1, 2, 3] : [0, 1, 2];
    for (const si of spans) {
      const midX = (colXs[si]! + colXs[si + 1]!) / 2;
      const [wx, wz] = toWorld(midX, lz);
      const g = new THREE.Group();
      g.position.set(wx, floorY + colH + 0.44, wz);
      g.rotation.y = rotY;
      const beam = makeBox(3.55, 0.84, 1.16, sandstone);
      const cornice = makeBox(3.65, 0.26, 1.38, warmTrim);
      cornice.position.y = 0.54;
      g.add(beam, cornice);
      g.updateMatrixWorld(true);
      buildings.push({ name: `ruins_lintel_${zi}_${si}`, parts: mergeByMaterial(partsOf(g, new THREE.Matrix4())), stuff: 'stone', colour: sandstone.clone() });
    }
  }

  // Two transverse architrave tie beams connecting front & back rows for grand temple depth.
  for (const xi of [0, 2]) {
    const lx = colXs[xi]!;
    const [wx, wz] = toWorld(lx, 0);
    const g = new THREE.Group();
    g.position.set(wx, floorY + colH + 0.44, wz);
    g.rotation.y = rotY;
    const cross = makeBox(1.06, 0.78, 5.4, warmTrim);
    g.add(cross);
    g.updateMatrixWorld(true);
    buildings.push({ name: `ruins_tie_${xi}`, parts: mergeByMaterial(partsOf(g, new THREE.Matrix4())), stuff: 'stone', colour: sandstone.clone() });
  }

  footprints.push({ cx, cz, hw: 10, hd: 7 });
  clearGrass(terrain, cx, cz, 8.6, 4.6, rotY);
}

/**
 * Stylized rustic windmill with tapered stone/plaster tower, conical roof,
 * and an animated 4-sail wooden rotor (Small Magic inspired!).
 */
function buildWindmill(
  kit: Kit,
  cx: number,
  cz: number,
  facingYaw: number,
  buildings: Blueprint[],
  footprints: Footprint[],
  terrain: Terrain,
  extras: THREE.Group,
): THREE.Group | null {
  const stone = paintedCell(kit, 'Wall_2m_Stone') ?? paintedCell(kit, 'Wall_2m');
  const plaster = paintedCell(kit, 'Wall_2m');
  const roofTile = paintedCell(kit, 'Roof_Slope_2m') ?? paintedCell(kit, 'Roof_Slab_Tile');
  if (!stone || !plaster || !roofTile) return null;

  let baseY = Infinity;
  for (let a = 0; a < 8; a++) baseY = Math.min(baseY, heightAt(cx + Math.cos(a) * 3.8, cz + Math.sin(a) * 3.8));
  baseY -= 0.3;

  const tower = new THREE.Group();
  tower.position.set(cx, baseY, cz);
  tower.rotation.y = facingYaw;

  const stoneCol = new THREE.Color().setRGB(0.62, 0.59, 0.54, THREE.SRGBColorSpace);
  const creamCol = new THREE.Color().setRGB(0.88, 0.82, 0.71, THREE.SRGBColorSpace);
  const woodCol = new THREE.Color().setRGB(0.35, 0.22, 0.13, THREE.SRGBColorSpace);
  const roofCol = new THREE.Color().setHex(0xb23a26, THREE.SRGBColorSpace);

  const addMesh = (geo: THREE.BufferGeometry, cell: { uv: THREE.Vector2; material: THREE.Material }, col: THREE.Color, x: number, y: number, z: number, rx = 0, ry = 0): void => {
    const m = new THREE.Mesh(cellGeometry(geo, cell.uv, col), cell.material);
    m.position.set(x, y, z);
    m.rotation.set(rx, ry, 0);
    m.castShadow = m.receiveShadow = true;
    tower.add(m);
  };

  // Stone base + tapered plaster upper mill + timber framing bands & balcony eaves.
  addMesh(new THREE.CylinderGeometry(3.2, 3.8, 4.4, 16), stone, stoneCol, 0, 2.2, 0);
  addMesh(new THREE.CylinderGeometry(2.35, 3.18, 6.2, 16), plaster, creamCol, 0, 7.5, 0);
  addMesh(new THREE.CylinderGeometry(3.48, 3.36, 0.38, 16), plaster, woodCol, 0, 4.45, 0);
  addMesh(new THREE.CylinderGeometry(2.85, 2.95, 0.24, 16), plaster, woodCol, 0, 7.4, 0);
  addMesh(new THREE.CylinderGeometry(2.62, 2.62, 0.34, 16), plaster, woodCol, 0, 10.5, 0);
  // Vertical timber half-framing ribs around upper mill for storybook charm.
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
    const rib = new THREE.Mesh(cellGeometry(new THREE.BoxGeometry(0.18, 6.0, 0.22), plaster.uv, woodCol), plaster.material);
    rib.position.set(Math.sin(a) * 2.75, 7.5, Math.cos(a) * 2.75);
    rib.rotation.y = a;
    rib.rotation.x = -0.13;
    rib.castShadow = true;
    tower.add(rib);
  }
  // Conical terracotta roof + finial.
  addMesh(new THREE.ConeGeometry(3.05, 3.7, 16), roofTile, roofCol, 0, 12.45, 0);
  addMesh(new THREE.CylinderGeometry(0.16, 0.24, 0.85, 8), plaster, woodCol, 0, 14.35, 0);
  // Wooden door + stone threshold + glowing amber window.
  addMesh(new THREE.BoxGeometry(1.4, 2.4, 0.45), plaster, woodCol, 0, 1.35, 3.55);
  const glowMat = new THREE.MeshStandardMaterial({ color: 0xffd27a, emissive: 0xffa83a, emissiveIntensity: 1.35, roughness: 0.4 });
  const winFrame = new THREE.Mesh(cellGeometry(new THREE.BoxGeometry(1.16, 1.36, 0.28), plaster.uv, woodCol), plaster.material);
  winFrame.position.set(0, 6.6, 2.90);
  tower.add(winFrame);
  const win = new THREE.Mesh(new THREE.BoxGeometry(0.92, 1.12, 0.34), glowMat);
  win.position.set(0, 6.6, 2.94);
  tower.add(win);
  // Axle housing jutting forward.
  addMesh(new THREE.CylinderGeometry(0.32, 0.38, 1.3, 10), plaster, woodCol, 0, 9.6, 2.72, Math.PI / 2);

  tower.updateMatrixWorld(true);
  buildings.push({ name: 'windmill', parts: mergeByMaterial(partsOf(tower, new THREE.Matrix4())), stuff: 'wood', colour: creamCol.clone() });
  footprints.push({ cx, cz, hw: 4.8, hd: 4.8 });
  clearGrass(terrain, cx, cz, 4.2, 4.2);

  // Animated 4-sail rotor mounted flush at the axle tip.
  const rotor = new THREE.Group();
  const axleOff = new THREE.Vector3(0, 9.6, 3.28).applyAxisAngle(new THREE.Vector3(0, 1, 0), facingYaw);
  rotor.position.set(cx + axleOff.x, baseY + axleOff.y, cz + axleOff.z);
  rotor.rotation.y = facingYaw;

  const woodMat = new THREE.MeshStandardMaterial({ color: woodCol, roughness: 0.88 });
  const canvasMat = new THREE.MeshStandardMaterial({ color: new THREE.Color().setRGB(0.96, 0.91, 0.78, THREE.SRGBColorSpace), roughness: 0.85, side: THREE.DoubleSide });
  const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.42, 0.55, 12), woodMat);
  hub.rotation.x = Math.PI / 2;
  hub.castShadow = true;
  hub.updateMatrix();
  hub.matrixAutoUpdate = false;
  rotor.add(hub);

  const sparGeo = new THREE.BoxGeometry(0.22, 6.6, 0.22);
  sparGeo.translate(0, 3.3, 0);
  const slatGeos: THREE.BufferGeometry[] = [];
  for (let r = 0; r < 5; r++) {
    const slatGeo = new THREE.BoxGeometry(1.48, 0.11, 0.1);
    slatGeo.translate(0.76, 1.7 + r * 1.1, 0.02);
    slatGeos.push(slatGeo);
  }
  const slatsGeo = mergeGeometries(slatGeos);
  for (const g of slatGeos) g.dispose();
  const sailGeo = new THREE.BoxGeometry(1.38, 5.1, 0.05);

  for (let i = 0; i < 4; i++) {
    const arm = new THREE.Group();
    arm.rotation.z = (i * Math.PI) / 2 + 0.35;
    const spar = new THREE.Mesh(sparGeo, woodMat);
    spar.castShadow = true;
    spar.updateMatrix();
    spar.matrixAutoUpdate = false;
    arm.add(spar);
    const sail = new THREE.Mesh(sailGeo, canvasMat);
    sail.position.set(0.76, 3.9, 0.04);
    sail.rotation.y = 0.14;
    sail.castShadow = true;
    sail.receiveShadow = true;
    sail.updateMatrix();
    sail.matrixAutoUpdate = false;
    arm.add(sail);
    // Merge the 5 non-shadow-casting slats into 1 mesh, preserving original shadow casters.
    const slats = new THREE.Mesh(slatsGeo, woodMat);
    slats.castShadow = false;
    slats.updateMatrix();
    slats.matrixAutoUpdate = false;
    arm.add(slats);
    arm.updateMatrix();
    arm.matrixAutoUpdate = false;
    rotor.add(arm);
  }
  extras.add(rotor);
  return rotor;
}

/** Rustic stone arch bridge crossing the stream along the east trail. */
function buildStoneBridge(
  kit: Kit,
  cx: number,
  cz: number,
  rotY: number,
  buildings: Blueprint[],
  footprints: Footprint[],
  terrain: Terrain,
): void {
  const stone = paintedCell(kit, 'Wall_2m_Stone') ?? paintedCell(kit, 'Wall_2m');
  if (!stone) return;
  const col = new THREE.Color().setRGB(0.6, 0.57, 0.52, THREE.SRGBColorSpace);
  const darkCol = new THREE.Color().setRGB(0.46, 0.44, 0.4, THREE.SRGBColorSpace);
  const g = new THREE.Group();
  const baseY = heightAt(cx, cz) + 0.85;
  g.position.set(cx, baseY, cz);
  g.rotation.y = rotY;
  const segs = 7;
  const span = 9.2;
  const width = 3.4;
  for (let i = 0; i < segs; i++) {
    const t = (i + 0.5) / segs - 0.5;
    const x = t * span;
    const archY = (1 - 4 * t * t) * 1.05;
    const slope = -8 * t * (1.05 / span);
    const deck = new THREE.Mesh(cellGeometry(new THREE.BoxGeometry(span / segs + 0.18, 0.55, width), stone.uv, col), stone.material);
    deck.position.set(x, archY, 0);
    deck.rotation.z = Math.atan(slope);
    deck.castShadow = deck.receiveShadow = true;
    g.add(deck);
    for (const sz of [-1, 1]) {
      const wall = new THREE.Mesh(cellGeometry(new THREE.BoxGeometry(span / segs + 0.14, 0.95, 0.34), stone.uv, darkCol), stone.material);
      wall.position.set(x, archY + 0.62, sz * (width / 2 - 0.17));
      wall.rotation.z = Math.atan(slope);
      wall.castShadow = wall.receiveShadow = true;
      g.add(wall);
    }
  }
  for (const sx of [-1, 1]) {
    const pier = new THREE.Mesh(cellGeometry(new THREE.BoxGeometry(1.4, 2.8, width + 0.2), stone.uv, darkCol), stone.material);
    pier.position.set(sx * (span / 2 - 0.4), -1.1, 0);
    pier.castShadow = pier.receiveShadow = true;
    g.add(pier);
  }
  g.updateMatrixWorld(true);
  buildings.push({ name: 'stone_bridge', parts: mergeByMaterial(partsOf(g, new THREE.Matrix4())), stuff: 'stone', colour: col.clone() });
  footprints.push({ cx, cz, hw: 5.5, hd: 3.5 });
  clearGrass(terrain, cx, cz, 5.2, 2.2, rotY);
}

/** Tall faceted ancient rune monolith with flanking standing stones (Small Magic cover art!). */
function buildStoneMonolith(
  kit: Kit,
  cx: number,
  cz: number,
  buildings: Blueprint[],
  footprints: Footprint[],
  terrain: Terrain,
): void {
  const stone = paintedCell(kit, 'Wall_2m_Stone') ?? paintedCell(kit, 'Wall_2m');
  if (!stone) return;
  const col = new THREE.Color().setRGB(0.55, 0.56, 0.60, THREE.SRGBColorSpace);
  const runeMat = new THREE.MeshStandardMaterial({ color: 0x9be8ff, emissive: 0x4cc6ff, emissiveIntensity: 2.2, roughness: 0.3 });

  const makeStone = (name: string, x: number, z: number, w: number, h: number, d: number, ry: number, tilt: number, glowing: boolean): void => {
    const g = new THREE.Group();
    const baseY = heightAt(x, z) - 0.3;
    g.position.set(x, baseY, z);
    g.rotation.set(tilt, ry, tilt * 0.5);
    const shaftH = h * 0.78;
    const tipH = h * 0.26;
    const body = new THREE.Mesh(cellGeometry(new THREE.CylinderGeometry(w * 0.44, w * 0.68, shaftH, 6), stone.uv, col), stone.material);
    body.position.y = shaftH / 2;
    body.scale.set(1, 1, d / w);
    body.castShadow = body.receiveShadow = true;
    const cap = new THREE.Mesh(cellGeometry(new THREE.ConeGeometry(w * 0.44, tipH, 6), stone.uv, col), stone.material);
    cap.position.y = shaftH + tipH / 2;
    cap.scale.set(1, 1, d / w);
    cap.castShadow = cap.receiveShadow = true;
    g.add(body, cap);
    if (glowing) {
      // Carved glowing arcane runes running up the obelisk face!
      for (let r = 0; r < 3; r++) {
        const glyph = new THREE.Mesh(new THREE.BoxGeometry(w * (0.48 - r * 0.06), 0.14, d * 0.92), runeMat);
        glyph.position.y = shaftH * (0.34 + r * 0.22);
        g.add(glyph);
      }
      const spine = new THREE.Mesh(new THREE.BoxGeometry(0.11, shaftH * 0.56, d * 0.95), runeMat);
      spine.position.y = shaftH * 0.56;
      g.add(spine);
    }
    g.updateMatrixWorld(true);
    buildings.push({ name, parts: mergeByMaterial(partsOf(g, new THREE.Matrix4())), stuff: 'stone', colour: col.clone() });
  };

  makeStone('monolith_main', cx, cz, 1.9, 5.2, 1.2, 0.4, 0.04, true);
  makeStone('monolith_left', cx - 2.6, cz + 1.1, 1.2, 3.1, 0.9, -0.3, -0.09, false);
  makeStone('monolith_right', cx + 2.4, cz - 0.8, 1.3, 3.4, 0.9, 0.8, 0.08, false);
  footprints.push({ cx, cz, hw: 4.2, hd: 3.4 });
  clearGrass(terrain, cx, cz, 3.4, 2.6);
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
  // Pennant pole (the fluttering cloth banner itself is animated live in buildTown).
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 3.2, 6), dark);
  pole.position.set(x, y + height + 2.9, z);
  extras.add(pole);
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
  const chimneys: THREE.Vector3[] = [];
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
    const hTop = buildHouse(kit, col, h, base, rand, own);
    blueprint(`house ${h.cx},${h.cz}`, col, own, !!h.stone);
    if (h.roof === 'gable') {
      chimneys.push(new THREE.Vector3(h.cx + (h.w > h.d ? h.w * 0.28 : 0), base + hTop + 1.2, h.cz + (h.w > h.d ? 0 : h.d * 0.28)));
    }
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
  const towerInfo = stoneTower(kit, -20, -24, tower);
  blueprint('stone tower', new KitCollector(kit), tower, true);
  footprints.push({ cx: -20, cz: -24, hw: 4.2, hd: 4.2 });
  clearGrass(terrain, -20, -24, 3.2, 3.2);
  landmark('Well_Stone', 0, -12, 0, 1, 'breakable');

  // Animated crimson watchtower pennant that flutters in the meadow breeze!
  const flagGeo = new THREE.PlaneGeometry(1.75, 0.92, 8, 2);
  flagGeo.translate(0.875, 0, 0);
  const flagBasePos = new Float32Array((flagGeo.attributes['position'] as THREE.BufferAttribute).array);
  const flagMat = new THREE.MeshLambertMaterial({ color: new THREE.Color().setRGB(0.84, 0.14, 0.12, THREE.SRGBColorSpace), side: THREE.DoubleSide });
  const flagMesh = new THREE.Mesh(flagGeo, flagMat);
  flagMesh.position.set(-20, towerInfo.y + 13 + 3.95, -24);
  flagMesh.castShadow = true;
  flagMesh.updateMatrix();
  flagMesh.matrixAutoUpdate = false;
  extras.add(flagMesh);

  // Warm cozy village lantern glows (emissive additive halos that fade up in Sunset/Twilight with ZERO PointLight shader cost!).
  const glowMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(4.2, 2.5, 0.72),
    transparent: true,
    opacity: 0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const lanternSpots: [number, number, number][] = [
    [-9, 2.3, -9.5],   // Cottage porch lantern
    [11, 2.3, -23.5],  // Second cottage porch lantern
    [0, 2.2, -12],     // Village well lantern glow
    [-29, 3.4, 7.6],   // Windmill doorway glow
    [25, 2.4, -4],     // Ancient ruins centerpiece glow
  ];
  const haloGeo = new THREE.SphereGeometry(0.32, 10, 8);
  const halos: THREE.Mesh[] = [];
  for (const [lx, ly, lz] of lanternSpots) {
    const wy = heightAt(lx, lz) + ly;
    const halo = new THREE.Mesh(haloGeo, glowMat);
    halo.position.set(lx, wy, lz);
    halo.updateMatrix();
    halo.matrixAutoUpdate = false;
    extras.add(halo);
    halos.push(halo);
  }

  // Iconic Small Magic-inspired landmarks: Ancient Stone Ruins Colonnade, Windmill, Monolith & Stone Bridge.
  buildAncientRuins(kit, 25, -4, -0.42, buildings, footprints, terrain);
  const windmillRotor = buildWindmill(kit, -29, 4, 0.55, buildings, footprints, terrain, extras);
  buildStoneBridge(kit, 38, -23, 0.58, buildings, footprints, terrain);
  buildStoneMonolith(kit, -13, 15, buildings, footprints, terrain);

  // High-detail sculpted Gothic GLB landmarks (from gothic_chapel, monument & gothic kits) enriching the skyline & village!
  if (kit.has('Monument')) landmark('Monument', -2, -27, 0.15, 1.35, 'breakable');
  if (kit.has('Mausoleum')) landmark('Mausoleum', 36, 12, -0.85, 1.15, 'breakable');
  if (kit.has('Chapel_Wall_Window')) landmark('Chapel_Wall_Window', 23, -30, 0.5, 1.25, 'breakable');
  if (kit.has('Chapel_Pillar_Broken')) {
    landmark('Chapel_Pillar_Broken', 19, -28, 0.2, 1.25, 'breakable');
    landmark('Chapel_Pillar_Broken', 28, -27, -0.6, 1.15, 'breakable');
  }
  if (kit.has('Bell_Fallen')) landmark('Bell_Fallen', 31, 9, 0.4, 1.2, 'breakable');
  if (kit.has('Candle_Cluster')) {
    for (const [cx, cz, ry] of [[21, -2, 0.2], [29, -6, 1.8], [33, 11, -0.5]] as const) {
      inst.place('Candle_Cluster', cx, heightAt(cx, cz) - 0.04, cz, ry, 1.25);
    }
  }
  if (kit.has('Lamp_Gothic')) {
    const lamps: [number, number, number][] = [
      [-6.5, 13.5, 0.2], [-11.5, -8.5, 0.1], [6.5, -23.0, -0.3], [16.5, -7.5, 0.8], [-22.5, 3.5, 0.5],
    ];
    for (const [lx, lz, ry] of lamps) {
      inst.place('Lamp_Gothic', lx, heightAt(lx, lz) - 0.06, lz, ry, 1.1);
    }
  }

  const blocked = (x: number, z: number, margin: number): boolean => {
    for (const f of footprints) if (Math.abs(x - f.cx) < f.hw + margin && Math.abs(z - f.cz) < f.hd + margin) return true;
    return false;
  };

  let curNight = 0;
  const updateAmbience = (t: number, nightFactor: number, towerIntact: boolean): void => {
    // Flutter the watchtower pennant smoothly in the wind (hide if tower shattered).
    flagMesh.visible = towerIntact;
    if (towerIntact) {
      const pos = flagGeo.attributes['position'] as THREE.BufferAttribute;
      for (let i = 0; i < pos.count; i++) {
        const bx = flagBasePos[i * 3]!;
        const by = flagBasePos[i * 3 + 1]!;
        const k = bx / 1.75;
        const wave = Math.sin(t * 5.6 - bx * 2.8) * 0.16 * k + Math.sin(t * 9.2 - bx * 5.2) * 0.04 * k;
        pos.setXYZ(i, bx, by + wave * 0.25, wave);
      }
      pos.needsUpdate = true;
    }
    // Smoothly warm up village lanterns & cozy window pools at Sunset / Twilight!
    curNight += (nightFactor - curNight) * 0.06;
    const flicker = 0.94 + Math.sin(t * 7.3) * 0.04 + Math.sin(t * 13.1) * 0.02;
    const opacity = Math.max(0, Math.min(0.92, curNight * 0.85 * flicker));
    glowMat.opacity = opacity;
    const showHalos = opacity > 0.002;
    for (const halo of halos) halo.visible = showHalos;
  };

  group.add(inst.build());
  extras.updateMatrix();
  extras.matrixAutoUpdate = false;
  group.add(extras);
  group.updateMatrix();
  group.matrixAutoUpdate = false;
  return { group, footprints, blocked, buildings, chimneys, windmillRotor, windmillTowerName: 'windmill', updateAmbience };
}
