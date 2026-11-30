import type * as THREE from 'three';

/**
 * Every sound is synthesized with WebAudio: filtered noise for whooshes,
 * cracks and rumbles, detuned sines for the magic shimmer. No sample files.
 */
export class Sfx {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private noise!: AudioBuffer;
  private listener: THREE.Vector3 | null = null;
  /** Sound is off until the player turns it on with M. */
  muted = true;

  toggleMute(): void {
    this.muted = !this.muted;
    if (this.ctx) this.master.gain.value = this.muted ? 0 : 0.8;
  }

  unlock(): void {
    if (this.ctx) { void this.ctx.resume(); return; }
    const ctx = new AudioContext();
    this.ctx = ctx;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.ratio.value = 6;
    comp.attack.value = 0.003;
    comp.release.value = 0.2;
    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : 0.8;
    this.master.connect(comp).connect(ctx.destination);
    const len = ctx.sampleRate * 2;
    this.noise = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  }

  setListener(p: THREE.Vector3): void { this.listener = p; }

  private distanceGain(at?: THREE.Vector3): number {
    if (!at || !this.listener) return 1;
    const d = at.distanceTo(this.listener);
    return 1 / (1 + d * d * 0.004);
  }

  private noiseSource(): AudioBufferSourceNode {
    const s = this.ctx!.createBufferSource();
    s.buffer = this.noise;
    s.loop = true;
    s.loopStart = Math.random();
    return s;
  }

  private env(g: GainNode, t: number, peak: number, attack: number, decay: number): void {
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
  }

  whoosh(duration: number, fromHz: number, toHz: number, gain = 0.6, q = 1.4): void {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const src = this.noiseSource();
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.value = q;
    bp.frequency.setValueAtTime(fromHz, t);
    bp.frequency.exponentialRampToValueAtTime(toHz, t + duration);
    const g = this.ctx.createGain();
    this.env(g, t, gain, duration * 0.25, duration * 0.75);
    src.connect(bp).connect(g).connect(this.master);
    src.start(t, Math.random());
    src.stop(t + duration + 0.05);
  }

  shimmer(baseHz: number, gain = 0.12, duration = 0.7): void {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    for (const mul of [1, 1.5, 2, 3.01]) {
      const o = this.ctx.createOscillator();
      o.type = 'sine';
      o.frequency.setValueAtTime(baseHz * mul, t);
      o.frequency.exponentialRampToValueAtTime(baseHz * mul * 1.06, t + duration);
      const g = this.ctx.createGain();
      this.env(g, t, gain / mul, 0.01, duration);
      o.connect(g).connect(this.master);
      o.start(t);
      o.stop(t + duration + 0.05);
    }
  }

  boom(size: number, at?: THREE.Vector3): void {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const dg = this.distanceGain(at);
    const src = this.noiseSource();
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(1800 * size, t);
    lp.frequency.exponentialRampToValueAtTime(120, t + 0.9 * size);
    const g = this.ctx.createGain();
    this.env(g, t, 1.1 * dg * Math.min(1.5, size), 0.005, 0.9 + size * 0.6);
    src.connect(lp).connect(g).connect(this.master);
    src.start(t);
    src.stop(t + 2.5);
    const o = this.ctx.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(95, t);
    o.frequency.exponentialRampToValueAtTime(32, t + 0.6 + size * 0.3);
    const og = this.ctx.createGain();
    this.env(og, t, 0.9 * dg * Math.min(1.4, size), 0.005, 0.8 + size * 0.4);
    o.connect(og).connect(this.master);
    o.start(t);
    o.stop(t + 2);
  }

  crack(material: 'wood' | 'stone' | 'straw' | 'metal', strength: number, at?: THREE.Vector3): void {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const dg = this.distanceGain(at);
    const src = this.noiseSource();
    const f = this.ctx.createBiquadFilter();
    f.type = material === 'straw' ? 'lowpass' : 'bandpass';
    f.frequency.value = material === 'wood' ? 900 + Math.random() * 600 : material === 'stone' ? 2200 : material === 'metal' ? 3800 : 1400;
    f.Q.value = material === 'metal' ? 9 : 1.2;
    const g = this.ctx.createGain();
    this.env(g, t, (0.5 + strength * 0.6) * dg, 0.002, material === 'metal' ? 0.6 : material === 'straw' ? 0.35 : 0.18);
    src.connect(f).connect(g).connect(this.master);
    src.start(t);
    src.stop(t + 0.8);
    if (material === 'wood' || material === 'stone') {
      // A second, lower knock gives the break some body.
      const o = this.ctx.createOscillator();
      o.type = 'triangle';
      o.frequency.setValueAtTime(material === 'wood' ? 180 : 120, t);
      o.frequency.exponentialRampToValueAtTime(60, t + 0.15);
      const og = this.ctx.createGain();
      this.env(og, t, 0.35 * dg, 0.002, 0.15);
      o.connect(og).connect(this.master);
      o.start(t);
      o.stop(t + 0.3);
    }
  }

  /** A looping fire hiss; returns a stop function. */
  fireLoop(): () => void {
    if (!this.ctx) return () => {};
    const t = this.ctx.currentTime;
    const src = this.noiseSource();
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 700;
    bp.Q.value = 0.7;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.25, t + 0.05);
    src.connect(bp).connect(g).connect(this.master);
    src.start(t);
    return () => {
      const n = this.ctx!.currentTime;
      g.gain.cancelScheduledValues(n);
      g.gain.setValueAtTime(g.gain.value, n);
      g.gain.exponentialRampToValueAtTime(0.0001, n + 0.08);
      src.stop(n + 0.1);
    };
  }
}
