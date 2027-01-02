import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { meshParts, type Part } from '../slice.ts';
import { sharePicture } from '../downloads.ts';
import { patchValleyLambertMaterial } from '../render/valley-bounce.ts';
import { canonicalizeMaterial, disposeReplacedMaterials } from '../render/material-dedup.ts';

/**
 * Trees, bushes, flowers and rocks from Quaternius' Stylized Nature MegaKit (CC0,
 * public/assets/nature). Foliage gets rounded normals (pointing out of the canopy
 * rather than along each leaf card), so a tree shades like one soft painted ball,
 * plus a gentle wind sway. Placements are batched into instanced meshes per 110 m
 * cell, so off-screen cells are culled.
 */

export type NatureKit = Map<string, THREE.Object3D>;

export const natureTime = { value: 0 };

const FOLIAGE = /Leaves|Leaf|Grass|Flowers|Bush/i;
const CELL = 220;

/** Bends foliage normals toward "out of the canopy centre" for a soft, rounded read. */
function roundNormals(geo: THREE.BufferGeometry, amount: number): void {
  geo.computeBoundingBox();
  const c = geo.boundingBox!.getCenter(new THREE.Vector3());
  const size = geo.boundingBox!.getSize(new THREE.Vector3());
  // Centre a little low so tops face the sky.
  c.y -= size.y * 0.15;
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const nor = geo.getAttribute('normal') as THREE.BufferAttribute;
  const p = new THREE.Vector3(), n = new THREE.Vector3(), r = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    p.fromBufferAttribute(pos, i);
    n.fromBufferAttribute(nor, i);
    r.subVectors(p, c).divide(size).normalize();
    n.lerp(r, amount).normalize();
    nor.setXYZ(i, n.x, n.y, n.z);
  }
  nor.needsUpdate = true;
}

function foliageMaterial(src: THREE.MeshStandardMaterial, tint: THREE.Color, sway: number, rounded: boolean): THREE.MeshLambertMaterial {
  const m = new THREE.MeshLambertMaterial({
    map: src.map,
    color: tint,
    alphaTest: 0.44,
    side: THREE.DoubleSide,
  });
  m.emissive = tint.clone().multiplyScalar(0.014);
  // Leaf cards are open surfaces: cuts leave no caps on them and they get no collider (see slice.ts).
  m.userData['card'] = true;
  if (m.map) m.map.colorSpace = THREE.SRGBColorSpace;
  m.onBeforeCompile = (sh) => {
    sh.uniforms['uNatureTime'] = natureTime;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uNatureTime;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        #ifdef USE_INSTANCING
        {
          vec4 wsBase = modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
          float ph = wsBase.x * 0.37 + wsBase.z * 0.23;
          float k = max(position.y - 0.4, 0.0) * ${sway.toFixed(3)};
          transformed.x += (sin(uNatureTime * 1.3 + ph) * 0.7 + sin(uNatureTime * 2.9 + ph * 1.7 + position.y) * 0.3) * k;
          transformed.z += sin(uNatureTime * 1.1 + ph * 1.3) * 0.5 * k;
        }
        #endif`);
    // Lift the shaded side of the canopy a little, like light scattering through leaves.
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <normal_fragment_begin>', `#include <normal_fragment_begin>
        // The normals describe the entire crown. Both faces of a leaf share that orientation.
        #ifdef DOUBLE_SIDED
          ${rounded ? 'normal *= faceDirection;' : ''}
        #endif`)
      .replace('#include <aomap_fragment>', `#include <aomap_fragment>
        reflectedLight.indirectDiffuse *= vec3(0.98, 1.04, 1.11);`);
  };
  m.customProgramCacheKey = () => `foliage${sway.toFixed(3)}-${rounded}`;
  return patchValleyLambertMaterial(m);
}

const loader = new GLTFLoader();

export interface NatureStyle {
  /** Multiplies the foliage texture colour. */
  tint?: THREE.Color;
  sway?: number;
  round?: number;
}

export async function loadNature(names: Record<string, NatureStyle>, onProgress: (done: number, total: number) => void): Promise<NatureKit> {
  const kit: NatureKit = new Map();
  const canonical = new Map<string, THREE.Material>();
  const replaced = new Set<THREE.Material>();
  const entries = Object.entries(names);
  let done = 0;
  await Promise.all(entries.map(async ([name, style]) => {
    const gltf = await loader.loadAsync(`assets/nature/${name}.gltf`);
    const root = gltf.scene;
    root.updateMatrixWorld(true);
    root.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      const src = o.material as THREE.MeshStandardMaterial;
      replaced.add(src);
      sharePicture(src.map);
      let nextMat: THREE.MeshLambertMaterial;
      if (FOLIAGE.test(src.name)) {
        // Broaden the broadleaf crown around its trunk while retaining the original tree placements.
        if (src.name === 'Leaves_NormalTree') o.geometry.scale(1.18, 1, 1.18);
        if (style.round !== 0) roundNormals(o.geometry, style.round ?? 0.8);
        nextMat = foliageMaterial(src, style.tint ?? new THREE.Color(1, 1, 1), style.sway ?? 0.02, style.round !== 0);
      } else {
        const m = new THREE.MeshLambertMaterial({ map: src.map, color: src.color, vertexColors: src.vertexColors });
        if (m.map) m.map.colorSpace = THREE.SRGBColorSpace;
        nextMat = patchValleyLambertMaterial(m);
      }
      o.material = canonicalizeMaterial(canonical, nextMat, replaced);
      o.castShadow = true;
      o.receiveShadow = true;
    });
    kit.set(name, root);
    onProgress(++done, entries.length);
  }));
  disposeReplacedMaterials(replaced, canonical);
  return kit;
}

const boxCache = new Map<string, THREE.Box3>();
export function natureBox(kit: NatureKit, name: string): THREE.Box3 {
  let b = boxCache.get(name);
  if (!b) {
    b = new THREE.Box3().setFromObject(kit.get(name)!, true);
    boxCache.set(name, b);
  }
  return b;
}

const tinted = new Map<string, THREE.Material>();
/** One shared copy of a nature material multiplied by a tint (what instance colours do for instanced trees). */
function tintedMaterial(m: THREE.Material, tint: THREE.Color): THREE.Material {
  const key = `${m.uuid}|${tint.getHexString()}`;
  let t = tinted.get(key);
  if (!t) {
    t = m.clone();
    if ('color' in t && t.color instanceof THREE.Color) t.color.multiply(tint);
    // Keep the foliage shader patch the source material carries.
    t.onBeforeCompile = m.onBeforeCompile;
    t.customProgramCacheKey = m.customProgramCacheKey;
    tinted.set(key, t);
  }
  return t;
}

/**
 * A nature model as plain world-space parts (one mesh per tree or rock that can be
 * cut exactly), instead of instances. Vertex colours are dropped where the
 * material does not read them (the leaves).
 */
export function natureParts(kit: NatureKit, name: string, x: number, y: number, z: number, ry: number, scale: number, tint?: THREE.Color): Part[] {
  const model = kit.get(name);
  if (!model) throw new Error(`Nature model ${name} is missing`);
  const root = new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), ry), new THREE.Vector3(scale, scale, scale));
  const parts: Part[] = [];
  model.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    for (const p of meshParts(o, new THREE.Matrix4().multiplyMatrices(root, o.matrixWorld))) {
      if (!p.material.vertexColors) p.geometry.deleteAttribute('color');
      parts.push({ geometry: p.geometry, material: tint ? tintedMaterial(p.material, tint) : p.material });
    }
  });
  return parts;
}

interface Batch { geometry: THREE.BufferGeometry; material: THREE.Material; matrices: THREE.Matrix4[]; colours: THREE.Color[]; shadow: boolean }

export class NatureInstancer {
  private kit: NatureKit;
  private batches = new Map<string, Batch>();
  private tmp = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private up = new THREE.Vector3(0, 1, 0);

  constructor(kit: NatureKit) { this.kit = kit; }

  place(name: string, x: number, y: number, z: number, ry: number, scale: number, colour?: THREE.Color, shadow = true): void {
    const root = new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), this.q.setFromAxisAngle(this.up, ry), new THREE.Vector3(scale, scale, scale));
    const model = this.kit.get(name);
    if (!model) throw new Error(`Nature model ${name} is missing`);
    const cell = `${Math.floor(x / CELL)},${Math.floor(z / CELL)}`;
    model.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      const key = `${o.geometry.uuid}|${(o.material as THREE.Material).uuid}|${cell}|${shadow}`;
      let b = this.batches.get(key);
      if (!b) {
        b = { geometry: o.geometry, material: o.material as THREE.Material, matrices: [], colours: [], shadow };
        this.batches.set(key, b);
      }
      b.matrices.push(this.tmp.multiplyMatrices(root, o.matrixWorld).clone());
      b.colours.push(colour ?? new THREE.Color(1, 1, 1));
    });
  }

  build(): THREE.Group {
    const g = new THREE.Group();
    g.name = 'nature';
    for (const b of this.batches.values()) {
      const im = new THREE.InstancedMesh(b.geometry, b.material, b.matrices.length);
      b.matrices.forEach((m, i) => { im.setMatrixAt(i, m); im.setColorAt(i, b.colours[i]!); });
      im.instanceMatrix.needsUpdate = true;
      im.castShadow = b.shadow;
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
