import * as THREE from 'three';
import { drawn } from '../drawn.ts';

/** A layer nothing else uses: what is on it is drawn alone. */
const ALONE = 29;
/** Longest stretch of work without letting the page draw, ms. */
const SLICE = 12;
/** A graphics driver that never says it is done must not keep the game closed. */
const PATIENCE = 20_000;

/** One object for each way a material is drawn. The rest would only find programs that are there already. */
export function onePerProgram(scene: THREE.Object3D): THREE.Object3D[] {
  const seen = new Set<string>(), out: THREE.Object3D[] = [];
  scene.traverse((o) => {
    const { material, geometry } = o as THREE.Mesh;
    if (!material) return;
    const key = [
      [material].flat().map((m) => m.uuid).join(), o.type, 'isBatchedMesh' in o, 'isInstancedMesh' in o, 'isSkinnedMesh' in o,
      o.castShadow, o.receiveShadow, Object.keys(geometry?.attributes ?? {}).sort().join(),
    ].join('|');
    if (seen.has(key)) return;
    seen.add(key);
    out.push(o);
  });
  return out;
}

/**
 * Build and draw every program of the scene in small steps, so the bar keeps moving. On a phone's first visit this
 * takes most of the start, and in one piece it looks as if the game had stopped. `tell` gets the share that is done.
 */
export async function buildPrograms(
  renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, target: THREE.WebGLRenderTarget,
  tell: (share: number) => void, stopped: () => boolean,
): Promise<void> {
  // Drawing directly to the screen uses different programs than the composer's render target.
  const into = (job: () => void): void => {
    const was = renderer.getRenderTarget();
    renderer.setRenderTarget(target);
    try { job(); } finally { renderer.setRenderTarget(was); }
  };
  const had = new Set(renderer.info.programs);
  const things = onePerProgram(scene);
  let since = performance.now();
  /** Let the page draw when this stretch was long enough. */
  const breathe = async (): Promise<void> => {
    if (performance.now() - since < SLICE) return;
    await drawn();
    since = performance.now();
  };

  // 1. Hand them all to the driver, which builds them side by side. Many materials share a program: one draw is enough.
  const draws = new Map<string, THREE.Object3D>();
  for (const [i, o] of things.entries()) {
    into(() => renderer.compile(o, camera, scene));
    const { material, geometry } = o as THREE.Mesh;
    const key = [material].flat().map((m) => {
      const { currentProgram } = renderer.properties.get(m) as { currentProgram?: { id: number } };
      return [currentProgram?.id, m.side, m.blending, m.transparent, m.depthWrite, m.depthTest].join();
    }).join() + `|${o.type}|${o.castShadow}|${Object.keys(geometry?.attributes ?? {}).sort().join()}`;
    if (!draws.has(key)) draws.set(key, o);
    tell(0.1 * (i + 1) / things.length);
    await breathe();
    if (stopped()) return;
  }

  // 2. Count them as they get ready.
  const fresh = (renderer.info.programs ?? []).filter((p) => !had.has(p)) as unknown as { isReady(): boolean }[];
  for (const until = performance.now() + PATIENCE; performance.now() < until;) {
    const ready = fresh.filter((p) => p.isReady()).length;
    tell(0.1 + 0.6 * (fresh.length ? ready / fresh.length : 1));
    if (ready === fresh.length) break;
    await new Promise((resolve) => setTimeout(resolve, 60));
    if (stopped()) return;
  }

  // 3. The first draw with each one costs a phone far more than any later one: draw them one after the other.
  const sees = camera.layers.mask, moves = scene.matrixWorldAutoUpdate;
  camera.layers.set(ALONE);
  scene.updateMatrixWorld();
  scene.matrixWorldAutoUpdate = false;
  const lights: THREE.Object3D[] = [];
  scene.traverse((o) => { if ('isLight' in o) lights.push(o); });
  for (const l of lights) l.layers.enable(ALONE);
  try {
    let done = 0;
    for (const o of draws.values()) {
      const culled = o.frustumCulled;
      o.frustumCulled = false;
      o.layers.enable(ALONE);
      renderer.shadowMap.needsUpdate = o.castShadow;
      try { into(() => renderer.render(scene, camera)); } finally {
        o.layers.disable(ALONE);
        o.frustumCulled = culled;
      }
      tell(0.7 + 0.3 * ++done / draws.size);
      await breathe();
      if (stopped()) return;
    }
  } finally {
    for (const l of lights) l.layers.disable(ALONE);
    camera.layers.mask = sees;
    scene.matrixWorldAutoUpdate = moves;
    renderer.shadowMap.needsUpdate = true;
  }
}
