import { PinchDetector, pinchPoint } from './gestures.ts';
import type { HandFrame } from './tracker.ts';

/**
 * The movement hand (the one that does not cast) works a virtual joystick:
 * pinch thumb and index to grab the stick where your hand is, then drag.
 *
 *   drag up / down     -> walk forward / back
 *   drag left / right  -> turn
 *   let go             -> stop
 *
 * A pinch is the most reliable pose to track, and nothing moves unless you
 * are pinching, so a resting or mic-holding hand never walks you anywhere.
 */

export type SteerMode = 'idle' | 'grab';

const DEAD = 0.022;       // image heights the pinch can drift before anything moves
const SPAN = 0.13;        // drag for full speed
const MAX_TURN = 2.4;     // rad/s
const SMOOTH = 11;        // 1/s, how fast outputs follow the hand
const STALE_MS = 260;     // treat the hand as gone after this long unseen

export class HandSteer {
  mode: SteerMode = 'idle';
  /** -1..1, right positive (unused by the joystick; kept for the player API). */
  strafe = 0;
  /** -1..1, forward positive. */
  forward = 0;
  /** rad/s, positive turns left (adds to the player's yaw). */
  yawRate = 0;
  /** rad/s, positive looks up. */
  pitchRate = 0;
  /** Where the stick was grabbed and where the pinch is now (mirrored image coords), for the HUD. */
  anchor: { x: number; y: number } | null = null;
  knob = { x: 0, y: 0 };
  /** Stick deflection, -1..1 each (x right, y down), for the HUD. */
  stick = { x: 0, y: 0 };
  aspect = 4 / 3;

  // Steering hand uses a slightly wider, ultra-forgiving pinch so holding the joystick never drops!
  private pinch = new PinchDetector(0.42, 0.62, 2);
  private lastT = -1;

  update(frame: HandFrame | null, now: number, dt: number): void {
    let forward = 0, yawRate = 0;
    let grabbed = false;
    if (frame && now - frame.t < STALE_MS) {
      if (frame.t !== this.lastT) {
        this.lastT = frame.t;
        grabbed = this.pinch.update(frame.world);
      } else grabbed = this.pinch.down;
      if (grabbed) {
        const p = pinchPoint(frame.image);
        if (!this.anchor) this.anchor = p;
        this.knob = p;
        const k = (o: number): number => {
          const lin = Math.min(1, Math.max(0, Math.abs(o) - DEAD) / SPAN);
          // Smooth quadratic curve gives fine control near center and snappy full speed at the rim.
          return Math.sign(o) * (lin * 0.45 + lin * lin * 0.55);
        };
        const sx = k((p.x - this.anchor.x) * this.aspect), sy = k(p.y - this.anchor.y);
        this.stick = { x: sx, y: sy };
        forward = -sy;
        yawRate = -sx * MAX_TURN;
      }
    } else this.pinch.reset();
    if (!grabbed) { this.anchor = null; this.stick = { x: 0, y: 0 }; }
    this.mode = grabbed ? 'grab' : 'idle';
    const a = 1 - Math.exp(-SMOOTH * dt);
    this.forward += (forward - this.forward) * a;
    this.yawRate += (yawRate - this.yawRate) * a;
    this.strafe += (0 - this.strafe) * a;
    this.pitchRate += (0 - this.pitchRate) * a;
  }

  reset(): void {
    this.mode = 'idle';
    this.strafe = this.forward = this.yawRate = this.pitchRate = 0;
    this.anchor = null;
    this.stick = { x: 0, y: 0 };
    this.pinch.reset();
  }
}
