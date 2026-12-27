import { download, waitFor } from './startup.ts';
import type { FilesetResolver, HandLandmarker, NormalizedLandmark, Landmark } from '@mediapipe/tasks-vision';

/**
 * Webcam hand tracking with MediaPipe's Hand Landmarker (21 landmarks per hand).
 * Runs on the GPU delegate in VIDEO mode and follows both hands: one casts, the other walks. Landmarks are
 * mirrored so they match what the player sees (a selfie view). The video is read here and goes nowhere else.
 */

/** Keep following the same hand by position for this long after it was seen. */
const CONTINUITY_MS = 320;
/** How far (image units) a hand can jump between frames and still keep continuity. */
const CONTINUITY_DIST = 0.28;
/** Bridge tracking gaps up to this long (fast moves blur the hand out). */
const DROPOUT_MS = 180;
/** Minimum interval between MediaPipe detectForVideo calls (~30 Hz keeps a loaded Mac silky smooth). */
const INFER_INTERVAL_MS = 32;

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

/** Google's hand_landmarker.task (float16, version 1), served with the game so it also runs where other servers are blocked. */
const MODEL_URL = new URL('assets/models/hand_landmarker.bin', document.baseURI).href;
/** The model and the runtime once unpacked: how far along their download is. */
const DOWNLOAD_BYTES = 7_819_105 + 14_665_716;

type Fileset = Awaited<ReturnType<typeof FilesetResolver.forVisionTasks>>;
interface TrackerFiles { fileset: Fileset; wasm: ArrayBuffer; model: ArrayBuffer; HandLandmarker: typeof HandLandmarker }

/** What the player reads while the hand starts, and how far the download is (0..1) once that is what it waits for. */
export type StartReport = (message: string, share?: number) => void;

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
  /** Kept once downloaded: the arcade's sandbox has no HTTP cache, so every new start would fetch them again. */
  private files: TrackerFiles | null = null;
  private lastVideoTime = -1;
  private lastInfer = -1e9;
  private listeners: ((f: HandFrame | null) => void)[] = [];
  /** The camera was unplugged or switched off while playing. */
  onLost = (): void => {};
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

  /** Fetch the runtime and the model side by side. */
  private async download(signal: AbortSignal, retry: () => void, got: (share: number) => void): Promise<TrackerFiles> {
    if (this.files) return this.files;
    // Touch and mouse play need no camera code. Only fetch it when the player chooses hand tracking.
    const { FilesetResolver, HandLandmarker } = await waitFor(import('@mediapipe/tasks-vision'), signal);
    const fileset = await FilesetResolver.forVisionTasks(new URL('mediapipe/wasm', document.baseURI).href);
    const bytes = { wasm: 0, model: 0 };
    const count = (part: keyof typeof bytes) => (n: number): void => {
      bytes[part] = n;
      got(Math.min(1, (bytes.wasm + bytes.model) / DOWNLOAD_BYTES));
    };
    const [wasm, model] = await Promise.all([
      download(fileset.wasmBinaryPath, signal, retry, count('wasm')),
      download(MODEL_URL, signal, retry, count('model')),
    ]);
    return (this.files = { fileset, wasm, model, HandLandmarker });
  }

  async start(cancel: AbortSignal, report: StartReport): Promise<void> {
    const pending = new AbortController();
    const signal = AbortSignal.any([cancel, pending.signal]);
    const stop = (stream: MediaStream) => stream.getTracks().forEach(track => track.stop());
    let stream: MediaStream | undefined;
    let binary: string | undefined;
    try {
      // The camera is asked for first and the files download meanwhile: someone without a camera hears it at once,
      // and answering the prompt uses up most of the wait.
      let share = 0, waiting = false, loading = 'Loading the hand tracker';
      const say = (): void => { if (waiting) report(loading, share); };
      const files = this.download(signal, () => { loading = 'Still loading the hand tracker'; say(); }, (k) => { share = Math.max(share, k); say(); });
      files.catch(() => {}); // reported where it is awaited

      report('Allow the camera to cast with your hand');
      const camera = navigator.mediaDevices?.getUserMedia
        ? navigator.mediaDevices.getUserMedia({
          video: { width: { ideal: 320 }, height: { ideal: 240 }, facingMode: 'user', frameRate: { ideal: 30 } },
          audio: false,
        })
        : Promise.reject(new DOMException('No camera access in this browser.', 'NotSupportedError'));
      stream = await waitFor(camera, AbortSignal.any([signal, AbortSignal.timeout(60000)]), stop);
      this.video.srcObject = stream;
      stream.getVideoTracks()[0]?.addEventListener('ended', () => {
        if (!this.running) { pending.abort(new DOMException('The camera went off.', 'NotReadableError')); return; }
        this.stop();
        this.onLost();
      });
      report('Opening the camera');
      await waitFor(this.video.play(), AbortSignal.any([signal, AbortSignal.timeout(12000)]));

      waiting = true;
      if (!this.files) say();
      const { fileset, wasm, model, HandLandmarker } = await files;
      waiting = false;
      signal.throwIfAborted();
      report('Starting the hand tracker');
      binary = URL.createObjectURL(new Blob([wasm], { type: 'application/wasm' }));
      const runtime = { ...fileset, wasmBinaryPath: binary };
      const create = (delegate: 'GPU' | 'CPU') => HandLandmarker.createFromOptions(runtime, {
        baseOptions: { modelAssetBuffer: new Uint8Array(model), delegate },
        runningMode: 'VIDEO',
        numHands: 2,
        minHandDetectionConfidence: 0.48,
        minHandPresenceConfidence: 0.35,
        minTrackingConfidence: 0.32,
      });
      const init = AbortSignal.any([signal, AbortSignal.timeout(20000)]);
      const tracker = create('GPU').catch(() => {
        init.throwIfAborted();
        return create('CPU');
      });
      this.landmarker = await waitFor(tracker, init, late => late.close());
      this.running = true;
    } catch (error) {
      if (stream) stop(stream);
      if (stream && this.video.srcObject === stream) this.video.srcObject = null;
      throw error;
    } finally {
      pending.abort();
      if (binary) URL.revokeObjectURL(binary);
    }
  }

  stop(): void {
    if (!this.running) return;
    this.running = false;
    const stream = this.video.srcObject;
    if (stream instanceof MediaStream) stream.getTracks().forEach(track => track.stop());
    this.video.srcObject = null;
    this.landmarker?.close();
    this.landmarker = null;
    this.lastVideoTime = -1;
    this.lastSeen = this.otherSeen = this.lastInfer = -1e9;
    this.otherHandVisible = false;
    this.other = null;
    this.filter.reset();
    this.worldFilter.reset();
    this.otherFilter.reset();
    this.otherWorldFilter.reset();
    this.inject(null);
  }

  /** Feed synthetic landmarks (tests and the debug hook). */
  inject(frame: HandFrame | null): void {
    this.latest = frame;
    if (frame) this.lastSeen = frame.t;
    for (const l of this.listeners) l(frame);
  }

  /**
   * Assign detected hands strictly by SPATIAL screen-half anchoring (mirrored selfie coords:
   * x < 0.5 = left side of preview, x >= 0.5 = right side of preview).
   * MediaPipe's Left/Right classifier flickers whenever a hand tilts or curls — ignoring it
   * guarantees your left hand and right hand NEVER randomly swap steering & casting roles!
   */
  assignHands(palms: { x: number; y: number }[], now: number): { pick: number; otherIdx: number } {
    if (palms.length === 0) return { pick: -1, otherIdx: -1 };
    const castRight = this.castingHand === 'right';
    if (palms.length >= 2) {
      // Two hands visible: rightmost hand is ALWAYS right role, leftmost is ALWAYS left role.
      const rightIdx = palms[0]!.x >= palms[1]!.x ? 0 : 1;
      const leftIdx = rightIdx === 0 ? 1 : 0;
      return castRight ? { pick: rightIdx, otherIdx: leftIdx } : { pick: leftIdx, otherIdx: rightIdx };
    }
    // Single hand visible: honor tight position continuity (with a wide central hysteresis band
    // so a casting slash that crosses x = 0.5 mid-swipe doesn't drop), otherwise strictly anchor
    // to the screen half it lives on!
    const p = palms[0]!;
    const hasCast = !!this.latest && now - this.lastSeen < CONTINUITY_MS;
    const hasOther = !!this.other && now - this.otherSeen < CONTINUITY_MS;
    const dCast = hasCast
      ? Math.hypot(p.x - (this.latest!.image[0]!.x + this.latest!.image[9]!.x) * 0.5, p.y - (this.latest!.image[0]!.y + this.latest!.image[9]!.y) * 0.5)
      : Infinity;
    const dOther = hasOther
      ? Math.hypot(p.x - (this.other!.image[0]!.x + this.other!.image[9]!.x) * 0.5, p.y - (this.other!.image[0]!.y + this.other!.image[9]!.y) * 0.5)
      : Infinity;
    // Allow generous cross-center swing while casting (up to 0.30/0.70), then snap back to side zone.
    const deepInOtherZone = castRight ? p.x < 0.30 : p.x > 0.70;
    const deepInCastZone = castRight ? p.x > 0.70 : p.x < 0.30;
    if (dCast < CONTINUITY_DIST && dCast <= dOther && !deepInOtherZone) return { pick: 0, otherIdx: -1 };
    if (dOther < CONTINUITY_DIST && dOther < dCast && !deepInCastZone) return { pick: -1, otherIdx: 0 };
    const inCastHalf = castRight ? p.x >= 0.5 : p.x < 0.5;
    return inCastHalf ? { pick: 0, otherIdx: -1 } : { pick: -1, otherIdx: 0 };
  }

  /** Call once per animation frame. */
  poll(): void {
    if (!this.running || !this.landmarker || this.video.readyState < 2) return;
    if (this.video.currentTime === this.lastVideoTime) return;
    const now = performance.now();
    if (now - this.lastInfer < INFER_INTERVAL_MS) return;
    this.lastInfer = now;
    this.lastVideoTime = this.video.currentTime;
    const res = this.landmarker.detectForVideo(this.video, now);
    const palms = res.landmarks.map((lm) => ({
      x: 1 - (lm[0]!.x + lm[9]!.x) * 0.5,
      y: (lm[0]!.y + lm[9]!.y) * 0.5,
    }));
    const { pick, otherIdx } = this.assignHands(palms, now);
    this.otherHandVisible = res.landmarks.length > 0 && pick < 0;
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
