import * as THREE from 'three';
import { STREAM, STREAM_HALF_WIDTH, streamLevelAt } from './terrain.ts';

/**
 * The stream: a ribbon along the stream's centre line at the water level, drawn
 * with a stylized shader: deep blue in the middle, turquoise shallows, flowing
 * ripples, soft foam at the banks, sky reflection at grazing angles and sun glints.
 */

const VERT = /* glsl */ `
  #include <common>
  #include <fog_pars_vertex>
  varying vec2 vUv;
  varying vec3 vWorld;
  void main() {
    vUv = uv;
    vec4 worldPosition = modelMatrix * vec4(position, 1.0);
    vWorld = worldPosition.xyz;
    vec4 mvPosition = viewMatrix * worldPosition;
    gl_Position = projectionMatrix * mvPosition;
    #include <fog_vertex>
  }
`;

const FRAG = /* glsl */ `
  #include <common>
  #include <fog_pars_fragment>
  uniform float uTime;
  uniform vec3 uSunDir, uSunColour, uDeep, uShallow, uSky, uFoam;
  varying vec2 vUv;
  varying vec3 vWorld;
  float wh(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float wn(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(wh(i), wh(i + vec2(1, 0)), f.x), mix(wh(i + vec2(0, 1)), wh(i + vec2(1, 1)), f.x), f.y);
  }
  float ripples(vec2 p) {
    return wn(p) * 0.55 + wn(p * 2.3 + 7.1) * 0.3 + wn(p * 5.1 - 3.7) * 0.15;
  }
  void main() {
    float across = abs(vUv.x);
    // Flowing coordinates: along the stream (v), across it (u).
    vec2 fp = vec2(vUv.x * 2.2, vUv.y * 0.55 - uTime * 0.9);
    vec2 fp2 = vec2(vUv.x * 3.1 + 4.0, vUv.y * 0.9 - uTime * 1.4);
    float h = ripples(fp) * 0.6 + ripples(fp2) * 0.4;
    float e = 0.08;
    float hx = ripples(fp + vec2(e, 0.0)) * 0.6 + ripples(fp2 + vec2(e, 0.0)) * 0.4;
    float hy = ripples(fp + vec2(0.0, e)) * 0.6 + ripples(fp2 + vec2(0.0, e)) * 0.4;
    vec3 n = normalize(vec3((h - hx) * 2.2, 1.0, (h - hy) * 2.2));

    vec3 viewDir = normalize(cameraPosition - vWorld);
    float shallow = smoothstep(0.45, 0.9, across);
    vec3 col = mix(uDeep, uShallow, shallow);
    col *= 0.85 + 0.3 * h;
    // Sky reflection at grazing angles.
    float fres = pow(1.0 - max(dot(n, viewDir), 0.0), 4.0);
    col = mix(col, uSky, clamp(fres * 0.5 + 0.04, 0.0, 1.0));
    // Sun glints.
    vec3 r = reflect(-uSunDir, n);
    float glint = pow(max(dot(r, viewDir), 0.0), 180.0);
    col += uSunColour * glint * 1.6;
    // Streaks of light along the current.
    float streak = smoothstep(0.72, 0.9, wn(vec2(vUv.x * 6.0, vUv.y * 0.25 - uTime * 1.1)));
    col += vec3(0.5, 0.65, 0.7) * streak * 0.18;
    // Foam where the water meets the bank.
    float foam = smoothstep(0.7, 0.95, across + (h - 0.5) * 0.35);
    col = mix(col, uFoam, foam * 0.75);
    float alpha = mix(0.92, 0.0, smoothstep(0.93, 1.0, across));
    gl_FragColor = vec4(col, alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    #include <fog_fragment>
  }
`;

export interface Stream {
  mesh: THREE.Mesh;
  material: THREE.ShaderMaterial;
}

const lin = (r: number, g: number, b: number): THREE.Color => new THREE.Color().setRGB(r, g, b, THREE.SRGBColorSpace);

export function createStream(sunDir: THREE.Vector3, sunColour: THREE.Color): Stream {
  const half = STREAM_HALF_WIDTH + 1.0;
  const pos: number[] = [], uv: number[] = [], idx: number[] = [];
  let along = 0;
  for (let i = 0; i < STREAM.length; i++) {
    const p = STREAM[i]!;
    const a = STREAM[Math.max(0, i - 1)]!, b = STREAM[Math.min(STREAM.length - 1, i + 1)]!;
    const tx = b[0] - a[0], tz = b[1] - a[1], tl = Math.hypot(tx, tz) || 1;
    const nx = -tz / tl, nz = tx / tl;
    if (i > 0) along += Math.hypot(p[0] - STREAM[i - 1]![0], p[1] - STREAM[i - 1]![1]);
    const y = streamLevelAt(i);
    pos.push(p[0] - nx * half, y, p[1] - nz * half, p[0] + nx * half, y, p[1] + nz * half);
    uv.push(-1, along / (half * 2), 1, along / (half * 2));
    if (i > 0) {
      const k = (i - 1) * 2;
      idx.push(k, k + 2, k + 1, k + 1, k + 2, k + 3);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeBoundingSphere();
  const material = new THREE.ShaderMaterial({
    vertexShader: VERT,
    fragmentShader: FRAG,
    transparent: true,
    depthWrite: false,
    fog: true,
    side: THREE.DoubleSide,
    uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, {
      uTime: { value: 0 },
      uSunDir: { value: sunDir },
      uSunColour: { value: sunColour },
      uDeep: { value: lin(0.04, 0.24, 0.6) },
      uShallow: { value: lin(0.12, 0.5, 0.74) },
      uSky: { value: lin(0.62, 0.8, 0.98) },
      uFoam: { value: lin(0.88, 0.95, 0.98) },
    }]),
  });
  material.uniforms['uSunDir']!.value = sunDir;
  const mesh = new THREE.Mesh(geo, material);
  mesh.name = 'stream';
  mesh.renderOrder = 2;
  return { mesh, material };
}
