/** Keyboard, mouse look, pointer lock, and precision hold-drag Cleave cutting. */
export interface MouseClick {
  button: number;
  dx: number;
  dy: number;
  /** True when the player held left mouse and dragged a precision cut line in time-slow. */
  drawn?: boolean;
  fromNdc?: { x: number; y: number };
  toNdc?: { x: number; y: number };
}

export class Input {
  keys = new Set<string>();
  dx = 0;
  dy = 0;
  locked = false;
  /** Live mouse-drawn Cleave cut in screen pixels (null unless holding & dragging LMB). */
  mouseCut: { from: { x: number; y: number }; to: { x: number; y: number } } | null = null;

  private pressed = new Set<string>();
  private clicks: MouseClick[] = [];
  private leftDown = false;
  private leftDownAt = 0;
  private cutX = 0;
  private cutY = 0;
  private drawing = false;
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
    addEventListener('blur', () => { this.keys.clear(); this.cancelCut(); });
    addEventListener('mousemove', (e) => {
      if (!this.locked) return;
      if (this.leftDown) {
        this.cutX += e.movementX;
        this.cutY += e.movementY;
        const dist = Math.hypot(this.cutX, this.cutY);
        if (!this.drawing && (dist > 14 || performance.now() - this.leftDownAt > 120)) {
          this.drawing = true;
        }
        if (this.drawing) {
          const cx = innerWidth * 0.5, cy = innerHeight * 0.5;
          const halfX = Math.max(-innerWidth * 0.44, Math.min(innerWidth * 0.44, this.cutX * 0.65));
          const halfY = Math.max(-innerHeight * 0.44, Math.min(innerHeight * 0.44, this.cutY * 0.65));
          this.mouseCut = {
            from: { x: cx - halfX, y: cy - halfY },
            to: { x: cx + halfX, y: cy + halfY },
          };
          return; // lock view while aiming the precision cut line
        }
      }
      this.dx += e.movementX;
      this.dy += e.movementY;
      this.recentX.push(e.movementX);
      this.recentY.push(e.movementY);
      if (this.recentX.length > 6) { this.recentX.shift(); this.recentY.shift(); }
    });
    canvas.addEventListener('mousedown', (e) => {
      if (!this.locked) return;
      if (e.button === 0) {
        this.leftDown = true;
        this.leftDownAt = performance.now();
        this.cutX = 0;
        this.cutY = 0;
        this.drawing = false;
        this.mouseCut = null;
      } else {
        const dragX = this.recentX.reduce((a, b) => a + b, 0);
        const dragY = this.recentY.reduce((a, b) => a + b, 0);
        this.clicks.push({ button: e.button, dx: dragX, dy: dragY });
      }
    });
    addEventListener('mouseup', (e) => {
      if (e.button !== 0 || !this.leftDown) return;
      this.leftDown = false;
      if (this.drawing && this.mouseCut) {
        const { from, to } = this.mouseCut;
        const dx = to.x - from.x, dy = to.y - from.y;
        const fromNdc = { x: (from.x / innerWidth) * 2 - 1, y: 1 - (from.y / innerHeight) * 2 };
        const toNdc = { x: (to.x / innerWidth) * 2 - 1, y: 1 - (to.y / innerHeight) * 2 };
        this.clicks.push({ button: 0, dx, dy, drawn: true, fromNdc, toNdc });
      } else {
        const dragX = this.recentX.reduce((a, b) => a + b, 0);
        const dragY = this.recentY.reduce((a, b) => a + b, 0);
        this.clicks.push({ button: 0, dx: dragX, dy: dragY });
      }
      this.drawing = false;
      this.mouseCut = null;
    });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    document.addEventListener('pointerlockchange', () => {
      this.locked = document.pointerLockElement === this.canvas;
      if (!this.locked) this.cancelCut();
    });
  }

  private cancelCut(): void {
    this.leftDown = false;
    this.drawing = false;
    this.mouseCut = null;
  }

  lock(): void {
    try {
      const r = this.canvas.requestPointerLock() as unknown as Promise<void> | undefined;
      r?.catch(() => { /* embedded or unfocused page: mouse look stays off */ });
    } catch { /* not available in this context */ }
  }

  wasPressed(code: string): boolean { return this.pressed.has(code); }

  takeClicks(): MouseClick[] {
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
