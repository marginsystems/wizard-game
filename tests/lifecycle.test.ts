import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { createFrameLifecycle, disposeRenderer, disposeSceneResources } from '../src/lifecycle.ts';
import { SHADOW_FRUSTUM_SPAN, setupSky, shadowMapConfig } from '../src/world/sky.ts';
import { bloomResolution, createPost } from '../src/fx/post.ts';

interface FakeRaf {
  requestFrame: (cb: () => void) => number;
  cancelFrame: (id: number) => void;
  pendingCount: () => number;
  pendingIds: () => number[];
  cancelledIds: number[];
  stepNext: () => boolean;
  allCallbacks: Map<number, () => void>;
}

function createFakeRaf(startId = 1): FakeRaf {
  let nextId = startId;
  const pending = new Map<number, () => void>();
  const allCallbacks = new Map<number, () => void>();
  const cancelledIds: number[] = [];
  return {
    requestFrame(cb) {
      const id = nextId++;
      pending.set(id, cb);
      allCallbacks.set(id, cb);
      return id;
    },
    cancelFrame(id) {
      cancelledIds.push(id);
      pending.delete(id);
    },
    pendingCount: () => pending.size,
    pendingIds: () => [...pending.keys()],
    cancelledIds,
    allCallbacks,
    stepNext() {
      const first = pending.entries().next();
      if (first.done) return false;
      const [id, cb] = first.value;
      pending.delete(id);
      cb();
      return true;
    },
  };
}

test('FrameLifecycle maintains a single RAF chain, pauses when hidden, and resets clock on resume', () => {
  let hidden = false;
  let clockMs = 1000;
  const raf = createFakeRaf(0); // includes id 0 to ensure !== null check works
  const frames: { dt: number; tMs: number }[] = [];
  let pauses = 0;
  let disposes = 0;

  const lifecycle = createFrameLifecycle({
    isHidden: () => hidden,
    now: () => clockMs,
    requestFrame: raf.requestFrame,
    cancelFrame: raf.cancelFrame,
    onFrame: (dt, tMs) => frames.push({ dt, tMs }),
    onPause: () => { pauses += 1; },
    onDispose: () => { disposes += 1; },
  });

  lifecycle.start();
  assert.equal(lifecycle.rafId, 0);
  assert.equal(raf.pendingCount(), 1);

  // Duplicate start or visible events must never spawn a second RAF chain.
  lifecycle.start();
  lifecycle.handleVisibilityChange();
  lifecycle.handleVisibilityChange();
  assert.equal(raf.pendingCount(), 1);

  clockMs += 16;
  assert.equal(raf.stepNext(), true);
  assert.equal(frames.length, 1);
  assert.ok(Math.abs(frames[0]!.dt - 0.016) < 1e-9);
  assert.equal(raf.pendingCount(), 1);

  // Hide tab: pending RAF is cancelled and onPause fires.
  const pendingBeforeHide = lifecycle.rafId!;
  hidden = true;
  lifecycle.handleVisibilityChange();
  assert.equal(lifecycle.rafId, null);
  assert.equal(raf.pendingCount(), 0);
  assert.deepEqual(raf.cancelledIds, [pendingBeforeHide]);
  assert.equal(pauses, 1);

  // Spend 30 seconds in background, then return visible.
  clockMs += 30_000;
  hidden = false;
  lifecycle.handleVisibilityChange();
  assert.equal(raf.pendingCount(), 1);
  // Extra visible event while active must not schedule a duplicate chain.
  lifecycle.handleVisibilityChange();
  assert.equal(raf.pendingCount(), 1);

  // First resumed frame after 16 ms has no 30-second dt spike.
  clockMs += 16;
  assert.equal(raf.stepNext(), true);
  assert.equal(frames.length, 2);
  assert.ok(Math.abs(frames[1]!.dt - 0.016) < 1e-9);
  assert.equal(disposes, 0);
});

test('FrameLifecycle defers startup if initially hidden and ignores stale cancelled callbacks', () => {
  let hidden = true;
  let clockMs = 500;
  const raf = createFakeRaf();
  let frameCount = 0;

  const lifecycle = createFrameLifecycle({
    isHidden: () => hidden,
    now: () => clockMs,
    requestFrame: raf.requestFrame,
    cancelFrame: raf.cancelFrame,
    onFrame: () => { frameCount += 1; },
    onDispose: () => {},
  });

  lifecycle.start();
  assert.equal(raf.pendingCount(), 0);
  assert.equal(lifecycle.rafId, null);

  hidden = false;
  lifecycle.handleVisibilityChange();
  assert.equal(raf.pendingCount(), 1);
  const firstId = lifecycle.rafId!;
  const staleCallback = raf.allCallbacks.get(firstId)!;

  hidden = true;
  lifecycle.handleVisibilityChange();
  hidden = false;
  lifecycle.handleVisibilityChange();
  const secondId = lifecycle.rafId!;
  assert.notEqual(secondId, firstId);

  // Even if a host fires the stale callback anyway, it must not tick or create a duplicate chain.
  clockMs += 16;
  staleCallback();
  assert.equal(frameCount, 0);
  assert.equal(raf.pendingCount(), 1);
  assert.equal(lifecycle.rafId, secondId);
});

test('FrameLifecycle handles webglcontextlost and webglcontextrestored with visibility gating', () => {
  let hidden = false;
  let clockMs = 2000;
  const raf = createFakeRaf();
  const dts: number[] = [];
  let pauses = 0;
  let restores = 0;

  const lifecycle = createFrameLifecycle({
    isHidden: () => hidden,
    now: () => clockMs,
    requestFrame: raf.requestFrame,
    cancelFrame: raf.cancelFrame,
    onFrame: (dt) => dts.push(dt),
    onPause: () => { pauses += 1; },
    onContextRestored: () => { restores += 1; },
    onDispose: () => {},
  });

  lifecycle.start();
  assert.equal(raf.pendingCount(), 1);

  let prevented = false;
  lifecycle.handleContextLost({ preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(lifecycle.contextLost, true);
  assert.equal(lifecycle.rafId, null);
  assert.equal(raf.pendingCount(), 0);
  assert.equal(pauses, 1);

  // Becoming visible while context is lost must NOT resume RAF.
  lifecycle.handleVisibilityChange();
  assert.equal(raf.pendingCount(), 0);

  // Restore while tab is hidden: clears contextLost and calls hook, but waits for visibility.
  hidden = true;
  clockMs += 10_000;
  lifecycle.handleContextRestored();
  assert.equal(lifecycle.contextLost, false);
  assert.equal(restores, 1);
  assert.equal(raf.pendingCount(), 0);

  // Becoming visible after restore resets clock and resumes a single RAF.
  clockMs += 5_000;
  hidden = false;
  lifecycle.handleVisibilityChange();
  assert.equal(raf.pendingCount(), 1);
  clockMs += 16;
  raf.stepNext();
  assert.equal(dts.length, 1);
  assert.ok(Math.abs(dts[0]! - 0.016) < 1e-9);

  // Restore directly while visible resumes immediately with reset clock.
  lifecycle.handleContextLost({ preventDefault: () => {} });
  clockMs += 8_000;
  lifecycle.handleContextRestored();
  assert.equal(restores, 2);
  assert.equal(raf.pendingCount(), 1);
  clockMs += 20;
  raf.stepNext();
  assert.equal(dts.length, 2);
  assert.ok(Math.abs(dts[1]! - 0.020) < 1e-9);
});

test('FrameLifecycle preserves state on persisted pagehide and makes terminal teardown idempotent', () => {
  let hidden = false;
  let clockMs = 100;
  const raf = createFakeRaf();
  const dts: number[] = [];
  let pauses = 0;
  let disposes = 0;

  const lifecycle = createFrameLifecycle({
    isHidden: () => hidden,
    now: () => clockMs,
    requestFrame: raf.requestFrame,
    cancelFrame: raf.cancelFrame,
    onFrame: (dt) => dts.push(dt),
    onPause: () => { pauses += 1; },
    onDispose: () => { disposes += 1; },
  });

  lifecycle.start();
  assert.equal(raf.pendingCount(), 1);

  // BFCache pagehide (persisted = true) pauses without disposing.
  lifecycle.handlePageHide(true);
  assert.equal(lifecycle.disposed, false);
  assert.equal(disposes, 0);
  assert.equal(pauses, 1);
  assert.equal(raf.pendingCount(), 0);

  // BFCache restore (pageshow persisted = true) resumes cleanly without dt spike.
  clockMs += 12_000;
  lifecycle.handlePageShow(true);
  assert.equal(raf.pendingCount(), 1);
  clockMs += 16;
  raf.stepNext();
  assert.equal(dts.length, 1);
  assert.ok(Math.abs(dts[0]! - 0.016) < 1e-9);

  // Terminal pagehide (persisted = false) followed by beforeunload runs onDispose once.
  lifecycle.handlePageHide(false);
  lifecycle.dispose();
  lifecycle.handlePageHide(false);
  assert.equal(lifecycle.disposed, true);
  assert.equal(disposes, 1);
  assert.equal(raf.pendingCount(), 0);

  // Intentional teardown loseContext must NOT trigger preventDefault or resume.
  let preventedAfterDispose = false;
  lifecycle.handleContextLost({ preventDefault: () => { preventedAfterDispose = true; } });
  lifecycle.handleContextRestored();
  lifecycle.handleVisibilityChange();
  lifecycle.handlePageShow(true);
  assert.equal(preventedAfterDispose, false);
  assert.equal(raf.pendingCount(), 0);
});

test('disposeSceneResources deduplicates shared geometries, materials, textures, and clears environment', () => {
  const scene = new THREE.Scene();

  const sharedGeo = new THREE.BoxGeometry(1, 1, 1);
  const uniqueGeo = new THREE.SphereGeometry(1, 8, 8);
  const sharedTex = new THREE.Texture();
  const uniformTex = new THREE.Texture();
  const arrayTex = new THREE.Texture();
  const envTex = new THREE.Texture();
  const bgTex = new THREE.Texture();

  const sharedMat = new THREE.MeshStandardMaterial({ map: sharedTex, normalMap: sharedTex });
  const multiMatA = new THREE.MeshBasicMaterial({ map: sharedTex });
  const multiMatB = new THREE.ShaderMaterial({
    uniforms: {
      uHeight: { value: uniformTex },
      uLayers: { value: [arrayTex, sharedTex] },
    },
  });

  const m1 = new THREE.Mesh(sharedGeo, sharedMat);
  const m2 = new THREE.Mesh(sharedGeo, [multiMatA, multiMatB]);
  const m3 = new THREE.Mesh(uniqueGeo, sharedMat);
  const inst = new THREE.InstancedMesh(sharedGeo, sharedMat, 4);
  const sun = new THREE.DirectionalLight();
  const shadowTarget = new THREE.WebGLRenderTarget(16, 16);
  sun.shadow.map = shadowTarget;

  scene.add(m1, m2, m3, inst, sun);
  scene.environment = envTex;
  scene.background = bgTex;

  const extraKitRoot = new THREE.Group();
  const kitOnlyGeo = new THREE.PlaneGeometry(2, 2);
  extraKitRoot.add(new THREE.Mesh(kitOnlyGeo, sharedMat));
  const standaloneTex = new THREE.Texture();

  const counts = new Map<object, number>();
  const track = (obj: { dispose(): void }): void => {
    const orig = obj.dispose.bind(obj);
    obj.dispose = (): void => {
      counts.set(obj, (counts.get(obj) ?? 0) + 1);
      orig();
    };
  };

  for (const item of [
    sharedGeo, uniqueGeo, kitOnlyGeo,
    sharedMat, multiMatA, multiMatB,
    sharedTex, uniformTex, arrayTex, envTex, bgTex, standaloneTex,
    inst, sun, shadowTarget,
  ]) track(item);

  const stats = disposeSceneResources(scene, [extraKitRoot], [uniformTex, standaloneTex, null]);

  assert.equal(stats.geometries, 3);
  assert.equal(stats.materials, 3);
  assert.equal(stats.textures, 6);
  assert.equal(stats.lights, 1);
  assert.equal(stats.instances, 1);
  assert.equal(scene.environment, null);
  assert.equal(scene.background, null);

  for (const item of [
    sharedGeo, uniqueGeo, kitOnlyGeo,
    sharedMat, multiMatA, multiMatB,
    sharedTex, uniformTex, arrayTex, envTex, bgTex, standaloneTex,
    inst, sun, shadowTarget,
  ]) {
    assert.equal(counts.get(item), 1);
  }
});

test('disposeRenderer disposes renderer and invokes WEBGL_lose_context safely', () => {
  const order: string[] = [];
  disposeRenderer({
    dispose() { order.push('renderer.dispose'); },
    getContext() {
      return {
        getExtension(name: string) {
          assert.equal(name, 'WEBGL_lose_context');
          return { loseContext() { order.push('loseContext'); } };
        },
      };
    },
  });
  assert.deepEqual(order, ['renderer.dispose', 'loseContext']);

  // Must not throw if dispose or loseContext fails or extension is null.
  assert.doesNotThrow(() => disposeRenderer({
    dispose() { throw new Error('already disposed'); },
    getContext() { return { getExtension: () => null }; },
  }));
  assert.doesNotThrow(() => disposeRenderer({
    dispose() {},
    getContext() {
      return {
        getExtension: () => ({ loseContext() { throw new Error('already lost'); } }),
      };
    },
  }));
});

test('shadowMapConfig and setupSky scale shadow map and texel snap for mobile vs desktop', (t) => {
  assert.deepEqual(shadowMapConfig(false), { size: 2048, texel: SHADOW_FRUSTUM_SPAN / 2048 });
  assert.deepEqual(shadowMapConfig(true), { size: 1024, texel: SHADOW_FRUSTUM_SPAN / 1024 });

  const envTargets: THREE.WebGLRenderTarget[] = [];
  const envDisposeCounts = new Map<THREE.WebGLRenderTarget, number>();
  t.mock.method(THREE.PMREMGenerator.prototype, 'fromScene', () => {
    const rt = new THREE.WebGLRenderTarget(16, 16);
    const orig = rt.dispose.bind(rt);
    rt.dispose = () => {
      envDisposeCounts.set(rt, (envDisposeCounts.get(rt) ?? 0) + 1);
      orig();
    };
    envTargets.push(rt);
    return rt;
  });
  t.mock.method(THREE.PMREMGenerator.prototype, 'dispose', () => {});

  const renderer = {} as THREE.WebGLRenderer;

  // Desktop: 2048x2048, snapped to 136 / 2048.
  const desktopScene = new THREE.Scene();
  const desktop = setupSky(desktopScene, renderer, false);
  assert.equal(desktop.sun.shadow.mapSize.width, 2048);
  assert.equal(desktop.sun.shadow.mapSize.height, 2048);
  desktop.follow(new THREE.Vector3(1.1, 3.0, -2.2));
  const desktopTexel = 136 / 2048;
  assert.ok(Math.abs(desktop.sun.target.position.x - Math.round(1.1 / desktopTexel) * desktopTexel) < 1e-12);
  assert.ok(Math.abs(desktop.sun.target.position.z - Math.round(-2.2 / desktopTexel) * desktopTexel) < 1e-12);

  // Mobile: 1024x1024, snapped to 136 / 1024 (Vortex texel grid alignment).
  const mobileScene = new THREE.Scene();
  const mobile = setupSky(mobileScene, renderer, true);
  assert.equal(mobile.sun.shadow.mapSize.width, 1024);
  assert.equal(mobile.sun.shadow.mapSize.height, 1024);
  const probe = new THREE.Vector3(0.09, 2.0, -0.09);
  mobile.follow(probe);
  const mobileTexel = 136 / 1024;
  // 0.09 snaps to 1 * (136/1024) on mobile vs 1 * (136/2048) on desktop (distinct grids!).
  assert.ok(Math.abs(mobile.sun.target.position.x - Math.round(probe.x / mobileTexel) * mobileTexel) < 1e-12);
  assert.ok(Math.abs(mobile.sun.target.position.z - Math.round(probe.z / mobileTexel) * mobileTexel) < 1e-12);
  assert.notEqual(
    Math.round(probe.x / mobileTexel) * mobileTexel,
    Math.round(probe.x / desktopTexel) * desktopTexel,
  );

  // rebuildEnvironment replaces scene.environment and disposes the prior PMREM target.
  const mobileEnv1 = envTargets[1]!;
  assert.equal(mobileScene.environment, mobileEnv1.texture);
  mobile.rebuildEnvironment();
  const mobileEnv2 = envTargets[2]!;
  assert.equal(mobileScene.environment, mobileEnv2.texture);
  assert.equal(envDisposeCounts.get(mobileEnv1), 1);

  // dispose frees active PMREM target and clears scene.environment.
  mobile.dispose();
  assert.equal(mobileScene.environment, null);
  assert.equal(envDisposeCounts.get(mobileEnv2), 1);
  desktop.dispose();
  assert.equal(desktopScene.environment, null);
  assert.equal(envDisposeCounts.get(envTargets[0]!), 1);
});

test('bloomResolution and createPost size mobile bloom to half resolution on init and resize, and dispose cleanly', (t) => {
  assert.deepEqual(bloomResolution(1920, 1080, false), { width: 1920, height: 1080 });
  assert.deepEqual(bloomResolution(1001.25, 800, false), { width: 1001.25, height: 800 });
  assert.deepEqual(bloomResolution(1920, 1080, true), { width: 960, height: 540 });
  assert.deepEqual(bloomResolution(391, 845, true), { width: 195, height: 422 });
  assert.deepEqual(bloomResolution(3, 1, true), { width: 2, height: 2 });
  assert.deepEqual(bloomResolution(0, -10, true), { width: 2, height: 2 });
  assert.deepEqual(bloomResolution(Number.NaN, Number.POSITIVE_INFINITY, true), { width: 2, height: 2 });

  const prevWindow = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = { innerWidth: 800, innerHeight: 600 };
  t.after(() => {
    if (prevWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = prevWindow;
  });

  const makeRenderer = (w: number, h: number, dpr: number) => ({
    getSize: (out: THREE.Vector2) => out.set(w, h),
    getPixelRatio: () => dpr,
  }) as unknown as THREE.WebGLRenderer;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera();

  // Desktop post: full effective resolution on init and resize.
  const desktopPost = createPost(makeRenderer(800, 600, 1.25), scene, camera, false);
  // EffectComposer.addPass passes (800*1.25, 600*1.25) = (1000, 750); UnrealBloomPass bright RT is half of that = (500, 375).
  assert.equal(desktopPost.bloom.renderTargetBright.width, 500);
  assert.equal(desktopPost.bloom.renderTargetBright.height, 375);
  desktopPost.resize(1200, 800);
  // (1200*1.25, 800*1.25) = (1500, 1000) -> bright RT = (750, 500).
  assert.equal(desktopPost.bloom.renderTargetBright.width, 750);
  assert.equal(desktopPost.bloom.renderTargetBright.height, 500);

  // Mobile post: half resolution on init (after composer.addPass) AND on resize, while uPixel stays full res.
  const mobilePost = createPost(makeRenderer(800, 600, 1.25), scene, camera, true);
  // bloomResolution(1000, 750, true) = (500, 375) -> bright RT = (250, 188).
  assert.equal(mobilePost.bloom.resolution.x, 500);
  assert.equal(mobilePost.bloom.resolution.y, 375);
  assert.equal(mobilePost.bloom.renderTargetBright.width, 250);
  assert.equal(mobilePost.bloom.renderTargetBright.height, 188);
  assert.equal((mobilePost.impact.uniforms['uPixel']!.value as THREE.Vector2).x, 1 / 800);
  assert.equal((mobilePost.impact.uniforms['uPixel']!.value as THREE.Vector2).y, 1 / 600);

  mobilePost.resize(1200, 800);
  // bloomResolution(1500, 1000, true) = (750, 500) -> bright RT = (375, 250).
  assert.equal(mobilePost.bloom.resolution.x, 750);
  assert.equal(mobilePost.bloom.resolution.y, 500);
  assert.equal(mobilePost.bloom.renderTargetBright.width, 375);
  assert.equal(mobilePost.bloom.renderTargetBright.height, 250);
  assert.equal((mobilePost.impact.uniforms['uPixel']!.value as THREE.Vector2).x, 1 / 1200);
  assert.equal((mobilePost.impact.uniforms['uPixel']!.value as THREE.Vector2).y, 1 / 800);

  // post.dispose() disposes all passes, bloom high-pass filter, and composer targets idempotently.
  let passDisposes = 0;
  for (const pass of mobilePost.composer.passes) {
    const orig = pass.dispose.bind(pass);
    pass.dispose = () => { passDisposes += 1; orig(); };
  }
  let highPassDisposes = 0;
  const origHighPass = mobilePost.bloom.materialHighPassFilter.dispose.bind(mobilePost.bloom.materialHighPassFilter);
  mobilePost.bloom.materialHighPassFilter.dispose = () => { highPassDisposes += 1; origHighPass(); };
  let composerDisposes = 0;
  const origComposer = mobilePost.composer.dispose.bind(mobilePost.composer);
  mobilePost.composer.dispose = () => { composerDisposes += 1; origComposer(); };

  mobilePost.dispose();
  mobilePost.dispose(); // second call must be a no-op
  assert.equal(passDisposes, mobilePost.composer.passes.length);
  assert.equal(highPassDisposes, 1);
  assert.equal(composerDisposes, 1);

  desktopPost.dispose();
});
