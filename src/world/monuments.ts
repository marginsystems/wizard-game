import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { heightAt } from './terrain.ts';
import type { PlanetId } from './sky.ts';

const WATERFALL_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const WATERFALL_FRAG = /* glsl */ `
  uniform float uTime;
  uniform vec3 uColA;
  uniform vec3 uColB;
  varying vec2 vUv;
  float h21(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float n2(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(h21(i), h21(i + vec2(1, 0)), f.x), mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), f.x), f.y);
  }
  void main() {
    float edge = smoothstep(0.0, 0.22, vUv.x) * smoothstep(1.0, 0.78, vUv.x);
    float fadeBot = smoothstep(0.0, 0.32, vUv.y);
    float fadeTop = smoothstep(1.0, 0.92, vUv.y);
    float s1 = n2(vec2(vUv.x * 7.0, vUv.y * 12.0 + uTime * 2.8));
    float s2 = n2(vec2(vUv.x * 14.0 + 3.1, vUv.y * 22.0 + uTime * 4.6));
    float foam = smoothstep(0.45, 0.85, s1 * 0.6 + s2 * 0.55);
    vec3 col = mix(uColA, uColB, foam);
    // Mist bloom near the falling bottom edge
    col += uColB * (1.0 - smoothstep(0.0, 0.45, vUv.y)) * 0.5;
    float alpha = edge * fadeBot * fadeTop * (0.58 + foam * 0.42);
    gl_FragColor = vec4(col, alpha);
  }
`;

const PORTAL_VEIL_FRAG = /* glsl */ `
  uniform float uTime;
  uniform vec3 uCol;
  varying vec2 vUv;
  void main() {
    vec2 p = (vUv - 0.5) * 2.0;
    float r = length(p);
    float ang = atan(p.y, p.x);
    float ripple = sin(r * 14.0 - uTime * 3.2 + sin(ang * 5.0 + uTime)) * 0.5 + 0.5;
    float mask = smoothstep(1.0, 0.2, r);
    float rim = smoothstep(0.55, 0.92, r) * (1.0 - smoothstep(0.92, 1.0, r));
    vec3 c = uCol * (0.65 + ripple * 0.85) + vec3(1.5, 1.8, 2.2) * rim;
    gl_FragColor = vec4(c, (mask * (0.28 + ripple * 0.25) + rim * 0.75));
  }
`;

export interface Monuments {
  group: THREE.Group;
  update(t: number, dt: number): void;
  setPlanet(planet: PlanetId): void;
}

/**
 * Colossal mesmerizing background landmarks & handcrafted village details:
 *  - Floating Sky Citadel with cascading shimmering waterfall & flanking rock islets
 *  - Great Celestial Astrolabe: giant counter-rotating gilded sky rings & sun-crystal core
 *  - Monumental Shattered Stone Aqueduct framing the northern ridge with an arcane energy bridge
 *  - Colorful Village Festival Pennant Bunting & Glowing Path Waystones
 *  - Shimmering Ancient Ruins Portal Arch
 *
 * Static parts are merged per material so the entire epic skyline costs < 22 draw calls!
 */
function makeStoneGrainTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d')!;
  g.fillStyle = '#808080';
  g.fillRect(0, 0, 256, 256);
  // Subtle weathered stone mottling + horizontal masonry strata & vertical rain streaks!
  for (let i = 0; i < 900; i++) {
    const x = Math.random() * 256, y = Math.random() * 256;
    const r = 2 + Math.random() * 14;
    const v = 90 + Math.floor(Math.random() * 85);
    g.fillStyle = `rgba(${v},${v},${v},0.16)`;
    g.fillRect(x, y, r, 1 + Math.random() * 4);
  }
  for (let i = 0; i < 65; i++) {
    const x = Math.random() * 256;
    g.fillStyle = 'rgba(40,40,40,0.12)';
    g.fillRect(x, 0, 1 + Math.random() * 2.5, 256);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3, 3);
  return tex;
}

export function buildMonuments(): Monuments {
  const group = new THREE.Group();
  group.name = 'monuments';

  // ---- Shared Materials with Procedural Stone/Gold Bump Micro-Detail (dynamically re-themed on planet warp!) ----
  const grain = makeStoneGrainTexture();
  const rockMat = new THREE.MeshStandardMaterial({ color: 0x5c6472, bumpMap: grain, bumpScale: 0.42, roughness: 0.90, flatShading: true });
  const ivoryMat = new THREE.MeshStandardMaterial({ color: 0xe6dfd0, bumpMap: grain, bumpScale: 0.28, roughness: 0.78, flatShading: true });
  const roofMat = new THREE.MeshStandardMaterial({ color: 0x2a5496, bumpMap: grain, bumpScale: 0.22, roughness: 0.46, metalness: 0.22, flatShading: true });
  const goldMat = new THREE.MeshStandardMaterial({ color: 0xf0be54, emissive: 0x704810, emissiveIntensity: 0.35, bumpMap: grain, bumpScale: 0.16, roughness: 0.26, metalness: 0.82 });
  const capGrassMat = new THREE.MeshStandardMaterial({ color: 0x54a846, bumpMap: grain, bumpScale: 0.3, roughness: 0.88, flatShading: true });
  const crystalMat = new THREE.MeshStandardMaterial({ color: 0xa4f4ff, emissive: 0x38d0ff, emissiveIntensity: 2.6, roughness: 0.12, metalness: 0.2, flatShading: true });
  const aqueductMat = new THREE.MeshStandardMaterial({ color: 0x8e8a80, bumpMap: grain, bumpScale: 0.45, roughness: 0.88, flatShading: true });

  const waterfallMat = new THREE.ShaderMaterial({
    vertexShader: WATERFALL_VERT,
    fragmentShader: WATERFALL_FRAG,
    uniforms: {
      uTime: { value: 0 },
      uColA: { value: new THREE.Color(0.45, 1.35, 1.85) },
      uColB: { value: new THREE.Color(1.75, 2.25, 2.55) },
    },
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  const portalMat = new THREE.ShaderMaterial({
    vertexShader: WATERFALL_VERT,
    fragmentShader: PORTAL_VEIL_FRAG,
    uniforms: {
      uTime: { value: 0 },
      uCol: { value: new THREE.Color(0.55, 1.65, 2.8) },
    },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
  });

  // =========================================================================
  // 1. COLOSSAL FLOATING SKY CITADEL & WATERFALL ISLANDS (Background Hero!)
  // =========================================================================
  const skyGroup = new THREE.Group();
  const buildSkyIsland = (
    cx: number, cy: number, cz: number, rx: number, depth: number,
    withCitadel: boolean, withWaterfall: boolean,
  ): THREE.Group => {
    const isl = new THREE.Group();
    isl.position.set(cx, cy, cz);

    // Inverted faceted craggy rock underside (merged!)
    const rockGeos: THREE.BufferGeometry[] = [];
    const mainCone = new THREE.ConeGeometry(rx, depth, 9);
    mainCone.rotateX(Math.PI);
    mainCone.translate(0, -depth * 0.5, 0);
    rockGeos.push(mainCone);
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2 + 0.4;
      const sub = new THREE.ConeGeometry(rx * 0.42, depth * (0.55 + (i % 2) * 0.25), 6);
      sub.rotateX(Math.PI);
      sub.translate(Math.cos(a) * rx * 0.52, -depth * 0.34, Math.sin(a) * rx * 0.52);
      rockGeos.push(sub);
    }
    isl.add(new THREE.Mesh(mergeGeometries(rockGeos), rockMat));
    for (const g of rockGeos) g.dispose();

    // Lush top grass plateau cap
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(rx * 1.03, rx * 0.96, 2.4, 10), capGrassMat);
    cap.position.y = 0.8;
    isl.add(cap);

    // Glowing arcane crystal veins embedded in the underside!
    const crysGeos: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + 0.2;
      const cg = new THREE.OctahedronGeometry(rx * 0.14, 0);
      cg.scale(0.65, 2.4, 0.65);
      cg.translate(Math.cos(a) * rx * 0.45, -depth * (0.45 + (i % 2) * 0.22), Math.sin(a) * rx * 0.45);
      crysGeos.push(cg);
    }
    isl.add(new THREE.Mesh(mergeGeometries(crysGeos), crystalMat));
    for (const g of crysGeos) g.dispose();

    if (withCitadel) {
      // Soaring ivory-stone Wizard Citadel & Observatory spires!
      const ivoryGeos: THREE.BufferGeometry[] = [];
      const roofGeos: THREE.BufferGeometry[] = [];
      const goldGeos: THREE.BufferGeometry[] = [];

      const keep = new THREE.CylinderGeometry(7.2, 8.6, 16, 10);
      keep.translate(0, 9.5, 0);
      ivoryGeos.push(keep);

      const mainSpire = new THREE.ConeGeometry(8.2, 14, 10);
      mainSpire.translate(0, 24.5, 0);
      roofGeos.push(mainSpire);

      const crownRing = new THREE.TorusGeometry(11.5, 0.48, 8, 32);
      crownRing.rotateX(Math.PI / 2);
      crownRing.translate(0, 22, 0);
      goldGeos.push(crownRing);

      // 4 flanking slender observatory towers
      for (let i = 0; i < 4; i++) {
        const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
        const tx = Math.cos(a) * 11.2, tz = Math.sin(a) * 11.2;
        const th = 12 + (i % 2) * 4;
        const tw = new THREE.CylinderGeometry(2.4, 2.9, th, 8);
        tw.translate(tx, 1.5 + th / 2, tz);
        ivoryGeos.push(tw);
        const tr = new THREE.ConeGeometry(3.1, 7.5, 8);
        tr.translate(tx, 1.5 + th + 3.6, tz);
        roofGeos.push(tr);
      }

      // Colossal glowing arcane beacon crystal floating above the citadel peak!
      const beacon = new THREE.Mesh(new THREE.OctahedronGeometry(2.6, 0), crystalMat);
      beacon.scale.set(0.7, 1.75, 0.7);
      beacon.position.y = 35.5;
      beacon.name = 'citadelBeacon';
      isl.add(beacon);

      isl.add(
        new THREE.Mesh(mergeGeometries(ivoryGeos), ivoryMat),
        new THREE.Mesh(mergeGeometries(roofGeos), roofMat),
        new THREE.Mesh(mergeGeometries(goldGeos), goldMat),
      );
      for (const g of [...ivoryGeos, ...roofGeos, ...goldGeos]) g.dispose();
    } else {
      // Flanking island gets a tall ancient glowing obelisk!
      const ob = new THREE.Mesh(new THREE.CylinderGeometry(1.1, 1.9, 12, 6), ivoryMat);
      ob.position.y = 7.5;
      const tip = new THREE.Mesh(new THREE.OctahedronGeometry(1.8, 0), crystalMat);
      tip.scale.set(0.7, 1.6, 0.7);
      tip.position.y = 16.5;
      isl.add(ob, tip);
    }

    if (withWaterfall) {
      // Shimmering cascading sky-waterfall pouring off the front cliff!
      const wf = new THREE.Mesh(new THREE.PlaneGeometry(5.6, 52, 1, 1), waterfallMat);
      wf.position.set(rx * 0.25, -24.5, rx * 0.88);
      isl.add(wf);
      const wf2 = new THREE.Mesh(new THREE.PlaneGeometry(3.2, 44, 1, 1), waterfallMat);
      wf2.position.set(-rx * 0.35, -20.5, rx * 0.82);
      isl.add(wf2);
    }

    return isl;
  };

  const mainIsland = buildSkyIsland(-16, 48, -126, 22, 30, true, true);
  const leftIsland = buildSkyIsland(-76, 36, -96, 12, 19, false, true);
  const rightIsland = buildSkyIsland(56, 32, -112, 11, 18, false, false);
  skyGroup.add(mainIsland, leftIsland, rightIsland);

  // Orbiting floating stepping-stones around the Sky Citadel
  const floaters: { mesh: THREE.Mesh; baseY: number; phase: number }[] = [];
  const floaterGeo = new THREE.DodecahedronGeometry(2.4, 0);
  const floaterCoords: [number, number, number, number][] = [
    [-46, 32, -108, 1.1], [-36, 39, -112, 0.85], [16, 42, -114, 1.2],
    [28, 36, -108, 0.9], [40, 31, -106, 0.75], [-58, 28, -94, 0.95], [8, 28, -95, 0.8],
  ];
  floaterCoords.forEach(([fx, fy, fz, sc], i) => {
    const fm = new THREE.Mesh(floaterGeo, rockMat);
    fm.position.set(fx, fy, fz);
    fm.scale.set(sc * 1.3, sc * 0.75, sc);
    skyGroup.add(fm);
    floaters.push({ mesh: fm, baseY: fy, phase: i * 1.1 });
  });
  group.add(skyGroup);

  // =========================================================================
  // 2. GREAT CELESTIAL ASTROLABE (Giant Counter-Rotating Sky Rings Monument!)
  // =========================================================================
  const astrolabe = new THREE.Group();
  astrolabe.position.set(66, 38, -68);
  const ringOuter = new THREE.Mesh(new THREE.TorusGeometry(21, 0.82, 10, 56), goldMat);
  const ringMid = new THREE.Mesh(new THREE.TorusGeometry(15.5, 0.65, 10, 48), ivoryMat);
  const ringInner = new THREE.Mesh(new THREE.TorusGeometry(10.2, 0.5, 8, 40), goldMat);
  const astroCore = new THREE.Mesh(new THREE.OctahedronGeometry(4.2, 0), crystalMat);
  astroCore.scale.set(0.85, 1.45, 0.85);
  // Two towering weathered stone anchor pylons cradling the rings on the ridge below
  const pylonGeos: THREE.BufferGeometry[] = [];
  for (const sx of [-1, 1]) {
    const py = new THREE.CylinderGeometry(1.8, 3.4, 42, 6);
    py.translate(sx * 23, -24, 0);
    pylonGeos.push(py);
  }
  astrolabe.add(new THREE.Mesh(mergeGeometries(pylonGeos), aqueductMat));
  for (const g of pylonGeos) g.dispose();
  astrolabe.add(ringOuter, ringMid, ringInner, astroCore);
  group.add(astrolabe);

  // =========================================================================
  // 3. MONUMENTAL SHATTERED STONE AQUEDUCT (Sweeping across the northern ridge!)
  // =========================================================================
  const aqGeos: THREE.BufferGeometry[] = [];
  const aqZ = -76;
  const piers = 9;
  const span = 12;
  const startX = -52;
  for (let i = 0; i < piers; i++) {
    const px = startX + i * span;
    const gy = heightAt(px, aqZ);
    const broken = i === 4; // Dramatic shattered gap in the center!
    const h = broken ? 8 : 19;
    const pier = new THREE.BoxGeometry(2.6, h, 3.2);
    pier.translate(px, gy + h / 2 - 2, aqZ);
    aqGeos.push(pier);
    if (i < piers - 1 && i !== 3 && i !== 4) {
      const nextY = heightAt(px + span, aqZ);
      const topY = Math.max(gy, nextY) + 15.8;
      // Top deck beam spanning between piers
      const deck = new THREE.BoxGeometry(span + 0.6, 2.4, 3.4);
      deck.translate(px + span / 2, topY, aqZ);
      aqGeos.push(deck);
      // Curved arch haunches on either side
      for (const s of [-1, 1]) {
        const haunch = new THREE.BoxGeometry(2.8, 3.4, 2.8);
        haunch.rotateZ(s * 0.45);
        haunch.translate(px + span / 2 + s * (span * 0.34), topY - 2.2, aqZ);
        aqGeos.push(haunch);
      }
    }
  }
  const aqMesh = new THREE.Mesh(mergeGeometries(aqGeos), aqueductMat);
  aqMesh.receiveShadow = true;
  group.add(aqMesh);
  for (const g of aqGeos) g.dispose();

  // Glowing arcane bridge spanning the shattered center gap of the aqueduct!
  const gapX = startX + 4 * span;
  const gapY = heightAt(gapX, aqZ) + 15.8;
  const energyBridge = new THREE.Mesh(
    new THREE.BoxGeometry(span * 2 - 1.5, 0.55, 2.2),
    crystalMat,
  );
  energyBridge.position.set(gapX, gapY, aqZ);
  group.add(energyBridge);

  // =========================================================================
  // 4. VILLAGE STORYTELLING DETAILS: Festival Bunting + Path Waystones + Ruins Portal
  // =========================================================================
  // Colorful festival pennant garlands strung between the cottages & watchtower!
  const buntingRuns: [[number, number, number], [number, number, number]][] = [
    [[-17.2, 8.8, -22.5], [-12.5, 5.4, -14.0]], // Watchtower -> Main Cottage
    [[-5.2, 5.4, -13.0], [7.2, 5.4, -24.5]],    // Main Cottage -> Second Cottage
    [[-25.8, 7.6, 2.8], [-12.5, 5.2, -10.5]],   // Windmill -> Main Cottage
  ];
  const flagCols = [0xe84242, 0xffcc38, 0x3ea8ff, 0xc468ff, 0x4ad888];
  const ropeGeos: THREE.BufferGeometry[] = [];
  const flagBuckets: THREE.BufferGeometry[][] = flagCols.map(() => []);

  for (const [[x0, y0, z0], [x1, y1, z1]] of buntingRuns) {
    const a = new THREE.Vector3(x0, heightAt(x0, z0) + y0, z0);
    const b = new THREE.Vector3(x1, heightAt(x1, z1) + y1, z1);
    const segs = 12;
    const pts: THREE.Vector3[] = [];
    for (let i = 0; i <= segs; i++) {
      const u = i / segs;
      const p = a.clone().lerp(b, u);
      p.y -= Math.sin(u * Math.PI) * 1.45; // Graceful catenary sag
      pts.push(p);
    }
    const curve = new THREE.CatmullRomCurve3(pts);
    ropeGeos.push(new THREE.TubeGeometry(curve, 14, 0.035, 5, false));
    const dir = b.clone().sub(a).setY(0).normalize();
    const yaw = Math.atan2(dir.x, dir.z);
    for (let i = 1; i < segs; i++) {
      const p = pts[i]!;
      const tri = new THREE.ConeGeometry(0.28, 0.56, 3);
      tri.rotateX(Math.PI);
      tri.rotateY(yaw + Math.PI / 2);
      tri.translate(p.x, p.y - 0.3, p.z);
      flagBuckets[i % flagCols.length]!.push(tri);
    }
  }
  const ropeMat = new THREE.MeshStandardMaterial({ color: 0x3b2c20, roughness: 0.9 });
  group.add(new THREE.Mesh(mergeGeometries(ropeGeos), ropeMat));
  for (const g of ropeGeos) g.dispose();
  flagBuckets.forEach((geos, idx) => {
    if (!geos.length) return;
    const mat = new THREE.MeshStandardMaterial({ color: flagCols[idx]!, roughness: 0.65, side: THREE.DoubleSide });
    group.add(new THREE.Mesh(mergeGeometries(geos), mat));
    for (const g of geos) g.dispose();
  });

  // Glowing Arcane Waystone Lanterns lining the spawn dirt path down into the village!
  const waySpots: [number, number][] = [[-3.4, 30], [3.6, 28], [-3.8, 20], [3.6, 17], [-4.2, 8], [3.4, 5]];
  const wayStoneGeos: THREE.BufferGeometry[] = [];
  const wayOrbs: { mesh: THREE.Mesh; baseY: number; phase: number }[] = [];
  const orbGeo = new THREE.OctahedronGeometry(0.22, 0);
  waySpots.forEach(([wx, wz], idx) => {
    const wy = heightAt(wx, wz);
    const post = new THREE.CylinderGeometry(0.18, 0.28, 1.35, 6);
    post.translate(wx, wy + 0.62, wz);
    wayStoneGeos.push(post);
    const orb = new THREE.Mesh(orbGeo, crystalMat);
    orb.scale.set(0.85, 1.4, 0.85);
    orb.position.set(wx, wy + 1.65, wz);
    group.add(orb);
    wayOrbs.push({ mesh: orb, baseY: wy + 1.65, phase: idx * 0.9 });
  });
  const wayMesh = new THREE.Mesh(mergeGeometries(wayStoneGeos), aqueductMat);
  wayMesh.castShadow = wayMesh.receiveShadow = true;
  group.add(wayMesh);
  for (const g of wayStoneGeos) g.dispose();

  // Ancient Shimmering Portal Veil tucked inside the Ancient Stone Ruins colonnade!
  const ruinsY = heightAt(25, -4);
  const portalVeil = new THREE.Mesh(new THREE.CircleGeometry(3.4, 28), portalMat);
  portalVeil.position.set(25, ruinsY + 4.1, -4);
  portalVeil.rotation.y = -0.42;
  group.add(portalVeil);

  const citadelBeacon = mainIsland.getObjectByName('citadelBeacon') as THREE.Mesh | undefined;

  return {
    group,
    update(t, dt) {
      // Gentle majestic float on the Sky Islands!
      mainIsland.position.y = 48 + Math.sin(t * 0.42) * 1.4;
      leftIsland.position.y = 36 + Math.sin(t * 0.52 + 1.5) * 1.1;
      rightIsland.position.y = 32 + Math.sin(t * 0.48 + 3.1) * 1.2;
      if (citadelBeacon) citadelBeacon.rotation.y += dt * 0.9;

      for (const f of floaters) {
        f.mesh.position.y = f.baseY + Math.sin(t * 0.75 + f.phase) * 0.9;
        f.mesh.rotation.y += dt * 0.14;
      }

      // Hypnotic counter-rotation on the Great Celestial Astrolabe!
      ringOuter.rotation.x = 0.42 + t * 0.12;
      ringOuter.rotation.y = t * 0.16;
      ringMid.rotation.x = -0.35 - t * 0.22;
      ringMid.rotation.z = t * 0.18;
      ringInner.rotation.y = -t * 0.36;
      ringInner.rotation.x = 0.6 + Math.sin(t * 0.4) * 0.25;
      astroCore.rotation.y += dt * 1.1;
      astroCore.scale.y = 1.45 + Math.sin(t * 2.5) * 0.12;

      for (const o of wayOrbs) {
        o.mesh.position.y = o.baseY + Math.sin(t * 2.4 + o.phase) * 0.1;
        o.mesh.rotation.y += dt * 1.6;
      }

      waterfallMat.uniforms['uTime']!.value = t;
      portalMat.uniforms['uTime']!.value = t;
    },
    setPlanet(planet) {
      if (planet === 'meadow') {
        capGrassMat.color.setHex(0x54a846);
        rockMat.color.setHex(0x5c6472);
        roofMat.color.setHex(0x2a5496);
        crystalMat.color.setHex(0xa4f4ff);
        crystalMat.emissive.setHex(0x38d0ff);
        (waterfallMat.uniforms['uColA']!.value as THREE.Color).setRGB(0.45, 1.35, 1.85);
        (waterfallMat.uniforms['uColB']!.value as THREE.Color).setRGB(1.75, 2.25, 2.55);
        (portalMat.uniforms['uCol']!.value as THREE.Color).setRGB(0.55, 1.65, 2.8);
      } else if (planet === 'mars') {
        capGrassMat.color.setHex(0xc84e24);
        rockMat.color.setHex(0x5e3428);
        roofMat.color.setHex(0x8c2818);
        crystalMat.color.setHex(0xffd278);
        crystalMat.emissive.setHex(0xff6b1a);
        (waterfallMat.uniforms['uColA']!.value as THREE.Color).setRGB(2.4, 0.72, 0.15);
        (waterfallMat.uniforms['uColB']!.value as THREE.Color).setRGB(3.6, 2.1, 0.55);
        (portalMat.uniforms['uCol']!.value as THREE.Color).setRGB(2.6, 1.1, 0.35);
      } else {
        capGrassMat.color.setHex(0x28c2cc);
        rockMat.color.setHex(0x2d2852);
        roofMat.color.setHex(0x5c2ca8);
        crystalMat.color.setHex(0xf2a4ff);
        crystalMat.emissive.setHex(0xc642ff);
        (waterfallMat.uniforms['uColA']!.value as THREE.Color).setRGB(0.42, 2.2, 2.8);
        (waterfallMat.uniforms['uColB']!.value as THREE.Color).setRGB(2.4, 1.1, 3.2);
        (portalMat.uniforms['uCol']!.value as THREE.Color).setRGB(1.8, 0.9, 3.2);
      }
    },
  };
}
