import type { SpellKind } from './hand/gestures.ts';
import { SPELL_INFO } from './spells.ts';

const ICONS: Record<SpellKind, string> = {
  cleave: '<svg viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M5 25C11 13 19 7 28 5"/><path d="M9 27c6-9 12-14 19-17" opacity=".55"/></svg>',
  fireball: '<svg viewBox="0 0 32 32" fill="currentColor"><path d="M17 3c1 5 6 7 6 14a7 7 0 0 1-14 0c0-4 2-6 3-8 0 3 1 4 2 5 0-4 1-8 3-11z"/></svg>',
  push: '<svg viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M8 9c3 4 3 10 0 14"/><path d="M14 6c4 6 4 14 0 20"/><path d="M20 3c5 8 5 18 0 26"/></svg>',
  meteor: '<svg viewBox="0 0 32 32" fill="currentColor"><circle cx="20" cy="20" r="6"/><path d="M4 4l11 11M9 3l8 8M3 9l8 8" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>',
  zenith: '<svg viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="16" cy="16" r="6.5" fill="currentColor"/><path d="M16 2.5v4M16 25.5v4M2.5 16h4M25.5 16h4M6.5 6.5l2.8 2.8M22.7 22.7l2.8 2.8M25.5 6.5l-2.8 2.8M9.3 22.7l-2.8 2.8"/></svg>',
  bolt: '<svg viewBox="0 0 32 32" fill="currentColor"><path d="M18.5 2L7 17.5h7.5L12.5 30 25 14.5h-7.5L18.5 2z"/></svg>',
  blackhole: '<svg viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="16" cy="16" r="5" fill="#06020e" stroke="currentColor" stroke-width="2"/><ellipse cx="16" cy="16" rx="13" ry="5.5" transform="rotate(-24 16 16)"/><path d="M7 11c3-5 15-5 18 0" opacity=".65"/></svg>',
};

const ORDER: SpellKind[] = ['cleave', 'fireball', 'push', 'meteor', 'zenith', 'bolt', 'blackhole'];
const RING_CIRCUMFERENCE = 2 * Math.PI * 19;

export class Hud {
  private slots = new Map<SpellKind, { el: HTMLElement; cool: HTMLElement; until: number; total: number }>();
  private castName = document.getElementById('cast-name')!;
  private comboEl = document.getElementById('combo')!;
  private comboNum = this.comboEl.querySelector<HTMLElement>('.num')!;
  private comboCount = 0;
  private comboUntil = 0;
  /** Breaks land many times a frame in a big blast; the counter pops once per frame for all of them. */
  private comboPop = false;
  private crosshair = document.getElementById('crosshair')!;
  private bossBar = document.getElementById('boss-bar')!;
  private bossPips = [...document.querySelectorAll<HTMLElement>('#boss-bar .boss-pips i')];
  private planetPill = document.getElementById('planet-pill')!;
  private lastBossHp = -1;
  private chargeRing = document.getElementById('charge-ring')!;
  private chargeFill = this.chargeRing.querySelector<SVGCircleElement>('.fill')!;
  private gestureCue = document.getElementById('gesture-cue')!;
  private nameTimer = 0;
  private cutSvg = document.getElementById('cut-draw')!;
  private cutPaths = [...this.cutSvg.querySelectorAll('path')];
  private cutDots = [...this.cutSvg.querySelectorAll('circle')];
  private stickEl = document.getElementById('stick')!;
  private knob = this.stickEl.querySelector<HTMLElement>('.knob')!;

  constructor() {
    const bar = document.getElementById('spellbar')!;
    bar.innerHTML = '';
    ORDER.forEach((k, i) => {
      const el = document.createElement('div');
      el.className = 'spell';
      el.style.color = SPELL_INFO[k].colour;
      el.innerHTML = `<span class="ring"></span>${ICONS[k]}<span class="key">${i + 1}</span><span class="name">${SPELL_INFO[k].name}</span><i class="cool"></i>`;
      bar.appendChild(el);
      this.slots.set(k, { el, cool: el.querySelector('.cool')!, until: 0, total: 1 });
    });
    this.chargeFill.style.strokeDasharray = `${RING_CIRCUMFERENCE}`;
    this.chargeFill.style.strokeDashoffset = `${RING_CIRCUMFERENCE}`;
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
    setTimeout(() => s.el.classList.remove('cast'), 280);
    this.castName.textContent = SPELL_INFO[k].name;
    this.castName.style.setProperty('--glow', SPELL_INFO[k].colour);
    this.castName.classList.add('show');
    clearTimeout(this.nameTimer);
    this.nameTimer = window.setTimeout(() => this.castName.classList.remove('show'), 720);
    this.crosshair.classList.add('pulse');
    setTimeout(() => this.crosshair.classList.remove('pulse'), 140);
  }

  /** Highlight whichever spell medallion the tracked hand pose is priming, plus charge ring around reticle. */
  setPoseFeedback(readySpell: SpellKind | null, charge: number, cueText: string | null): void {
    for (const [k, s] of this.slots) {
      s.el.classList.toggle('primed', k === readySpell);
    }
    const showRing = charge > 0.02;
    this.chargeRing.classList.toggle('on', showRing);
    if (showRing) {
      const col = readySpell ? SPELL_INFO[readySpell].colour : '#ffe066';
      this.chargeRing.style.color = col;
      this.chargeFill.style.strokeDashoffset = `${RING_CIRCUMFERENCE * (1 - Math.min(1, charge))}`;
    }
    if (cueText) {
      if (this.gestureCue.textContent !== cueText) this.gestureCue.textContent = cueText;
      this.gestureCue.style.color = readySpell ? SPELL_INFO[readySpell].colour : '#f4efff';
      this.gestureCue.classList.add('on');
    } else {
      this.gestureCue.classList.remove('on');
    }
  }

  /** The cut being drawn with a pinch or mouse drag, in screen pixels (null hides it with a fade). */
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

  /** Update the Liquid Glass planet indicator pill with an iOS-spring bounce! */
  setPlanet(name: string, grav: string, colour: string): void {
    this.planetPill.innerHTML = `<i style="background:${colour};box-shadow:0 0 10px ${colour}"></i><b>${name}</b><span>${grav}</span>`;
    this.planetPill.classList.remove('pop');
    void this.planetPill.offsetWidth;
    this.planetPill.classList.add('pop');
    setTimeout(() => this.planetPill.classList.remove('pop'), 420);
  }

  /** Update reactive crosshair tint/shape based on what the player is aiming at. */
  setTarget(kind: 'boss' | 'crystal' | 'creature' | 'hit' | ''): void {
    if (this.crosshair.dataset.target !== kind) this.crosshair.dataset.target = kind;
  }

  /** Show and animate the Ancient Stone Guardian HP bar while awakened. */
  setBoss(awake: boolean, hp: number): void {
    this.bossBar.classList.toggle('on', awake && hp > 0);
    if (hp !== this.lastBossHp) {
      if (this.lastBossHp > 0 && hp < this.lastBossHp && awake) {
        this.bossBar.classList.remove('hit');
        void this.bossBar.offsetWidth;
        this.bossBar.classList.add('hit');
        setTimeout(() => this.bossBar.classList.remove('hit'), 260);
      }
      this.lastBossHp = hp;
      this.bossPips.forEach((pip, i) => pip.classList.toggle('full', i < hp));
    }
  }

  /** Increment the destruction chain counter when structures or props shatter! */
  addBreak(pieces: number, now: number): void {
    if (now > this.comboUntil) this.comboCount = 0;
    this.comboCount += pieces;
    this.comboUntil = now + 2.4;
    if (this.comboCount >= 4) this.comboPop = true;
  }

  update(now: number): void {
    if (this.comboPop) {
      this.comboPop = false;
      this.comboNum.textContent = `${this.comboCount}`;
      this.comboEl.classList.add('on');
      this.comboEl.classList.remove('pop');
      void this.comboEl.offsetWidth;
      this.comboEl.classList.add('pop');
    }
    for (const s of this.slots.values()) {
      const k = Math.max(0, (s.until - now) / s.total);
      s.cool.style.transform = `scaleY(${k})`;
    }
    if (this.comboCount > 0 && now > this.comboUntil) {
      this.comboCount = 0;
      this.comboEl.classList.remove('on', 'pop');
    }
  }
}
