import * as THREE from 'three';

/**
 * CPU-simulated point particles drawn in one call per system. "glow" is
 * additive (fire, sparks, magic), "smoke" is alpha-blended (dust, smoke, chips).
 */

export interface SpawnOptions {
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  life: number;
  size: number;
  sizeEnd?: number;
  colour: THREE.Color;
  colourEnd?: THREE.Color;
  alpha?: number;
  gravity?: number;
  drag?: number;
}

const VERT = /* glsl */ `
  attribute float aSize;
  attribute vec4 aColour;
  varying vec4 vColour;
  uniform float uScale;
  #include <common>
  #include <fog_pars_vertex>
  void main() {
    vColour = aColour;
    vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = aSize * uScale / max(-mvPosition.z, 0.1);
    gl_Position = projectionMatrix * mvPosition;
    #include <fog_vertex>
  }
`;

const FRAG = (soft: boolean): string => /* glsl */ `
  varying vec4 vColour;
  #include <common>
  #include <fog_pars_fragment>
  void main() {
    vec2 c = gl_PointCoord - 0.5;
    float r = length(c) * 2.0;
    if (r > 1.0) discard;
    float a = ${soft ? 'pow(1.0 - r, 1.6)' : 'smoothstep(1.0, 0.55, r)'};
    gl_FragColor = vec4(vColour.rgb, vColour.a * a);
    #include <fog_fragment>
  }
`;

export class ParticleSystem {
  readonly points: THREE.Points;
  private n = 0;
  private pos: Float32Array;
  private vel: Float32Array;
  private life: Float32Array;
  private maxLife: Float32Array;
  private size0: Float32Array;
  private size1: Float32Array;
  private c0: Float32Array;
  private c1: Float32Array;
  private grav: Float32Array;
  private drag: Float32Array;
  private max: number;
  private posAttr: THREE.BufferAttribute;
  private sizeAttr: THREE.BufferAttribute;
  private colAttr: THREE.BufferAttribute;

  constructor(max: number, kind: 'glow' | 'smoke') {
    this.max = max;
    this.pos = new Float32Array(max * 3);
    this.vel = new Float32Array(max * 3);
    this.life = new Float32Array(max);
    this.maxLife = new Float32Array(max);
    this.size0 = new Float32Array(max);
    this.size1 = new Float32Array(max);
    this.c0 = new Float32Array(max * 4);
    this.c1 = new Float32Array(max * 4);
    this.grav = new Float32Array(max);
    this.drag = new Float32Array(max);
    const geo = new THREE.BufferGeometry();
    this.posAttr = new THREE.BufferAttribute(new Float32Array(max * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this.sizeAttr = new THREE.BufferAttribute(new Float32Array(max), 1).setUsage(THREE.DynamicDrawUsage);
    this.colAttr = new THREE.BufferAttribute(new Float32Array(max * 4), 4).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', this.posAttr);
    geo.setAttribute('aSize', this.sizeAttr);
    geo.setAttribute('aColour', this.colAttr);
    const mat = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG(kind === 'glow'),
      uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { uScale: { value: 600 } }]),
      transparent: true,
      depthWrite: false,
      blending: kind === 'glow' ? THREE.AdditiveBlending : THREE.NormalBlending,
      fog: true,
    });
    this.points = new THREE.Points(geo, mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = kind === 'glow' ? 10 : 9;
  }

  setViewportHeight(h: number): void {
    (this.points.material as THREE.ShaderMaterial).uniforms['uScale']!.value = h * 0.9;
  }

  spawn(o: SpawnOptions): void {
    let i = this.n;
    if (i >= this.max) {
      // Recycle the oldest-looking slot.
      i = Math.floor(Math.random() * this.max);
    } else this.n++;
    this.pos[i * 3] = o.pos.x; this.pos[i * 3 + 1] = o.pos.y; this.pos[i * 3 + 2] = o.pos.z;
    this.vel[i * 3] = o.vel.x; this.vel[i * 3 + 1] = o.vel.y; this.vel[i * 3 + 2] = o.vel.z;
    this.life[i] = this.maxLife[i] = o.life;
    this.size0[i] = o.size;
    this.size1[i] = o.sizeEnd ?? o.size * 0.2;
    const a = o.alpha ?? 1, ce = o.colourEnd ?? o.colour;
    this.c0[i * 4] = o.colour.r; this.c0[i * 4 + 1] = o.colour.g; this.c0[i * 4 + 2] = o.colour.b; this.c0[i * 4 + 3] = a;
    this.c1[i * 4] = ce.r; this.c1[i * 4 + 1] = ce.g; this.c1[i * 4 + 2] = ce.b; this.c1[i * 4 + 3] = 0;
    this.grav[i] = o.gravity ?? 0;
    this.drag[i] = o.drag ?? 0;
  }

  update(dt: number): void {
    if (this.n === 0) {
      if (this.points.visible) {
        this.points.geometry.setDrawRange(0, 0);
        this.points.visible = false;
      }
      return;
    }
    const p = this.posAttr.array as Float32Array, s = this.sizeAttr.array as Float32Array, c = this.colAttr.array as Float32Array;
    let i = 0;
    while (i < this.n) {
      this.life[i]! -= dt;
      if (this.life[i]! <= 0) {
        // Swap-remove with the last live particle.
        const last = --this.n;
        if (i !== last) this.copy(last, i);
        continue;
      }
      const k = Math.exp(-this.drag[i]! * dt);
      this.vel[i * 3]! *= k; this.vel[i * 3 + 1]! *= k; this.vel[i * 3 + 2]! *= k;
      this.vel[i * 3 + 1]! -= this.grav[i]! * dt;
      this.pos[i * 3]! += this.vel[i * 3]! * dt;
      this.pos[i * 3 + 1]! += this.vel[i * 3 + 1]! * dt;
      this.pos[i * 3 + 2]! += this.vel[i * 3 + 2]! * dt;
      const t = 1 - this.life[i]! / this.maxLife[i]!;
      p[i * 3] = this.pos[i * 3]!; p[i * 3 + 1] = this.pos[i * 3 + 1]!; p[i * 3 + 2] = this.pos[i * 3 + 2]!;
      s[i] = this.size0[i]! + (this.size1[i]! - this.size0[i]!) * t;
      // Quick fade-in, eased fade-out.
      const fadeIn = Math.min(1, t * 12);
      for (let j = 0; j < 4; j++) c[i * 4 + j] = this.c0[i * 4 + j]! + (this.c1[i * 4 + j]! - this.c0[i * 4 + j]!) * (j === 3 ? t * t : t);
      c[i * 4 + 3]! *= fadeIn;
      i++;
    }
    this.points.geometry.setDrawRange(0, this.n);
    this.points.visible = this.n > 0;
    if (this.n > 0) {
      this.posAttr.clearUpdateRanges(); this.sizeAttr.clearUpdateRanges(); this.colAttr.clearUpdateRanges();
      this.posAttr.addUpdateRange(0, this.n * 3); this.sizeAttr.addUpdateRange(0, this.n); this.colAttr.addUpdateRange(0, this.n * 4);
      this.posAttr.needsUpdate = this.sizeAttr.needsUpdate = this.colAttr.needsUpdate = true;
    }
  }

  private copy(from: number, to: number): void {
    for (let j = 0; j < 3; j++) { this.pos[to * 3 + j] = this.pos[from * 3 + j]!; this.vel[to * 3 + j] = this.vel[from * 3 + j]!; }
    for (let j = 0; j < 4; j++) { this.c0[to * 4 + j] = this.c0[from * 4 + j]!; this.c1[to * 4 + j] = this.c1[from * 4 + j]!; }
    this.life[to] = this.life[from]!; this.maxLife[to] = this.maxLife[from]!;
    this.size0[to] = this.size0[from]!; this.size1[to] = this.size1[from]!;
    this.grav[to] = this.grav[from]!; this.drag[to] = this.drag[from]!;
  }
}
