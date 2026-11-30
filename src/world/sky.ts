import * as THREE from 'three';
import { fbm, mulberry32 } from '../util.ts';

/**
 * A painted sky: deep blue at the zenith fading to a pale haze at the horizon,
 * soft drifting cumulus, and a warm sun. The haze colour doubles as the fog
 * colour, so distant hills dissolve into the sky the way they do in the reference.
 */

export type SkyMood = 'meadow' | 'sunset' | 'twilight';

export interface Lighting {
  sun: THREE.DirectionalLight;
  sunDir: THREE.Vector3;
  hemi: THREE.HemisphereLight;
  mood: SkyMood;
  /** Cycle Sunlit Meadow -> Golden Sunset -> Enchanted Twilight. */
  cycleMood(): SkyMood;
  setMood(m: SkyMood): void;
  /** Keeps the shadow frustum centred on the player. */
  follow(target: THREE.Vector3): void;
  /** Keeps the dome on the camera, drifts the clouds, and smoothly blends moods. */
  tick(camera: THREE.Camera, dt: number): void;
}

const lin = (r: number, g: number, b: number): THREE.Color => new THREE.Color().setRGB(r, g, b, THREE.SRGBColorSpace);

export const HAZE = lin(0.71, 0.82, 0.91);
const ZENITH = lin(0.20, 0.40, 0.68);
const MID = lin(0.39, 0.62, 0.84);

const SKY_VERT = /* glsl */ `
  varying vec3 vDir;
  void main() {
    vDir = normalize(position);
    vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    gl_Position = p.xyww;
  }
`;

const SKY_FRAG = /* glsl */ `
  uniform vec3 uZenith, uMid, uHaze, uSunDir, uSunTint;
  uniform float uTime, uStars, uCloudBright;
  varying vec3 vDir;
  float h21(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float n2(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(h21(i), h21(i + vec2(1, 0)), f.x), mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), f.x), f.y);
  }
  float fbm(vec2 p) {
    float s = 0.0, a = 0.5;
    for (int i = 0; i < 5; i++) { s += a * n2(p); p = p * 2.03 + vec2(1.7, 9.2); a *= 0.5; }
    return s;
  }
  void main() {
    vec3 d = normalize(vDir);
    float y = d.y;
    vec3 col = mix(uHaze, uMid, smoothstep(0.0, 0.28, y));
    col = mix(col, uZenith, smoothstep(0.22, 0.95, y));
    float sd = max(dot(d, uSunDir), 0.0);
    col += uSunTint * (pow(sd, 6.0) * 0.24 + pow(sd, 64.0) * 0.45);
    col += (uSunTint * 1.65) * smoothstep(0.9992, 0.9997, sd);

    // Twinkling stars in Enchanted Twilight!
    if (uStars > 0.01 && y > 0.05) {
      vec2 suv = d.xz / (y + 0.35) * 85.0;
      vec2 cell = floor(suv);
      float rnd = h21(cell);
      if (rnd > 0.965) {
        vec2 f = fract(suv) - 0.5;
        float dist = length(f);
        float twinkle = 0.55 + 0.45 * sin(uTime * (2.5 + rnd * 4.0) + rnd * 60.0);
        float star = smoothstep(0.22, 0.03, dist) * twinkle * smoothstep(0.05, 0.35, y) * uStars;
        col += vec3(0.95, 0.94, 1.35) * star * 1.4;
      }
    }

    // Cumulus on a plane above the valley.
    if (y > 0.0) {
      vec2 uv = d.xz / (y + 0.12) * 1.15 + vec2(uTime * 0.004, uTime * 0.0015);
      float base = fbm(uv * 1.1);
      float detail = fbm(uv * 4.3 + 3.1);
      float n = base * 0.78 + detail * 0.32;
      float cover = smoothstep(0.56, 0.78, n);
      vec2 toSun = normalize(uSunDir.xz + 1e-4) * 0.05;
      float lit = clamp((n - (fbm((uv + toSun) * 1.1) * 0.78 + detail * 0.32)) * 6.0 + 0.6, 0.0, 1.0);
      vec3 cloudShadow = mix(vec3(0.18, 0.16, 0.34), vec3(0.72, 0.78, 0.9), uCloudBright);
      vec3 cloudLit = mix(vec3(0.42, 0.38, 0.66), uSunTint * 1.24, uCloudBright);
      vec3 cloud = mix(cloudShadow, cloudLit, lit);
      float fade = smoothstep(0.02, 0.22, y);
      col = mix(col, cloud, cover * fade * 0.92);
      col = mix(col, uHaze, (1.0 - smoothstep(0.0, 0.12, y)) * 0.5);
    } else {
      col = uHaze;
    }
    gl_FragColor = vec4(col, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

function skyDome(sunDir: THREE.Vector3): THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial> {
  const mat = new THREE.ShaderMaterial({
    vertexShader: SKY_VERT,
    fragmentShader: SKY_FRAG,
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      uZenith: { value: ZENITH.clone() },
      uMid: { value: MID.clone() },
      uHaze: { value: HAZE.clone() },
      uSunDir: { value: sunDir.clone() },
      uSunTint: { value: new THREE.Color(1.0, 0.88, 0.62) },
      uTime: { value: 0 },
      uStars: { value: 0 },
      uCloudBright: { value: 1 },
    },
  });
  const m = new THREE.Mesh(new THREE.SphereGeometry(1000, 48, 24), mat);
  m.frustumCulled = false;
  m.renderOrder = -10;
  return m;
}

/** A ring of far mountains, pre-hazed so they read as pale blue silhouettes. */
function mountains(sunDir: THREE.Vector3, distant: boolean): THREE.Mesh {
  const segA = 384, segR = 16;
  const pos: number[] = [], col: number[] = [], idx: number[] = [];
  const rand = mulberry32(distant ? 17 : 5);
  const phase = rand() * 100;
  const rock = lin(0.36, 0.48, 0.62), green = lin(0.32, 0.5, 0.42), snow = lin(0.95, 0.97, 1);
  const c = new THREE.Color(), n = new THREE.Vector3();
  const heightAt = (a: number, t: number): number => {
    const broad = Math.pow(fbm(Math.cos(a) * 2.4 + phase, Math.sin(a) * 2.4, 3) * 0.5 + 0.5, 1.4);
    const crags = fbm(Math.cos(a) * 12 + t * 1.3, Math.sin(a) * 12 + phase, 4);
    const range = (distant ? 116 : 48) + broad * 134 + crags * (distant ? 58 : 33);
    return Math.max(0, range * Math.sin(Math.PI * Math.pow(t, 0.8)) - 10);
  };
  for (let j = 0; j <= segR; j++) {
    const t = j / segR;
    const r = (distant ? 675 : 360) + t * 220;
    for (let i = 0; i <= segA; i++) {
      const a = (i / segA) * Math.PI * 2;
      const h = heightAt(a, t);
      pos.push(Math.cos(a) * r, h - 20, Math.sin(a) * r);
      // Fake lighting from the slope towards the sun.
      const dh = heightAt(a + 0.01, t) - heightAt(a - 0.01, t), dr = heightAt(a, Math.min(1, t + 0.05)) - heightAt(a, Math.max(0, t - 0.05));
      n.set(-Math.cos(a) * dr / 22 + Math.sin(a) * dh / (r * 0.02), 1, -Math.sin(a) * dr / 22 - Math.cos(a) * dh / (r * 0.02)).normalize();
      const shade = 0.75 + 0.35 * Math.max(0, n.dot(sunDir));
      c.copy(green).lerp(rock, Math.min(1, h / 110)).lerp(snow, THREE.MathUtils.smoothstep(h, 155, 207) * (distant ? 0.8 : 0.19)).multiplyScalar(shade);
      // Aerial perspective: the farther ring, the more haze.
      c.lerp(HAZE, (distant ? 0.68 : 0.44) + 0.13 * t);
      col.push(c.r, c.g, c.b);
    }
  }
  const row = segA + 1;
  for (let j = 0; j < segR; j++) for (let i = 0; i < segA; i++) {
    const a = j * row + i;
    idx.push(a, a + 1, a + row, a + 1, a + row + 1, a + row);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, fog: false }));
  m.frustumCulled = false;
  m.name = distant ? 'high peaks' : 'foothills';
  return m;
}

export function setupSky(scene: THREE.Scene, renderer: THREE.WebGLRenderer): Lighting {
  const sunDir = new THREE.Vector3().setFromSphericalCoords(1, THREE.MathUtils.degToRad(90 - 36), THREE.MathUtils.degToRad(-62));
  const sky = skyDome(sunDir);
  scene.add(sky);
  const range = new THREE.Group();
  const foothills = mountains(sunDir, false);
  const highPeaks = mountains(sunDir, true);
  range.add(foothills, highPeaks);
  scene.add(range);
  const mtnMats = [foothills.material as THREE.MeshBasicMaterial, highPeaks.material as THREE.MeshBasicMaterial];

  // Image-based light from the sky itself.
  const envScene = new THREE.Scene();
  envScene.add(skyDome(sunDir));
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(envScene, 0.04).texture;
  scene.environmentIntensity = 0.48;
  pmrem.dispose();

  scene.fog = new THREE.FogExp2(HAZE.clone(), 0.0052);

  const hemi = new THREE.HemisphereLight(lin(0.72, 0.85, 1), lin(0.41, 0.49, 0.34), 1.9);
  scene.add(hemi);

  const sun = new THREE.DirectionalLight(lin(1, 0.94, 0.81), 3.05);
  sun.castShadow = true;
  sun.shadow.mapSize.set(4096, 4096);
  const cam = sun.shadow.camera;
  cam.left = -70; cam.right = 70; cam.top = 70; cam.bottom = -70; cam.near = 1; cam.far = 320;
  cam.updateProjectionMatrix();
  sun.shadow.bias = -0.0005;
  sun.shadow.normalBias = 0.05;
  sun.shadow.radius = 3;
  sun.shadow.intensity = 0.75;
  scene.add(sun, sun.target);

  const MOODS: Record<SkyMood, {
    zenith: THREE.Color; mid: THREE.Color; haze: THREE.Color; sunTint: THREE.Color; mtnTint: THREE.Color;
    sunCol: THREE.Color; sunInt: number; hemiSky: THREE.Color; hemiGround: THREE.Color; hemiInt: number;
    sunElev: number; sunAz: number; stars: number; cloudBright: number; fogDensity: number;
  }> = {
    meadow: {
      zenith: ZENITH, mid: MID, haze: HAZE, sunTint: new THREE.Color(1.0, 0.88, 0.62), mtnTint: new THREE.Color(1, 1, 1),
      sunCol: lin(1, 0.94, 0.81), sunInt: 3.05, hemiSky: lin(0.72, 0.85, 1), hemiGround: lin(0.41, 0.49, 0.34), hemiInt: 1.9,
      sunElev: 36, sunAz: -62, stars: 0, cloudBright: 1.0, fogDensity: 0.0052,
    },
    sunset: {
      zenith: lin(0.16, 0.20, 0.46), mid: lin(0.72, 0.38, 0.40), haze: lin(0.96, 0.64, 0.42), sunTint: new THREE.Color(1.25, 0.62, 0.25), mtnTint: lin(0.92, 0.58, 0.48),
      sunCol: lin(1.0, 0.66, 0.38), sunInt: 2.9, hemiSky: lin(0.88, 0.56, 0.62), hemiGround: lin(0.36, 0.24, 0.20), hemiInt: 1.55,
      sunElev: 13, sunAz: -35, stars: 0.22, cloudBright: 0.9, fogDensity: 0.0062,
    },
    twilight: {
      zenith: lin(0.03, 0.04, 0.14), mid: lin(0.08, 0.11, 0.28), haze: lin(0.14, 0.16, 0.32), sunTint: new THREE.Color(0.62, 0.72, 1.1), mtnTint: lin(0.18, 0.21, 0.38),
      sunCol: lin(0.62, 0.76, 1.0), sunInt: 1.35, hemiSky: lin(0.30, 0.38, 0.68), hemiGround: lin(0.12, 0.16, 0.20), hemiInt: 1.05,
      sunElev: 28, sunAz: 48, stars: 1.0, cloudBright: 0.18, fogDensity: 0.0068,
    },
  };
  const ORDER: SkyMood[] = ['meadow', 'sunset', 'twilight'];
  let currentMood: SkyMood = 'meadow';
  const targetSunDir = sunDir.clone();

  const texel = 140 / 4096;
  let t = 0;
  const lighting: Lighting = {
    sun,
    sunDir,
    hemi,
    get mood() { return currentMood; },
    setMood(m) {
      currentMood = m;
      const cfg = MOODS[m];
      targetSunDir.setFromSphericalCoords(1, THREE.MathUtils.degToRad(90 - cfg.sunElev), THREE.MathUtils.degToRad(cfg.sunAz));
    },
    cycleMood() {
      const next = ORDER[(ORDER.indexOf(currentMood) + 1) % ORDER.length]!;
      this.setMood(next);
      return next;
    },
    follow(target) {
      const x = Math.round(target.x / texel) * texel, z = Math.round(target.z / texel) * texel;
      sun.target.position.set(x, target.y, z);
      sun.position.set(x + sunDir.x * 150, target.y + sunDir.y * 150, z + sunDir.z * 150);
    },
    tick(camera, dt) {
      t += dt;
      const cfg = MOODS[currentMood];
      const k = 1 - Math.exp(-3.2 * dt);
      const u = sky.material.uniforms;
      (u['uZenith']!.value as THREE.Color).lerp(cfg.zenith, k);
      (u['uMid']!.value as THREE.Color).lerp(cfg.mid, k);
      (u['uHaze']!.value as THREE.Color).lerp(cfg.haze, k);
      (u['uSunTint']!.value as THREE.Color).lerp(cfg.sunTint, k);
      u['uStars']!.value += (cfg.stars - (u['uStars']!.value as number)) * k;
      u['uCloudBright']!.value += (cfg.cloudBright - (u['uCloudBright']!.value as number)) * k;
      sunDir.lerp(targetSunDir, k).normalize();
      (u['uSunDir']!.value as THREE.Vector3).copy(sunDir);
      sun.color.lerp(cfg.sunCol, k);
      sun.intensity += (cfg.sunInt - sun.intensity) * k;
      hemi.color.lerp(cfg.hemiSky, k);
      hemi.groundColor.lerp(cfg.hemiGround, k);
      hemi.intensity += (cfg.hemiInt - hemi.intensity) * k;
      for (const mm of mtnMats) mm.color.lerp(cfg.mtnTint, k);
      if (scene.fog instanceof THREE.FogExp2) {
        scene.fog.color.lerp(cfg.haze, k);
        scene.fog.density += (cfg.fogDensity - scene.fog.density) * k;
      }
      sky.position.copy(camera.position);
      range.position.set(camera.position.x * 0.9, 0, camera.position.z * 0.9);
      u['uTime']!.value = t;
    },
  };
  return lighting;
}
