import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { canonicalizeMaterial, disposeReplacedMaterials, materialSignature } from '../src/render/material-dedup.ts';
import { cloneSharedTexture, shareDownloads, sharedPicture } from '../src/downloads.ts';
import { loadKits, loadTrimAtlas } from '../src/world/kit.ts';
import { loadNature } from '../src/world/nature.ts';
import { buildStylizedStaff } from '../src/fp-staff.ts';
import { buildMonuments } from '../src/world/monuments.ts';
import { Sfx } from '../src/audio.ts';
import { AFTERIMAGE_IDLE_SHRINK_SECONDS, createPost } from '../src/fx/post.ts';
import { Effects } from '../src/fx/effects.ts';
import { createFieldUniforms } from '../src/world/grass.ts';
import { ParticleSystem } from '../src/fx/particles.ts';
import { buildTerrain, commitGrass, preloadTerrainTextures } from '../src/world/terrain.ts';
import { AutoInstancer } from '../src/render/auto-instance.ts';
import { createFrameLifecycle } from '../src/lifecycle.ts';
import { ShatterChain } from '../src/chain.ts';
import { Hud } from '../src/hud.ts';
import { ValleyLife } from '../src/world/life.ts';
import { ValleyCreatures } from '../src/world/creatures.ts';
import { buildTown } from '../src/world/town.ts';
import { REMIX } from '../src/remix.config.ts';
import { heightAt } from '../src/world/terrain.ts';
import type { Chunks } from '../src/chunks.ts';
import type { Kit } from '../src/world/kit.ts';
import type { Physics } from '../src/physics.ts';

type AfterimageInternal = {
  _textureComp: THREE.WebGLRenderTarget;
  _textureOld: THREE.WebGLRenderTarget;
};

// ---- 1. Material deduplication & shared nature textures --------------------

test('materialSignature separates distinct properties and canonicalizeMaterial deduplicates twins', () => {
  const texA = new THREE.Texture();
  const texB = new THREE.Texture();
  const a1 = new THREE.MeshStandardMaterial({ color: 0x88aa44, roughness: 0.7, metalness: 0.1, map: texA });
  const a2 = new THREE.MeshStandardMaterial({ color: 0x88aa44, roughness: 0.7, metalness: 0.1, map: texA });
  const diffRough = new THREE.MeshStandardMaterial({ color: 0x88aa44, roughness: 0.4, metalness: 0.1, map: texA });
  const diffTex = new THREE.MeshStandardMaterial({ color: 0x88aa44, roughness: 0.7, metalness: 0.1, map: texB });
  const diffFlat = new THREE.MeshStandardMaterial({ color: 0x88aa44, roughness: 0.7, metalness: 0.1, map: texA, flatShading: true });
  const diffSide = new THREE.MeshStandardMaterial({ color: 0x88aa44, roughness: 0.7, metalness: 0.1, map: texA, side: THREE.DoubleSide });
  const diffCard = new THREE.MeshStandardMaterial({ color: 0x88aa44, roughness: 0.7, metalness: 0.1, map: texA });
  diffCard.userData['card'] = true;
  const diffClass = new THREE.MeshLambertMaterial({ color: 0x88aa44, map: texA });
  const diffKey = new THREE.MeshStandardMaterial({ color: 0x88aa44, roughness: 0.7, metalness: 0.1, map: texA });
  diffKey.customProgramCacheKey = () => 'custom-shader';

  assert.equal(materialSignature(a1), materialSignature(a2));
  for (const distinct of [diffRough, diffTex, diffFlat, diffSide, diffCard, diffClass, diffKey]) {
    assert.notEqual(materialSignature(a1), materialSignature(distinct));
  }

  let disposed = 0;
  const origDispose = a2.dispose.bind(a2);
  a2.dispose = () => { disposed += 1; origDispose(); };

  const canonical = new Map<string, THREE.Material>();
  const replaced = new Set<THREE.Material>();
  assert.equal(canonicalizeMaterial(canonical, a1, replaced), a1);
  assert.equal(canonicalizeMaterial(canonical, a2, replaced), a1);
  assert.equal(canonicalizeMaterial(canonical, diffRough, replaced), diffRough);
  disposeReplacedMaterials(replaced, canonical);
  assert.equal(disposed, 1);
});

test('loadKits and loadNature deduplicate identical materials, dispose replaced GLTF mats, and share texture sources', async (t) => {
  const doneDownloads = shareDownloads();
  t.after(doneDownloads);

  const atlas = new THREE.Texture();
  t.mock.method(THREE.TextureLoader.prototype, 'load', (url: string, onLoad?: (tex: THREE.Texture) => void) => {
    if (url.includes('afterlife_trim')) {
      onLoad?.(atlas);
      return atlas;
    }
    throw new Error(`Unexpected TextureLoader.load for already-shared texture: ${url}`);
  });

  const sharedRockImg = { width: 512, height: 512 };
  const sharedBarkImg = { width: 512, height: 512 };
  const srcDisposes: THREE.Material[] = [];

  t.mock.method(GLTFLoader.prototype, 'loadAsync', async (url: string) => {
    if (url.endsWith('.glb')) {
      const m1 = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial({ color: 0xaaaaaa, roughness: 0.8 }));
      m1.name = `${url}:stone`;
      m1.material.name = 'HS_painted';
      const m2 = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial({ color: 0x334455, roughness: 0.3, metalness: 0.6 }));
      m2.name = `${url}:metal`;
      return { scene: new THREE.Group().add(m1, m2) };
    }
    const isRock = url.includes('Rock_');
    const tex = new THREE.Texture(isRock ? sharedRockImg : sharedBarkImg);
    tex.name = isRock ? 'Rocks_Diffuse' : 'Bark_TwistedTree';
    tex.flipY = false;
    const srcMat = new THREE.MeshStandardMaterial({ map: tex, color: 0xffffff });
    srcMat.name = isRock ? 'Rocks' : 'Bark_TwistedTree';
    const orig = srcMat.dispose.bind(srcMat);
    srcMat.dispose = () => { srcDisposes.push(srcMat); orig(); };
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), srcMat);
    mesh.name = url;
    return { scene: new THREE.Group().add(mesh) };
  });

  const renderer = { capabilities: { getMaxAnisotropy: () => 8 } } as THREE.WebGLRenderer;
  const kit = await loadKits({ a: 'a.glb', b: 'b.glb', c: 'c.glb' }, loadTrimAtlas(renderer), () => {});
  const kitMats = new Set<THREE.Material>();
  for (const obj of kit.values()) {
    obj.traverse((o) => { if (o instanceof THREE.Mesh) kitMats.add(o.material as THREE.Material); });
  }
  // 3 GLBs x 2 materials = 6 raw materials -> canonicalized down to 2 distinct materials.
  assert.equal(kitMats.size, 2);

  const nature = await loadNature(
    { Rock_Medium_1: {}, Rock_Medium_2: {}, TwistedTree_1: {}, TwistedTree_2: {} },
    () => {},
  );
  const natureMats = new Set<THREE.Material>();
  for (const obj of nature.values()) {
    obj.traverse((o) => { if (o instanceof THREE.Mesh) natureMats.add(o.material as THREE.Material); });
  }
  // 4 GLTFs -> 2 distinct MeshLambertMaterials (Rocks + Bark) and all 4 GLTF MeshStandardMaterials disposed.
  assert.equal(natureMats.size, 2);
  assert.equal(srcDisposes.length, 4);

  // Monuments and staff reuse the already-loaded Rocks_Diffuse and Bark_TwistedTree sources without TextureLoader.load.
  const sharedRock = sharedPicture('Rocks_Diffuse');
  const sharedBark = sharedPicture('Bark_TwistedTree');
  assert.ok(sharedRock && sharedBark);
  const clonedRock = cloneSharedTexture('Rocks_Diffuse', 'assets/nature/Rocks_Diffuse.webp', 3, 3);
  assert.equal(clonedRock.source, sharedRock.source);
  assert.equal(clonedRock.repeat.x, 3);
  assert.equal(clonedRock.repeat.y, 3);

  const staff = buildStylizedStaff();
  let staffBarkTex: THREE.Texture | null = null;
  staff.group.traverse((o) => {
    if (o instanceof THREE.Mesh && o.material instanceof THREE.MeshStandardMaterial && o.material.map) {
      staffBarkTex = o.material.map;
    }
  });
  assert.ok(staffBarkTex);
  assert.equal((staffBarkTex as THREE.Texture).source, sharedBark.source);
});

// ---- 2. Audio streaming, bounded concurrency, raw eviction, suspend --------

test('Sfx defers fetches, streams music via <audio>, bounds decode concurrency to 2, evicts raw buffers, and suspends/resumes', async (t) => {
  const prevFetch = globalThis.fetch;
  const prevAudio = (globalThis as { Audio?: unknown }).Audio;
  const prevAudioContext = (globalThis as { AudioContext?: unknown }).AudioContext;
  t.after(() => {
    globalThis.fetch = prevFetch;
    if (prevAudio === undefined) delete (globalThis as { Audio?: unknown }).Audio;
    else (globalThis as { Audio?: unknown }).Audio = prevAudio;
    if (prevAudioContext === undefined) delete (globalThis as { AudioContext?: unknown }).AudioContext;
    else (globalThis as { AudioContext?: unknown }).AudioContext = prevAudioContext;
  });

  const fetchedUrls: string[] = [];
  const rawBuffers: ArrayBuffer[] = [];
  let sliceCalls = 0;

  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    fetchedUrls.push(url);
    const ab = new ArrayBuffer(64);
    ab.slice = (...args: Parameters<ArrayBuffer['slice']>) => {
      sliceCalls += 1;
      return ArrayBuffer.prototype.slice.apply(ab, args);
    };
    rawBuffers.push(ab);
    return { ok: true, arrayBuffer: async () => ab } as Response;
  }) as typeof fetch;

  const createdAudioEls: FakeAudioEl[] = [];
  class FakeAudioEl {
    crossOrigin: string | null = null;
    loop = false;
    preload = '';
    src = '';
    paused = true;
    playCalls = 0;
    pauseCalls = 0;
    removedAttrs: string[] = [];
    loadCalls = 0;
    constructor() { createdAudioEls.push(this); }
    play(): Promise<void> { this.playCalls += 1; this.paused = false; return Promise.resolve(); }
    pause(): void { this.pauseCalls += 1; this.paused = true; }
    removeAttribute(name: string): void { this.removedAttrs.push(name); if (name === 'src') this.src = ''; }
    load(): void { this.loadCalls += 1; }
  }
  (globalThis as { Audio?: unknown }).Audio = FakeAudioEl;

  let inFlight = 0;
  let maxInFlight = 0;
  let decodeCalls = 0;
  const decodedArgs: ArrayBuffer[] = [];
  let ctxInstance!: FakeAudioContext;

  const makeParam = (value = 1) => ({
    value,
    cancelScheduledValues() {},
    setValueAtTime() {},
    exponentialRampToValueAtTime() {},
    setTargetAtTime() {},
  });
  const makeNode = () => ({
    gain: makeParam(1),
    threshold: makeParam(-12),
    knee: makeParam(6),
    ratio: makeParam(6),
    attack: makeParam(0.003),
    release: makeParam(0.25),
    buffer: null as unknown,
    loop: false,
    loopStart: 0,
    loopEnd: 0,
    playbackRate: makeParam(1),
    connect<T>(dest: T): T { return dest; },
    disconnect() {},
    start() {},
    stop() {},
  });

  class FakeAudioContext {
    state: AudioContextState = 'running';
    currentTime = 0;
    sampleRate = 48000;
    destination = makeNode();
    suspendCalls = 0;
    resumeCalls = 0;
    closeCalls = 0;
    mediaElementSources: unknown[] = [];
    constructor() { ctxInstance = this; }
    createDynamicsCompressor() { return makeNode(); }
    createGain() { return makeNode(); }
    createBuffer(_ch: number, len: number, sr: number) {
      const data = new Float32Array(len);
      return { length: len, sampleRate: sr, numberOfChannels: 1, duration: len / sr, getChannelData: () => data };
    }
    createBufferSource() { return makeNode(); }
    createMediaElementSource(el: unknown) { this.mediaElementSources.push(el); return makeNode(); }
    resume(): Promise<void> { this.resumeCalls += 1; this.state = 'running'; return Promise.resolve(); }
    suspend(): Promise<void> { this.suspendCalls += 1; this.state = 'suspended'; return Promise.resolve(); }
    close(): Promise<void> { this.closeCalls += 1; this.state = 'closed'; return Promise.resolve(); }
    async decodeAudioData(buf: ArrayBuffer): Promise<AudioBuffer> {
      decodeCalls += 1;
      decodedArgs.push(buf);
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 4));
      inFlight -= 1;
      const data = new Float32Array(128);
      data[10] = 0.5;
      return { length: 128, sampleRate: 48000, numberOfChannels: 1, duration: 128 / 48000, getChannelData: () => data } as unknown as AudioBuffer;
    }
  }
  (globalThis as { AudioContext?: unknown }).AudioContext = FakeAudioContext;

  // Construction performs ZERO fetches (deferred past boot).
  const sfx = new Sfx();
  assert.equal(fetchedUrls.length, 0);

  // preload() fetches only non-music SFX (never music.mp3).
  sfx.preload();
  assert.ok(fetchedUrls.length > 0);
  assert.ok(fetchedUrls.every((u) => !u.endsWith('/music.mp3')));

  // unlock() streams music via <audio> synchronously and decodes SFX with <= 2 concurrent decodes.
  sfx.unlock();
  assert.equal(createdAudioEls.length, 1);
  const el = createdAudioEls[0]!;
  assert.equal(el.crossOrigin, 'anonymous');
  assert.equal(el.loop, true);
  assert.equal(el.preload, 'none');
  assert.ok(el.src.endsWith('assets/audio/music.mp3'));
  assert.equal(el.playCalls, 1);
  assert.equal(ctxInstance.mediaElementSources.length, 1);

  // Wait for bounded decode workers to finish all non-music files.
  const expectedFiles = fetchedUrls.length;
  for (let i = 0; i < 200 && decodeCalls < expectedFiles; i++) {
    await new Promise((r) => setTimeout(r, 5));
  }
  await new Promise((r) => setTimeout(r, 15));

  assert.equal(decodeCalls, expectedFiles);
  assert.equal(maxInFlight, 2);
  assert.equal(sliceCalls, 0);
  assert.equal((sfx as unknown as { raw: Map<string, unknown> }).raw.size, 0);
  assert.equal(decodedArgs.every((b) => rawBuffers.includes(b)), true);

  // suspend() / resume() cleanly pause and resume both AudioContext and <audio>.
  sfx.suspend();
  assert.equal(ctxInstance.suspendCalls, 1);
  assert.equal(el.pauseCalls, 1);
  assert.equal(el.paused, true);

  sfx.resume();
  assert.equal(ctxInstance.resumeCalls, 2); // 1 in unlock + 1 in resume
  assert.equal(el.playCalls, 2);
  assert.equal(el.paused, false);

  // dispose() tears down <audio> cleanly and closes AudioContext.
  sfx.dispose();
  assert.ok(el.removedAttrs.includes('src'));
  assert.equal(el.loadCalls, 1);
  assert.equal(ctxInstance.closeCalls, 1);
});

// ---- 3. AfterimagePass lazy 1x1 RTs, default FBO, terrain, preloads --------

test('AfterimagePass stays 1x1 while disabled/warmed, resizes lazily on enable, and shrinks after idle cooldown', (t) => {
  const prevWindow = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = { innerWidth: 800, innerHeight: 600 };
  t.after(() => {
    if (prevWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = prevWindow;
  });

  let activeTarget: THREE.WebGLRenderTarget | null = null;
  let renderCalls = 0;
  const renderer = {
    getSize: (out: THREE.Vector2) => out.set(800, 600),
    getPixelRatio: () => 1.25,
    getRenderTarget: () => activeTarget,
    setRenderTarget: (rt: THREE.WebGLRenderTarget | null) => { activeTarget = rt; },
    render: () => { renderCalls += 1; },
  } as unknown as THREE.WebGLRenderer;

  const post = createPost(renderer, new THREE.Scene(), new THREE.PerspectiveCamera(), true);
  const ai = post.afterimage as unknown as AfterimageInternal;

  // Starts disabled with 1x1 RTs.
  assert.equal(post.afterimage.enabled, false);
  assert.equal(ai._textureComp.width, 1);
  assert.equal(ai._textureComp.height, 1);
  assert.equal(ai._textureOld.width, 1);
  assert.equal(ai._textureOld.height, 1);

  // Resize while disabled updates desired target size without allocating full-screen RTs.
  post.resize(1200, 800);
  assert.equal(ai._textureComp.width, 1);
  assert.equal(ai._textureOld.width, 1);

  // warmAfterimage compiles shaders onto 1x1 targets and leaves internal RTs at 1x1.
  post.warmAfterimage();
  assert.equal(renderCalls, 2); // compFsQuad + copyFsQuad
  assert.equal(post.afterimage.enabled, false);
  assert.equal(ai._textureComp.width, 1);
  assert.equal(ai._textureOld.width, 1);
  assert.equal(activeTarget, null);

  // Enabling lazily resizes both RTs to effective size (1200*1.25 x 800*1.25 = 1500 x 1000).
  post.setAfterimage(true, 0.45, 0.016);
  assert.equal(post.afterimage.enabled, true);
  assert.equal(post.afterimage.uniforms['damp']!.value, 0.45);
  assert.equal(ai._textureComp.width, 1500);
  assert.equal(ai._textureComp.height, 1000);
  assert.equal(ai._textureOld.width, 1500);
  assert.equal(ai._textureOld.height, 1000);

  // Disabling keeps RTs warm briefly before cooldown expires, then shrinks back to 1x1.
  post.setAfterimage(false, 0, AFTERIMAGE_IDLE_SHRINK_SECONDS * 0.5);
  assert.equal(post.afterimage.enabled, false);
  assert.equal(ai._textureComp.width, 1500);

  post.setAfterimage(false, 0, AFTERIMAGE_IDLE_SHRINK_SECONDS * 0.6);
  assert.equal(ai._textureComp.width, 1);
  assert.equal(ai._textureComp.height, 1);
  assert.equal(ai._textureOld.width, 1);
  assert.equal(ai._textureOld.height, 1);

  // Effects starts with motionBlur = 0 so idle frames never enable AfterimagePass.
  const prevDoc = (globalThis as { document?: unknown }).document;
  (globalThis as { document?: unknown }).document = {
    createElement: () => ({
      width: 128,
      height: 128,
      getContext: () => ({
        createRadialGradient: () => ({ addColorStop() {} }),
        fillRect() {},
        beginPath() {},
        arc() {},
        fill() {},
        fillStyle: '',
      }),
    }),
  };
  t.after(() => {
    if (prevDoc === undefined) delete (globalThis as { document?: unknown }).document;
    else (globalThis as { document?: unknown }).document = prevDoc;
  });

  const fx = new Effects(new THREE.Scene(), post, createFieldUniforms());
  const cam = new THREE.PerspectiveCamera();
  for (let i = 0; i < 12; i++) fx.update(1 / 60, 1 / 60, cam);
  assert.equal(post.afterimage.enabled, false);
  assert.equal(ai._textureComp.width, 1);

  fx.dispose();
  post.dispose();
});

test('terrain omits dead vertices/indices, skips redundant initial syncTexture, and main/index.html configure FBO & preloads', (t) => {
  const loadedUrls: string[] = [];
  t.mock.method(THREE.TextureLoader.prototype, 'load', (url: string) => {
    loadedUrls.push(url);
    return new THREE.Texture();
  });

  preloadTerrainTextures();
  assert.deepEqual(loadedUrls, ['assets/tex/trail_color.webp', 'assets/tex/trail_normal.webp']);

  const terrain = buildTerrain();
  // Consumed preloaded textures without reloading.
  assert.equal(loadedUrls.length, 2);
  assert.equal('vertices' in terrain, false);
  assert.equal('indices' in terrain, false);
  assert.equal(terrain.mesh.matrixAutoUpdate, false);

  // heightTexture is not populated until commitGrass() runs.
  const raw = terrain.heightTexture.image.data as Uint16Array;
  assert.equal(raw.some((v) => v !== 0), false);
  commitGrass(terrain);
  assert.equal(raw.some((v) => v !== 0), true);

  const mainSrc = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
  assert.match(mainSrc, /new THREE\.WebGLRenderer\(\{[^}]*depth:\s*false[^}]*stencil:\s*false/);
  assert.match(mainSrc, /preloadTerrainTextures\(\)/);
  assert.match(mainSrc, /post\.warmAfterimage\(\)/);
  assert.match(mainSrc, /sfx\.preload\(\)/);
  assert.match(mainSrc, /sfxRef\?\.suspend\(\)/);
  assert.match(mainSrc, /sfxRef\?\.resume\(\)/);
  assert.match(mainSrc, /const KEYED_SPELLS:/);

  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /rel="preload"[^>]*afterlife_trim\.jpg[^>]*crossorigin="anonymous"/);
  assert.doesNotMatch(html, /character\.glb[^>]*fetchpriority="low"/);
  assert.doesNotMatch(html, /forest\.glb[^>]*fetchpriority="low"/);
});

// ---- 4. AutoInstancer dirty gating, Monuments selective freeze, Lifecycle --

test('AutoInstancer dirty-gates uploads with fround precision and skips determinant() for hidden members', () => {
  const root = new THREE.Group();
  const hiddenGroup = new THREE.Group();
  hiddenGroup.visible = false;
  // Use SphereGeometry (groups.length === 0; BoxGeometry carries 6 face groups).
  const geo = new THREE.SphereGeometry(0.5, 6, 4);
  const mat = new THREE.MeshStandardMaterial();

  const a = new THREE.Mesh(geo, mat);
  a.position.set(0.1, 0.2, 0.3);
  a.rotation.set(0.3, 0.7, 0.1);
  const b = new THREE.Mesh(geo, mat);
  b.position.set(1.3, 0.4, -0.9);
  const h1 = new THREE.Mesh(geo, mat);
  const h2 = new THREE.Mesh(geo, mat);
  hiddenGroup.add(h1, h2);
  root.add(a, b, hiddenGroup);

  const inst = new AutoInstancer([root]);
  const batchMesh = inst.group.children[0] as THREE.InstancedMesh;
  assert.equal(batchMesh.count, 2);
  assert.equal(batchMesh.visible, true);

  let hiddenDetCalls = 0;
  const origDet = h1.matrixWorld.determinant.bind(h1.matrixWorld);
  h1.matrixWorld.determinant = () => { hiddenDetCalls += 1; return origDet(); };

  const vAfterInit = batchMesh.instanceMatrix.version;
  // Steady frames with non-exact float transforms must NOT bump version or call determinant on hidden meshes.
  root.updateMatrixWorld();
  inst.sync();
  inst.sync();
  assert.equal(batchMesh.instanceMatrix.version, vAfterInit);
  assert.equal(hiddenDetCalls, 0);

  // Moving a visible member bumps version once, then steady frames skip again.
  a.position.x = 2.15;
  root.updateMatrixWorld();
  inst.sync();
  assert.equal(batchMesh.instanceMatrix.version, vAfterInit + 1);
  inst.sync();
  assert.equal(batchMesh.instanceMatrix.version, vAfterInit + 1);

  // Hiding everything drops count to 0, hides the batch, and does not trigger an empty upload.
  a.visible = false;
  b.visible = false;
  const vBeforeEmpty = batchMesh.instanceMatrix.version;
  inst.sync();
  assert.equal(batchMesh.count, 0);
  assert.equal(batchMesh.visible, false);
  assert.equal(batchMesh.instanceMatrix.version, vBeforeEmpty);

  // Showing hiddenGroup checks determinant and uploads the new visible instances.
  hiddenGroup.visible = true;
  root.updateMatrixWorld(true);
  inst.sync();
  assert.equal(batchMesh.count, 2);
  assert.equal(batchMesh.visible, true);
  assert.equal(hiddenDetCalls, 1);
  assert.equal(batchMesh.instanceMatrix.version, vBeforeEmpty + 1);
});

test('buildMonuments freezes only static monument meshes while keeping animated objects moving', (t) => {
  const prevDoc = (globalThis as { document?: unknown }).document;
  (globalThis as { document?: unknown }).document = {
    createElement: () => ({
      width: 512,
      height: 512,
      getContext: () => ({
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        fillRect() {},
        beginPath() {},
        moveTo() {},
        lineTo() {},
        stroke() {},
      }),
    }),
  };
  t.after(() => {
    if (prevDoc === undefined) delete (globalThis as { document?: unknown }).document;
    else (globalThis as { document?: unknown }).document = prevDoc;
  });
  t.mock.method(THREE.TextureLoader.prototype, 'load', () => new THREE.Texture());

  const monuments = buildMonuments();
  assert.equal(monuments.group.matrixAutoUpdate, true);

  let frozenStaticCount = 0;
  monuments.group.traverse((o) => {
    if (o instanceof THREE.Mesh && !o.matrixAutoUpdate) frozenStaticCount += 1;
  });
  assert.ok(frozenStaticCount >= 15, `expected static monument meshes frozen, got ${frozenStaticCount}`);

  const beacon = monuments.group.getObjectByName('citadelBeacon')!;
  assert.ok(beacon);
  assert.equal(beacon.matrixAutoUpdate, true);

  monuments.group.updateMatrixWorld(true);
  const beaconBefore = beacon.matrixWorld.clone();

  // Capture astrolabe rings and chevron group matrices before animation tick.
  const animatedGroups: THREE.Object3D[] = [];
  monuments.group.traverse((o) => {
    if (o.matrixAutoUpdate && o !== monuments.group) animatedGroups.push(o);
  });
  const beforeWorld = new Map(animatedGroups.map((o) => [o, o.matrixWorld.clone()]));

  monuments.update(1.5, 0.25);
  monuments.group.updateMatrixWorld();

  assert.equal(beacon.matrixWorld.equals(beaconBefore), false, 'citadelBeacon must keep animating');
  let movedCount = 0;
  for (const [obj, mat] of beforeWorld) {
    if (!obj.matrixWorld.equals(mat)) movedCount += 1;
  }
  // mainIsland, leftIsland, rightIsland, citadelBeacon, 7 floaters, 3 rings, astroCore, 6 wayOrbs, chevronGroup + children
  assert.ok(movedCount >= 20, `expected animated monument objects to update matrixWorld, got ${movedCount}`);
});

test('FrameLifecycle fires onResume only when returning from a pause', () => {
  let hidden = false;
  let clock = 0;
  let nextId = 1;
  let pauses = 0;
  let resumes = 0;
  const lc = createFrameLifecycle({
    isHidden: () => hidden,
    now: () => clock,
    requestFrame: () => nextId++,
    cancelFrame: () => {},
    onFrame: () => {},
    onPause: () => { pauses += 1; },
    onResume: () => { resumes += 1; },
    onDispose: () => {},
  });
  lc.start();
  assert.equal(pauses, 0);
  assert.equal(resumes, 0);

  hidden = true;
  lc.handleVisibilityChange();
  assert.equal(pauses, 1);
  assert.equal(resumes, 0);

  clock += 5000;
  hidden = false;
  lc.handleVisibilityChange();
  assert.equal(resumes, 1);
});

// ---- 5. Hud zero-DOM-churn steady frames & zero offsetWidth reflows --------

test('Hud produces zero steady-frame DOM churn and zero offsetWidth forced reflows', (t) => {
  const hudSrc = readFileSync(new URL('../src/hud.ts', import.meta.url), 'utf8');
  assert.equal(hudSrc.includes('offsetWidth'), false, 'src/hud.ts must not trigger offsetWidth reflows');

  let domWrites = 0;
  let animateCalls = 0;
  let tracking = false;
  const bump = (): void => { if (tracking) domWrites += 1; };

  class FakeClassList {
    private set = new Set<string>();
    add(...tokens: string[]): void { bump(); for (const k of tokens) this.set.add(k); }
    remove(...tokens: string[]): void { bump(); for (const k of tokens) this.set.delete(k); }
    toggle(token: string, force?: boolean): boolean {
      bump();
      const on = force === undefined ? !this.set.has(token) : force;
      if (on) this.set.add(token); else this.set.delete(token);
      return on;
    }
    contains(token: string): boolean { return this.set.has(token); }
  }

  class FakeEl {
    tag: string;
    classList = new FakeClassList();
    dataset: Record<string, string> = {};
    children: FakeEl[] = [];
    textContent = '';
    private _innerHTML = '';
    private attrs = new Map<string, string>();
    private styleMap = new Map<string, string>();
    style: Record<string, unknown>;

    constructor(tag: string) {
      this.tag = tag;
      const map = this.styleMap;
      this.style = new Proxy(
        {
          setProperty(k: string, v: string) { bump(); map.set(k, v); },
          getPropertyValue(k: string) { return map.get(k) ?? ''; },
        } as Record<string, unknown>,
        {
          set(target, prop, value) {
            bump();
            if (typeof prop === 'string') map.set(prop, String(value));
            target[prop as string] = value;
            return true;
          },
          get(target, prop) {
            if (prop in target) return target[prop as string];
            return typeof prop === 'string' ? (map.get(prop) ?? '') : undefined;
          },
        },
      );
    }

    get offsetWidth(): number {
      throw new Error('Forced synchronous layout reflow via offsetWidth is forbidden');
    }

    get className(): string { return ''; }
    set className(v: string) {
      bump();
      for (const part of v.split(/\s+/).filter(Boolean)) this.classList.add(part);
    }

    get innerHTML(): string { return this._innerHTML; }
    set innerHTML(v: string) {
      bump();
      this._innerHTML = v;
      this.children = [];
      if (v.includes('<svg')) this.children.push(new FakeEl('svg'));
      if (v.includes('class="cool"')) {
        const cool = new FakeEl('i');
        cool.classList.add('cool');
        this.children.push(cool);
      }
      if (v.includes('class="key"')) {
        const key = new FakeEl('span');
        key.classList.add('key');
        this.children.push(key);
      }
    }

    appendChild(child: FakeEl): FakeEl { this.children.push(child); return child; }
    append(...nodes: FakeEl[]): void { this.children.push(...nodes); }
    replaceChildren(...nodes: FakeEl[]): void { this.children = [...nodes]; }
    remove(): void {}
    setAttribute(k: string, v: string): void { bump(); this.attrs.set(k, v); }
    getAttribute(k: string): string | null { return this.attrs.get(k) ?? null; }
    getAnimations(): unknown[] { return []; }
    animate(): { cancel: () => void; onfinish: (() => void) | null } {
      animateCalls += 1;
      return { cancel() {}, onfinish: null };
    }
    querySelector(sel: string): FakeEl | null {
      const cls = sel.startsWith('.') ? sel.slice(1) : null;
      const tag = sel.replace(/^:scope > /, '');
      for (const c of this.children) {
        if (cls && c.classList.contains(cls)) return c;
        if (!cls && c.tag === tag) return c;
      }
      return null;
    }
    querySelectorAll(sel: string): FakeEl[] {
      return this.children.filter((c) => c.tag === sel);
    }
  }

  const byId = new Map<string, FakeEl>();
  const make = (id: string, tag = 'div'): FakeEl => {
    const el = new FakeEl(tag);
    byId.set(id, el);
    return el;
  };
  make('cast-name');
  const combo = make('combo');
  const comboNum = new FakeEl('b'); comboNum.classList.add('num');
  const comboBest = new FakeEl('i'); comboBest.classList.add('best');
  combo.append(comboNum, comboBest);
  make('crosshair');
  const boss = make('boss-bar');
  const bossTitle = new FakeEl('div'); bossTitle.classList.add('boss-title');
  const bossPips = new FakeEl('div'); bossPips.classList.add('boss-pips');
  boss.append(bossTitle, bossPips);
  const pill = make('planet-pill');
  pill.append(new FakeEl('b'), new FakeEl('span'), new FakeEl('em'));
  const ring = make('charge-ring', 'svg');
  const fill = new FakeEl('circle'); fill.classList.add('fill');
  ring.append(fill);
  make('gesture-cue');
  const cut = make('cut-draw', 'svg');
  cut.append(new FakeEl('path'), new FakeEl('path'), new FakeEl('circle'), new FakeEl('circle'));
  const stick = make('stick');
  const knob = new FakeEl('i'); knob.classList.add('knob');
  stick.append(knob);
  make('spellbar');

  const prevDoc = (globalThis as { document?: unknown }).document;
  const prevWin = (globalThis as { window?: unknown }).window;
  const prevGetComputed = (globalThis as { getComputedStyle?: unknown }).getComputedStyle;
  (globalThis as { document?: unknown }).document = {
    getElementById: (id: string) => byId.get(id) ?? null,
    createElement: (tag: string) => new FakeEl(tag),
  };
  (globalThis as { window?: unknown }).window = {
    setTimeout: () => 1,
    clearTimeout: () => {},
  };
  (globalThis as { getComputedStyle?: unknown }).getComputedStyle = () => ({ opacity: '0', width: '0px', height: '0px', transform: 'none' });
  t.after(() => {
    if (prevDoc === undefined) delete (globalThis as { document?: unknown }).document;
    else (globalThis as { document?: unknown }).document = prevDoc;
    if (prevWin === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = prevWin;
    if (prevGetComputed === undefined) delete (globalThis as { getComputedStyle?: unknown }).getComputedStyle;
    else (globalThis as { getComputedStyle?: unknown }).getComputedStyle = prevGetComputed;
  });

  const hud = new Hud(new ShatterChain(0, () => {}));
  // One initial boss sync to establish lastBossHp = 5.
  hud.setBoss(false, 5);
  hud.update(1);

  // Steady idle frames MUST perform zero DOM mutations.
  tracking = true;
  domWrites = 0;
  for (let frame = 0; frame < 15; frame++) {
    const now = 2 + frame * (1 / 60);
    hud.stick(false, 0, 0);
    hud.setPoseFeedback(null, 0, null);
    hud.drawCut(null);
    hud.setBoss(false, 5);
    hud.update(now);
  }
  assert.equal(domWrites, 0, `expected zero steady-frame HUD DOM writes, got ${domWrites}`);

  // Combat triggers use WAAPI animate() with zero offsetWidth reflows, and cooldown stops writing once settled.
  animateCalls = 0;
  hud.cast('fireball', 10);
  hud.setLandmarks(4);
  hud.setBoss(true, 4);
  hud.addBreak(10, 10);
  hud.update(10.05);
  assert.ok(animateCalls >= 4);

  // After fireball cooldown finishes, subsequent steady frames go back to zero DOM writes.
  hud.update(20);
  domWrites = 0;
  hud.update(20.1);
  hud.update(20.2);
  assert.equal(domWrites, 0);

  // Active stick/cut writes only when coordinates change, not on duplicate steady frames.
  hud.stick(true, 0.5, -0.25);
  hud.drawCut({ x: 10, y: 20 }, { x: 110, y: 80 });
  domWrites = 0;
  hud.stick(true, 0.5, -0.25);
  hud.drawCut({ x: 10, y: 20 }, { x: 110, y: 80 });
  assert.equal(domWrites, 0);
});

test('ParticleSystem gates visibility and GPU buffer uploads when idle', () => {
  const ps = new ParticleSystem(32, 'glow');
  // Starts visible for boot buildPrograms warm-up.
  assert.equal(ps.points.visible, true);

  const posAttr = ps.points.geometry.getAttribute('position') as THREE.BufferAttribute;
  const v0 = posAttr.version;

  // Idle update hides points and skips GPU needsUpdate.
  ps.update(1 / 60);
  assert.equal(ps.points.visible, false);
  assert.equal(posAttr.version, v0);
  ps.update(1 / 60);
  assert.equal(posAttr.version, v0);

  // Spawning particles shows points and uploads live range.
  ps.spawn({ pos: new THREE.Vector3(), vel: new THREE.Vector3(0, 1, 0), life: 0.1, size: 0.2, colour: new THREE.Color(1, 1, 1) });
  ps.update(0.02);
  assert.equal(ps.points.visible, true);
  assert.equal(posAttr.version, v0 + 1);

  // Once particles expire, points hide again without a redundant upload.
  const vBeforeExpire = posAttr.version;
  ps.update(0.2);
  assert.equal(ps.points.visible, false);
  assert.equal(posAttr.version, vBeforeExpire);
});

test('ValleyLife updates with zero Quaternion.clone allocations and ValleyCreatures freezes inactive planet groups', () => {
  const origClone = THREE.Quaternion.prototype.clone;
  let quatClones = 0;
  THREE.Quaternion.prototype.clone = function (this: THREE.Quaternion) {
    quatClones += 1;
    return origClone.call(this);
  };
  try {
    const life = new ValleyLife();
    quatClones = 0;
    life.update(1 / 60);
    life.update(1 / 60);
    assert.equal(quatClones, 0, `expected zero Quaternion.clone() calls in ValleyLife.update, got ${quatClones}`);
  } finally {
    THREE.Quaternion.prototype.clone = origClone;
  }

  const stubFx = {
    glow: { spawn() {} },
    smoke: { spawn() {} },
    sparks() {},
    chips() {},
    dust() {},
    ring() {},
    shake() {},
    shakeAt() {},
    fireBurst() {},
  } as unknown as Effects;
  const stubSfx = {
    sheepBaa() {},
    shearPoof() {},
    chickenCluck() {},
    guardianStomp() {},
    fanfare() {},
    boing() {},
    splash() {},
    crystalNova() {},
    slimeBloop() {},
  } as unknown as Sfx;
  const stubChunks = { spawnObject() {} } as unknown as Chunks;

  const creatures = new ValleyCreatures(stubFx, stubSfx, stubChunks);
  const [meadowGroup, marsGroup, aetherGroup] = creatures.group.children as THREE.Group[];
  assert.equal(meadowGroup!.visible, true);
  assert.equal(meadowGroup!.matrixAutoUpdate, true);
  assert.equal(marsGroup!.visible, false);
  assert.equal(marsGroup!.matrixAutoUpdate, false);
  assert.equal(marsGroup!.matrixWorldAutoUpdate, false);
  assert.equal(aetherGroup!.visible, false);
  assert.equal(aetherGroup!.matrixAutoUpdate, false);
  assert.equal(aetherGroup!.matrixWorldAutoUpdate, false);

  creatures.setPlanet('mars');
  assert.equal(meadowGroup!.matrixAutoUpdate, false);
  assert.equal(meadowGroup!.matrixWorldAutoUpdate, false);
  assert.equal(marsGroup!.visible, true);
  assert.equal(marsGroup!.matrixAutoUpdate, true);
  assert.equal(marsGroup!.matrixWorldAutoUpdate, true);

  creatures.setPlanet('meadow');
  const [gx, gz] = REMIX.guardian.spot;
  const gy = heightAt(gx, gz) + 2.0;
  const origin = new THREE.Vector3(gx, gy, gz + 12);
  const dir = new THREE.Vector3(0, 0, -1);

  const origVecClone = THREE.Vector3.prototype.clone;
  let vecClones = 0;
  THREE.Vector3.prototype.clone = function (this: THREE.Vector3) {
    vecClones += 1;
    return origVecClone.call(this);
  };
  try {
    assert.equal(creatures.aimQuery(origin, dir, 48), 'boss');
    assert.equal(creatures.aimQuery(new THREE.Vector3(0, 50, 0), new THREE.Vector3(0, 1, 0), 48), null);
    assert.equal(vecClones, 0, `expected zero Vector3.clone() calls in aimQuery, got ${vecClones}`);
  } finally {
    THREE.Vector3.prototype.clone = origVecClone;
  }
});

test('Sfx falls back cleanly to AudioBuffer decoding when HTMLAudioElement is unavailable', async (t) => {
  const prevFetch = globalThis.fetch;
  const prevAudio = (globalThis as { Audio?: unknown }).Audio;
  const prevAudioContext = (globalThis as { AudioContext?: unknown }).AudioContext;
  t.after(() => {
    globalThis.fetch = prevFetch;
    if (prevAudio === undefined) delete (globalThis as { Audio?: unknown }).Audio;
    else (globalThis as { Audio?: unknown }).Audio = prevAudio;
    if (prevAudioContext === undefined) delete (globalThis as { AudioContext?: unknown }).AudioContext;
    else (globalThis as { AudioContext?: unknown }).AudioContext = prevAudioContext;
  });

  delete (globalThis as { Audio?: unknown }).Audio;
  const fetched: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    fetched.push(String(input));
    return { ok: true, arrayBuffer: async () => new ArrayBuffer(32) } as Response;
  }) as typeof fetch;

  const makeParam = (value = 1) => ({
    value,
    cancelScheduledValues() {},
    setValueAtTime() {},
    exponentialRampToValueAtTime() {},
    setTargetAtTime() {},
  });
  const makeNode = () => ({
    gain: makeParam(1),
    threshold: makeParam(-12),
    knee: makeParam(6),
    ratio: makeParam(6),
    attack: makeParam(0.003),
    release: makeParam(0.25),
    buffer: null as unknown,
    loop: false,
    loopStart: 0,
    loopEnd: 0,
    connect<T>(dest: T): T { return dest; },
    disconnect() {},
    start() {},
    stop() {},
  });
  class NoMediaAudioContext {
    state: AudioContextState = 'running';
    currentTime = 0;
    sampleRate = 48000;
    destination = makeNode();
    createDynamicsCompressor() { return makeNode(); }
    createGain() { return makeNode(); }
    createBuffer(_ch: number, len: number, sr: number) {
      const data = new Float32Array(len);
      return { length: len, sampleRate: sr, numberOfChannels: 1, duration: len / sr, getChannelData: () => data };
    }
    createBufferSource() { return makeNode(); }
    resume(): Promise<void> { return Promise.resolve(); }
    suspend(): Promise<void> { return Promise.resolve(); }
    close(): Promise<void> { return Promise.resolve(); }
    async decodeAudioData(): Promise<AudioBuffer> {
      const data = new Float32Array(64);
      data[8] = 0.5;
      return { length: 64, sampleRate: 48000, numberOfChannels: 1, duration: 64 / 48000, getChannelData: () => data } as unknown as AudioBuffer;
    }
  }
  (globalThis as { AudioContext?: unknown }).AudioContext = NoMediaAudioContext;

  const sfx = new Sfx();
  sfx.unlock();
  for (let i = 0; i < 100 && !sfx.samplesReady; i++) {
    await new Promise((r) => setTimeout(r, 5));
  }
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(fetched.some((u) => u.endsWith('/music.mp3')), 'expected music.mp3 fallback fetch');
  assert.equal((sfx as unknown as { raw: Map<string, unknown> }).raw.size, 0);
  sfx.dispose();
});

test('buildTown merges each windmill arm 5 slats into 1 non-shadow mesh and hides daylight lantern halos', (t) => {
  t.mock.method(THREE.TextureLoader.prototype, 'load', () => new THREE.Texture());
  const terrain = buildTerrain();

  const paintedMat = new THREE.MeshStandardMaterial({ color: 0xffffff });
  paintedMat.name = 'HS_painted';
  const makePiece = (name: string): THREE.Object3D => {
    const g = new THREE.Group();
    g.name = name;
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), paintedMat);
    g.add(mesh);
    return g;
  };
  const cache = new Map<string, THREE.Object3D>();
  const kit = {
    get(name: string) {
      let p = cache.get(name);
      if (!p) { p = makePiece(name); cache.set(name, p); }
      return p;
    },
    has: () => false,
  } as unknown as Kit;
  const physics = {
    addStaticBox() {},
    addStaticCylinder() {},
  } as unknown as Physics;

  const town = buildTown(kit, terrain, physics);
  assert.ok(town.windmillRotor, 'windmillRotor should be built');
  // Rotor children: hub (0) + 4 sail arms (1..4) so chunks.spawnObject(arm, ...) stays intact.
  assert.equal(town.windmillRotor.children.length, 5);
  for (let i = 1; i <= 4; i++) {
    const arm = town.windmillRotor.children[i]!;
    const armMeshes: THREE.Mesh[] = [];
    arm.traverse((o) => { if (o instanceof THREE.Mesh) armMeshes.push(o); });
    // 1 shadow-casting spar + 1 shadow-casting sail + 1 merged non-shadow slats mesh = 3 meshes per arm (down from 7).
    assert.equal(armMeshes.length, 3, `expected 3 meshes on windmill arm ${i}, got ${armMeshes.length}`);
    assert.equal(armMeshes.filter((m) => m.castShadow).length, 2, 'slats must stay non-shadow-casting');
  }

  // Find additive lantern halos (5 spheres with opacity starting at 0).
  const halos: THREE.Mesh[] = [];
  town.group.traverse((o) => {
    if (
      o instanceof THREE.Mesh
      && o.material instanceof THREE.MeshBasicMaterial
      && o.material.blending === THREE.AdditiveBlending
    ) {
      halos.push(o);
    }
  });
  assert.equal(halos.length, 5);
  // Visible before first frame so buildPrograms warms the shader, then hidden in daylight.
  assert.ok(halos.every((h) => h.visible === true));

  town.updateAmbience(1.0, 0, true);
  assert.ok(halos.every((h) => h.visible === false), 'daylight lantern halos must be hidden');

  town.updateAmbience(2.0, 1, true);
  assert.ok(halos.every((h) => h.visible === true), 'twilight lantern halos must be visible');
});

