import type { HandFrame } from './tracker.ts';
import type { Pose, SpellKind } from './gestures.ts';

/**
 * A procedural hand for testing the gesture path without a webcam:
 * window.__wizard.gesture('cleave') plays a hand doing the motion.
 */

type P3 = { x: number; y: number; z: number };

function handWorld(pose: Pose): P3[] {
  const out: P3[] = Array.from({ length: 21 }, () => ({ x: 0, y: 0, z: 0 }));
  out[0] = { x: 0, y: 0.05, z: 0 };
  const thumb = pose === 'thumb'
    ? [[0.03, 0.01], [0.055, -0.025], [0.075, -0.06], [0.095, -0.095]]
    : [[0.03, 0.03], [0.05, 0.01], [0.065, -0.01], [0.075, -0.025]];
  thumb.forEach(([x, y], i) => { out[1 + i] = { x: x!, y: y!, z: -0.01 }; });
  const bases = [0.03, 0.008, -0.014, -0.034];
  bases.forEach((bx, f) => {
    const ext = pose === 'open' || (pose === 'point' && f === 0) || (pose === 'peace' && f <= 1) || (pose === 'horns' && (f === 0 || f === 3)) || (pose === 'pinch' && f > 0) || (pose === 'other' && f < 2);
    const i = 5 + f * 4;
    out[i] = { x: bx, y: -0.03, z: 0 };
    if (ext) {
      const spread = pose === 'peace' ? (f === 0 ? 0.012 : -0.012) : 0;
      out[i + 1] = { x: bx + spread * 0.3, y: -0.065, z: 0 };
      out[i + 2] = { x: bx + spread * 0.7, y: -0.085, z: 0 };
      out[i + 3] = { x: bx + spread, y: -0.105, z: 0 };
    } else {
      out[i + 1] = { x: bx, y: -0.05, z: -0.025 };
      out[i + 2] = { x: bx, y: -0.035, z: -0.035 };
      out[i + 3] = { x: bx, y: -0.02, z: -0.025 };
    }
  });
  if (pose === 'pinch') out[4] = { ...out[8]! };
  return out;
}

export function syntheticFrame(t: number, pose: Pose, cx: number, cy: number, scale: number): HandFrame {
  const world = handWorld(pose);
  const k = 1.5 * scale;
  return {
    t,
    world,
    image: world.map((p) => ({ x: cx + p.x * k * 0.75, y: cy + p.y * k, z: p.z })),
  };
}

const SCRIPT: Record<SpellKind, { pose: Pose; endPose?: Pose; move: (k: number) => { x: number; y: number; s: number }; dur?: number }> = {
  cleave: { pose: 'pinch', endPose: 'open', move: (k) => ({ x: 0.25 + 0.45 * k, y: 0.45 + 0.14 * k, s: 1 }), dur: 820 },
  fireball: { pose: 'point', move: (k) => ({ x: 0.5, y: 0.6 - 0.3 * k, s: 1 + 0.5 * k }), dur: 760 },
  push: { pose: 'open', move: (k) => ({ x: 0.5, y: 0.5, s: 1 + 0.9 * k }), dur: 760 },
  meteor: { pose: 'fist', move: (k) => ({ x: 0.5, y: 0.28 + 0.48 * k, s: 1 }), dur: 760 },
  zenith: { pose: 'peace', move: (k) => ({ x: 0.5, y: 0.55 - 0.12 * k, s: 1 }), dur: 1650 },
  bolt: { pose: 'horns', move: (k) => ({ x: 0.5, y: 0.55 - 0.28 * k, s: 1 + 0.5 * k }), dur: 760 },
  blackhole: { pose: 'thumb', move: () => ({ x: 0.5, y: 0.5, s: 1 }), dur: 900 },
};

/** Plays a deliberate primed gesture into a sink over real time. */
export function playGesture(kind: SpellKind, sink: (f: HandFrame | null) => void): Promise<void> {
  const { pose, endPose, move, dur = 760 } = SCRIPT[kind];
  const start = performance.now();
  return new Promise((resolve) => {
    const tick = (): void => {
      const now = performance.now();
      const e = now - start;
      // Hold calm pose steadily for 280ms to enter Spell Mode, then perform the motion!
      const moveSpan = endPose ? 260 : dur > 1000 ? dur - 400 : 140;
      const k = Math.min(1, Math.max(0, (e - 280) / moveSpan));
      const curPose = endPose && e > 580 ? endPose : pose;
      const m = move(k);
      sink(syntheticFrame(now, curPose, m.x, m.y, m.s));
      if (e < dur) requestAnimationFrame(tick);
      else { sink(null); resolve(); }
    };
    tick();
  });
}
