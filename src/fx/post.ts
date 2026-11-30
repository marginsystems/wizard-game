import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

/** Bloom, then an impact pass: chromatic split, radial zoom blur, flash and vignette. */
const ImpactShader = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uAberration: { value: 0 },
    uZoom: { value: 0 },
    uFlash: { value: 0 },
    uFlashColour: { value: new THREE.Color(1, 0.9, 0.7) },
    uVignette: { value: 0.18 },
    uCentre: { value: new THREE.Vector2(0.5, 0.5) },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uAberration, uZoom, uFlash, uVignette;
    uniform vec3 uFlashColour;
    uniform vec2 uCentre;
    varying vec2 vUv;
    void main() {
      vec2 d = vUv - uCentre;
      vec3 col = vec3(0.0);
      const int N = 8;
      for (int i = 0; i < N; i++) {
        float t = float(i) / float(N - 1);
        vec2 uv = uCentre + d * (1.0 - uZoom * t * 0.12);
        vec2 ab = d * uAberration * 0.012;
        col.r += texture2D(tDiffuse, uv + ab).r;
        col.g += texture2D(tDiffuse, uv).g;
        col.b += texture2D(tDiffuse, uv - ab).b;
      }
      col /= float(N);
      // Grade: a soft, high-key painted look. Lifted shadows, gentle contrast,
      // warm highlights and cool shade, with vivid but not harsh colour.
      float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col = max(mix(vec3(luma), col, 1.08), 0.0);
      col = col * 0.9 + vec3(0.035, 0.045, 0.06) * (1.0 - smoothstep(0.0, 0.6, luma));
      col *= mix(vec3(0.97, 1.0, 1.05), vec3(1.04, 1.01, 0.95), smoothstep(0.2, 0.8, luma));
      float v = smoothstep(0.85, 0.2, length(d * vec2(1.0, 0.8)));
      col *= mix(1.0 - uVignette, 1.0, v);
      col += uFlashColour * uFlash;
      gl_FragColor = vec4(col, 1.0);
    }
  `,
};

export interface Post {
  composer: EffectComposer;
  impact: ShaderPass;
  bloom: UnrealBloomPass;
  resize(w: number, h: number): void;
}

export function createPost(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera): Post {
  const size = renderer.getSize(new THREE.Vector2());
  const target = new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.HalfFloatType, samples: 4 });
  const composer = new EffectComposer(renderer, target);
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(new THREE.Vector2(size.x, size.y), 0.26, 0.6, 1.05);
  composer.addPass(bloom);
  const impact = new ShaderPass(ImpactShader);
  composer.addPass(impact);
  composer.addPass(new OutputPass());
  return {
    composer,
    impact,
    bloom,
    resize(w, h) { composer.setPixelRatio(renderer.getPixelRatio()); composer.setSize(w, h); bloom.resolution.set(w, h); },
  };
}
