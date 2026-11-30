import type { HandFrame } from './tracker.ts';

/**
 * Turns hand landmarks into spells.
 *
 * The pose (open, fist, point, pinch) is read from MediaPipe's metric world
 * landmarks, so it does not care how far the hand is from the camera. Motion
 * is read in image space and measured in palm lengths per second, so a swipe
 * counts the same near or far from the camera.
 *
 *   open hand, fast swipe          -> Cleave (along the swipe)
 *   pointing finger, quick flick   -> Fireball
 *   open palm pushed at the camera -> Force Push (the palm grows quickly)
 *   fist slammed downward          -> Meteor
 */

export type Pose = 'open' | 'fist' | 'point' | 'pinch' | 'other';
export type SpellKind = 'cleave' | 'fireball' | 'push' | 'meteor';

export interface GestureEvent {
  spell: SpellKind;
  /** Screen direction of the motion (x right, y down), unit length. */
  dir: { x: number; y: number };
  /** 0..1, how far past the threshold the motion was. */
  power: number;
  /** Where the palm was when it fired, mirrored image coords (0..1, y down). */
  at: { x: number; y: number };
}

export interface GestureState {
  pose: Pose;
  heldPose: Pose;
  /** Palm lengths per second. */
  speed: number;
  /** Relative palm growth per second (toward the camera is positive). */
  growth: number;
  /** Palm centre in mirrored image space. */
  palm: { x: number; y: number };
  armed: boolean;
}

export const THRESHOLDS = {
  cleaveSpeed: 7.5,
  flickSpeed: 5.5,
  slamSpeed: 6,
  pushGrowth: 2.2,
  rearmSpeed: 3,
  cooldownMs: 380,
  windowMs: 100,
};

interface Sample { t: number; x: number; y: number; s: number; pose: Pose }

type P3 = { x: number; y: number; z: number };
const d3 = (a: P3, b: P3): number => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

export function classifyPose(w: P3[]): Pose {
  const wrist = w[0]!;
  const ext = (tip: number, pip: number): boolean => d3(wrist, w[tip]!) > d3(wrist, w[pip]!) * 1.15;
  const index = ext(8, 6), middle = ext(12, 10), ring = ext(16, 14), pinky = ext(20, 18);
  const count = +index + +middle + +ring + +pinky;
  const pinch = d3(w[4]!, w[8]!) < 0.03;
  if (pinch && middle && ring) return 'pinch';
  if (count >= 4) return 'open';
  if (count === 0) return 'fist';
  if (index && !middle && !ring && !pinky) return 'point';
  if (count === 1 && index) return 'point';
  return 'other';
}

export class GestureRecognizer {
  state: GestureState = { pose: 'other', heldPose: 'other', speed: 0, growth: 0, palm: { x: 0.5, y: 0.5 }, armed: true };
  private history: Sample[] = [];
  private cooldownUntil = 0;
  /** Image aspect (width / height) so x and y distances compare fairly. */
  aspect = 4 / 3;

  reset(): void {
    this.history = [];
    this.state.armed = true;
    this.state.speed = 0;
    this.state.growth = 0;
  }

  update(f: HandFrame): GestureEvent | null {
    const im = f.image;
    const idx = [0, 5, 9, 13, 17];
    let px = 0, py = 0;
    for (const i of idx) { px += im[i]!.x; py += im[i]!.y; }
    px /= idx.length; py /= idx.length;
    const s = Math.hypot((im[0]!.x - im[9]!.x) * this.aspect, im[0]!.y - im[9]!.y);
    const pose = classifyPose(f.world);
    this.history.push({ t: f.t, x: px * this.aspect, y: py, s, pose });
    while (this.history.length > 2 && this.history[0]!.t < f.t - 600) this.history.shift();

    // Compare with the sample closest to one window ago.
    const target = f.t - THRESHOLDS.windowMs;
    let past = this.history[0]!;
    for (const h of this.history) if (Math.abs(h.t - target) < Math.abs(past.t - target)) past = h;
    const dt = Math.max(1, f.t - past.t) / 1000;
    const scale = Math.max(0.02, (s + past.s) / 2);
    const vx = (px * this.aspect - past.x) / dt / scale;
    const vy = (py - past.y) / dt / scale;
    const speed = past === this.history[this.history.length - 1] ? 0 : Math.hypot(vx, vy);
    const growth = past.s > 0 ? (s / past.s - 1) / dt : 0;

    const st = this.state;
    st.pose = pose;
    st.speed = speed;
    st.growth = growth;
    st.palm = { x: px, y: py };

    // The pose held while the hand was calm is the one that counts: fast
    // motion blurs the landmarks and makes the live pose unreliable.
    if (speed < THRESHOLDS.rearmSpeed && growth < 1) {
      const recent = this.history.slice(-5).map((h) => h.pose);
      st.heldPose = mode(recent);
      if (!st.armed && f.t > this.cooldownUntil) st.armed = true;
    }
    if (!st.armed) return null;

    const dir = { x: vx / (speed || 1), y: vy / (speed || 1) };
    const fire = (spell: SpellKind, over: number): GestureEvent => {
      st.armed = false;
      this.cooldownUntil = f.t + THRESHOLDS.cooldownMs;
      return { spell, dir, power: Math.min(1, Math.max(0, over)), at: { x: px, y: py } };
    };
    const held = st.heldPose;
    if (held === 'fist' && vy > THRESHOLDS.slamSpeed && vy > Math.abs(vx) * 0.8) return fire('meteor', (vy - THRESHOLDS.slamSpeed) / 10);
    if (held === 'open' && growth > THRESHOLDS.pushGrowth && speed < THRESHOLDS.cleaveSpeed) return fire('push', (growth - THRESHOLDS.pushGrowth) / 4);
    if (held === 'point' && (speed > THRESHOLDS.flickSpeed || growth > THRESHOLDS.pushGrowth * 0.8)) return fire('fireball', (speed - THRESHOLDS.flickSpeed) / 10);
    if ((held === 'open' || held === 'other' || held === 'pinch') && speed > THRESHOLDS.cleaveSpeed) return fire('cleave', (speed - THRESHOLDS.cleaveSpeed) / 12);
    return null;
  }
}

function mode<T>(xs: T[]): T {
  const counts = new Map<T, number>();
  let best = xs[0] as T, n = 0;
  for (const x of xs) {
    const c = (counts.get(x) ?? 0) + 1;
    counts.set(x, c);
    if (c > n) { n = c; best = x; }
  }
  return best;
}
