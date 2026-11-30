import { FilesetResolver, HandLandmarker, type NormalizedLandmark, type Landmark } from '@mediapipe/tasks-vision';

/**
 * Webcam hand tracking with MediaPipe's Hand Landmarker (21 landmarks per hand).
 * Runs on the GPU delegate in VIDEO mode and follows only the right hand. Landmarks are mirrored so
 * they match what the player sees (a selfie view).
 */

/** Keep following the same hand by position for this long after it was seen. */
const CONTINUITY_MS = 300;
/** How far (image units) a hand can jump between frames and still be the same hand. */
const CONTINUITY_DIST = 0.35;
/** Bridge tracking gaps up to this long (fast moves blur the hand out). */
const DROPOUT_MS = 160;

/**
 * One Euro filter over 3D landmarks: strong smoothing when the hand is still
 * (no jitter), almost none when it moves fast (no lag on a swipe).
 */
class LandmarkFilter {
  private prev: Float64Array | null = null;
  /** Previous raw (unfiltered) sample, for the derivative (One Euro). */
  private prevRaw: Float64Array | null = null;
  private dprev: Float64Array | null = null;
  private t = 0;
  constructor(private minCutoff = 1.4, private beta = 8, private dCutoff = 1.2, private mode: 'image' | 'world' = 'image') {}
  reset(): void { this.prev = null; this.prevRaw = null; this.dprev = null; }
  apply(lm: { x: number; y: number; z: number }[], now: number): { x: number; y: number; z: number }[] {
    const raw = new Float64Array(lm.length * 3);
    if (this.mode === 'image') {
      lm.forEach((p, i) => { raw[i * 3] = 1 - p.x; raw[i * 3 + 1] = p.y; raw[i * 3 + 2] = p.z; });
    } else {
      lm.forEach((p, i) => { raw[i * 3] = -p.x; raw[i * 3 + 1] = p.y; raw[i * 3 + 2] = p.z; });
    }
    const alpha = (cutoff: number, dt: number): number => { const r = 2 * Math.PI * cutoff * dt; return r / (r + 1); };
    if (!this.prev || !this.prevRaw || !this.dprev) {
      this.prev = raw.slice(); this.dprev = new Float64Array(raw.length); this.t = now;
    } else {
      const dt = Math.max(1e-3, Math.min(0.15, (now - this.t) / 1000));
      this.t = now;
      const ad = alpha(this.dCutoff, dt);
      for (let i = 0; i < raw.length; i++) {
        const dx = (raw[i]! - this.prevRaw[i]!) / dt;
        const ed = this.dprev[i]! + ad * (dx - this.dprev[i]!);
        this.dprev[i] = ed;
        const a = alpha(this.minCutoff + this.beta * Math.abs(ed), dt);
        this.prev[i] = this.prev[i]! + a * (raw[i]! - this.prev[i]!);
      }
    }
    this.prevRaw = raw;
    const out: { x: number; y: number; z: number }[] = [];
    for (let i = 0; i < lm.length; i++) out.push({ x: this.prev[i * 3]!, y: this.prev[i * 3 + 1]!, z: this.prev[i * 3 + 2]! });
    return out;
  }
}

const MODEL_URL = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

export interface HandFrame {
  /** Time of the video frame, ms. */
  t: number;
  /** Image-space landmarks, mirrored: x right, y down, both 0..1. */
  image: { x: number; y: number; z: number }[];
  /** Metric landmarks around the hand centre, mirrored to match. */
  world: { x: number; y: number; z: number }[];
}

export class HandTracker {
  video: HTMLVideoElement;
  latest: HandFrame | null = null;
  /** Time the hand was last seen, ms. */
  lastSeen = -1e9;
  running = false;
  private landmarker: HandLandmarker | null = null;
  private lastVideoTime = -1;
  private opening: Promise<void> | null = null;
  private listeners: ((f: HandFrame | null) => void)[] = [];
  /**
   * MediaPipe's handedness label for the hand we follow. It labels hands as if
   * the image were a mirrored selfie; we feed the raw (unmirrored) camera, so
   * the player's real right hand comes back as "Left". J swaps it if a camera
   * already mirrors its feed.
   */
  followLabel: 'Left' | 'Right' = 'Left';
  /** Seen this frame but ignored (the other hand), for the overlay label. */
  otherHandVisible = false;
  /** The other (movement) hand, mirrored like `latest`; null when not seen. */
  other: HandFrame | null = null;
  private otherSeen = -1e9;
  private filter = new LandmarkFilter(1.4, 8, 1.2, 'image');
  private worldFilter = new LandmarkFilter(1.8, 12, 1.2, 'world');
  private otherFilter = new LandmarkFilter(1.4, 8, 1.2, 'image');
  private otherWorldFilter = new LandmarkFilter(1.8, 12, 1.2, 'world');

  constructor() {
    this.video = document.createElement('video');
    this.video.playsInline = true;
    this.video.muted = true;
    try {
      const saved = localStorage.getItem('wizard.followLabel');
      if (saved === 'Left' || saved === 'Right') this.followLabel = saved;
    } catch { /* storage blocked: keep the default */ }
  }

  /**
   * The hand the player picked to cast with. "right" is the right hand on an
   * unmirrored camera; on a camera that mirrors its own feed the player picks
   * the other one.
   */
  get castingHand(): 'left' | 'right' { return this.followLabel === 'Left' ? 'right' : 'left'; }

  setCastingHand(hand: 'left' | 'right'): void {
    if (hand !== this.castingHand) this.swapHand();
  }

  /** Follow the other hand instead (for cameras that mirror their own feed). */
  swapHand(): void {
    this.followLabel = this.followLabel === 'Left' ? 'Right' : 'Left';
    // Drop the recognizer's history so the jump between palms cannot read as a gesture.
    // Clearing `latest` also stops position continuity from re-picking the old hand.
    this.latest = null;
    this.filter.reset();
    this.worldFilter.reset();
    // The movement hand changes identity too: its filter must not blend from the old hand.
    this.otherFilter.reset();
    this.otherWorldFilter.reset();
    // Drop the cached movement frame too, or poll() keeps it through the dropout window and steering reads it as fresh.
    this.other = null;
    this.otherSeen = -1e9;
    for (const l of this.listeners) l(null);
    try { localStorage.setItem('wizard.followLabel', this.followLabel); } catch { /* ignore */ }
  }

  onFrame(fn: (f: HandFrame | null) => void): void { this.listeners.push(fn); }

  /** Overlapping calls (e.g. a second click while the model loads) share one attempt. */
  start(): Promise<void> {
    if (!this.opening) this.opening = this.open().finally(() => { this.opening = null; });
    return this.opening;
  }

  private async open(): Promise<void> {
    const stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user', frameRate: { ideal: 60 } }, audio: false });
    try {
      this.video.srcObject = stream;
      await this.video.play();
      const fileset = await FilesetResolver.forVisionTasks(new URL('mediapipe/wasm', document.baseURI).href.replace(/\/$/, ''));
      const options = (delegate: 'GPU' | 'CPU') => ({
        baseOptions: { modelAssetPath: MODEL_URL, delegate },
        runningMode: 'VIDEO' as const,
        numHands: 2,
        minHandDetectionConfidence: 0.5,
        minHandPresenceConfidence: 0.35,
        minTrackingConfidence: 0.3, // low thresholds keep hold of a hand through motion blur
      });
      try {
        this.landmarker = await HandLandmarker.createFromOptions(fileset, options('GPU'));
      } catch {
        this.landmarker = await HandLandmarker.createFromOptions(fileset, options('CPU'));
      }
    } catch (e) {
      // Release the camera so a retry does not leak this stream.
      stream.getTracks().forEach((t) => t.stop());
      this.video.srcObject = null;
      throw e;
    }
    this.running = true;
  }

  /** Feed synthetic landmarks (tests and the debug hook). */
  inject(frame: HandFrame | null): void {
    this.latest = frame;
    if (frame) this.lastSeen = frame.t;
    for (const l of this.listeners) l(frame);
  }

  /** Call once per animation frame. */
  poll(): void {
    if (!this.running || !this.landmarker || this.video.readyState < 2) return;
    if (this.video.currentTime === this.lastVideoTime) return;
    this.lastVideoTime = this.video.currentTime;
    const now = performance.now();
    const res = this.landmarker.detectForVideo(this.video, now);
    // Which hand casts: once a hand is being followed, keep following the hand
    // nearest where it was (MediaPipe's left/right label flickers on fast,
    // blurry moves). The label only picks the hand when tracking starts.
    const palmOf = (lm: NormalizedLandmark[]): { x: number; y: number } => ({ x: 1 - (lm[0]!.x + lm[9]!.x) / 2, y: (lm[0]!.y + lm[9]!.y) / 2 });
    let pick = -1;
    if (this.latest && now - this.lastSeen < CONTINUITY_MS && res.landmarks.length > 0) {
      const last = { x: (this.latest.image[0]!.x + this.latest.image[9]!.x) / 2, y: (this.latest.image[0]!.y + this.latest.image[9]!.y) / 2 };
      let best = CONTINUITY_DIST;
      res.landmarks.forEach((lm, i) => {
        const p = palmOf(lm as NormalizedLandmark[]);
        const d = Math.hypot(p.x - last.x, p.y - last.y);
        if (d < best) { best = d; pick = i; }
      });
      // Two hands both near: prefer the one the label agrees with.
      if (res.landmarks.length > 1 && pick >= 0 && res.handedness[pick]?.[0]?.categoryName !== this.followLabel) {
        const other = pick === 0 ? 1 : 0;
        const p = palmOf(res.landmarks[other] as NormalizedLandmark[]);
        if (res.handedness[other]?.[0]?.categoryName === this.followLabel && Math.hypot(p.x - last.x, p.y - last.y) < best * 1.5) pick = other;
      }
    }
    if (pick < 0) {
      for (let i = 0; i < res.handedness.length; i++) {
        if (res.handedness[i]?.[0]?.categoryName === this.followLabel) { pick = i; break; }
      }
    }
    this.otherHandVisible = res.landmarks.length > 0 && pick < 0;
    // The movement hand: any other hand in the frame.
    let otherIdx = -1;
    for (let i = 0; i < res.landmarks.length; i++) if (i !== pick) { otherIdx = i; break; }
    const oImg = otherIdx >= 0 ? res.landmarks[otherIdx] as NormalizedLandmark[] | undefined : undefined;
    const oWld = otherIdx >= 0 ? res.worldLandmarks[otherIdx] as Landmark[] | undefined : undefined;
    if (oImg && oWld) {
      if (!this.other || now - this.otherSeen > DROPOUT_MS) { this.otherFilter.reset(); this.otherWorldFilter.reset(); }
      this.other = { t: now, image: this.otherFilter.apply(oImg, now), world: this.otherWorldFilter.apply(oWld, now) };
      this.otherSeen = now;
    } else if (now - this.otherSeen > DROPOUT_MS) {
      this.other = null;
    }
    const img = (pick >= 0 ? res.landmarks[pick] : undefined) as NormalizedLandmark[] | undefined;
    const wld = (pick >= 0 ? res.worldLandmarks[pick] : undefined) as Landmark[] | undefined;
    if (!img || !wld) {
      // A fast move can blur the hand out for a few frames; keep the gesture
      // going through a short dropout instead of resetting it.
      if (this.latest && now - this.lastSeen < DROPOUT_MS) return;
      this.latest = null;
      for (const l of this.listeners) l(null);
      return;
    }
    if (!this.latest) { this.filter.reset(); this.worldFilter.reset(); }
    const frame: HandFrame = {
      t: now,
      image: this.filter.apply(img, now),
      world: this.worldFilter.apply(wld, now),
    };
    this.latest = frame;
    this.lastSeen = now;
    for (const l of this.listeners) l(frame);
  }
}
