import { classifyPose } from './gestures.ts';
import type { HandFrame } from './tracker.ts';

/**
 * The movement hand (the one that does not cast).
 *
 * - Fist: look around. Where the fist forms is the centre; moving it away from
 *   that point turns the view, like a joystick (further = faster).
 * - Pointing finger: walk the way the finger points. Pointing at the camera or
 *   up walks forward, pointing down walks back, pointing sideways strafes.
 * - Anything else (open hand, no hand): stand still.
 */

export type SteerMode = 'idle' | 'look' | 'move';

const LOOK_DEAD = 0.025;   // image units the fist can drift before the view turns
const LOOK_SPAN = 0.14;    // offset for full turn speed
const MAX_YAW = 2.4;       // rad/s
const MAX_PITCH = 1.3;     // rad/s
const MOVE_DEAD = 0.3;     // share of the finger's length that must point somewhere
const SMOOTH = 10;         // 1/s, how fast outputs follow the hand
const STALE_MS = 260;      // treat the hand as gone after this long unseen

const PALM = [0, 5, 9, 13, 17];

export class HandSteer {
  mode: SteerMode = 'idle';
  /** -1..1, right positive. */
  strafe = 0;
  /** -1..1, forward positive. */
  forward = 0;
  /** rad/s, positive turns left (adds to the player's yaw). */
  yawRate = 0;
  /** rad/s, positive looks up. */
  pitchRate = 0;

  private anchor: { x: number; y: number } | null = null;
  private poses: string[] = [];
  private lastT = -1;

  update(frame: HandFrame | null, now: number, dt: number): void {
    let mode: SteerMode = 'idle';
    let strafe = 0, forward = 0, yawRate = 0, pitchRate = 0;
    if (frame && now - frame.t < STALE_MS) {
      if (frame.t !== this.lastT) {
        this.lastT = frame.t;
        this.poses.push(classifyPose(frame.world));
        if (this.poses.length > 4) this.poses.shift();
      }
      // A pose counts once it holds for most of the last few frames, so a
      // flicker between fist and point does not jerk the camera.
      const fist = this.poses.filter((p) => p === 'fist').length >= 3;
      const point = this.poses.filter((p) => p === 'point').length >= 3;
      if (fist) {
        mode = 'look';
        let x = 0, y = 0;
        for (const i of PALM) { x += frame.image[i]!.x; y += frame.image[i]!.y; }
        x /= PALM.length; y /= PALM.length;
        if (!this.anchor || this.mode !== 'look') this.anchor = { x, y };
        const ox = x - this.anchor.x, oy = y - this.anchor.y;
        const k = (o: number): number => Math.sign(o) * Math.min(1, Math.max(0, Math.abs(o) - LOOK_DEAD) / LOOK_SPAN);
        yawRate = -k(ox) * MAX_YAW;
        pitchRate = -k(oy) * MAX_PITCH;
      } else if (point) {
        const w = frame.world;
        const dx = w[8]!.x - w[5]!.x, dy = w[8]!.y - w[5]!.y, dz = w[8]!.z - w[5]!.z;
        const len = Math.hypot(dx, dy, dz) || 1;
        const sx = dx / len;
        const fw = -(dy + dz) / len;
        const l = Math.hypot(sx, fw);
        if (l > MOVE_DEAD) {
          mode = 'move';
          strafe = sx / l;
          forward = fw / l;
        }
      }
    } else {
      this.poses.length = 0;
    }
    if (mode !== 'look') this.anchor = null;
    this.mode = mode;
    const a = 1 - Math.exp(-SMOOTH * dt);
    this.strafe += (strafe - this.strafe) * a;
    this.forward += (forward - this.forward) * a;
    this.yawRate += (yawRate - this.yawRate) * a;
    this.pitchRate += (pitchRate - this.pitchRate) * a;
  }

  reset(): void {
    this.mode = 'idle';
    this.strafe = this.forward = this.yawRate = this.pitchRate = 0;
    this.anchor = null;
    this.poses.length = 0;
  }
}
