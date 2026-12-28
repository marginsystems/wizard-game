import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { Player, PORTRAIT_MAX_FOV, fitPortraitFov } from '../src/player.ts';
import type { Physics } from '../src/physics.ts';

function makeStubPhysics(hitToi: number | null = null) {
  const rays: unknown[] = [];
  const origins: unknown[] = [];
  const dirs: unknown[] = [];
  const lastRay = { ox: 0, oy: 0, oz: 0, dx: 0, dy: 0, dz: 0 };
  const physics = {
    world: {
      castRay(ray: { origin: { x: number; y: number; z: number }; dir: { x: number; y: number; z: number } }) {
        rays.push(ray);
        origins.push(ray.origin);
        dirs.push(ray.dir);
        lastRay.ox = ray.origin.x;
        lastRay.oy = ray.origin.y;
        lastRay.oz = ray.origin.z;
        lastRay.dx = ray.dir.x;
        lastRay.dy = ray.dir.y;
        lastRay.dz = ray.dir.z;
        return hitToi === null ? null : { timeOfImpact: hitToi };
      },
    },
  } as unknown as Physics;
  return { physics, rays, origins, dirs, lastRay };
}

test('fitPortraitFov leaves desktop and square aspects 100% unchanged', () => {
  for (const aspect of [1, 4 / 3, 16 / 10, 16 / 9, 21 / 9, 3.2]) {
    assert.equal(fitPortraitFov(68, aspect), 68);
    assert.equal(fitPortraitFov(70, aspect), 70);
    assert.equal(fitPortraitFov(74, aspect), 74);
  }
});

test('fitPortraitFov handles invalid or non-positive aspects and baseFov safely', () => {
  for (const badAspect of [0, -0.5, -1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.equal(fitPortraitFov(68, badAspect), 68);
  }
  for (const badFov of [0, -45, 180, 220, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.equal(fitPortraitFov(badFov, 9 / 16), badFov);
  }
});

test('fitPortraitFov widens smoothly on portrait viewports and clamps cleanly at 84 degrees', () => {
  const nearSquare = fitPortraitFov(68, 0.9999);
  assert.ok(nearSquare > 68 && nearSquare < 68.02, `expected continuity near aspect=1, got ${nearSquare}`);

  const tablet = fitPortraitFov(68, 3 / 4);
  const twoThirds = fitPortraitFov(68, 2 / 3);
  const phone9x16 = fitPortraitFov(68, 9 / 16);
  const iphoneTall = fitPortraitFov(68, 390 / 844);
  const ultraNarrow = fitPortraitFov(68, 0.25);

  assert.ok(tablet > 68 && tablet < twoThirds);
  assert.ok(twoThirds < phone9x16);
  assert.ok(phone9x16 <= PORTRAIT_MAX_FOV && phone9x16 > 80);
  assert.equal(iphoneTall, PORTRAIT_MAX_FOV);
  assert.equal(ultraNarrow, PORTRAIT_MAX_FOV);
  assert.equal(fitPortraitFov(70, 9 / 16), PORTRAIT_MAX_FOV);
});

test('Player.updateCamera skips redundant updateProjectionMatrix calls on steady frames and adapts to portrait aspect', () => {
  const { physics, rays, origins, dirs } = makeStubPhysics();
  const player = new Player(physics);
  const camera = new THREE.PerspectiveCamera(70, 16 / 9, 0.05, 1500);
  const shakeOffset = new THREE.Vector3();
  const shakeRot = new THREE.Euler();

  let projUpdates = 0;
  const origUpdate = camera.updateProjectionMatrix.bind(camera);
  camera.updateProjectionMatrix = () => {
    projUpdates += 1;
    origUpdate();
  };

  // Initial desktop frame settles FOV from 70 -> 68 and updates projection matrix once.
  player.updateCamera(camera, 1 / 60, shakeOffset, shakeRot, 0);
  assert.equal(camera.fov, 68);
  assert.equal(player.cameraBaseFov(), 68);
  assert.equal(projUpdates, 1);

  // Subsequent steady desktop frames must skip updateProjectionMatrix().
  for (let i = 0; i < 10; i++) {
    player.updateCamera(camera, 1 / 60, shakeOffset, shakeRot, 0);
  }
  assert.equal(camera.fov, 68);
  assert.equal(projUpdates, 1);

  // A dynamic fovKick updates projection matrix immediately.
  player.updateCamera(camera, 1 / 60, shakeOffset, shakeRot, 0.25);
  assert.ok(Math.abs(camera.fov - (68 + 0.25 * 14)) < 1e-6);
  assert.equal(projUpdates, 2);

  // Return to steady desktop FOV.
  player.updateCamera(camera, 1 / 60, shakeOffset, shakeRot, 0);
  assert.equal(camera.fov, 68);
  assert.equal(projUpdates, 3);

  // Switching to upright portrait widens FOV and rebuilds projection once, then skips steady frames.
  camera.aspect = 9 / 16;
  player.updateCamera(camera, 1 / 60, shakeOffset, shakeRot, 0);
  const expected9x16 = fitPortraitFov(68, 9 / 16);
  assert.ok(Math.abs(camera.fov - expected9x16) < 1e-6);
  assert.ok(camera.fov > 80 && camera.fov <= PORTRAIT_MAX_FOV);
  assert.equal(projUpdates, 4);

  for (let i = 0; i < 8; i++) {
    player.updateCamera(camera, 1 / 60, shakeOffset, shakeRot, 0);
  }
  assert.equal(projUpdates, 4);

  // Tall phone aspect clamps cleanly at 84 degrees.
  camera.aspect = 390 / 844;
  player.updateCamera(camera, 1 / 60, shakeOffset, shakeRot, 0);
  assert.equal(camera.fov, PORTRAIT_MAX_FOV);
  assert.equal(projUpdates, 5);

  // Rotating back to landscape restores exact desktop FOV (68).
  camera.aspect = 16 / 9;
  player.updateCamera(camera, 1 / 60, shakeOffset, shakeRot, 0);
  assert.equal(camera.fov, 68);
  assert.equal(projUpdates, 6);

  // The same RAPIER.Ray, origin, and dir objects are reused across every frame without per-frame allocation.
  assert.ok(rays.length > 15);
  assert.equal(new Set(rays).size, 1);
  assert.equal(new Set(origins).size, 1);
  assert.equal(new Set(dirs).size, 1);
});

test('Player.updateCamera pulls camera in on ray hit without aliasing vectors and feet(out) writes in place', () => {
  const { physics, lastRay } = makeStubPhysics(1.8);
  const player = new Player(physics);
  const camera = new THREE.PerspectiveCamera(68, 16 / 9, 0.05, 1500);
  const shakeOffset = new THREE.Vector3();
  const shakeRot = new THREE.Euler();

  player.yaw = 0.4;
  player.pitch = -0.1;
  player.updateCamera(camera, 1 / 60, shakeOffset, shakeRot, 0);

  const distFromPivot = Math.hypot(
    camera.position.x - lastRay.ox,
    camera.position.z - lastRay.oz,
  );
  // Hit at 1.8 -> clamped distance ~1.5 (well inside the unobstructed 4.3m shoulder distance).
  assert.ok(distFromPivot < 2.2, `expected pulled-in camera distance, got ${distFromPivot}`);

  const reused = new THREE.Vector3();
  assert.equal(player.feet(reused), reused);
  const fresh = player.feet();
  assert.notEqual(fresh, reused);
  assert.deepEqual(fresh.toArray(), reused.toArray());
});

test('portrait touch HUD CSS and main camera hooks preserve safe areas, 100dvh, touch-action, and resize FOV', () => {
  const read = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
  const html = read('index.html');
  const css = read('src/style.css');
  const main = read('src/main.ts');

  assert.match(html, /viewport-fit=cover/);
  assert.match(css, /height:\s*100dvh;/);
  assert.match(css, /#game[\s\S]*?touch-action:\s*none;/);
  assert.match(css, /#hud\.touch #spellbar[\s\S]*?env\(safe-area-inset-right[\s\S]*?env\(safe-area-inset-bottom/);
  assert.match(css, /#hud\.touch #planet-pill[\s\S]*?env\(safe-area-inset-left/);
  assert.match(css, /#hud:is\(\.touch, \.fingers\) #touch-menu[\s\S]*?env\(safe-area-inset-right/);
  assert.match(main, /new THREE\.PerspectiveCamera\(fitPortraitFov\(/);
  assert.match(main, /camera\.fov\s*=\s*fitPortraitFov\(/);
});
