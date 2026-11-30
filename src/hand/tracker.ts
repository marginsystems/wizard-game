import { FilesetResolver, HandLandmarker, type NormalizedLandmark, type Landmark } from '@mediapipe/tasks-vision';

/**
 * Webcam hand tracking with MediaPipe's Hand Landmarker (21 landmarks per hand).
 * Runs on the GPU delegate in VIDEO mode, one hand. Landmarks are mirrored so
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

  constructor() {
    this.video = document.createElement('video');
    this.video.playsInline = true;
    this.video.muted = true;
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
        numHands: 1,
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
    const img = res.landmarks[0] as NormalizedLandmark[] | undefined;
    const wld = res.worldLandmarks[0] as Landmark[] | undefined;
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
