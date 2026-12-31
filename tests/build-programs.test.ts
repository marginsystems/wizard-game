import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { buildPrograms, onePerProgram } from '../src/render/build-programs.ts';

globalThis.requestAnimationFrame ??= ((cb: () => void) => setTimeout(cb)) as unknown as typeof requestAnimationFrame;

function valley() {
  const scene = new THREE.Scene(), box = new THREE.BoxGeometry(), stone = new THREE.MeshLambertMaterial(), bark = new THREE.MeshLambertMaterial();
  const sun = new THREE.DirectionalLight(), wall = new THREE.Mesh(box, stone), twin = new THREE.Mesh(box, stone), tree = new THREE.Mesh(box, bark);
  const grove = new THREE.InstancedMesh(box, stone, 3), mote = new THREE.Points(box, new THREE.PointsMaterial());
  tree.castShadow = true;
  scene.add(sun, wall, twin, tree, grove, mote);
  return { scene, sun, wall, tree, grove, mote, stone, bark };
}

test('each way a material is drawn is built once', () => {
  const { scene, wall, tree, grove, mote } = valley();
  assert.deepEqual(onePerProgram(scene), [wall, tree, grove, mote]);
});

test('the bar only moves forward, each program is drawn alone, and nothing stays changed', async () => {
  const { scene, sun, wall, tree, stone, bark } = valley();
  const camera = new THREE.PerspectiveCamera(), target = { name: 'composer' } as unknown as THREE.WebGLRenderTarget;
  let bound: unknown = null, polls = 0;
  const programs: { id: number; isReady: () => boolean }[] = [], of = new Map<unknown, { currentProgram: { id: number } }>();
  const drawnAlone: THREE.Object3D[][] = [], shadows: boolean[] = [];
  const renderer = {
    info: { programs }, shadowMap: { needsUpdate: false },
    properties: { get: (m: unknown) => of.get(m) ?? {} },
    getRenderTarget: () => bound, setRenderTarget: (t: unknown) => { bound = t; },
    compile: (o: THREE.Mesh) => {
      assert.equal(bound, target);
      const m = o.material as THREE.Material;
      if (of.has(m)) return;
      const program = { id: m === bark ? 1 : m.id + 10, isReady: () => ++polls > 4 };
      programs.push(program);
      of.set(m, { currentProgram: program });
    },
    render: (s: THREE.Scene, eye: THREE.Camera) => {
      assert.equal(bound, target);
      assert.ok(sun.layers.test(eye.layers), 'the sun lights it');
      const seen: THREE.Object3D[] = [];
      s.traverse((o) => { if ((o as THREE.Mesh).material && o.layers.test(eye.layers)) seen.push(o); });
      drawnAlone.push(seen);
      shadows.push(renderer.shadowMap.needsUpdate);
    },
  };
  const shares: number[] = [];
  await buildPrograms(renderer as unknown as THREE.WebGLRenderer, scene, camera, target, (s) => shares.push(s), () => false);
  assert.deepEqual(shares, [...shares].sort((a, b) => a - b));
  assert.equal(shares.at(-1), 1);
  assert.ok(drawnAlone.every((l) => l.length === 1));
  assert.deepEqual(drawnAlone.flat().slice(0, 2), [wall, tree]);
  assert.deepEqual(shadows.slice(0, 2), [false, true]);
  assert.equal(stone.visible, true);
  assert.equal(bound, null);
  assert.equal(camera.layers.mask, 1);
  assert.equal(scene.matrixWorldAutoUpdate, true);
  assert.equal(renderer.shadowMap.needsUpdate, true);
  scene.traverse((o) => { assert.equal(o.layers.mask, 1); });
  assert.equal(wall.frustumCulled, true);
});

test('leaving the page stops it', async () => {
  const { scene } = valley();
  let built = 0;
  const renderer = { info: { programs: [] }, shadowMap: {}, properties: { get: () => ({}) }, getRenderTarget: () => null, setRenderTarget: () => {}, compile: () => { built++; }, render: () => assert.fail() };
  await buildPrograms(renderer as unknown as THREE.WebGLRenderer, scene, new THREE.PerspectiveCamera(), {} as THREE.WebGLRenderTarget, () => {}, () => true);
  assert.equal(built, 1);
});
