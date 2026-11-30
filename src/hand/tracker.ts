import { FilesetResolver, HandLandmarker, type NormalizedLandmark, type Landmark } from '@mediapipe/tasks-vision';

/**
 * Webcam hand tracking with MediaPipe's Hand Landmarker (21 landmarks per hand).
 * Runs on the GPU delegate in VIDEO mode and follows only the right hand. Landmarks are mirrored so
 * they match what the player sees (a selfie view).
 */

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
        minHandDetectionConfidence: 0.55,
        minHandPresenceConfidence: 0.5,
        minTrackingConfidence: 0.5,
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
    // Only ever follow the player's casting (right) hand; the other one may be holding a mic.
    let pick = -1;
    for (let i = 0; i < res.handedness.length; i++) {
      if (res.handedness[i]?.[0]?.categoryName === this.followLabel) { pick = i; break; }
    }
    this.otherHandVisible = res.landmarks.length > 0 && pick < 0;
    // The movement hand: any other hand in the frame (MediaPipe sometimes gives
    // both hands the same label, so it is simply the one we did not pick).
    let otherIdx = -1;
    for (let i = 0; i < res.landmarks.length; i++) if (i !== pick) { otherIdx = i; break; }
    const oImg = otherIdx >= 0 ? res.landmarks[otherIdx] as NormalizedLandmark[] | undefined : undefined;
    const oWld = otherIdx >= 0 ? res.worldLandmarks[otherIdx] as Landmark[] | undefined : undefined;
    this.other = oImg && oWld ? {
      t: now,
      image: oImg.map((p) => ({ x: 1 - p.x, y: p.y, z: p.z })),
      world: oWld.map((p) => ({ x: -p.x, y: p.y, z: p.z })),
    } : null;
    const img = (pick >= 0 ? res.landmarks[pick] : undefined) as NormalizedLandmark[] | undefined;
    const wld = (pick >= 0 ? res.worldLandmarks[pick] : undefined) as Landmark[] | undefined;
    if (!img || !wld) {
      this.latest = null;
      for (const l of this.listeners) l(null);
      return;
    }
    const frame: HandFrame = {
      t: now,
      image: img.map((p) => ({ x: 1 - p.x, y: p.y, z: p.z })),
      world: wld.map((p) => ({ x: -p.x, y: p.y, z: p.z })),
    };
    this.latest = frame;
    this.lastSeen = now;
    for (const l of this.listeners) l(frame);
  }
}
