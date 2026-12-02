import type { HandFrame } from './tracker.ts';
import type { GestureState, Pose } from './gestures.ts';
import type { SteerMode } from './steer.ts';

const BONES: [number, number][] = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [0, 17], [17, 18], [18, 19], [19, 20],
];

export const POSE_COLOUR: Record<Pose, string> = {
  open: '#c9a2ff',
  fist: '#ffb45c',
  point: '#ff7a4d',
  pinch: '#8fd8ff',
  peace: '#ffe066',
  horns: '#78d5ff',
  thumb: '#c47dff',
  other: '#d9e6ff',
};

const POSE_LABEL: Record<Pose, string> = {
  open: 'Open · Push forward',
  fist: 'Fist · Slam Meteor',
  point: 'Point · Flick Fireball',
  pinch: 'Pinch · Draw Cleave',
  peace: 'Peace · Charge Zenith',
  horns: 'Horns · Flick Lightning',
  thumb: 'Thumbs Up · Black Hole',
  other: 'Hand tracked',
};

/** The webcam inset: mirrored video, the tracked skeleton and the palm's trail. */
export class CamOverlay {
  /** The tracker sees only the hand it ignores. */
  otherHand = false;
  /** The hand the player casts with, for the label. */
  hand: 'left' | 'right' = 'right';
  private ctx: CanvasRenderingContext2D;
  private trail: { x: number; y: number; t: number }[] = [];

  constructor(private canvas: HTMLCanvasElement, private label: HTMLElement, private video: HTMLVideoElement) {
    this.ctx = canvas.getContext('2d')!;
  }

  draw(frame: HandFrame | null, state: GestureState, now: number, other: HandFrame | null = null, steer: SteerMode = 'idle', steerAnchor: { x: number; y: number } | null = null, steerKnob?: { x: number; y: number }): void {
    const c = this.canvas, g = this.ctx;
    const dpr = Math.min(2, devicePixelRatio);
    const w = c.clientWidth * dpr, h = c.clientHeight * dpr;
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    g.save();
    g.clearRect(0, 0, w, h);
    if (this.video.readyState >= 2) {
      // Cover-fit, mirrored.
      const vw = this.video.videoWidth, vh = this.video.videoHeight;
      const k = Math.max(w / vw, h / vh);
      g.translate(w, 0);
      g.scale(-1, 1);
      g.globalAlpha = 0.9;
      g.drawImage(this.video, (w - vw * k) / 2, (h - vh * k) / 2, vw * k, vh * k);
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.globalAlpha = 1;
    }
    // Map mirrored image coords onto the cover-fit canvas.
    const vw = this.video.videoWidth || 320, vh = this.video.videoHeight || 240;
    const k = Math.max(w / vw, h / vh);
    const ox = (w - vw * k) / 2, oy = (h - vh * k) / 2;
    const map = (p: { x: number; y: number }): [number, number] => [ox + p.x * vw * k, oy + p.y * vh * k];

    // Subtle spatial lock divider so the player clearly sees MOVE | CAST zones (never flips!).
    g.save();
    g.strokeStyle = 'rgba(255, 255, 255, 0.22)';
    g.lineWidth = 1 * dpr;
    g.setLineDash([4 * dpr, 4 * dpr]);
    g.beginPath();
    g.moveTo(w * 0.5, 24 * dpr);
    g.lineTo(w * 0.5, h - 8 * dpr);
    g.stroke();
    g.setLineDash([]);
    g.font = `600 ${8.5 * dpr}px system-ui, -apple-system, sans-serif`;
    g.textBaseline = 'bottom';
    const leftRole = this.hand === 'right' ? 'MOVE' : 'CAST';
    const rightRole = this.hand === 'right' ? 'CAST' : 'MOVE';
    g.fillStyle = leftRole === 'MOVE' ? 'rgba(157, 255, 176, 0.72)' : 'rgba(143, 216, 255, 0.78)';
    g.textAlign = 'left';
    g.fillText(leftRole, 8 * dpr, h - 6 * dpr);
    g.fillStyle = rightRole === 'CAST' ? 'rgba(143, 216, 255, 0.78)' : 'rgba(157, 255, 176, 0.72)';
    g.textAlign = 'right';
    g.fillText(rightRole, w - 8 * dpr, h - 6 * dpr);
    g.restore();

    if (frame) this.trail.push({ x: state.palm.x, y: state.palm.y, t: now });
    while (this.trail.length && this.trail[0]!.t < now - 350) this.trail.shift();
    const colour = POSE_COLOUR[frame ? state.pose : 'other'];
    if (this.trail.length > 1) {
      g.lineCap = 'round';
      for (let i = 1; i < this.trail.length; i++) {
        const a = this.trail[i - 1]!, b = this.trail[i]!;
        const age = 1 - (now - b.t) / 350;
        g.strokeStyle = colour;
        g.globalAlpha = age * 0.8;
        g.lineWidth = (2 + 10 * age) * dpr;
        g.beginPath();
        g.moveTo(...map(a));
        g.lineTo(...map(b));
        g.stroke();
      }
      g.globalAlpha = 1;
    }
    if (other) {
      // The movement hand, quieter than the casting hand.
      const steerColour = steer === 'grab' ? '#9dffb0' : 'rgba(220, 230, 255, 0.55)';
      const pts = other.image.map(map);
      g.strokeStyle = steerColour;
      g.lineWidth = 1.6 * dpr;
      g.beginPath();
      for (const [a, b] of BONES) { g.moveTo(...pts[a]!); g.lineTo(...pts[b]!); }
      g.stroke();
      if (steer === 'grab' && steerAnchor && steerKnob) {
        const [ax, ay] = map(steerAnchor), [kx, ky] = map(steerKnob);
        g.strokeStyle = '#9dffb0';
        g.lineWidth = 2.5 * dpr;
        g.beginPath(); g.arc(ax, ay, 14 * dpr, 0, Math.PI * 2); g.stroke();
        g.beginPath(); g.moveTo(ax, ay); g.lineTo(kx, ky); g.stroke();
        g.fillStyle = '#9dffb0';
        g.beginPath(); g.arc(kx, ky, 5 * dpr, 0, Math.PI * 2); g.fill();
      }
    }
    if (frame) {
      const pts = frame.image.map(map);
      g.strokeStyle = colour;
      g.lineWidth = 2 * dpr;
      g.shadowColor = colour;
      g.shadowBlur = 8 * dpr;
      g.beginPath();
      for (const [a, b] of BONES) { g.moveTo(...pts[a]!); g.lineTo(...pts[b]!); }
      g.stroke();
      g.fillStyle = '#fff';
      for (const [x, y] of pts) { g.beginPath(); g.arc(x, y, 2.2 * dpr, 0, Math.PI * 2); g.fill(); }
      if (state.draw) {
        const [fx, fy] = map(state.draw.from), [tx, ty] = map(state.draw.to);
        g.strokeStyle = '#8fd8ff';
        g.lineWidth = 3.2 * dpr;
        g.shadowColor = '#8fd8ff';
        g.shadowBlur = 12 * dpr;
        g.beginPath(); g.moveTo(fx, fy); g.lineTo(tx, ty); g.stroke();
        g.fillStyle = '#fff';
        g.beginPath(); g.arc(tx, ty, 5 * dpr, 0, Math.PI * 2); g.fill();
      }
      if (state.zenithCharge > 0.02) {
        const [px, py] = map(state.palm);
        g.strokeStyle = '#ffe066';
        g.lineWidth = 4 * dpr;
        g.shadowColor = '#ffaa00';
        g.shadowBlur = 14 * dpr;
        g.beginPath();
        g.arc(px, py, 24 * dpr, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * state.zenithCharge);
        g.stroke();
      }
    }
    g.restore();
    const cast = frame ? `${POSE_LABEL[state.pose]}${state.armed ? '' : ' · cast'}` : this.otherHand ? `Show your ${this.hand} hand · J swaps` : 'No hand';
    const text = steer === 'grab' ? `${cast} · steering` : cast;
    if (this.label.textContent !== text) this.label.textContent = text;
    this.label.style.color = frame ? colour : '';
  }
}
