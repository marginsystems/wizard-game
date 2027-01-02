import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { AfterimagePass } from 'three/addons/postprocessing/AfterimagePass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

/** Bloom + Temporal Frame Blending + FXAA Anti-Aliasing + Impact/Slow-Mo/Warp shader. */
const ImpactShader = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uAberration: { value: 0 },
    uZoom: { value: 0 },
    uFlash: { value: 0 },
    uFlashColour: { value: new THREE.Color(1, 0.9, 0.7) },
    uVignette: { value: 0.13 },
    uTravel: { value: 0 },
    uTimeSlow: { value: 0 },
    uSolarGlow: { value: 0 },
    uWarp: { value: 0 },
    uTime: { value: 0 },
    uSunScreen: { value: new THREE.Vector2(0.5, 0.8) },
    uSunVis: { value: 0 },
    uWetLens: { value: 0.16 },
    uPixel: { value: new THREE.Vector2(1, 1) },
    uCentre: { value: new THREE.Vector2(0.5, 0.5) },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uAberration, uZoom, uFlash, uVignette, uTimeSlow, uSolarGlow, uWarp, uTime, uSunVis, uWetLens;
    uniform vec3 uFlashColour;
    uniform vec2 uCentre, uPixel, uSunScreen;
    uniform float uTravel;
    varying vec2 vUv;

    // Procedural refractive water droplets beading & glistening on the camera lens!
    vec3 lensDroplet(vec2 uv, vec2 center, float radius, float aspect, float seed) {
      vec2 p = uv - center;
      p.x *= aspect;
      // Subtle organic teardrop elongation
      p.y *= 0.86;
      float r = length(p) / radius;
      if (r >= 1.0) return vec3(0.0);
      float dome = sqrt(max(0.0, 1.0 - r * r));
      vec2 refractOff = p / max(0.001, radius) * dome * 0.022;
      float spec = pow(max(0.0, dot(normalize(vec3(p / radius, dome)), normalize(vec3(-0.35, 0.55, 0.75)))), 18.0);
      float rim = smoothstep(0.65, 0.96, r) * (1.0 - smoothstep(0.96, 1.0, r));
      return vec3(refractOff, (spec * 0.85 + rim * 0.28) * (0.75 + 0.25 * sin(seed * 9.0)));
    }

    void main() {
      vec2 uvBase = vUv;
      float aspect = uPixel.y / max(1e-6, uPixel.x);
      float dropHighlight = 0.0;
      if (uWetLens > 0.01) {
        vec2 dropOff = vec2(0.0);
        // 6 delicate organic droplets near lens periphery (never obscuring center aim!)
        vec3 d0 = lensDroplet(uvBase, vec2(0.14, 0.78 - fract(uTime * 0.012) * 0.08), 0.022, aspect, 1.1);
        vec3 d1 = lensDroplet(uvBase, vec2(0.86, 0.72 - fract(uTime * 0.009 + 0.3) * 0.09), 0.026, aspect, 2.3);
        vec3 d2 = lensDroplet(uvBase, vec2(0.22, 0.24 - fract(uTime * 0.011 + 0.6) * 0.06), 0.018, aspect, 3.7);
        vec3 d3 = lensDroplet(uvBase, vec2(0.79, 0.28 - fract(uTime * 0.014 + 0.1) * 0.07), 0.020, aspect, 4.9);
        vec3 d4 = lensDroplet(uvBase, vec2(0.09, 0.46 - fract(uTime * 0.008 + 0.5) * 0.05), 0.016, aspect, 6.2);
        vec3 d5 = lensDroplet(uvBase, vec2(0.91, 0.51 - fract(uTime * 0.010 + 0.8) * 0.06), 0.017, aspect, 7.4);
        dropOff = (d0.xy + d1.xy + d2.xy + d3.xy + d4.xy + d5.xy) * uWetLens;
        dropHighlight = (d0.z + d1.z + d2.z + d3.z + d4.z + d5.z) * uWetLens;
        uvBase = clamp(uvBase + dropOff, vec2(0.002), vec2(0.998));
      }
      // Relativistic Black Hole swirl distortion while warping through a portal!
      if (uWarp > 0.001) {
        vec2 p = vUv - uCentre;
        float r = length(p);
        float angle = uWarp * 2.4 * exp(-r * 2.2);
        float c = cos(angle), s = sin(angle);
        p = mat2(c, -s, s, c) * p;
        p *= 1.0 - uWarp * 0.34 * (1.0 - r * 0.5);
        uvBase = uCentre + p;
      }
      vec2 d = uvBase - uCentre;
      float edge = smoothstep(0.30, 0.68, length(d));
      vec3 col;
      float zAmt = uZoom + uWarp * 1.45;
      float aAmt = uAberration + uWarp * 1.8;
      if (zAmt + aAmt > 0.001) {
        col = vec3(0.0);
        const int N = 6;
        for (int i = 0; i < N; i++) {
          float t = float(i) / float(N - 1);
          vec2 uv = uCentre + d * (1.0 - zAmt * t * 0.095);
          vec2 ab = d * aAmt * 0.0055;
          col.r += texture2D(tDiffuse, uv + ab).r;
          col.g += texture2D(tDiffuse, uv).g;
          col.b += texture2D(tDiffuse, uv - ab).b;
        }
        col /= float(N);
      } else {
        // Fast single-pass FXAA anti-aliasing (wipes out jagged edges with zero extra render pass!)
        vec3 rgbM  = texture2D(tDiffuse, uvBase).rgb;
        vec3 rgbNW = texture2D(tDiffuse, uvBase + vec2(-1.0, -1.0) * uPixel).rgb;
        vec3 rgbNE = texture2D(tDiffuse, uvBase + vec2( 1.0, -1.0) * uPixel).rgb;
        vec3 rgbSW = texture2D(tDiffuse, uvBase + vec2(-1.0,  1.0) * uPixel).rgb;
        vec3 rgbSE = texture2D(tDiffuse, uvBase + vec2( 1.0,  1.0) * uPixel).rgb;
        const vec3 L = vec3(0.299, 0.587, 0.114);
        float lM  = dot(rgbM,  L);
        float lNW = dot(rgbNW, L), lNE = dot(rgbNE, L), lSW = dot(rgbSW, L), lSE = dot(rgbSE, L);
        float lMin = min(lM, min(min(lNW, lNE), min(lSW, lSE)));
        float lMax = max(lM, max(max(lNW, lNE), max(lSW, lSE)));
        vec2 dir = vec2(-((lNW + lNE) - (lSW + lSE)), (lNW + lSW) - (lNE + lSE));
        float dirReduce = max((lNW + lNE + lSW + lSE) * 0.03125, 0.0078125);
        float rcpDirMin = 1.0 / (min(abs(dir.x), abs(dir.y)) + dirReduce);
        dir = clamp(dir * rcpDirMin, vec2(-5.0), vec2(5.0)) * uPixel;
        vec3 rgbA = 0.5 * (texture2D(tDiffuse, uvBase + dir * (1.0 / 3.0 - 0.5)).rgb + texture2D(tDiffuse, uvBase + dir * (2.0 / 3.0 - 0.5)).rgb);
        vec3 rgbB = rgbA * 0.5 + 0.25 * (texture2D(tDiffuse, uvBase + dir * -0.5).rgb + texture2D(tDiffuse, uvBase + dir * 0.5).rgb);
        float lB = dot(rgbB, L);
        col = (lB < lMin || lB > lMax) ? rgbA : rgbB;
      }
      // Travel softening applies on top of either branch so it does not pop off during impacts.
      if (edge * uTravel > 0.01) {
        vec2 offset = normalize(d) * uPixel * (1.9 * uTravel * edge);
        col = col * 0.5 + 0.25 * (texture2D(tDiffuse, uvBase + offset).rgb + texture2D(tDiffuse, uvBase - offset).rgb);
      }
      // Cool skylight in shade, with a warmer stylized shoulder on sunlit surfaces.
      float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col *= mix(vec3(0.92, 0.99, 1.10), vec3(1.06, 1.02, 0.96), smoothstep(0.08, 0.85, luma));
      col += vec3(0.006, 0.009, 0.016) * (1.0 - smoothstep(0.0, 0.27, luma));
      // Subtle stylized saturation lift for lush cartoon meadow vibrancy.
      col = mix(vec3(luma), col, 1.08);
      // Cleave precision time-slow: slight cool desaturation + crisp arcane vignette.
      if (uTimeSlow > 0.001) {
        float g = dot(col, vec3(0.2126, 0.7152, 0.0722));
        vec3 slowTint = mix(col, vec3(g) * vec3(0.84, 0.96, 1.14), 0.38 * uTimeSlow);
        col = mix(col, slowTint, uTimeSlow);
        col += vec3(0.05, 0.16, 0.30) * edge * uTimeSlow * 0.55;
      }
      // Zenith solar charge: warm golden corona wash around the edges.
      if (uSolarGlow > 0.001) {
        col *= mix(vec3(1.0), vec3(1.09, 1.01, 0.86), uSolarGlow * 0.65);
        col += vec3(0.28, 0.16, 0.03) * edge * uSolarGlow * 0.6;
      }
      // Black Hole warp cosmic aura & event-horizon tunnel!
      if (uWarp > 0.001) {
        float ang = atan(d.y, d.x);
        float streaks = 0.5 + 0.5 * sin(ang * 14.0 + uTime * 16.0 - length(d) * 18.0);
        vec3 cosmic = mix(vec3(0.45, 0.18, 0.95), vec3(0.25, 0.85, 1.15), streaks);
        col += cosmic * edge * uWarp * 0.95;
        col = mix(col, vec3(0.08, 0.02, 0.18), smoothstep(0.45, 0.95, uWarp) * 0.6);
      }
      // Volumetric sunlit crepuscular god-rays + warm anamorphic lens glow when looking toward the sun!
      if (uSunVis > 0.01) {
        vec2 toSun = uvBase - uSunScreen;
        float sunDist = length(toSun * vec2(aspect, 1.0));
        float ang = atan(toSun.y, toSun.x);
        float shafts = 0.55 + 0.45 * sin(ang * 9.0 + uTime * 0.25) * cos(ang * 15.0 - uTime * 0.18);
        float rays = exp(-sunDist * 2.4) * (0.20 + shafts * 0.16) * uSunVis;
        float flare = exp(-abs(toSun.y) * 28.0) * exp(-abs(toSun.x) * 2.2) * 0.10 * uSunVis;
        col += vec3(1.15, 0.92, 0.62) * (rays + flare);
      }
      // Subtle specular sparkle on glistening camera lens water droplets!
      if (dropHighlight > 0.001) {
        col += vec3(0.92, 0.98, 1.05) * dropHighlight * 0.85;
      }
      col *= 1.0 - (uVignette + uTimeSlow * 0.16 + uWarp * 0.25) * edge;
      col += uFlashColour * uFlash;
      gl_FragColor = vec4(col, 1.0);
    }
  `,
};

export interface Size2D {
  readonly width: number;
  readonly height: number;
}

/**
 * Target resolution passed to UnrealBloomPass. Desktop stays full resolution;
 * phones/touch devices halve each axis (clamped to >= 2 px so every mip stays >= 1 px).
 */
export function bloomResolution(w: number, h: number, mobile: boolean): Size2D {
  if (!mobile) return { width: w, height: h };
  const safeW = Number.isFinite(w) ? w : 0;
  const safeH = Number.isFinite(h) ? h : 0;
  return {
    width: Math.max(2, Math.floor(safeW / 2)),
    height: Math.max(2, Math.floor(safeH / 2)),
  };
}

export const AFTERIMAGE_IDLE_SHRINK_SECONDS = 3;

export interface Post {
  composer: EffectComposer;
  impact: ShaderPass;
  bloom: UnrealBloomPass;
  afterimage: AfterimagePass;
  setAfterimage(enabled: boolean, damp?: number, realDt?: number): void;
  warmAfterimage(): void;
  resize(w: number, h: number): void;
  dispose(): void;
}

export function createPost(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.Camera,
  mobile = false,
): Post {
  const size = renderer.getSize(new THREE.Vector2());
  const dpr = renderer.getPixelRatio();
  const target = new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.HalfFloatType });
  const composer = new EffectComposer(renderer, target);
  composer.addPass(new RenderPass(scene, camera));
  // Selective cinematic bloom: crisp halos on blazing spells & rune cores without blowing white/pastel geometry out!
  const initBloom = bloomResolution(mobile ? size.x * dpr : size.x, mobile ? size.y * dpr : size.y, mobile);
  const bloom = new UnrealBloomPass(new THREE.Vector2(initBloom.width, initBloom.height), 0.34, 0.58, 0.92);
  if (mobile) {
    const rawSetSize = bloom.setSize.bind(bloom);
    bloom.setSize = (w: number, h: number): void => {
      const next = bloomResolution(w, h, true);
      bloom.resolution.set(next.width, next.height);
      rawSetSize(next.width, next.height);
    };
  }
  composer.addPass(bloom);
  const afterimage = new AfterimagePass(0.14);
  afterimage.enabled = false;
  let afterimageTargetW = Math.max(1, Math.round(size.x * dpr));
  let afterimageTargetH = Math.max(1, Math.round(size.y * dpr));
  let afterimageAllocated = false;
  let afterimageIdleSec = 0;
  const rawAfterimageSetSize = afterimage.setSize.bind(afterimage);
  const rawAfterimageRender = afterimage.render.bind(afterimage);
  // Keep AfterimagePass internal RTs at 1x1 while disabled (~99% of gameplay) to avoid
  // holding two full-screen HalfFloat buffers when motion blur is inactive.
  rawAfterimageSetSize(1, 1);
  afterimage.setSize = (w: number, h: number): void => {
    afterimageTargetW = Math.max(1, Math.round(w));
    afterimageTargetH = Math.max(1, Math.round(h));
    if (afterimage.enabled) {
      rawAfterimageSetSize(afterimageTargetW, afterimageTargetH);
      afterimageAllocated = true;
    } else if (afterimageAllocated) {
      rawAfterimageSetSize(1, 1);
      afterimageAllocated = false;
      afterimageIdleSec = 0;
    }
  };
  afterimage.render = (r, writeBuffer, readBuffer, deltaTime, maskActive): void => {
    if (!afterimageAllocated) {
      rawAfterimageSetSize(afterimageTargetW, afterimageTargetH);
      afterimageAllocated = true;
    }
    rawAfterimageRender(r, writeBuffer, readBuffer, deltaTime, maskActive);
  };
  composer.addPass(afterimage);
  const impact = new ShaderPass(ImpactShader);
  impact.uniforms['uPixel']!.value.set(1 / size.x, 1 / size.y);
  composer.addPass(impact);
  composer.addPass(new OutputPass());
  let disposed = false;
  return {
    composer,
    impact,
    bloom,
    afterimage,
    setAfterimage(enabled, damp = 0.14, realDt = 0) {
      if (enabled) {
        afterimageIdleSec = 0;
        if (!afterimageAllocated) {
          rawAfterimageSetSize(afterimageTargetW, afterimageTargetH);
          afterimageAllocated = true;
        }
        afterimage.enabled = true;
        (afterimage.uniforms['damp'] as THREE.IUniform<number>).value = damp;
        return;
      }
      afterimage.enabled = false;
      if (afterimageAllocated) {
        afterimageIdleSec += Math.max(0, realDt);
        if (afterimageIdleSec >= AFTERIMAGE_IDLE_SHRINK_SECONDS) {
          rawAfterimageSetSize(1, 1);
          afterimageAllocated = false;
          afterimageIdleSec = 0;
        }
      }
    },
    warmAfterimage() {
      if (disposed) return;
      const prevTarget = renderer.getRenderTarget();
      const dummyRead = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
      const dummyWrite = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
      const wasEnabled = afterimage.enabled;
      const wasRenderToScreen = afterimage.renderToScreen;
      try {
        if (!afterimageAllocated) rawAfterimageSetSize(1, 1);
        afterimage.renderToScreen = false;
        rawAfterimageRender(renderer, dummyWrite, dummyRead, 0, false);
      } finally {
        afterimage.renderToScreen = wasRenderToScreen;
        afterimage.enabled = wasEnabled;
        renderer.setRenderTarget(prevTarget);
        dummyRead.dispose();
        dummyWrite.dispose();
      }
    },
    resize(w, h) {
      composer.setPixelRatio(renderer.getPixelRatio());
      composer.setSize(w, h);
      impact.uniforms['uPixel']!.value.set(1 / w, 1 / h);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const pass of composer.passes) pass.dispose();
      bloom.materialHighPassFilter.dispose();
      composer.dispose();
    },
  };
}
