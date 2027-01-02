import * as THREE from 'three';

export interface FrameLifecycleHooks {
  /** Return true while the page/tab is hidden in the background. */
  isHidden: () => boolean;
  /** Monotonic clock in milliseconds (typically performance.now). */
  now: () => number;
  /** Schedule the next animation frame (typically requestAnimationFrame). */
  requestFrame: (cb: () => void) => number;
  /** Cancel a scheduled animation frame (typically cancelAnimationFrame). */
  cancelFrame: (id: number) => void;
  /** Called once per active frame with raw elapsed seconds since the previous tick and current timestamp in ms. */
  onFrame: (rawDtSec: number, nowMs: number) => void;
  /** Called whenever active ticking pauses (tab hidden, WebGL context lost, or BFCache pagehide). */
  onPause?: () => void;
  /** Called when active ticking resumes after a pause (tab visible, context restored, or BFCache pageshow). */
  onResume?: () => void;
  /** Called when WebGL context is restored, right before checking whether to resume the frame loop. */
  onContextRestored?: () => void;
  /** Called at most once on terminal teardown (non-persisted pagehide). */
  onDispose: () => void;
}

export interface FrameLifecycle {
  readonly rafId: number | null;
  readonly started: boolean;
  readonly contextLost: boolean;
  readonly disposed: boolean;
  start(): void;
  resetClock(): void;
  handleVisibilityChange(): void;
  handleContextLost(event?: { preventDefault?: () => void }): void;
  handleContextRestored(): void;
  handlePageHide(persisted: boolean): void;
  handlePageShow(persisted: boolean): void;
  dispose(): void;
}

/**
 * Coordinates a single requestAnimationFrame chain with page visibility,
 * WebGL context loss/restoration, BFCache pagehide/pageshow, and idempotent teardown.
 */
export function createFrameLifecycle(hooks: FrameLifecycleHooks): FrameLifecycle {
  let rafId: number | null = null;
  let rafToken = 0;
  let started = false;
  let paused = false;
  let contextLost = false;
  let disposed = false;
  let lastFrameMs = hooks.now();

  const cancelPending = (): void => {
    rafToken += 1;
    if (rafId !== null) {
      hooks.cancelFrame(rafId);
      rafId = null;
    }
  };

  const canRun = (): boolean => started && !disposed && !contextLost && !hooks.isHidden();

  const scheduleNext = (): void => {
    if (!canRun() || rafId !== null) return;
    const token = ++rafToken;
    rafId = hooks.requestFrame(() => {
      if (token !== rafToken) return;
      rafId = null;
      if (!canRun()) return;
      const tMs = hooks.now();
      const raw = Math.max(0, (tMs - lastFrameMs) / 1000);
      lastFrameMs = tMs;
      hooks.onFrame(raw, tMs);
      scheduleNext();
    });
  };

  const resume = (): void => {
    if (!canRun() || rafId !== null) return;
    if (paused) {
      paused = false;
      hooks.onResume?.();
    }
    lastFrameMs = hooks.now();
    scheduleNext();
  };

  const pause = (): void => {
    paused = true;
    cancelPending();
    hooks.onPause?.();
  };

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    cancelPending();
    hooks.onDispose();
  };

  return {
    get rafId() { return rafId; },
    get started() { return started; },
    get contextLost() { return contextLost; },
    get disposed() { return disposed; },

    start() {
      if (disposed || started) return;
      started = true;
      resume();
    },

    resetClock() {
      lastFrameMs = hooks.now();
    },

    handleVisibilityChange() {
      if (disposed) return;
      if (hooks.isHidden()) {
        pause();
      } else {
        resume();
      }
    },

    handleContextLost(event) {
      if (disposed) return;
      event?.preventDefault?.();
      contextLost = true;
      pause();
    },

    handleContextRestored() {
      if (disposed) return;
      contextLost = false;
      hooks.onContextRestored?.();
      resume();
    },

    handlePageHide(persisted) {
      if (persisted) {
        pause();
        return;
      }
      dispose();
    },

    handlePageShow(persisted) {
      if (!persisted || disposed) return;
      resume();
    },

    dispose,
  };
}

export interface DisposeSceneStats {
  geometries: number;
  materials: number;
  textures: number;
  lights: number;
  instances: number;
  skeletons: number;
}

/**
 * Traverse a Three.js scene (plus optional extra Object3D roots such as cached prop kits)
 * and dispose every unique geometry, material, texture map (including ShaderMaterial uniform
 * textures, scene.environment, and scene.background), light shadow map, InstancedMesh,
 * BatchedMesh, and SkinnedMesh skeleton exactly once.
 */
export function disposeSceneResources(
  scene: THREE.Scene,
  extraRoots: Iterable<THREE.Object3D> = [],
  extraTextures: Iterable<THREE.Texture | null | undefined> = [],
): DisposeSceneStats {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();
  const lights = new Set<THREE.Light>();
  const instances = new Set<THREE.InstancedMesh | THREE.BatchedMesh>();
  const skeletons = new Set<THREE.Skeleton>();

  const collectTextures = (value: unknown): void => {
    if (value instanceof THREE.Texture) {
      textures.add(value);
    } else if (Array.isArray(value)) {
      for (const item of value) {
        if (item instanceof THREE.Texture) textures.add(item);
      }
    }
  };

  const collectMaterial = (mat: THREE.Material): void => {
    if (materials.has(mat)) return;
    materials.add(mat);
    for (const value of Object.values(mat)) collectTextures(value);
    if (mat instanceof THREE.ShaderMaterial && mat.uniforms) {
      for (const uniform of Object.values(mat.uniforms)) {
        if (uniform && typeof uniform === 'object' && 'value' in uniform) {
          collectTextures((uniform as THREE.IUniform).value);
        }
      }
    }
  };

  const visit = (obj: THREE.Object3D): void => {
    if (obj instanceof THREE.InstancedMesh || obj instanceof THREE.BatchedMesh) {
      instances.add(obj);
    }
    if (obj instanceof THREE.SkinnedMesh && obj.skeleton) {
      skeletons.add(obj.skeleton);
    }
    if (obj instanceof THREE.Light) {
      lights.add(obj);
    }
    const geo = (obj as { geometry?: unknown }).geometry;
    if (geo instanceof THREE.BufferGeometry) {
      geometries.add(geo);
    }
    const mat = (obj as { material?: unknown }).material;
    if (Array.isArray(mat)) {
      for (const item of mat) {
        if (item instanceof THREE.Material) collectMaterial(item);
      }
    } else if (mat instanceof THREE.Material) {
      collectMaterial(mat);
    }
  };

  scene.traverse(visit);
  for (const root of extraRoots) root.traverse(visit);
  for (const tex of extraTextures) {
    if (tex instanceof THREE.Texture) textures.add(tex);
  }

  if (scene.environment instanceof THREE.Texture) {
    textures.add(scene.environment);
    scene.environment = null;
  }
  if (scene.background instanceof THREE.Texture) {
    textures.add(scene.background);
    scene.background = null;
  }

  for (const inst of instances) inst.dispose();
  for (const skel of skeletons) skel.dispose();
  for (const light of lights) light.dispose();
  for (const geo of geometries) geo.dispose();
  for (const tex of textures) tex.dispose();
  for (const mat of materials) mat.dispose();

  return {
    geometries: geometries.size,
    materials: materials.size,
    textures: textures.size,
    lights: lights.size,
    instances: instances.size,
    skeletons: skeletons.size,
  };
}

export interface RendererLike {
  dispose(): void;
  getContext?(): { getExtension?(name: string): unknown } | null | undefined;
}

/**
 * Dispose the WebGLRenderer and release its underlying GL context via WEBGL_lose_context
 * so mobile browsers promptly reclaim GPU memory on teardown.
 */
export function disposeRenderer(renderer: RendererLike): void {
  try {
    renderer.dispose();
  } catch { /* ignore teardown error */ }
  try {
    const gl = renderer.getContext?.();
    const ext = gl?.getExtension?.('WEBGL_lose_context') as { loseContext?: () => void } | null | undefined;
    ext?.loseContext?.();
  } catch { /* context already lost or extension unavailable */ }
}
