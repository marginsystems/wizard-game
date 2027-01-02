// Small shared helpers: seeded random, value noise, springs.

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash2(x: number, z: number): number {
  let h = Math.imul(x | 0, 374761393) + Math.imul(z | 0, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

const smooth = (t: number): number => t * t * (3 - 2 * t);

export function valueNoise(x: number, z: number): number {
  const xi = Math.floor(x), zi = Math.floor(z);
  const fx = smooth(x - xi), fz = smooth(z - zi);
  const a = hash2(xi, zi), b = hash2(xi + 1, zi), c = hash2(xi, zi + 1), d = hash2(xi + 1, zi + 1);
  return (a + (b - a) * fx) + ((c + (d - c) * fx) - (a + (b - a) * fx)) * fz;
}

export function fbm(x: number, z: number, octaves = 4): number {
  let sum = 0, amp = 0.5, freq = 1, norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += amp * (valueNoise(x * freq, z * freq) * 2 - 1);
    norm += amp;
    amp *= 0.5;
    freq *= 2.03;
  }
  return sum / norm;
}

export const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
export const smoothstep = (a: number, b: number, v: number): number => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
export const damp = (current: number, target: number, rate: number, dt: number): number =>
  target + (current - target) * Math.exp(-rate * dt);

/** A critically-ish damped spring with real velocity, for UI and camera motion. */
export class Spring {
  value: number;
  velocity = 0;
  target: number;
  stiffness: number;
  damping: number;
  constructor(value: number, stiffness = 170, damping = 18) {
    this.value = value;
    this.target = value;
    this.stiffness = stiffness;
    this.damping = damping;
  }
  update(dt: number): number {
    const steps = Math.max(1, Math.ceil(dt / (1 / 240)));
    const h = dt / steps;
    for (let i = 0; i < steps; i++) {
      const force = -this.stiffness * (this.value - this.target) - this.damping * this.velocity;
      this.velocity += force * h;
      this.value += this.velocity * h;
    }
    return this.value;
  }
  kick(v: number): void { this.velocity += v; }
}

/** CSS linear() easing sampled from a spring, so UI transitions use real spring motion. */
export function springEasing(stiffness: number, damping: number, mass = 1): { easing: string; ms: number } {
  const dt = 1 / 120;
  let x = 0, v = 0, t = 0;
  const pts: number[] = [];
  for (;;) {
    const f = -stiffness * (x - 1) - damping * v;
    v += (f / mass) * dt;
    x += v * dt;
    t += dt;
    pts.push(x);
    if ((Math.abs(x - 1) < 0.001 && Math.abs(v) < 0.01) || t > 2) break;
  }
  const step = Math.max(1, Math.floor(pts.length / 48));
  const sampled = pts.filter((_, i) => i % step === 0);
  sampled[sampled.length - 1] = 1;
  return { easing: `linear(0, ${sampled.map((p) => p.toFixed(4)).join(', ')})`, ms: Math.round(t * 1000) };
}

let spring: { easing: string; duration: number } | null = null;

/** The interface's soft spring as timing for element.animate(). */
export function uiSpring(): { easing: string; duration: number } {
  if (!spring) {
    const soft = springEasing(170, 26);
    const known = typeof CSS !== 'undefined' && CSS.supports('transition-timing-function', soft.easing);
    spring = { easing: known ? soft.easing : 'cubic-bezier(0.2, 1, 0.3, 1)', duration: soft.ms };
  }
  return spring;
}

export function installUiSprings(): void {
  const s = document.documentElement.style;
  const snappy = springEasing(260, 20);
  const soft = springEasing(170, 26);
  if (typeof CSS !== 'undefined' && CSS.supports('transition-timing-function', snappy.easing)) {
    s.setProperty('--spring', snappy.easing);
    s.setProperty('--spring-soft', soft.easing);
    s.setProperty('--spring-dur', `${Math.max(snappy.ms, soft.ms)}ms`);
  }
}
