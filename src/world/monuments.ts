import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { heightAt } from './terrain.ts';
import type { PlanetId } from './sky.ts';
import { cloneSharedTexture } from '../downloads.ts';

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
    float edge = smoothstep(0.0, 0.24, vUv.x) * smoothstep(1.0, 0.76, vUv.x);
    float fadeBot = smoothstep(0.0, 0.36, vUv.y);
    float fadeTop = smoothstep(1.0, 0.90, vUv.y);
    float s1 = n2(vec2(vUv.x * 8.0, vUv.y * 14.0 + uTime * 2.8));
    float s2 = n2(vec2(vUv.x * 16.0 + 3.1, vUv.y * 26.0 + uTime * 4.8));
    float foam = smoothstep(0.46, 0.86, s1 * 0.6 + s2 * 0.55);
    vec3 col = mix(uColA, uColB, foam);
    // Delicate translucent mist veil near the bottom — never clipping into flat white!
    col += uColB * (1.0 - smoothstep(0.0, 0.42, vUv.y)) * 0.22;
    float alpha = edge * fadeBot * fadeTop * (0.44 + foam * 0.36);
    gl_FragColor = vec4(col, alpha);
  }
`;

// Deep cosmic dimensional Stargate vortex — rich galaxy abyss + swirling aurora arms + star specks (zero white blowout!)
const PORTAL_VORTEX_FRAG = /* glsl */ `
  uniform float uTime;
  uniform float uProx;
  uniform vec3 uColA;
  uniform vec3 uColB;
  varying vec2 vUv;

  float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  void main() {
    vec2 p = (vUv - 0.5) * 2.0;
    float r = length(p);
    if (r > 1.0) discard;
    float ang = atan(p.y, p.x);

    // Swirling relativistic galaxy spiral
    float spin = uTime * (1.6 + uProx * 2.8);
    float twist = ang + 4.8 * (1.0 - r) - spin;
    float arm1 = 0.5 + 0.5 * sin(twist * 3.0 + sin(r * 9.0 - uTime * 2.4));
    float arm2 = 0.5 + 0.5 * cos(twist * 5.0 - r * 12.0 + uTime * 3.2);
    float nebula = smoothstep(0.18, 0.92, arm1 * 0.62 + arm2 * 0.48);

    // Deep dimensional abyss in the center opening into distant starlight
    vec3 abyss = vec3(0.03, 0.02, 0.09);
    vec3 swirl = mix(uColA, uColB, arm2) * (0.38 + nebula * 0.72);
    float centerDepth = smoothstep(0.0, 0.52, r);
    vec3 col = mix(abyss, swirl, 0.32 + centerDepth * 0.68);

    // Twinkling stars drifting inside the dimensional window!
    vec2 starUv = vec2(ang * 3.8 + r * 2.5 - uTime * 0.35, r * 11.0 - uTime * 0.9);
    vec2 cell = floor(starUv);
    vec2 f = fract(starUv) - 0.5;
    float h = hash21(cell);
    if (h > 0.76) {
      float twinkle = 0.5 + 0.5 * sin(uTime * 5.0 + h * 40.0);
      float s = smoothstep(0.24, 0.02, length(f)) * twinkle;
      col += mix(uColB, vec3(1.0, 0.96, 0.88), 0.55) * s * 0.95;
    }

    // Crisp luminous event-horizon rim (stays richly colored, never clips solid white)
    float rim = smoothstep(0.74, 0.94, r) * (1.0 - smoothstep(0.94, 1.0, r));
    col += mix(uColA, uColB, 0.5 + 0.5 * sin(ang * 6.0 + uTime * 4.0)) * rim * (1.05 + uProx * 0.55);

    // Subtle concentric warp pulse when player steps close
    float pulse = pow(0.5 + 0.5 * sin(r * 16.0 - uTime * (4.0 + uProx * 5.0)), 4.0) * uProx;
    col += uColB * pulse * 0.35 * (1.0 - r * 0.5);

    float alpha = smoothstep(1.0, 0.88, r) * (0.86 + rim * 0.14);
    gl_FragColor = vec4(col, alpha);
  }
`;

export interface Monuments {
  group: THREE.Group;
  /** World-space center of the interactive Ancient Ruins Dimensional Stargate. */
  portalPos: THREE.Vector3;
  /** Feed player proximity (0..1) so the Stargate accelerates & pulses as you approach! */
  setPortalProximity(prox: number): void;
  update(t: number, dt: number): void;
  setPlanet(planet: PlanetId): void;
}

function makeStoneGrainTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 512;
  const g = c.getContext('2d')!;
  g.fillStyle = '#848484';
  g.fillRect(0, 0, 512, 512);
  // Carved ashlar stone block courses + weathered limestone grain & rain streaks!
  const rows = 16;
  const rh = 512 / rows;
  g.strokeStyle = 'rgba(42,42,42,0.28)';
  g.lineWidth = 2;
  for (let r = 0; r < rows; r++) {
    const y = r * rh;
    g.beginPath(); g.moveTo(0, y); g.lineTo(512, y); g.stroke();
    const cols = 8;
    const cw = 512 / cols;
    const off = (r % 2) * (cw * 0.5);
    for (let col = 0; col <= cols; col++) {
      const x = (col * cw + off) % 512;
      g.beginPath(); g.moveTo(x, y); g.lineTo(x, y + rh); g.stroke();
    }
  }
  for (let i = 0; i < 1600; i++) {
    const x = Math.random() * 512, y = Math.random() * 512;
    const w = 3 + Math.random() * 18;
    const v = 96 + Math.floor(Math.random() * 78);
    g.fillStyle = `rgba(${v},${v},${v},0.16)`;
    g.fillRect(x, y, w, 1 + Math.random() * 5);
  }
  for (let i = 0; i < 80; i++) {
    const x = Math.random() * 512;
    g.fillStyle = 'rgba(35,35,35,0.10)';
    g.fillRect(x, 0, 1 + Math.random() * 3, 512);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3, 3);
  return tex;
}

/**
 * High-detail smooth-shaded epic landmarks & interactive Ancient Dimensional Stargate:
 *  - Sculpted Ancient Rune Stargate in the Ruins (step inside to morph into a new dimension!)
 *  - High-detail Floating Sky Citadel with arched colonnades, recessed lit gothic windows,
 *    carved cornices, smooth slate spires & translucent cascading waterfalls
 *  - Great Celestial Astrolabe with counter-rotating gilded meridian rings
 *  - Roman-arched Shattered Stone Aqueduct with carved parapets & crystal energy span
 *  - Village Festival Bunting & Carved Path Waystones
 */
export function buildMonuments(): Monuments {
  const group = new THREE.Group();
  group.name = 'monuments';
  const freezeStatic = <T extends THREE.Mesh>(m: T): T => {
    m.updateMatrix();
    m.matrixAutoUpdate = false;
    return m;
  };

  const grain = makeStoneGrainTexture();
  const rockTex = cloneSharedTexture('Rocks_Diffuse', 'assets/nature/Rocks_Diffuse.webp', 3, 3);

  const rockMat = new THREE.MeshStandardMaterial({ color: 0x727a88, map: rockTex, bumpMap: grain, bumpScale: 0.45, roughness: 0.90 });
  const ivoryMat = new THREE.MeshStandardMaterial({ color: 0xe2dacb, map: grain, bumpMap: grain, bumpScale: 0.22, roughness: 0.72 });
  const roofMat = new THREE.MeshStandardMaterial({ color: 0x264b8a, bumpMap: grain, bumpScale: 0.18, roughness: 0.44, metalness: 0.24 });
  const goldMat = new THREE.MeshStandardMaterial({ color: 0xe8b64c, emissive: 0x4a2e08, emissiveIntensity: 0.24, bumpMap: grain, bumpScale: 0.12, roughness: 0.26, metalness: 0.84 });
  const capGrassMat = new THREE.MeshStandardMaterial({ color: 0x4f9f42, bumpMap: grain, bumpScale: 0.28, roughness: 0.86 });
  const windowLitMat = new THREE.MeshStandardMaterial({ color: 0xffd584, emissive: 0xffa030, emissiveIntensity: 0.85, roughness: 0.3 });
  const crystalMat = new THREE.MeshStandardMaterial({ color: 0x48c2f0, emissive: 0x1e88d8, emissiveIntensity: 1.05, roughness: 0.12, metalness: 0.28, flatShading: true });
  const aqueductMat = new THREE.MeshStandardMaterial({ color: 0x9c968a, map: grain, bumpMap: grain, bumpScale: 0.34, roughness: 0.82 });
  const darkStoneMat = new THREE.MeshStandardMaterial({ color: 0x4a4d58, map: grain, bumpMap: grain, bumpScale: 0.38, roughness: 0.84 });

  const waterfallMat = new THREE.ShaderMaterial({
    vertexShader: WATERFALL_VERT,
    fragmentShader: WATERFALL_FRAG,
    uniforms: {
      uTime: { value: 0 },
      uColA: { value: new THREE.Color(0.28, 0.70, 0.95) },
      uColB: { value: new THREE.Color(0.76, 0.96, 1.08) },
    },
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  const portalMat = new THREE.ShaderMaterial({
    vertexShader: WATERFALL_VERT,
    fragmentShader: PORTAL_VORTEX_FRAG,
    uniforms: {
      uTime: { value: 0 },
      uProx: { value: 0 },
      uColA: { value: new THREE.Color(0.14, 0.68, 1.05) },
      uColB: { value: new THREE.Color(0.58, 0.24, 1.05) },
    },
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  // =========================================================================
  // 1. HIGH-DETAIL FLOATING SKY CITADEL & WATERFALL ISLANDS
  // =========================================================================
  const skyGroup = new THREE.Group();
  const buildSkyIsland = (
    cx: number, cy: number, cz: number, rx: number, depth: number,
    withCitadel: boolean, withWaterfall: boolean,
  ): THREE.Group => {
    const isl = new THREE.Group();
    isl.position.set(cx, cy, cz);

    // Sculpted layered cliff underside with organic crags (smooth-shaded textured rock)
    const rockGeos: THREE.BufferGeometry[] = [];
    const mainCone = new THREE.ConeGeometry(rx, depth, 18, 3);
    mainCone.rotateX(Math.PI);
    mainCone.translate(0, -depth * 0.5, 0);
    rockGeos.push(mainCone);
    for (let i = 0; i < 7; i++) {
      const a = (i / 7) * Math.PI * 2 + 0.35;
      const sub = new THREE.ConeGeometry(rx * (0.34 + (i % 3) * 0.08), depth * (0.52 + (i % 2) * 0.24), 12);
      sub.rotateX(Math.PI);
      sub.translate(Math.cos(a) * rx * 0.52, -depth * 0.32, Math.sin(a) * rx * 0.52);
      rockGeos.push(sub);
    }
    isl.add(freezeStatic(new THREE.Mesh(mergeGeometries(rockGeos), rockMat)));
    for (const g of rockGeos) g.dispose();

    // Rounded bevelled emerald grass terrace
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(rx * 1.04, rx * 0.94, 2.5, 24), capGrassMat);
    cap.position.y = 0.85;
    isl.add(freezeStatic(cap));

    // Crystal anchor veins embedded in cliff underside
    const crysGeos: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + 0.2;
      const cg = new THREE.OctahedronGeometry(rx * 0.12, 0);
      cg.scale(0.65, 2.3, 0.65);
      cg.translate(Math.cos(a) * rx * 0.45, -depth * (0.45 + (i % 2) * 0.22), Math.sin(a) * rx * 0.45);
      crysGeos.push(cg);
    }
    isl.add(freezeStatic(new THREE.Mesh(mergeGeometries(crysGeos), crystalMat)));
    for (const g of crysGeos) g.dispose();

    if (withCitadel) {
      // Ornate smooth-shaded Wizard Citadel: tiered keep, carved cornice rings, arched gothic windows,
      // flying buttress arches, 4 colonnaded observatory turrets, and gilded celestial crown!
      const ivoryGeos: THREE.BufferGeometry[] = [];
      const roofGeos: THREE.BufferGeometry[] = [];
      const goldGeos: THREE.BufferGeometry[] = [];
      const winGeos: THREE.BufferGeometry[] = [];

      // Stepped grand stone foundation plinth + cylindrical upper keep (24 smooth segments!)
      const basePlinth = new THREE.CylinderGeometry(10.8, 12.2, 3.2, 24);
      basePlinth.translate(0, 3.2, 0);
      ivoryGeos.push(basePlinth);

      const keep = new THREE.CylinderGeometry(7.2, 8.6, 16.5, 24);
      keep.translate(0, 11.8, 0);
      ivoryGeos.push(keep);

      // Projecting stone cornice & upper parapet gallery ring
      const cornice1 = new THREE.CylinderGeometry(8.9, 8.2, 1.1, 24);
      cornice1.translate(0, 12.0, 0);
      ivoryGeos.push(cornice1);
      const cornice2 = new THREE.CylinderGeometry(8.3, 7.3, 1.4, 24);
      cornice2.translate(0, 20.0, 0);
      ivoryGeos.push(cornice2);

      // 8 warm-lit tall gothic windows ringing the central keep!
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2;
        const w = new THREE.BoxGeometry(1.1, 3.2, 0.6);
        w.rotateY(-a + Math.PI / 2);
        w.translate(Math.cos(a) * 7.85, 15.6, Math.sin(a) * 7.85);
        winGeos.push(w);
      }

      // Smooth conical slate spire + gilded finial mast & orbiting crown ring
      const mainSpire = new THREE.ConeGeometry(8.4, 15.5, 24);
      mainSpire.translate(0, 28.0, 0);
      roofGeos.push(mainSpire);

      const finial = new THREE.CylinderGeometry(0.18, 0.45, 5.2, 12);
      finial.translate(0, 37.5, 0);
      goldGeos.push(finial);

      const crownRing = new THREE.TorusGeometry(11.8, 0.42, 12, 48);
      crownRing.rotateX(Math.PI / 2);
      crownRing.translate(0, 24, 0);
      goldGeos.push(crownRing);

      // 4 flanking slender observatory towers with flying-buttress bridges & spire caps
      for (let i = 0; i < 4; i++) {
        const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
        const tx = Math.cos(a) * 12.0, tz = Math.sin(a) * 12.0;
        const th = 13 + (i % 2) * 4;
        const tw = new THREE.CylinderGeometry(2.3, 2.8, th, 18);
        tw.translate(tx, 2.0 + th / 2, tz);
        ivoryGeos.push(tw);
        const capRing = new THREE.CylinderGeometry(2.85, 2.35, 0.9, 18);
        capRing.translate(tx, 2.0 + th, tz);
        ivoryGeos.push(capRing);
        const tr = new THREE.ConeGeometry(3.0, 8.2, 18);
        tr.translate(tx, 2.0 + th + 4.3, tz);
        roofGeos.push(tr);
        const tBand = new THREE.TorusGeometry(2.55, 0.18, 8, 24);
        tBand.rotateX(Math.PI / 2);
        tBand.translate(tx, 2.0 + th * 0.6, tz);
        goldGeos.push(tBand);
        // Connecting flying buttress beam into main keep
        const bridge = new THREE.BoxGeometry(4.4, 1.4, 1.4);
        bridge.rotateY(-a);
        bridge.translate(Math.cos(a) * 9.5, 9.5, Math.sin(a) * 9.5);
        ivoryGeos.push(bridge);
      }

      // Floating arcane prism hovering above the golden finial
      const beacon = new THREE.Mesh(new THREE.OctahedronGeometry(2.2, 1), crystalMat);
      beacon.scale.set(0.68, 1.65, 0.68);
      beacon.position.y = 42.5;
      beacon.name = 'citadelBeacon';
      isl.add(beacon);

      isl.add(
        freezeStatic(new THREE.Mesh(mergeGeometries(ivoryGeos), ivoryMat)),
        freezeStatic(new THREE.Mesh(mergeGeometries(roofGeos), roofMat)),
        freezeStatic(new THREE.Mesh(mergeGeometries(goldGeos), goldMat)),
        freezeStatic(new THREE.Mesh(mergeGeometries(winGeos), windowLitMat)),
      );
      for (const g of [...ivoryGeos, ...roofGeos, ...goldGeos, ...winGeos]) g.dispose();
    } else {
      // Flanking sky-islet shrine obelisk with golden collar rings
      const ob = new THREE.Mesh(new THREE.CylinderGeometry(1.1, 2.0, 12.5, 16), ivoryMat);
      ob.position.y = 7.8;
      const ring = new THREE.Mesh(new THREE.TorusGeometry(2.2, 0.22, 10, 28), goldMat);
      ring.rotation.x = Math.PI / 2;
      ring.position.y = 12.2;
      const tip = new THREE.Mesh(new THREE.OctahedronGeometry(1.6, 1), crystalMat);
      tip.scale.set(0.68, 1.55, 0.68);
      tip.position.y = 16.8;
      isl.add(freezeStatic(ob), freezeStatic(ring), freezeStatic(tip));
    }

    if (withWaterfall) {
      const wf = new THREE.Mesh(new THREE.PlaneGeometry(5.2, 52, 1, 1), waterfallMat);
      wf.position.set(rx * 0.24, -24.5, rx * 0.88);
      isl.add(freezeStatic(wf));
      const wf2 = new THREE.Mesh(new THREE.PlaneGeometry(2.8, 42, 1, 1), waterfallMat);
      wf2.position.set(-rx * 0.34, -19.5, rx * 0.82);
      isl.add(freezeStatic(wf2));
    }

    return isl;
  };

  const mainIsland = buildSkyIsland(-16, 48, -126, 22, 30, true, true);
  const leftIsland = buildSkyIsland(-76, 36, -96, 12, 19, false, true);
  const rightIsland = buildSkyIsland(56, 32, -112, 11, 18, false, false);
  skyGroup.add(mainIsland, leftIsland, rightIsland);

  // Sculpted floating rock islets around the Sky Citadel
  const floaters: { mesh: THREE.Mesh; baseY: number; phase: number }[] = [];
  const floaterGeo = new THREE.IcosahedronGeometry(2.4, 1);
  const floaterCoords: [number, number, number, number][] = [
    [-46, 32, -108, 1.1], [-36, 39, -112, 0.85], [16, 42, -114, 1.2],
    [28, 36, -108, 0.9], [40, 31, -106, 0.75], [-58, 28, -94, 0.95], [8, 28, -95, 0.8],
  ];
  floaterCoords.forEach(([fx, fy, fz, sc], i) => {
    const fm = new THREE.Mesh(floaterGeo, rockMat);
    fm.position.set(fx, fy, fz);
    fm.scale.set(sc * 1.3, sc * 0.72, sc);
    skyGroup.add(fm);
    floaters.push({ mesh: fm, baseY: fy, phase: i * 1.1 });
  });
  group.add(skyGroup);

  // =========================================================================
  // 2. GREAT CELESTIAL ASTROLABE (Smooth Meridian Rings & Carved Pylons)
  // =========================================================================
  const astrolabe = new THREE.Group();
  astrolabe.position.set(66, 38, -68);
  const ringOuter = new THREE.Mesh(new THREE.TorusGeometry(21, 0.78, 16, 64), goldMat);
  const ringMid = new THREE.Mesh(new THREE.TorusGeometry(15.5, 0.62, 14, 56), ivoryMat);
  const ringInner = new THREE.Mesh(new THREE.TorusGeometry(10.2, 0.48, 12, 48), goldMat);
  const astroCore = new THREE.Mesh(new THREE.OctahedronGeometry(3.8, 1), crystalMat);
  astroCore.scale.set(0.82, 1.45, 0.82);
  const pylonGeos: THREE.BufferGeometry[] = [];
  for (const sx of [-1, 1]) {
    const py = new THREE.CylinderGeometry(1.7, 3.2, 42, 16);
    py.translate(sx * 23, -24, 0);
    pylonGeos.push(py);
    const cap = new THREE.CylinderGeometry(2.6, 1.8, 1.4, 16);
    cap.translate(sx * 23, -2.5, 0);
    pylonGeos.push(cap);
  }
  astrolabe.add(freezeStatic(new THREE.Mesh(mergeGeometries(pylonGeos), aqueductMat)));
  for (const g of pylonGeos) g.dispose();
  astrolabe.add(ringOuter, ringMid, ringInner, astroCore);
  group.add(astrolabe);

  // =========================================================================
  // 3. MONUMENTAL ROMAN-ARCHED SHATTERED STONE AQUEDUCT
  // =========================================================================
  const aqGeos: THREE.BufferGeometry[] = [];
  const aqZ = -76;
  const piers = 9;
  const span = 12;
  const startX = -52;
  for (let i = 0; i < piers; i++) {
    const px = startX + i * span;
    const gy = heightAt(px, aqZ);
    const broken = i === 4;
    const h = broken ? 8 : 19;
    // Stepped stone plinth + fluted pier + carved capital
    const plinth = new THREE.BoxGeometry(3.4, 2.2, 4.0);
    plinth.translate(px, gy - 0.6, aqZ);
    aqGeos.push(plinth);
    const pier = new THREE.BoxGeometry(2.4, h, 3.1);
    pier.translate(px, gy + h / 2 - 1.8, aqZ);
    aqGeos.push(pier);
    if (!broken) {
      const cap = new THREE.BoxGeometry(3.1, 0.85, 3.6);
      cap.translate(px, gy + h - 2.2, aqZ);
      aqGeos.push(cap);
    }
    if (i < piers - 1 && i !== 3 && i !== 4) {
      const nextY = heightAt(px + span, aqZ);
      const topY = Math.max(gy, nextY) + 16.0;
      // Top channel deck + side parapet rails
      const deck = new THREE.BoxGeometry(span + 0.4, 1.8, 3.2);
      deck.translate(px + span / 2, topY, aqZ);
      aqGeos.push(deck);
      for (const sz of [-1.45, 1.45]) {
        const rail = new THREE.BoxGeometry(span + 0.4, 0.9, 0.38);
        rail.translate(px + span / 2, topY + 1.25, aqZ + sz);
        aqGeos.push(rail);
      }
      // Smooth Roman semicircular stone arch vault spanning cleanly between piers!
      const arch = new THREE.TorusGeometry(span * 0.41, 0.82, 10, 18, Math.PI);
      arch.translate(px + span / 2, topY - 5.4, aqZ);
      aqGeos.push(arch);
    }
  }
  const aqMesh = new THREE.Mesh(mergeGeometries(aqGeos), aqueductMat);
  aqMesh.receiveShadow = true;
  group.add(freezeStatic(aqMesh));
  for (const g of aqGeos) g.dispose();

  // Glowing arcane bridge spanning the shattered center gap
  const gapX = startX + 4 * span;
  const gapY = heightAt(gapX, aqZ) + 15.8;
  const energyBridge = new THREE.Mesh(
    new THREE.BoxGeometry(span * 2 - 1.5, 0.45, 2.2),
    crystalMat,
  );
  energyBridge.position.set(gapX, gapY, aqZ);
  group.add(freezeStatic(energyBridge));

  // =========================================================================
  // 4. VILLAGE FESTIVAL BUNTING + CARVED PATH WAYSTONES
  // =========================================================================
  const buntingRuns: [[number, number, number], [number, number, number]][] = [
    [[-17.2, 8.8, -22.5], [-12.5, 5.4, -14.0]],
    [[-5.2, 5.4, -13.0], [7.2, 5.4, -24.5]],
    [[-25.8, 7.6, 2.8], [-12.5, 5.2, -10.5]],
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
      p.y -= Math.sin(u * Math.PI) * 1.45;
      pts.push(p);
    }
    const curve = new THREE.CatmullRomCurve3(pts);
    ropeGeos.push(new THREE.TubeGeometry(curve, 14, 0.035, 6, false));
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
  group.add(freezeStatic(new THREE.Mesh(mergeGeometries(ropeGeos), ropeMat)));
  for (const g of ropeGeos) g.dispose();
  flagBuckets.forEach((geos, idx) => {
    if (!geos.length) return;
    const mat = new THREE.MeshStandardMaterial({ color: flagCols[idx]!, roughness: 0.65, side: THREE.DoubleSide });
    group.add(freezeStatic(new THREE.Mesh(mergeGeometries(geos), mat)));
    for (const g of geos) g.dispose();
  });

  // Carved stone path waystone pedestals with floating prisms
  const waySpots: [number, number][] = [[-3.4, 30], [3.6, 28], [-3.8, 20], [3.6, 17], [-4.2, 8], [3.4, 5]];
  const wayStoneGeos: THREE.BufferGeometry[] = [];
  const wayOrbs: { mesh: THREE.Mesh; baseY: number; phase: number }[] = [];
  const orbGeo = new THREE.OctahedronGeometry(0.2, 1);
  waySpots.forEach(([wx, wz], idx) => {
    const wy = heightAt(wx, wz);
    const base = new THREE.CylinderGeometry(0.32, 0.40, 0.28, 12);
    base.translate(wx, wy + 0.14, wz);
    wayStoneGeos.push(base);
    const post = new THREE.CylinderGeometry(0.18, 0.26, 1.15, 12);
    post.translate(wx, wy + 0.78, wz);
    wayStoneGeos.push(post);
    const cap = new THREE.CylinderGeometry(0.28, 0.20, 0.16, 12);
    cap.translate(wx, wy + 1.38, wz);
    wayStoneGeos.push(cap);
    const orb = new THREE.Mesh(orbGeo, crystalMat);
    orb.scale.set(0.82, 1.38, 0.82);
    orb.position.set(wx, wy + 1.72, wz);
    group.add(orb);
    wayOrbs.push({ mesh: orb, baseY: wy + 1.72, phase: idx * 0.9 });
  });
  const wayMesh = new THREE.Mesh(mergeGeometries(wayStoneGeos), aqueductMat);
  wayMesh.castShadow = wayMesh.receiveShadow = true;
  group.add(freezeStatic(wayMesh));
  for (const g of wayStoneGeos) g.dispose();

  // =========================================================================
  // 5. INTERACTIVE ANCIENT DIMENSIONAL STARGATE (Walk in -> Morph Worlds!)
  // =========================================================================
  const ruinsY = heightAt(25, -4);
  const portalPos = new THREE.Vector3(25, ruinsY + 4.35, -4);
  const stargate = new THREE.Group();
  stargate.position.copy(portalPos);
  stargate.rotation.y = -0.42;

  // Ornate carved stone outer arch ring + inlaid golden rune ring + stepped base plinth
  const gateRing = new THREE.Mesh(new THREE.TorusGeometry(3.25, 0.36, 18, 48), darkStoneMat);
  gateRing.castShadow = gateRing.receiveShadow = true;
  const goldTrimInner = new THREE.Mesh(new THREE.TorusGeometry(2.94, 0.085, 10, 48), goldMat);
  const goldTrimOuter = new THREE.Mesh(new THREE.TorusGeometry(3.58, 0.09, 10, 48), goldMat);
  const gatePlinth = new THREE.Mesh(new THREE.BoxGeometry(5.6, 0.7, 1.8), darkStoneMat);
  gatePlinth.position.y = -3.15;
  gatePlinth.castShadow = gatePlinth.receiveShadow = true;

  // 8 glowing floating rune chevrons orbiting the Stargate!
  const chevronGroup = new THREE.Group();
  const chevGeo = new THREE.OctahedronGeometry(0.28, 0);
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    const ch = new THREE.Mesh(chevGeo, crystalMat);
    ch.position.set(Math.cos(a) * 3.82, Math.sin(a) * 3.82, 0);
    ch.rotation.z = a + Math.PI / 4;
    ch.scale.set(0.75, 1.45, 0.55);
    chevronGroup.add(ch);
  }

  // Deep swirling cosmic galaxy vortex disk inside the carved stone Stargate!
  const portalVortex = new THREE.Mesh(new THREE.CircleGeometry(2.95, 48), portalMat);
  stargate.add(
    freezeStatic(gateRing),
    freezeStatic(goldTrimInner),
    freezeStatic(goldTrimOuter),
    freezeStatic(gatePlinth),
    chevronGroup,
    freezeStatic(portalVortex),
  );
  group.add(stargate);

  const citadelBeacon = mainIsland.getObjectByName('citadelBeacon') as THREE.Mesh | undefined;
  let portalProx = 0;

  return {
    group,
    portalPos,
    setPortalProximity(prox: number) {
      portalProx = Math.max(0, Math.min(1, prox));
    },
    update(t, dt) {
      mainIsland.position.y = 48 + Math.sin(t * 0.42) * 1.4;
      leftIsland.position.y = 36 + Math.sin(t * 0.52 + 1.5) * 1.1;
      rightIsland.position.y = 32 + Math.sin(t * 0.48 + 3.1) * 1.2;
      if (citadelBeacon) citadelBeacon.rotation.y += dt * 0.9;

      for (const f of floaters) {
        f.mesh.position.y = f.baseY + Math.sin(t * 0.75 + f.phase) * 0.9;
        f.mesh.rotation.y += dt * 0.14;
      }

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

      // Spin Stargate rune chevrons smoothly — accelerating dramatically as player approaches!
      chevronGroup.rotation.z += dt * (0.45 + portalProx * 2.6);
      const pulse = 1 + portalProx * 0.06 * Math.sin(t * 9);
      chevronGroup.scale.setScalar(pulse);
      waterfallMat.uniforms['uTime']!.value = t;
      portalMat.uniforms['uTime']!.value = t;
      portalMat.uniforms['uProx']!.value = portalProx;
    },
    setPlanet(planet) {
      if (planet === 'meadow') {
        capGrassMat.color.setHex(0x4f9f42);
        rockMat.color.setHex(0x727a88);
        roofMat.color.setHex(0x264b8a);
        crystalMat.color.setHex(0x48c2f0);
        crystalMat.emissive.setHex(0x1e88d8);
        (waterfallMat.uniforms['uColA']!.value as THREE.Color).setRGB(0.28, 0.70, 0.95);
        (waterfallMat.uniforms['uColB']!.value as THREE.Color).setRGB(0.76, 0.96, 1.08);
        (portalMat.uniforms['uColA']!.value as THREE.Color).setRGB(0.14, 0.68, 1.05);
        (portalMat.uniforms['uColB']!.value as THREE.Color).setRGB(0.58, 0.24, 1.05);
      } else if (planet === 'mars') {
        capGrassMat.color.setHex(0xc84e24);
        rockMat.color.setHex(0x7a4230);
        roofMat.color.setHex(0x8c2818);
        crystalMat.color.setHex(0xffb85c);
        crystalMat.emissive.setHex(0xe85a14);
        (waterfallMat.uniforms['uColA']!.value as THREE.Color).setRGB(1.15, 0.36, 0.08);
        (waterfallMat.uniforms['uColB']!.value as THREE.Color).setRGB(1.65, 0.88, 0.24);
        (portalMat.uniforms['uColA']!.value as THREE.Color).setRGB(1.05, 0.38, 0.12);
        (portalMat.uniforms['uColB']!.value as THREE.Color).setRGB(1.15, 0.78, 0.22);
      } else {
        capGrassMat.color.setHex(0x28c2cc);
        rockMat.color.setHex(0x3a3468);
        roofMat.color.setHex(0x5c2ca8);
        crystalMat.color.setHex(0xd87aff);
        crystalMat.emissive.setHex(0x9828e8);
        (waterfallMat.uniforms['uColA']!.value as THREE.Color).setRGB(0.24, 0.92, 1.15);
        (waterfallMat.uniforms['uColB']!.value as THREE.Color).setRGB(0.95, 0.42, 1.25);
        (portalMat.uniforms['uColA']!.value as THREE.Color).setRGB(0.20, 0.95, 1.15);
        (portalMat.uniforms['uColB']!.value as THREE.Color).setRGB(0.88, 0.28, 1.22);
      }
    },
  };
}
