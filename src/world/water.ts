import * as THREE from 'three';
import { STREAM, WATER_RIBBON_HALF_WIDTH, streamLevelAt } from './terrain.ts';

/**
 * The stream: a ribbon along the stream's centre line at the water level, drawn
 * with a stylized shader: deep blue in the middle, turquoise shallows, flowing
 * ripples, soft foam at the banks, sky reflection at grazing angles and sun glints.
 */

const VERT = /* glsl */ `
  #include <common>
  #include <fog_pars_vertex>
  varying vec2 vUv;
  attribute vec2 flow;
  varying vec2 vFlow;
  varying vec3 vWorld;
  void main() {
    vUv = uv;
    vFlow = flow;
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
  varying vec2 vFlow;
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
    vec2 flowDir = normalize(vFlow);
    vec2 lateral = vec2(-flowDir.y, flowDir.x);
    vec2 slope = lateral * (h - hx) * 2.6 + flowDir * (h - hy) * 1.9;
    float crest = sin(vUv.y * 12.0 - uTime * 2.6 + 5.0 * h);
    slope += flowDir * crest * 0.053;
    vec3 n = normalize(vec3(slope.x, 1.0, slope.y));

    vec3 viewDir = normalize(cameraPosition - vWorld);
    float shallow = smoothstep(0.24, 0.82, across);
    vec3 col = mix(uDeep, uShallow, shallow);
    col *= 0.85 + 0.3 * h;
    // Physical Fresnel sky reflection at grazing angles.
    float fres = pow(max(1.0 - max(dot(n, viewDir), 0.0), 0.0), 3.6);
    col = mix(col, uSky, clamp(fres * 0.78 + 0.09, 0.0, 1.0));
    // Crisp sparkling sun glints + broad liquid water sheen!
    vec3 r = reflect(-uSunDir, n);
    float glintSharp = pow(max(dot(r, viewDir), 0.0), 240.0) * 2.5;
    float glintSoft = pow(max(dot(r, viewDir), 0.0), 36.0) * 0.34;
    col += uSunColour * (glintSharp + glintSoft);
    // Shimmering caustic light ribbons along the current.
    float streak = smoothstep(0.68, 0.90, wn(vec2(vUv.x * 6.5, vUv.y * 0.28 - uTime * 1.15)));
    col += vec3(0.42, 0.72, 0.84) * streak * smoothstep(0.15, 0.95, crest) * 0.26;
    // Delicate bubbly foam where the water laps against the pebble bank.
    float foam = smoothstep(0.68, 0.95, across + (h - 0.5) * 0.38);
    col = mix(col, uFoam, foam * smoothstep(0.40, 0.72, h) * 0.76);
    float alpha = mix(0.9, 0.53, shallow) * (1.0 - smoothstep(0.90, 1.0, across));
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
  const half = WATER_RIBBON_HALF_WIDTH;
  const pos: number[] = [], uv: number[] = [], idx: number[] = [];
  const flow: number[] = [];
  let along = 0;
  for (let i = 0; i < STREAM.length; i++) {
    const p = STREAM[i]!;
    const a = STREAM[Math.max(0, i - 1)]!, b = STREAM[Math.min(STREAM.length - 1, i + 1)]!;
    const tx = b[0] - a[0], tz = b[1] - a[1], tl = Math.hypot(tx, tz) || 1;
    const nx = -tz / tl, nz = tx / tl;
    if (i > 0) along += Math.hypot(p[0] - STREAM[i - 1]![0], p[1] - STREAM[i - 1]![1]);
    const y = streamLevelAt(i);
    pos.push(p[0] - nx * half, y, p[1] - nz * half, p[0] + nx * half, y, p[1] + nz * half);
    flow.push(tx / tl, tz / tl, tx / tl, tz / tl);
    uv.push(-1, along / (half * 2), 1, along / (half * 2));
    if (i > 0) {
      const k = (i - 1) * 2;
      idx.push(k, k + 2, k + 1, k + 1, k + 2, k + 3);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('flow', new THREE.Float32BufferAttribute(flow, 2));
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
      uDeep: { value: lin(0.08, 0.35, 0.46) },
      uShallow: { value: lin(0.27, 0.64, 0.62) },
      uSky: { value: lin(0.59, 0.77, 0.88) },
      uFoam: { value: lin(0.88, 0.95, 0.98) },
    }]),
  });
  material.uniforms['uSunDir']!.value = sunDir;
  const mesh = new THREE.Mesh(geo, material);
  mesh.name = 'stream';
  mesh.renderOrder = 2;
  mesh.updateMatrix();
  mesh.matrixAutoUpdate = false;
  return { mesh, material };
}
