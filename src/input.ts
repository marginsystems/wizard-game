/** Keyboard, mouse look and pointer lock. */
export class Input {
  keys = new Set<string>();
  dx = 0;
  dy = 0;
  locked = false;
  private pressed = new Set<string>();
  private clicks: { button: number; dx: number; dy: number }[] = [];
  /** Mouse motion accumulated since the button went down, for mouse-drawn slashes. */
  private dragX = 0;
  private dragY = 0;
  private recentX: number[] = [];
  private recentY: number[] = [];

  constructor(private canvas: HTMLCanvasElement) {
    addEventListener('keydown', (e) => {
      if (e.repeat) return;
      this.keys.add(e.code);
      this.pressed.add(e.code);
      if (['Space', 'Tab'].includes(e.code)) e.preventDefault();
    });
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    addEventListener('blur', () => this.keys.clear());
    addEventListener('mousemove', (e) => {
      if (!this.locked) return;
      this.dx += e.movementX;
      this.dy += e.movementY;
      this.recentX.push(e.movementX);
      this.recentY.push(e.movementY);
      if (this.recentX.length > 6) { this.recentX.shift(); this.recentY.shift(); }
    });
    canvas.addEventListener('mousedown', (e) => {
      if (!this.locked) return;
      // The slash follows the mouse's recent motion.
      this.dragX = this.recentX.reduce((a, b) => a + b, 0);
      this.dragY = this.recentY.reduce((a, b) => a + b, 0);
      this.clicks.push({ button: e.button, dx: this.dragX, dy: this.dragY });
    });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    document.addEventListener('pointerlockchange', () => {
      this.locked = document.pointerLockElement === this.canvas;
    });
  }

  lock(): void {
    try {
      const r = this.canvas.requestPointerLock() as unknown as Promise<void> | undefined;
      r?.catch(() => { /* embedded or unfocused page: mouse look stays off */ });
    } catch { /* not available in this context */ }
  }

  wasPressed(code: string): boolean { return this.pressed.has(code); }

  takeClicks(): { button: number; dx: number; dy: number }[] {
    const c = this.clicks;
    this.clicks = [];
    return c;
  }

  endFrame(): void {
    this.dx = 0;
    this.dy = 0;
    this.pressed.clear();
  }
}
