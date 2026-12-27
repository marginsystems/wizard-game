import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { loadKits, loadTrimAtlas } from '../src/world/kit.ts';

test('prop downloads overlap the atlas, but painted pieces wait for their texture', async (t) => {
  const atlas = new THREE.Texture();
  let finishAtlas!: () => void;
  t.mock.method(THREE.TextureLoader.prototype, 'load', (_url: string, ready: (tex: THREE.Texture) => void) => {
    finishAtlas = () => ready(atlas);
    return atlas;
  });
  const pieces = new Map<string, THREE.Mesh<THREE.BoxGeometry, THREE.MeshStandardMaterial>>();
  t.mock.method(GLTFLoader.prototype, 'loadAsync', async (url: string) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
    mesh.name = url;
    mesh.material.name = 'HS_painted';
    pieces.set(url, mesh);
    return { scene: new THREE.Group().add(mesh) };
  });

  const progress: number[] = [];
  const renderer = { capabilities: { getMaxAnisotropy: () => 16 } } as THREE.WebGLRenderer;
  const kits = loadKits({ a: 'a.glb', b: 'b.glb' }, loadTrimAtlas(renderer), (done) => progress.push(done));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual([...pieces.keys()], ['a.glb', 'b.glb']);
  assert.deepEqual(progress, []);
  for (const mesh of pieces.values()) assert.equal(mesh.material.map, null);

  finishAtlas();
  const kit = await kits;
  assert.deepEqual(progress, [1, 2]);
  for (const [name, mesh] of pieces) {
    assert.equal(kit.get(name), mesh);
    assert.equal(mesh.material.map, atlas);
    assert.ok(mesh.castShadow && mesh.receiveShadow);
  }
});
