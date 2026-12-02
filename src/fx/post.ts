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
    uPixel: { value: new THREE.Vector2(1, 1) },
    uCentre: { value: new THREE.Vector2(0.5, 0.5) },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uAberration, uZoom, uFlash, uVignette, uTimeSlow, uSolarGlow, uWarp, uTime;
    uniform vec3 uFlashColour;
    uniform vec2 uCentre, uPixel;
    uniform float uTravel;
    varying vec2 vUv;
    void main() {
      vec2 uvBase = vUv;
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
      col *= 1.0 - (uVignette + uTimeSlow * 0.16 + uWarp * 0.25) * edge;
      col += uFlashColour * uFlash;
      gl_FragColor = vec4(col, 1.0);
    }
  `,
};

export interface Post {
  composer: EffectComposer;
  impact: ShaderPass;
  bloom: UnrealBloomPass;
  afterimage: AfterimagePass;
  resize(w: number, h: number): void;
}

export function createPost(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera): Post {
  const size = renderer.getSize(new THREE.Vector2());
  const target = new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.HalfFloatType });
  const composer = new EffectComposer(renderer, target);
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(new THREE.Vector2(size.x, size.y), 0.56, 0.85, 0.76);
  composer.addPass(bloom);
  const afterimage = new AfterimagePass(0.14);
  composer.addPass(afterimage);
  const impact = new ShaderPass(ImpactShader);
  impact.uniforms['uPixel']!.value.set(1 / size.x, 1 / size.y);
  composer.addPass(impact);
  composer.addPass(new OutputPass());
  return {
    composer,
    impact,
    bloom,
    afterimage,
    resize(w, h) {
      composer.setPixelRatio(renderer.getPixelRatio());
      composer.setSize(w, h);
      impact.uniforms['uPixel']!.value.set(1 / w, 1 / h);
    },
  };
}
