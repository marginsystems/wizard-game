import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { patchValleyStandardMaterial } from '../render/valley-bounce.ts';
import { canonicalizeMaterial, disposeReplacedMaterials } from '../render/material-dedup.ts';
import { sharePicture } from '../downloads.ts';

/**
 * Loads the Movement Lab prop kits (CC0, see assets/CREDITS.md) and draws their
 * painted surfaces with the shared trim atlas: each painted mesh's UV names a
 * cell of the atlas, and the cell is sampled triplanar in world space at
 * 1.75 m per tile, the same contract as Movement Lab's kits.
 */

const TRIM_TILE_METRES = 1.75;
const TRIM_INNER_SHARE = 224 / 1024;
const TRIM_AXIS_WEIGHT_FLOOR = 0.55;

let trimTexture: THREE.Texture | null = null;

export function loadTrimAtlas(renderer: THREE.WebGLRenderer): Promise<void> {
  return new Promise((resolve) => {
    new THREE.TextureLoader().load('assets/tex/afterlife_trim.jpg', (t) => {
      t.flipY = false;
      t.colorSpace = THREE.SRGBColorSpace;
      t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
      t.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
      t.generateMipmaps = true;
      t.minFilter = THREE.LinearMipmapLinearFilter;
      trimTexture = t;
      resolve();
    }, undefined, () => resolve());
  });
}

const AXIS = (axis: string, plane: string): string => `
  {
    vec2 trT = ${plane} / ${TRIM_TILE_METRES.toFixed(2)};
    vec2 trDx = dFdx(trT) * ${TRIM_INNER_SHARE.toFixed(6)}, trDy = dFdy(trT) * ${TRIM_INNER_SHARE.toFixed(6)};
    if (trW.${axis} > 0.0) trCol += trW.${axis} * textureGrad(map, vMapUv + fract(trT) * ${TRIM_INNER_SHARE.toFixed(6)}, trDx, trDy);
  }`;

const patched = new WeakSet<THREE.Material>();

export function applyTrim(material: THREE.MeshStandardMaterial): void {
  if (!trimTexture || patched.has(material)) return;
  patched.add(material);
  material.map = trimTexture;
  material.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vTrPos;\nvarying vec3 vTrNormal;')
      .replace('#include <worldpos_vertex>', `#include <worldpos_vertex>
        mat4 trM = modelMatrix;
        #ifdef USE_INSTANCING
          trM = trM * instanceMatrix;
        #endif
        #ifdef USE_BATCHING
          trM = trM * batchingMatrix;
        #endif
        vTrPos = (trM * vec4(transformed, 1.0)).xyz;
        mat3 trN = mat3(trM);
        vTrNormal = mat3(cross(trN[1], trN[2]), cross(trN[2], trN[0]), cross(trN[0], trN[1])) * objectNormal;`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vTrPos;\nvarying vec3 vTrNormal;')
      .replace('#include <map_fragment>', `
        vec3 trW = max(abs(normalize(vTrNormal)) - ${TRIM_AXIS_WEIGHT_FLOOR.toFixed(2)}, 0.0);
        trW /= max(trW.x + trW.y + trW.z, 1e-4);
        vec4 trCol = vec4(0.0);
        ${AXIS('x', 'vec2(vTrPos.y, -vTrPos.z)')}
        ${AXIS('y', 'vec2(vTrPos.x, -vTrPos.z)')}
        ${AXIS('z', 'vec2(vTrPos.x, -vTrPos.y)')}
        diffuseColor.rgb *= mix(vec3(1.0), trCol.rgb * 1.55, 0.85);`);
  };
  material.customProgramCacheKey = () => 'trim';
  material.needsUpdate = true;
}

function prepareMaterial(m: THREE.Material, hasUv: boolean): void {
  if (!(m instanceof THREE.MeshStandardMaterial)) return;
  if (m.map && m.map !== trimTexture) sharePicture(m.map);
  if (m.name === 'HS_painted' && hasUv) applyTrim(m);
  if (m.name.startsWith('HS_glow')) {
    m.emissive = new THREE.Color(m.name.endsWith('ffb35c') ? 0xffb35c : 0xffffff);
    m.emissiveIntensity = 0.7;
  }
  if (m.name === 'HS_tree_leaf') m.side = THREE.DoubleSide;
  patchValleyStandardMaterial(m);
}

export type Kit = Map<string, THREE.Object3D>;

const loader = new GLTFLoader();

async function loadKit(
  url: string,
  trimReady: Promise<void>,
  canonical: Map<string, THREE.Material>,
  replaced: Set<THREE.Material>,
): Promise<Kit> {
  // Download and parse in parallel, but do not prepare painted meshes until their shared atlas is ready.
  const [gltf] = await Promise.all([loader.loadAsync(url), trimReady]);
  const kit: Kit = new Map();
  gltf.scene.updateMatrixWorld(true);
  for (const child of [...gltf.scene.children]) {
    child.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        const hasUv = o.geometry.getAttribute('uv') !== undefined;
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        for (const m of mats) prepareMaterial(m, hasUv);
      }
    });
    child.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        if (Array.isArray(o.material)) {
          o.material = o.material.map((m) => canonicalizeMaterial(canonical, m, replaced));
        } else {
          o.material = canonicalizeMaterial(canonical, o.material, replaced);
        }
        o.castShadow = true;
        o.receiveShadow = true;
      }
    });
    child.position.set(0, 0, 0);
    child.rotation.set(0, 0, 0);
    child.scale.set(1, 1, 1);
    kit.set(child.name, child);
  }
  return kit;
}

export async function loadKits(urls: Record<string, string>, trimReady: Promise<void>, onProgress: (done: number, total: number) => void): Promise<Kit> {
  const all: Kit = new Map();
  const canonical = new Map<string, THREE.Material>();
  const replaced = new Set<THREE.Material>();
  const entries = Object.entries(urls);
  let done = 0;
  await Promise.all(entries.map(async ([, url]) => {
    const kit = await loadKit(url, trimReady, canonical, replaced);
    for (const [k, v] of kit) all.set(k, v);
    onProgress(++done, entries.length);
  }));
  disposeReplacedMaterials(replaced, canonical);
  return all;
}

export function piece(kit: Kit, name: string): THREE.Object3D {
  const p = kit.get(name);
  if (!p) throw new Error(`Kit piece ${name} is missing`);
  return p;
}

/** Local bounding box of a kit piece (cached). */
const boxCache = new Map<string, THREE.Box3>();
export function pieceBox(kit: Kit, name: string): THREE.Box3 {
  let b = boxCache.get(name);
  if (!b) {
    const p = piece(kit, name);
    p.updateMatrixWorld(true);
    b = new THREE.Box3().setFromObject(p, true);
    boxCache.set(name, b);
  }
  return b;
}

/** First UV of a piece's painted mesh: the atlas cell it uses, for procedural geometry. */
export function paintedCell(kit: Kit, name: string): { uv: THREE.Vector2; material: THREE.Material } | null {
  const root = kit.get(name);
  if (!root) return null;
  let found: { uv: THREE.Vector2; material: THREE.Material } | null = null;
  root.traverse((o) => {
    if (found || !(o instanceof THREE.Mesh)) return;
    const m = Array.isArray(o.material) ? o.material[0] : o.material;
    const uv = o.geometry.getAttribute('uv');
    if (m?.name === 'HS_painted' && uv) found = { uv: new THREE.Vector2(uv.getX(0), uv.getY(0)), material: m };
  });
  return found;
}

interface Batch { geometry: THREE.BufferGeometry; material: THREE.Material | THREE.Material[]; matrices: THREE.Matrix4[]; castShadow: boolean }

/**
 * Collects static placements of kit pieces and draws each distinct sub-mesh as
 * one InstancedMesh, so a whole village is a few dozen draw calls.
 */
export class KitInstancer {
  private readonly kit: Kit;
  private batches = new Map<string, Batch>();
  private tmp = new THREE.Matrix4();

  constructor(kit: Kit) { this.kit = kit; }

  place(name: string, x: number, y: number, z: number, ry = 0, scale: THREE.Vector3 | number = 1): void {
    const s = typeof scale === 'number' ? new THREE.Vector3(scale, scale, scale) : scale;
    const root = new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), ry), s);
    const p = piece(this.kit, name);
    p.updateMatrixWorld(true);
    p.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      const key = `${o.geometry.uuid}|${Array.isArray(o.material) ? o.material.map((m) => m.uuid).join(',') : o.material.uuid}`;
      let b = this.batches.get(key);
      if (!b) {
        b = { geometry: o.geometry, material: o.material, matrices: [], castShadow: true };
        this.batches.set(key, b);
      }
      b.matrices.push(this.tmp.multiplyMatrices(root, o.matrixWorld).clone());
    });
  }

  build(): THREE.Group {
    const g = new THREE.Group();
    g.name = 'kit-instances';
    for (const b of this.batches.values()) {
      const im = new THREE.InstancedMesh(b.geometry, b.material, b.matrices.length);
      b.matrices.forEach((m, i) => im.setMatrixAt(i, m));
      im.instanceMatrix.needsUpdate = true;
      im.castShadow = b.castShadow;
      im.receiveShadow = true;
      im.computeBoundingSphere();
      im.updateMatrix();
      im.matrixAutoUpdate = false;
      g.add(im);
    }
    g.updateMatrixWorld(true);
    g.matrixAutoUpdate = false;
    g.matrixWorldAutoUpdate = false;
    return g;
  }
}
