import type { HandFrame } from './tracker.ts';

/**
 * Turns hand landmarks into spells.
 *
 * The pose (open, fist, point, pinch, peace) is read from MediaPipe's filtered
 * metric world landmarks using both finger-straightness angles and palm-relative
 * distances, so it works reliably at any distance or hand orientation.
 *
 *   pinch, drag, let go            -> Cleave (time slows while drawing!)
 *   point finger + flick           -> Fireball
 *   open palm pushed at camera     -> Force Push
 *   fist slammed downward          -> Meteor
 *   peace sign (V) held & released -> Zenith (levitate & hurl a blazing sun!)
 *   horns sign (index+pinky) flick -> Lightning (branching chain bolt!)
 */

export type Pose = 'open' | 'fist' | 'point' | 'pinch' | 'peace' | 'horns' | 'thumb' | 'other';
export type SpellKind = 'cleave' | 'fireball' | 'push' | 'meteor' | 'zenith' | 'bolt' | 'blackhole';

export interface GestureEvent {
  spell: SpellKind;
  /** Screen direction of the motion (x right, y down), unit length. */
  dir: { x: number; y: number };
  /** 0..1, how far past the threshold the motion was (or charge for Zenith). */
  power: number;
  /** Where the palm was when it fired, mirrored image coords (0..1, y down). */
  at: { x: number; y: number };
  /** For a drawn cut: the end of the line (the start is `at`). */
  to?: { x: number; y: number };
}

export interface GestureState {
  pose: Pose;
  heldPose: Pose;
  /** Which spell the player's current hand pose is priming (for HUD & staff feedback). */
  readySpell: SpellKind | null;
  /** 0..1 deliberate stance priming / charge progress (fills reticle ring before casting!). */
  primeProgress: number;
  /** 0..1 charge while holding Peace sign for Zenith. */
  zenithCharge: number;
  /** 0..1 charge while holding Thumbs-Up for Black Hole. */
  blackHoleCharge: number;
  /** Palm lengths per second. */
  speed: number;
  /** Relative palm growth per second (toward the camera is positive). */
  growth: number;
  /** Palm centre in mirrored image space. */
  palm: { x: number; y: number };
  armed: boolean;
  /** The cut being drawn with a pinch, mirrored image coords; null when not pinching. */
  draw: { from: { x: number; y: number }; to: { x: number; y: number } } | null;
}

/** Shortest drawn cut that counts, in image heights (deliberate slash, never a twitch!). */
const DRAW_MIN = 0.135;
/** Pinch must be held this long before entering slow-mo slash-draw (kills accidental pinches). */
const PINCH_HOLD_MS = 110;
/** Hold a clear pose steadily for this long to enter Spell Mode before motion casts it. */
const PRIME_MS = 185;
/** Seconds of holding Peace sign to reach full Zenith solar charge. */
const ZENITH_CHARGE_SEC = 1.45;
/** Minimum charge required before releasing Peace sign launches Zenith. */
const ZENITH_MIN_RELEASE = 0.28;
/** Seconds of holding Thumbs-Up steadily to tear open a Black Hole (zero blurry flick needed!). */
const BLACKHOLE_HOLD_SEC = 0.45;

export const THRESHOLDS = {
  flickSpeed: 5.0,
  slamSpeed: 5.4,
  pushGrowth: 1.45,
  rearmSpeed: 2.6,
  cooldownMs: 390,
  windowMs: 110,
};

interface Sample { t: number; x: number; y: number; s: number; pose: Pose }

type P3 = { x: number; y: number; z: number };
const d3 = (a: P3, b: P3): number => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

/** Cosine of the bend angle at joint b between a->b and b->c (1 = perfectly straight, -1 = folded back). */
function straightness(a: P3, b: P3, c: P3): number {
  const ax = b.x - a.x, ay = b.y - a.y, az = b.z - a.z;
  const bx = c.x - b.x, by = c.y - b.y, bz = c.z - b.z;
  const la = Math.hypot(ax, ay, az), lb = Math.hypot(bx, by, bz);
  if (la < 1e-5 || lb < 1e-5) return 0;
  return (ax * bx + ay * by + az * bz) / (la * lb);
}

/**
 * Thumb tip to index tip, in palm lengths (metric world landmarks, so the
 * distance from the camera does not matter). About 0.2 when pinched, 0.6+ open.
 */
export function pinchRatio(w: P3[]): number {
  const palm = Math.max(0.02, d3(w[0]!, w[9]!));
  // In a fist the thumb tip rests near the curled index tip too; a pinch only
  // counts when the index reaches out from the palm.
  if (d3(w[0]!, w[8]!) < palm * 0.98) return 9;
  return d3(w[4]!, w[8]!) / palm;
}

/** Pinch with hysteresis and multi-frame confirm, so a pinch never flickers or misfires. */
export class PinchDetector {
  down = false;
  private streak = 0;
  constructor(private onThresh = PINCH_ON, private offThresh = PINCH_OFF, private confirmFrames = 3) {}
  update(w: P3[]): boolean {
    const r = pinchRatio(w);
    const want = this.down ? r < this.offThresh : r < this.onThresh;
    if (want !== this.down) {
      if (++this.streak >= this.confirmFrames) { this.down = want; this.streak = 0; }
    } else this.streak = 0;
    return this.down;
  }
  reset(): void { this.down = false; this.streak = 0; }
}
const PINCH_ON = 0.27;
const PINCH_OFF = 0.44;

/** Midpoint of thumb and index tips in image space: where a pinch draws. */
export function pinchPoint(im: P3[]): { x: number; y: number } {
  return { x: (im[4]!.x + im[8]!.x) / 2, y: (im[4]!.y + im[8]!.y) / 2 };
}

/** Robust finger extension check combining wrist reach and PIP/DIP straightness. */
function isExtended(w: P3[], mcp: number, pip: number, dip: number, tip: number): boolean {
  const wrist = w[0]!;
  const reach = d3(wrist, w[tip]!) / Math.max(1e-4, d3(wrist, w[pip]!));
  const bend1 = straightness(w[mcp]!, w[pip]!, w[dip]!);
  const bend2 = straightness(w[pip]!, w[dip]!, w[tip]!);
  return reach > 1.12 && (bend1 > 0.35 || bend2 > 0.45);
}

function isCurled(w: P3[], mcp: number, pip: number, dip: number, tip: number): boolean {
  const wrist = w[0]!;
  const reach = d3(wrist, w[tip]!) / Math.max(1e-4, d3(wrist, w[pip]!));
  const bend1 = straightness(w[mcp]!, w[pip]!, w[dip]!);
  return reach < 1.06 || bend1 < 0.12;
}

export function classifyPose(w: P3[]): Pose {
  const index = isExtended(w, 5, 6, 7, 8);
  const middle = isExtended(w, 9, 10, 11, 12);
  const ring = isExtended(w, 13, 14, 15, 16);
  const pinky = isExtended(w, 17, 18, 19, 20);
  const count = +index + +middle + +ring + +pinky;
  const middleCurled = isCurled(w, 9, 10, 11, 12);
  const ringCurled = isCurled(w, 13, 14, 15, 16);
  const pinkyCurled = isCurled(w, 17, 18, 19, 20);

  if (pinchRatio(w) < PINCH_ON && (middle || ring)) return 'pinch';
  if (count >= 4) return 'open';
  if (count === 0) {
    // Thumbs-up (thumb straight & raised above curled index knuckle) -> Black Hole!
    const palm = Math.max(0.02, d3(w[0]!, w[9]!));
    const thumbReach = d3(w[4]!, w[5]!) / palm;
    const thumbStraight = straightness(w[1]!, w[2]!, w[4]!);
    if (thumbReach > 0.64 && thumbStraight > 0.58 && w[4]!.y < w[2]!.y - palm * 0.24) return 'thumb';
    return 'fist';
  }
  if (index && pinky && middleCurled && ringCurled) return 'horns';
  if (index && middle && ringCurled && pinkyCurled) return 'peace';
  if (index && !middle && ringCurled && pinkyCurled) return 'point';
  return 'other';
}

function spellForPose(pose: Pose, drawing: boolean): SpellKind | null {
  if (drawing || pose === 'pinch') return 'cleave';
  if (pose === 'point') return 'fireball';
  if (pose === 'open') return 'push';
  if (pose === 'fist') return 'meteor';
  if (pose === 'peace') return 'zenith';
  if (pose === 'horns') return 'bolt';
  if (pose === 'thumb') return 'blackhole';
  return null;
}

export class GestureRecognizer {
  state: GestureState = {
    pose: 'other',
    heldPose: 'other',
    readySpell: null,
    primeProgress: 0,
    zenithCharge: 0,
    blackHoleCharge: 0,
    speed: 0,
    growth: 0,
    palm: { x: 0.5, y: 0.5 },
    armed: true,
    draw: null,
  };
  private pinch = new PinchDetector(PINCH_ON, PINCH_OFF, 3);
  private history: Sample[] = [];
  private cooldownUntil = 0;
  private settleUntil = 0;
  private lastT = -1;
  private pinchStartT = -1;
  private primedPose: Pose = 'other';
  private primeMs = 0;
  private zenithGrace = 0;
  /** Image aspect (width / height) so x and y distances compare fairly. */
  aspect = 4 / 3;

  reset(): void {
    this.history = [];
    this.state.armed = true;
    this.state.speed = 0;
    this.state.growth = 0;
    this.state.draw = null;
    this.state.readySpell = null;
    this.state.primeProgress = 0;
    this.state.zenithCharge = 0;
    this.state.blackHoleCharge = 0;
    this.zenithGrace = 0;
    this.pinchStartT = -1;
    this.primedPose = 'other';
    this.primeMs = 0;
    this.settleUntil = 0;
    this.lastT = -1;
    this.pinch.reset();
  }

  update(f: HandFrame): GestureEvent | null {
    const im = f.image;
    const idx = [0, 5, 9, 13, 17];
    let px = 0, py = 0;
    for (const i of idx) { px += im[i]!.x; py += im[i]!.y; }
    px /= idx.length; py /= idx.length;
    const s = Math.hypot((im[0]!.x - im[9]!.x) * this.aspect, im[0]!.y - im[9]!.y);
    const pose = classifyPose(f.world);
    const frameDt = this.lastT > 0 ? Math.min(0.15, Math.max(0, (f.t - this.lastT) / 1000)) : 0;
    this.lastT = f.t;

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

    // Deliberate Spell-Mode Priming: hold a calm pose steadily for PRIME_MS before motion can cast!
    if (speed < THRESHOLDS.rearmSpeed && growth < 0.9) {
      const recent = this.history.slice(-5).map((h) => h.pose);
      const calm = mode(recent);
      st.heldPose = calm;
      if (calm !== 'other' && calm === this.primedPose) {
        this.primeMs = Math.min(PRIME_MS * 2, this.primeMs + frameDt * 1000);
      } else {
        this.primedPose = calm;
        this.primeMs = 0;
      }
      if (!st.armed && f.t > this.cooldownUntil) st.armed = true;
    } else if (this.primeMs < PRIME_MS) {
      // Moving rapidly before deliberately priming a stance resets priming (prevents random wave misfires!).
      this.primeMs = Math.max(0, this.primeMs - frameDt * 600);
    }

    // ---- 1. Deliberate Pinch-drawn Cleave (hold pinch >= PINCH_HOLD_MS, drag >= DRAW_MIN, release!) ----
    const pinched = this.pinch.update(f.world);
    const pp = pinchPoint(im);
    if (pinched && st.zenithCharge < 0.1 && st.blackHoleCharge < 0.1) {
      if (this.pinchStartT < 0) this.pinchStartT = f.t;
      const heldMs = f.t - this.pinchStartT;
      st.readySpell = 'cleave';
      st.primeProgress = Math.min(1, heldMs / PINCH_HOLD_MS);
      if (heldMs >= PINCH_HOLD_MS) {
        if (!st.draw) st.draw = { from: pp, to: pp };
        else st.draw.to = pp;
      }
      return null;
    }
    this.pinchStartT = -1;
    if (st.draw) {
      const { from, to } = st.draw;
      st.draw = null;
      this.settleUntil = f.t + 220;
      this.primeMs = 0;
      const lx = (to.x - from.x) * this.aspect, ly = to.y - from.y;
      const len = Math.hypot(lx, ly);
      st.readySpell = spellForPose(st.heldPose, false);
      st.primeProgress = 0;
      if (len >= DRAW_MIN && f.t > this.cooldownUntil) {
        st.armed = false;
        this.cooldownUntil = f.t + THRESHOLDS.cooldownMs;
        return { spell: 'cleave', dir: { x: lx / len, y: ly / len }, power: Math.min(1, 0.45 + len * 1.5), at: from, to };
      }
      return null;
    }

    // ---- 2. Peace Sign -> Zenith Solar Ultimate (hold steadily to charge, release to hurl!) ----
    const isPeace = pose === 'peace' || (st.zenithCharge > 0.08 && st.heldPose === 'peace' && this.zenithGrace > 0);
    if (pose === 'peace' && f.t > this.cooldownUntil) {
      this.zenithGrace = 0.16;
      st.zenithCharge = Math.min(1, st.zenithCharge + frameDt / ZENITH_CHARGE_SEC);
      st.readySpell = 'zenith';
      st.primeProgress = st.zenithCharge;
      if (st.zenithCharge >= 1) {
        const power = 1;
        st.zenithCharge = 0;
        this.zenithGrace = 0;
        st.armed = false;
        this.primeMs = 0;
        this.cooldownUntil = f.t + 1200;
        this.settleUntil = f.t + 260;
        return { spell: 'zenith', dir: { x: 0, y: 1 }, power, at: { x: px, y: py } };
      }
      return null;
    } else if (st.zenithCharge > 0) {
      if (isPeace) {
        this.zenithGrace = Math.max(0, this.zenithGrace - frameDt);
        st.readySpell = 'zenith';
        st.primeProgress = st.zenithCharge;
        return null;
      }
      const charge = st.zenithCharge;
      st.zenithCharge = 0;
      this.zenithGrace = 0;
      this.primeMs = 0;
      this.settleUntil = f.t + 240;
      if (charge >= ZENITH_MIN_RELEASE && f.t > this.cooldownUntil) {
        st.armed = false;
        this.cooldownUntil = f.t + 1000;
        return { spell: 'zenith', dir: { x: 0, y: 1 }, power: charge, at: { x: px, y: py } };
      }
    }

    // ---- 3. Thumbs-Up Hold -> Black Hole Interplanetary Rift (hold steadily 0.62s — rock-solid!) ----
    if (pose === 'thumb' && f.t > this.cooldownUntil) {
      st.blackHoleCharge = Math.min(1, st.blackHoleCharge + frameDt / BLACKHOLE_HOLD_SEC);
      st.readySpell = 'blackhole';
      st.primeProgress = st.blackHoleCharge;
      if (st.blackHoleCharge >= 1) {
        st.blackHoleCharge = 0;
        st.armed = false;
        this.primeMs = 0;
        this.cooldownUntil = f.t + 1100;
        this.settleUntil = f.t + 260;
        return { spell: 'blackhole', dir: { x: 0, y: -1 }, power: 0.9, at: { x: px, y: py } };
      }
      return null;
    } else if (st.blackHoleCharge > 0) {
      st.blackHoleCharge = Math.max(0, st.blackHoleCharge - frameDt * 3);
    }

    const primed = this.primeMs >= PRIME_MS;
    st.readySpell = this.primeMs >= PRIME_MS * 0.35 ? spellForPose(st.heldPose, false) : null;
    st.primeProgress = st.readySpell ? Math.min(1, this.primeMs / PRIME_MS) : 0;
    if (!st.armed || !primed || f.t < this.settleUntil) return null;
    // Thumb and index close together: a pinch is starting or ending, never fire another spell by accident.
    if (pinchRatio(f.world) < PINCH_OFF) return null;

    const dir = { x: vx / (speed || 1), y: vy / (speed || 1) };
    const fire = (spell: SpellKind, over: number): GestureEvent => {
      st.armed = false;
      this.primeMs = 0;
      this.cooldownUntil = f.t + THRESHOLDS.cooldownMs;
      this.settleUntil = f.t + 220;
      return { spell, dir, power: Math.min(1, Math.max(0.25, over)), at: { x: px, y: py } };
    };
    const held = st.heldPose;
    // Fist held & slammed down -> Meteor
    if (held === 'fist' && vy > THRESHOLDS.slamSpeed && vy > Math.abs(vx) * 0.85) {
      return fire('meteor', (vy - THRESHOLDS.slamSpeed) / 9);
    }
    // Open palm held & pushed forward -> Force Push (generous lateral tolerance so natural forward shoves never fail!)
    if (held === 'open' && growth > THRESHOLDS.pushGrowth && speed < 11.5) {
      return fire('push', (growth - THRESHOLDS.pushGrowth) / 2.6);
    }
    // Index finger point held & flicked/pushed -> Fireball
    if (held === 'point' && (speed > THRESHOLDS.flickSpeed || growth > THRESHOLDS.pushGrowth * 0.82)) {
      return fire('fireball', Math.max((speed - THRESHOLDS.flickSpeed) / 8, (growth - THRESHOLDS.pushGrowth * 0.82) / 3));
    }
    // Horns sign (index + pinky) held & flicked -> Arcane Lightning Bolt!
    if (held === 'horns' && (speed > 5.0 || growth > THRESHOLDS.pushGrowth * 0.78)) {
      return fire('bolt', Math.max((speed - 5.0) / 7, (growth - THRESHOLDS.pushGrowth * 0.78) / 2.8));
    }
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
