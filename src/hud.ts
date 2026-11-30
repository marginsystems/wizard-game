import type { SpellKind } from './hand/gestures.ts';
import { SPELL_INFO } from './spells.ts';

const ICONS: Record<SpellKind, string> = {
  cleave: '<svg viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M5 25C11 13 19 7 28 5"/><path d="M9 27c6-9 12-14 19-17" opacity=".55"/></svg>',
  fireball: '<svg viewBox="0 0 32 32" fill="currentColor"><path d="M17 3c1 5 6 7 6 14a7 7 0 0 1-14 0c0-4 2-6 3-8 0 3 1 4 2 5 0-4 1-8 3-11z"/></svg>',
  push: '<svg viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M8 9c3 4 3 10 0 14"/><path d="M14 6c4 6 4 14 0 20"/><path d="M20 3c5 8 5 18 0 26"/></svg>',
  meteor: '<svg viewBox="0 0 32 32" fill="currentColor"><circle cx="20" cy="20" r="6"/><path d="M4 4l11 11M9 3l8 8M3 9l8 8" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>',
};

const ORDER: SpellKind[] = ['cleave', 'fireball', 'push', 'meteor'];

export class Hud {
  private slots = new Map<SpellKind, { el: HTMLElement; cool: HTMLElement; until: number; total: number }>();
  private castName = document.getElementById('cast-name')!;
  private crosshair = document.getElementById('crosshair')!;
  private nameTimer = 0;
  private cutSvg = document.getElementById('cut-draw')!;
  private cutPaths = [...this.cutSvg.querySelectorAll('path')];
  private cutDots = [...this.cutSvg.querySelectorAll('circle')];
  private stickEl = document.getElementById('stick')!;
  private knob = this.stickEl.querySelector<HTMLElement>('.knob')!;

  constructor() {
    const bar = document.getElementById('spellbar')!;
    ORDER.forEach((k, i) => {
      const el = document.createElement('div');
      el.className = 'spell';
      el.style.color = SPELL_INFO[k].colour;
      el.innerHTML = `<span class="key">${i + 1}</span>${ICONS[k]}<span class="name">${SPELL_INFO[k].name}</span><i class="cool"></i>`;
      bar.appendChild(el);
      this.slots.set(k, { el, cool: el.querySelector('.cool')!, until: 0, total: 1 });
    });
  }

  ready(k: SpellKind, now: number): boolean {
    return now >= this.slots.get(k)!.until;
  }

  cast(k: SpellKind, now: number): void {
    const s = this.slots.get(k)!;
    s.total = SPELL_INFO[k].cooldown;
    s.until = now + s.total;
    s.el.classList.remove('cast');
    void s.el.offsetWidth;
    s.el.classList.add('cast');
    setTimeout(() => s.el.classList.remove('cast'), 240);
    this.castName.textContent = SPELL_INFO[k].name;
    this.castName.style.setProperty('--glow', SPELL_INFO[k].colour);
    this.castName.classList.add('show');
    clearTimeout(this.nameTimer);
    this.nameTimer = window.setTimeout(() => this.castName.classList.remove('show'), 650);
    this.crosshair.classList.add('pulse');
    setTimeout(() => this.crosshair.classList.remove('pulse'), 120);
  }

  /** The cut being drawn with a pinch, in screen pixels (null hides it with a fade). */
  drawCut(a: { x: number; y: number } | null, b?: { x: number; y: number }): void {
    if (!a || !b) { this.cutSvg.classList.remove('on'); return; }
    const d = `M${a.x.toFixed(1)} ${a.y.toFixed(1)} L${b.x.toFixed(1)} ${b.y.toFixed(1)}`;
    for (const p of this.cutPaths) p.setAttribute('d', d);
    this.cutDots[0]!.setAttribute('cx', a.x.toFixed(1)); this.cutDots[0]!.setAttribute('cy', a.y.toFixed(1));
    this.cutDots[1]!.setAttribute('cx', b.x.toFixed(1)); this.cutDots[1]!.setAttribute('cy', b.y.toFixed(1));
    this.cutSvg.classList.add('on');
  }

  /** The movement joystick: shown while the other hand pinches; x, y in -1..1. */
  stick(on: boolean, x = 0, y = 0): void {
    this.stickEl.classList.toggle('on', on);
    this.knob.style.setProperty('--kx', `${(x * 36).toFixed(1)}px`);
    this.knob.style.setProperty('--ky', `${(y * 36).toFixed(1)}px`);
  }

  /** Flash a short message where spell names appear. */
  banner(text: string, colour = '#8fd8ff'): void {
    this.castName.textContent = text;
    this.castName.style.setProperty('--glow', colour);
    this.castName.classList.add('show');
    clearTimeout(this.nameTimer);
    this.nameTimer = window.setTimeout(() => this.castName.classList.remove('show'), 1100);
  }

  update(now: number): void {
    for (const s of this.slots.values()) {
      const k = Math.max(0, (s.until - now) / s.total);
      s.cool.style.transform = `scaleY(${k})`;
    }
  }
}
