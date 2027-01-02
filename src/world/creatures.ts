import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { heightAt, STREAM_HALF_WIDTH, streamInfo } from './terrain.ts';
import type { PlanetId } from './sky.ts';
import { mulberry32, damp } from '../util.ts';
import type { Effects } from '../fx/effects.ts';
import { randomInSphere } from '../fx/effects.ts';
import type { Sfx } from '../audio.ts';
import type { SpellKind } from '../hand/gestures.ts';
import type { Chunks } from '../chunks.ts';
import { REMIX } from '../remix.config.ts';

const _v0 = new THREE.Vector3();
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _colSporeA = new THREE.Color(4.0, 1.5, 3.2);
const _colSporeB = new THREE.Color(1.4, 4.2, 3.2);
const _colToadRing = new THREE.Color(4.0, 1.4, 3.2);
const _colCrystal = new THREE.Color(3.4, 1.3, 4.8);
const _colCrystalRespawn = new THREE.Color(3.2, 1.4, 4.8);
const _colElectro = new THREE.Color(1.2, 2.8, 5.5);
const _colGold = new THREE.Color(4.5, 3.2, 0.5);
const _colSplash = new THREE.Color(0.85, 0.96, 1);

function rayHitsSphere(
  origin: THREE.Vector3,
  dir: THREE.Vector3,
  cx: number,
  cy: number,
  cz: number,
  radius: number,
  maxDist: number,
): boolean {
  const ocx = cx - origin.x, ocy = cy - origin.y, ocz = cz - origin.z;
  const t = ocx * dir.x + ocy * dir.y + ocz * dir.z;
  if (t <= 1 || t >= maxDist) return false;
  const dx = ocx - dir.x * t, dy = ocy - dir.y * t, dz = ocz - dir.z * t;
  return dx * dx + dy * dy + dz * dz < radius * radius;
}

export interface CreatureEvent {
  banner: string;
  colour: string;
}

export type CreatureAimKind = 'boss' | 'crystal' | 'creature' | null;

interface Toadstool {
  root: THREE.Group;
  cap: THREE.Group;
  pos: THREE.Vector3;
  bounceAnim: number;
  cooldown: number;
}

interface ArcaneCrystal {
  root: THREE.Group;
  gem: THREE.Mesh;
  halo: THREE.Mesh;
  pos: THREE.Vector3;
  alive: boolean;
  respawnAt: number;
  phase: number;
}

interface MarsSlime {
  root: THREE.Group;
  body: THREE.Mesh;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  home: THREE.Vector3;
  rotY: number;
  hopPhase: number;
  flying: boolean;
  scale: number;
}

interface CosmicJelly {
  root: THREE.Group;
  bell: THREE.Mesh;
  tentacles: THREE.Mesh[];
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  home: THREE.Vector3;
  phase: number;
  baseAlt: number;
}

interface MoonBunny {
  root: THREE.Group;
  ears: THREE.Group;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  home: THREE.Vector3;
  rotY: number;
  hopPhase: number;
}

interface Sheep {
  root: THREE.Group;
  body: THREE.Group;
  woolGroup: THREE.Group;
  head: THREE.Group;
  legs: THREE.Mesh[];
  eyes: THREE.Mesh[];
  golden: boolean;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  rotY: number;
  spin: THREE.Vector3;
  home: THREE.Vector3;
  target: THREE.Vector3;
  state: 'graze' | 'wander' | 'flee' | 'flying';
  timer: number;
  shearedUntil: number;
  electroUntil: number;
  hopPhase: number;
  baaCooldown: number;
}

interface Chicken {
  root: THREE.Group;
  leftWing: THREE.Mesh;
  rightWing: THREE.Mesh;
  head: THREE.Group;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  rotY: number;
  home: THREE.Vector3;
  target: THREE.Vector3;
  state: 'peck' | 'walk' | 'flutter';
  timer: number;
  flapPhase: number;
  cluckCooldown: number;
}

interface Guardian {
  root: THREE.Group;
  torso: THREE.Group;
  head: THREE.Group;
  leftArm: THREE.Group;
  rightArm: THREE.Group;
  leftLeg: THREE.Mesh;
  rightLeg: THREE.Mesh;
  eyeMat: THREE.MeshStandardMaterial;
  coreMat: THREE.MeshStandardMaterial;
  home: THREE.Vector3;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  rotY: number;
  hp: number;
  maxHp: number;
  state: 'sleep' | 'wake' | 'chase' | 'slam' | 'stagger' | 'dead';
  timer: number;
  slamCooldown: number;
  slammed: boolean;
  walkPhase: number;
  lastStepSign: number;
  hitFlash: number;
}

/**
 * Living reactive valley creatures & enchanted world toys:
 *  - 14 fluffy cartoon meadow sheep (including 1 rare Golden Sheep!) with herd
 *    domino panic, stream splashes, Cleave wool shearing, and Lightning electro-poof!
 *  - 8 feisty village chickens with fluttering feather bursts & ambient clucking.
 *  - 1 slumbering Ancient Stone Guardian mini-boss with telegraphed ground-slam
 *    shockwaves, boss HP tracking, and physical rubble shattering!
 *  - 3 Giant Enchanted Bouncy Fairy Toadstools that BOING the wizard skyward!
 *  - 5 Volatile Arcane Mana Crystals that chain-detonate in neon novas!
 */
export class ValleyCreatures {
  readonly group = new THREE.Group();
  onEvent: ((ev: CreatureEvent) => void) | null = null;
  onPlayerLaunch: ((vel: THREE.Vector3, featherSec?: number) => void) | null = null;
  onCrystalNova: ((at: THREE.Vector3) => void) | null = null;
  onCrystalsChanged: ((alive: boolean[]) => void) | null = null;
  private meadowGroup = new THREE.Group();
  private marsGroup = new THREE.Group();
  private aetherGroup = new THREE.Group();
  private planet: PlanetId = 'meadow';
  private sheep: Sheep[] = [];
  private chickens: Chicken[] = [];
  private slimes: MarsSlime[] = [];
  private jellies: CosmicJelly[] = [];
  private bunnies: MoonBunny[] = [];
  private toadstools: Toadstool[] = [];
  private toadCapMat!: THREE.MeshStandardMaterial;
  private guardianStoneMat!: THREE.MeshStandardMaterial;
  private guardianMossMat!: THREE.MeshStandardMaterial;
  private crystals: ArcaneCrystal[] = [];
  private guardian: Guardian;
  private fx: Effects;
  private sfx: Sfx;
  private chunks: Chunks;
  private time = 0;
  private ambientTimer = 4.5;

  constructor(fx: Effects, sfx: Sfx, chunks: Chunks) {
    this.fx = fx;
    this.sfx = sfx;
    this.chunks = chunks;
    this.group.name = 'creatures';
    this.group.updateMatrix();
    this.group.matrixAutoUpdate = false;
    this.group.add(this.meadowGroup, this.marsGroup, this.aetherGroup);
    const rand = mulberry32(2026);
    this.spawnSheep(rand);
    this.spawnChickens(rand);
    this.spawnMarsSlimes(rand);
    this.spawnAetherLife(rand);
    this.spawnToadstools(rand);
    this.spawnCrystals(rand);
    this.guardian = this.createGuardian(...REMIX.guardian.spot);
    this.group.add(this.guardian.root);
    this.marsGroup.updateMatrixWorld(true);
    this.aetherGroup.updateMatrixWorld(true);
    this.setGroupActive(this.meadowGroup, true);
    this.setGroupActive(this.marsGroup, false);
    this.setGroupActive(this.aetherGroup, false);
  }

  private setGroupActive(g: THREE.Group, active: boolean): void {
    g.visible = active;
    g.matrixAutoUpdate = active;
    g.matrixWorldAutoUpdate = active;
    if (active) g.updateMatrixWorld(true);
  }

  /** Swap active planet life forms & Guardian/toadstool theme cleanly (zero reload!). */
  setPlanet(p: PlanetId): void {
    this.planet = p;
    this.setGroupActive(this.meadowGroup, p === 'meadow');
    this.setGroupActive(this.marsGroup, p === 'mars');
    this.setGroupActive(this.aetherGroup, p === 'aether');
    if (p === 'meadow') {
      this.toadCapMat.color.setHex(0xe8435b); this.toadCapMat.emissive.setHex(0x520b24);
    } else if (p === 'mars') {
      this.toadCapMat.color.setHex(0xff7426); this.toadCapMat.emissive.setHex(0xa82a08);
    } else {
      this.toadCapMat.color.setHex(0x38d8ff); this.toadCapMat.emissive.setHex(0x2850e8);
    }
    this.guardianStoneMat.color.setHex(REMIX.worlds[p].stone);
    this.guardianMossMat.color.setHex(REMIX.worlds[p].moss);
    this.reset();
  }

  /** Live mini-boss telemetry for the HUD bar. */
  guardianStatus(): { awake: boolean; hp: number; maxHp: number; dead: boolean } {
    const g = this.guardian;
    return { awake: g.state !== 'sleep' && g.state !== 'dead', hp: Math.max(0, g.hp), maxHp: g.maxHp, dead: g.state === 'dead' };
  }

  /** Current alive mask of the 5 Arcane Mana Crystals (drives live bounce emitters). */
  crystalAliveStates(): boolean[] {
    return this.crystals.map((cr) => cr.alive);
  }

  /** Fast zero-alloc ray check so the crosshair subtly reacts when aiming at the Guardian, a crystal, or a creature. */
  aimQuery(origin: THREE.Vector3, dir: THREE.Vector3, maxDist = 48): CreatureAimKind {
    const g = this.guardian;
    if (g.state !== 'dead' && rayHitsSphere(origin, dir, g.pos.x, g.pos.y + 2.0, g.pos.z, 1.9, maxDist)) {
      return 'boss';
    }
    for (const cr of this.crystals) {
      if (cr.alive && rayHitsSphere(origin, dir, cr.pos.x, cr.pos.y + 1.3, cr.pos.z, 1.05, maxDist)) {
        return 'crystal';
      }
    }
    if (this.planet === 'meadow') {
      for (const s of this.sheep) {
        if (rayHitsSphere(origin, dir, s.pos.x, s.pos.y + 0.7, s.pos.z, 0.85, maxDist)) return 'creature';
      }
      for (const c of this.chickens) {
        if (rayHitsSphere(origin, dir, c.pos.x, c.pos.y + 0.4, c.pos.z, 0.55, maxDist)) return 'creature';
      }
    }
    return null;
  }

  // ---- Giant Enchanted Bouncy Fairy Toadstools -----------------------------

  private spawnToadstools(rand: () => number): void {
    const stemMat = new THREE.MeshStandardMaterial({ color: 0xf7eedd, roughness: 0.82 });
    const capMat = new THREE.MeshStandardMaterial({ color: 0xe8435b, emissive: 0x520b24, emissiveIntensity: 0.35, roughness: 0.45 });
    this.toadCapMat = capMat;
    const gillMat = new THREE.MeshStandardMaterial({ color: 0xffd6b0, emissive: 0xffa86a, emissiveIntensity: 0.45, roughness: 0.7 });
    const spotMat = new THREE.MeshStandardMaterial({ color: 0xfff8e6, emissive: 0xffefb8, emissiveIntensity: 0.85, roughness: 0.4 });
    const ringCapMat = new THREE.MeshStandardMaterial({ color: 0xb47dff, emissive: 0x6236cc, emissiveIntensity: 0.65, roughness: 0.4 });

    // Three scenic launch pads in open meadow clearings: near spawn path, by the windmill, and before the stone bridge!
    const spots = REMIX.toadstools.spots;
    for (const [x, z] of spots) {
      const root = new THREE.Group();
      const y = heightAt(x, z);
      root.position.set(x, y, z);

      // Plump curved stem
      const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.62, 1.05, 10), stemMat);
      stem.position.y = 0.5;
      stem.castShadow = stem.receiveShadow = true;
      stem.updateMatrix();
      stem.matrixAutoUpdate = false;
      root.add(stem);

      // Oversized bouncy cartoon spotted cap
      const cap = new THREE.Group();
      cap.position.y = 1.0;
      const dome = new THREE.Mesh(new THREE.SphereGeometry(1.52, 16, 10, 0, Math.PI * 2, 0, Math.PI * 0.55), capMat);
      dome.scale.set(1, 0.62, 1);
      dome.castShadow = dome.receiveShadow = true;
      const gills = new THREE.Mesh(new THREE.CylinderGeometry(1.44, 0.45, 0.16, 16), gillMat);
      gills.position.y = 0.04;
      cap.add(dome, gills);

      // Merge all 8 glowing cream toadstool spots into ONE mesh (1 draw call instead of 8!)
      const spotGeos: THREE.BufferGeometry[] = [];
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2 + rand() * 0.3;
        const r = i === 0 ? 0.15 : 0.62 + (i % 2) * 0.42;
        const sg = new THREE.SphereGeometry(i === 0 ? 0.24 : 0.16 + (i % 2) * 0.05, 7, 5);
        sg.scale(1, 0.42, 1);
        const h = Math.sqrt(Math.max(0.05, 1 - (r / 1.52) ** 2)) * 1.52 * 0.62;
        sg.translate(Math.cos(a) * r, h + 0.02, Math.sin(a) * r);
        spotGeos.push(sg);
      }
      const mergedSpots = mergeGeometries(spotGeos);
      for (const sg of spotGeos) sg.dispose();
      cap.add(new THREE.Mesh(mergedSpots, spotMat));
      root.add(cap);

      // Merge the 6 tiny fairy-ring mushroom stems & caps into 2 draw calls total!
      const miniStems: THREE.BufferGeometry[] = [];
      const miniCaps: THREE.BufferGeometry[] = [];
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2 + rand() * 0.4;
        const r = 2.15 + rand() * 0.55;
        const mx = Math.cos(a) * r, mz = Math.sin(a) * r;
        const my = heightAt(x + mx, z + mz) - y;
        const ms = new THREE.CylinderGeometry(0.06, 0.09, 0.24, 6);
        ms.translate(mx, my + 0.12, mz);
        miniStems.push(ms);
        const mc = new THREE.SphereGeometry(0.2, 7, 5, 0, Math.PI * 2, 0, Math.PI * 0.55);
        mc.scale(1, 0.65, 1);
        mc.translate(mx, my + 0.22, mz);
        miniCaps.push(mc);
      }
      const miniStemMesh = new THREE.Mesh(mergeGeometries(miniStems), stemMat);
      miniStemMesh.updateMatrix();
      miniStemMesh.matrixAutoUpdate = false;
      const miniCapMesh = new THREE.Mesh(mergeGeometries(miniCaps), ringCapMat);
      miniCapMesh.updateMatrix();
      miniCapMesh.matrixAutoUpdate = false;
      root.add(miniStemMesh, miniCapMesh);
      for (const g of miniStems) g.dispose();
      for (const g of miniCaps) g.dispose();
      root.updateMatrix();
      root.matrixAutoUpdate = false;

      this.group.add(root);
      this.toadstools.push({ root, cap, pos: new THREE.Vector3(x, y, z), bounceAnim: 0, cooldown: 0 });
    }
  }

  // ---- Planet 2 (Crimson Ares / Mars): 12 Bouncy Martian Jelly-Slimes! -----

  private spawnMarsSlimes(rand: () => number): void {
    const coralMat = new THREE.MeshStandardMaterial({ color: 0xff6b38, emissive: 0xd83214, emissiveIntensity: 0.72, roughness: 0.2, transparent: true, opacity: 0.88 });
    const amberMat = new THREE.MeshStandardMaterial({ color: 0xffb636, emissive: 0xe66e14, emissiveIntensity: 0.78, roughness: 0.2, transparent: true, opacity: 0.88 });
    const eyeWhite = new THREE.MeshBasicMaterial({ color: 0xfff8e8 });
    const pupilMat = new THREE.MeshBasicMaterial({ color: 0x160a10 });
    const spots = REMIX.slimes.spots;
    const domeGeo = new THREE.SphereGeometry(0.58, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.68);
    domeGeo.scale(1.12, 0.92, 1.12);
    const eyeGeo = new THREE.SphereGeometry(0.11, 8, 6);
    const pupilGeo = new THREE.SphereGeometry(0.06, 6, 6);

    spots.forEach(([x, z], idx) => {
      const root = new THREE.Group();
      const body = new THREE.Mesh(domeGeo, idx % 3 === 0 ? amberMat : coralMat);
      body.position.y = 0.08;
      body.castShadow = true;
      for (const s of [-1, 1]) {
        const ew = new THREE.Mesh(eyeGeo, eyeWhite);
        ew.position.set(s * 0.2, 0.34, 0.48);
        const ep = new THREE.Mesh(pupilGeo, pupilMat);
        ep.position.set(0, 0, 0.075);
        ew.add(ep);
        body.add(ew);
      }
      root.add(body);
      const y = heightAt(x, z);
      const pos = new THREE.Vector3(x, y, z);
      root.position.copy(pos);
      const sc = 0.85 + rand() * 0.55;
      root.scale.setScalar(sc);
      this.marsGroup.add(root);
      this.slimes.push({
        root, body, pos, vel: new THREE.Vector3(), home: pos.clone(),
        rotY: rand() * Math.PI * 2, hopPhase: rand() * Math.PI * 2, flying: false, scale: sc,
      });
    });
  }

  // ---- Planet 3 (Aetheria Prime): Cosmic Jellyfish + Glowing Moon-Bunnies! -

  private spawnAetherLife(rand: () => number): void {
    const cyanBell = new THREE.MeshStandardMaterial({ color: 0x58f8ff, emissive: 0x22c8ff, emissiveIntensity: 1.4, roughness: 0.15, transparent: true, opacity: 0.82 });
    const magBell = new THREE.MeshStandardMaterial({ color: 0xff78ff, emissive: 0xd82eff, emissiveIntensity: 1.4, roughness: 0.15, transparent: true, opacity: 0.82 });
    const tentMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.4, 2.8, 3.6), transparent: true, opacity: 0.72, blending: THREE.AdditiveBlending, depthWrite: false });
    const bellGeo = new THREE.SphereGeometry(0.75, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.58);
    const tentGeo = new THREE.CylinderGeometry(0.035, 0.012, 1.5, 5);
    tentGeo.translate(0, -0.75, 0);

    const jellySpots = REMIX.jellyfish.spots;
    jellySpots.forEach(([x, z], idx) => {
      const root = new THREE.Group();
      const bell = new THREE.Mesh(bellGeo, idx % 2 === 0 ? cyanBell : magBell);
      root.add(bell);
      const tentacles: THREE.Mesh[] = [];
      for (let t = 0; t < 4; t++) {
        const a = (t / 4) * Math.PI * 2;
        const tm = new THREE.Mesh(tentGeo, tentMat);
        tm.position.set(Math.cos(a) * 0.34, 0.05, Math.sin(a) * 0.34);
        root.add(tm);
        tentacles.push(tm);
      }
      const baseAlt = 2.6 + rand() * 3.8;
      const pos = new THREE.Vector3(x, heightAt(x, z) + baseAlt, z);
      root.position.copy(pos);
      root.scale.setScalar(0.85 + rand() * 0.5);
      this.aetherGroup.add(root);
      this.jellies.push({ root, bell, tentacles, pos, vel: new THREE.Vector3(), home: pos.clone(), phase: rand() * Math.PI * 2, baseAlt });
    });

    // 8 Glowing Moon-Bunnies bounding in dreamy low-gravity arcs!
    const bunnyMat = new THREE.MeshStandardMaterial({ color: 0xe8d8ff, emissive: 0x8d6bff, emissiveIntensity: 0.95, roughness: 0.4 });
    const earTipMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.4, 3.2, 3.8) });
    const bunnySpots = REMIX.bunnies.spots;
    const bBodyGeo = new THREE.SphereGeometry(0.28, 10, 8);
    const bEarGeo = new THREE.CapsuleGeometry(0.055, 0.32, 4, 6);
    bEarGeo.translate(0, 0.22, 0);
    for (const [x, z] of bunnySpots) {
      const root = new THREE.Group();
      const b = new THREE.Mesh(bBodyGeo, bunnyMat);
      b.scale.set(0.95, 0.9, 1.25);
      b.position.y = 0.28;
      const ears = new THREE.Group();
      ears.position.set(0, 0.46, 0.14);
      for (const s of [-1, 1]) {
        const ear = new THREE.Mesh(bEarGeo, earTipMat);
        ear.position.x = s * 0.1;
        ear.rotation.z = -s * 0.22;
        ears.add(ear);
      }
      root.add(b, ears);
      const pos = new THREE.Vector3(x, heightAt(x, z), z);
      root.position.copy(pos);
      this.aetherGroup.add(root);
      this.bunnies.push({ root, ears, pos, vel: new THREE.Vector3(), home: pos.clone(), rotY: rand() * Math.PI * 2, hopPhase: rand() * Math.PI * 2 });
    }
  }

  // ---- Volatile Arcane Mana Crystals (chain-reaction novas!) ---------------

  private spawnCrystals(rand: () => number): void {
    const stoneMat = new THREE.MeshStandardMaterial({ color: 0x5c606b, roughness: 0.9, flatShading: true });
    const gemMat = new THREE.MeshStandardMaterial({
      color: 0xf4a8ff,
      emissive: 0xc238ff,
      emissiveIntensity: 1.25,
      roughness: 0.16,
      metalness: 0.25,
      flatShading: true,
    });
    const haloMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(2.4, 1.1, 4.2),
      transparent: true,
      opacity: 0.65,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    // Placed near landmarks & crate clusters for explosive chain reactions!
    const spots: [number, number][] = [
      [18, -3], [13, 3], [-5, -5], [-19, 3], [5, -18],
    ];
    for (const [x, z] of spots) {
      const root = new THREE.Group();
      const y = heightAt(x, z);
      root.position.set(x, y, z);

      const pedestal = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.62, 0.68, 6), stoneMat);
      pedestal.position.y = 0.34;
      pedestal.castShadow = pedestal.receiveShadow = true;
      pedestal.updateMatrix();
      pedestal.matrixAutoUpdate = false;
      root.add(pedestal);

      const gem = new THREE.Mesh(new THREE.OctahedronGeometry(0.55, 0), gemMat);
      gem.scale.set(0.75, 1.55, 0.75);
      gem.position.y = 1.52;
      gem.castShadow = true;
      root.add(gem);

      const halo = new THREE.Mesh(new THREE.RingGeometry(0.68, 0.82, 24), haloMat);
      halo.position.y = 1.52;
      root.add(halo);
      root.updateMatrix();
      root.matrixAutoUpdate = false;

      this.group.add(root);
      this.crystals.push({
        root, gem, halo,
        pos: new THREE.Vector3(x, y, z),
        alive: true,
        respawnAt: 0,
        phase: rand() * Math.PI * 2,
      });
    }
  }

  // ---- Sheep ---------------------------------------------------------------

  private spawnSheep(rand: () => number): void {
    const woolMat = new THREE.MeshStandardMaterial({ color: REMIX.sheep.woolColor, roughness: 0.94 });
    const goldWoolMat = new THREE.MeshStandardMaterial({ color: REMIX.sheep.goldenColor, emissive: 0xffa818, emissiveIntensity: 0.55, roughness: 0.35, metalness: 0.45 });
    const pinkMat = new THREE.MeshStandardMaterial({ color: REMIX.sheep.skinColor, roughness: 0.85 });
    const darkMat = new THREE.MeshStandardMaterial({ color: REMIX.sheep.faceColor, roughness: 0.85 });
    const eyeWhite = new THREE.MeshBasicMaterial({ color: 0xffffff });
    const pupilMat = new THREE.MeshBasicMaterial({ color: 0x111111 });

    // Pre-build ONE merged fluffy wool geometry (cuts 126 draw calls -> 14 draw calls!)
    const puffDefs: [number, number, number, number][] = [
      [0, 0.04, 0, 0.44], [0, 0.06, 0.28, 0.36], [0, 0.05, -0.28, 0.35],
      [0.24, 0.06, 0.08, 0.3], [-0.24, 0.06, 0.08, 0.3],
      [0.22, 0.04, -0.14, 0.28], [-0.22, 0.04, -0.14, 0.28],
      [0, 0.25, 0.02, 0.32], [0, 0.02, -0.46, 0.16],
    ];
    const puffGeos = puffDefs.map(([px, py, pz, r]) => {
      const g = new THREE.IcosahedronGeometry(r, 1);
      g.translate(px, py, pz);
      return g;
    });
    const mergedWoolGeo = mergeGeometries(puffGeos);
    for (const g of puffGeos) g.dispose();

    // Pastures dotted around spawn meadow, windmill, cottage, and ruins!
    const spots = REMIX.sheep.spots;
    spots.forEach(([x, z], idx) => {
      const golden = idx === REMIX.sheep.goldenOne; // One shimmering rare Golden Sheep right near the sunlit path!
      const root = new THREE.Group();
      const body = new THREE.Group();
      body.position.y = 0.56;
      root.add(body);

      // Skinny pink shorn body underneath (only visible when Cleave shears off the wool!)
      const pinkBody = new THREE.Mesh(new THREE.CapsuleGeometry(0.24, 0.48, 6, 10), pinkMat);
      pinkBody.rotation.z = Math.PI / 2;
      pinkBody.rotation.y = Math.PI / 2;
      pinkBody.castShadow = true;
      body.add(pinkBody);

      // Single merged fluffy cloud wool mesh!
      const woolGroup = new THREE.Group();
      const wm = golden ? goldWoolMat : woolMat;
      const woolMesh = new THREE.Mesh(mergedWoolGeo, wm);
      woolMesh.castShadow = true;
      woolMesh.receiveShadow = true;
      woolGroup.add(woolMesh);
      body.add(woolGroup);

      // Cute articulated head with floppy ears & big expressive cartoon eyes
      const head = new THREE.Group();
      head.position.set(0, 0.22, 0.52);
      const skull = new THREE.Mesh(new THREE.SphereGeometry(0.22, 10, 8), darkMat);
      skull.scale.set(0.95, 0.9, 1.25);
      skull.castShadow = true;
      head.add(skull);
      const topTuft = new THREE.Mesh(new THREE.IcosahedronGeometry(0.15, 1), wm);
      topTuft.position.set(0, 0.18, -0.02);
      head.add(topTuft);
      for (const s of [-1, 1]) {
        const ear = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.07, 0.09), darkMat);
        ear.position.set(s * 0.22, 0.05, -0.04);
        ear.rotation.z = -s * 0.45;
        head.add(ear);
      }
      const eyes: THREE.Mesh[] = [];
      for (const s of [-1, 1]) {
        const ew = new THREE.Mesh(new THREE.SphereGeometry(0.065, 8, 6), eyeWhite);
        ew.position.set(s * 0.12, 0.06, 0.18);
        const ep = new THREE.Mesh(new THREE.SphereGeometry(0.036, 6, 6), pupilMat);
        ep.position.set(0, 0, 0.048);
        ew.add(ep);
        head.add(ew);
        eyes.push(ew);
      }
      body.add(head);

      // 4 little legs
      const legs: THREE.Mesh[] = [];
      const legGeo = new THREE.CylinderGeometry(0.055, 0.045, 0.48, 6);
      legGeo.translate(0, -0.24, 0);
      for (const [lx, lz] of [[-0.18, 0.24], [0.18, 0.24], [-0.18, -0.24], [0.18, -0.24]] as const) {
        const leg = new THREE.Mesh(legGeo, darkMat);
        leg.position.set(lx, -0.08, lz);
        leg.castShadow = true;
        body.add(leg);
        legs.push(leg);
      }

      const y = heightAt(x, z);
      const pos = new THREE.Vector3(x, y, z);
      root.position.copy(pos);
      const rotY = rand() * Math.PI * 2;
      root.rotation.y = rotY;
      this.meadowGroup.add(root);

      this.sheep.push({
        root, body, woolGroup, head, legs, eyes, golden,
        pos, vel: new THREE.Vector3(), rotY, spin: new THREE.Vector3(),
        home: pos.clone(), target: pos.clone(),
        state: rand() < 0.5 ? 'graze' : 'wander',
        timer: 1 + rand() * 4,
        shearedUntil: 0, electroUntil: 0,
        hopPhase: rand() * Math.PI * 2,
        baaCooldown: 2 + rand() * 8,
      });
    });
  }

  // ---- Chickens ------------------------------------------------------------

  private spawnChickens(rand: () => number): void {
    const whiteMat = new THREE.MeshStandardMaterial({ color: 0xfff8eb, roughness: 0.9 });
    const rustMat = new THREE.MeshStandardMaterial({ color: 0xc97b42, roughness: 0.9 });
    const redMat = new THREE.MeshStandardMaterial({ color: 0xe63232, roughness: 0.65 });
    const beakMat = new THREE.MeshStandardMaterial({ color: 0xffaa24, roughness: 0.6 });

    const spots = REMIX.chickens.spots;
    spots.forEach(([x, z], idx) => {
      const root = new THREE.Group();
      const bodyMat = idx % 3 === 0 ? rustMat : whiteMat;
      const body = new THREE.Mesh(new THREE.SphereGeometry(0.24, 10, 8), bodyMat);
      body.scale.set(0.85, 0.85, 1.2);
      body.position.y = 0.32;
      body.castShadow = true;
      root.add(body);

      const tail = new THREE.Mesh(new THREE.ConeGeometry(0.12, 0.25, 6), bodyMat);
      tail.position.set(0, 0.44, -0.26);
      tail.rotation.x = -0.65;
      root.add(tail);

      const head = new THREE.Group();
      head.position.set(0, 0.52, 0.22);
      const skull = new THREE.Mesh(new THREE.SphereGeometry(0.13, 8, 8), bodyMat);
      const comb = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.11, 0.14), redMat);
      comb.position.set(0, 0.12, 0);
      const beak = new THREE.Mesh(new THREE.ConeGeometry(0.05, 0.12, 5), beakMat);
      beak.rotation.x = Math.PI / 2;
      beak.position.set(0, -0.01, 0.14);
      const wattle = new THREE.Mesh(new THREE.SphereGeometry(0.035, 6, 6), redMat);
      wattle.position.set(0, -0.09, 0.1);
      head.add(skull, comb, beak, wattle);
      root.add(head);

      const wingGeo = new THREE.BoxGeometry(0.05, 0.16, 0.26);
      const leftWing = new THREE.Mesh(wingGeo, bodyMat);
      leftWing.position.set(-0.22, 0.34, 0);
      const rightWing = new THREE.Mesh(wingGeo, bodyMat);
      rightWing.position.set(0.22, 0.34, 0);
      root.add(leftWing, rightWing);

      const y = heightAt(x, z);
      const pos = new THREE.Vector3(x, y, z);
      root.position.copy(pos);
      const rotY = rand() * Math.PI * 2;
      root.rotation.y = rotY;
      this.meadowGroup.add(root);

      this.chickens.push({
        root, leftWing, rightWing, head,
        pos, vel: new THREE.Vector3(), rotY,
        home: pos.clone(), target: pos.clone(),
        state: 'peck', timer: 1 + rand() * 3,
        flapPhase: rand() * Math.PI * 2,
        cluckCooldown: 2 + rand() * 6,
      });
    });
  }

  // ---- Slumbering Ancient Stone Guardian Golem -----------------------------

  private createGuardian(x: number, z: number): Guardian {
    const root = new THREE.Group();
    const stoneMat = new THREE.MeshStandardMaterial({ color: REMIX.worlds.meadow.stone, roughness: 0.92, flatShading: true });
    const mossMat = new THREE.MeshStandardMaterial({ color: REMIX.worlds.meadow.moss, roughness: 0.95, flatShading: true });
    this.guardianStoneMat = stoneMat;
    this.guardianMossMat = mossMat;
    const eyeMat = new THREE.MeshStandardMaterial({ color: 0x78e2ff, emissive: 0x3eb8ff, emissiveIntensity: 1.4, roughness: 0.2 });
    const coreMat = new THREE.MeshStandardMaterial({ color: 0x9ceeff, emissive: 0x48c6ff, emissiveIntensity: 1.8, roughness: 0.2 });

    const leftLeg = new THREE.Mesh(new THREE.BoxGeometry(0.68, 1.35, 0.72), stoneMat);
    leftLeg.position.set(-0.58, 0.68, 0);
    leftLeg.castShadow = leftLeg.receiveShadow = true;
    const rightLeg = new THREE.Mesh(new THREE.BoxGeometry(0.68, 1.35, 0.72), stoneMat);
    rightLeg.position.set(0.58, 0.68, 0);
    rightLeg.castShadow = rightLeg.receiveShadow = true;
    root.add(leftLeg, rightLeg);

    const torso = new THREE.Group();
    torso.position.y = 1.45;
    const chest = new THREE.Mesh(new THREE.DodecahedronGeometry(1.18, 0), stoneMat);
    chest.scale.set(1.12, 1.05, 0.85);
    chest.position.y = 0.85;
    chest.castShadow = chest.receiveShadow = true;
    const mossCap = new THREE.Mesh(new THREE.DodecahedronGeometry(0.95, 0), mossMat);
    mossCap.scale.set(1.25, 0.45, 0.95);
    mossCap.position.set(0, 1.55, -0.05);
    const core = new THREE.Mesh(new THREE.OctahedronGeometry(0.36, 0), coreMat);
    core.position.set(0, 0.95, 0.88);
    torso.add(chest, mossCap, core);

    const head = new THREE.Group();
    head.position.set(0, 1.95, 0.25);
    const cranium = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.82, 0.88), stoneMat);
    cranium.castShadow = true;
    const brow = new THREE.Mesh(new THREE.BoxGeometry(1.06, 0.22, 0.98), mossMat);
    brow.position.y = 0.38;
    head.add(cranium, brow);
    for (const s of [-1, 1]) {
      const eye = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.13, 0.14), eyeMat);
      eye.position.set(s * 0.23, 0.04, 0.42);
      head.add(eye);
    }
    torso.add(head);

    const makeArm = (side: number): THREE.Group => {
      const arm = new THREE.Group();
      arm.position.set(side * 1.48, 1.35, 0);
      const shoulder = new THREE.Mesh(new THREE.DodecahedronGeometry(0.55, 0), mossMat);
      shoulder.castShadow = true;
      const forearm = new THREE.Mesh(new THREE.BoxGeometry(0.68, 1.48, 0.72), stoneMat);
      forearm.position.set(side * 0.08, -0.92, 0.1);
      forearm.castShadow = true;
      const fist = new THREE.Mesh(new THREE.DodecahedronGeometry(0.56, 0), stoneMat);
      fist.position.set(side * 0.1, -1.78, 0.18);
      fist.castShadow = true;
      arm.add(shoulder, forearm, fist);
      return arm;
    };
    const leftArm = makeArm(-1);
    const rightArm = makeArm(1);
    torso.add(leftArm, rightArm);
    root.add(torso);

    const y = heightAt(x, z);
    const pos = new THREE.Vector3(x, y, z);
    root.position.copy(pos);
    return {
      root, torso, head, leftArm, rightArm, leftLeg, rightLeg, eyeMat, coreMat,
      home: pos.clone(), pos, vel: new THREE.Vector3(), rotY: 2.5,
      hp: REMIX.guardian.health, maxHp: REMIX.guardian.health, state: 'sleep', timer: 0, slamCooldown: 0, slammed: false, walkPhase: 0, lastStepSign: 1, hitFlash: 0,
    };
  }

  /** Reset all creatures peacefully back to home (called on R). */
  reset(): void {
    for (const s of this.sheep) {
      s.pos.copy(s.home);
      s.vel.set(0, 0, 0);
      s.state = 'graze';
      s.shearedUntil = 0;
      s.electroUntil = 0;
      s.woolGroup.visible = true;
      s.woolGroup.scale.setScalar(1);
      s.root.position.copy(s.pos);
      s.root.rotation.set(0, s.rotY, 0);
    }
    for (const c of this.chickens) {
      c.pos.copy(c.home);
      c.vel.set(0, 0, 0);
      c.state = 'peck';
      c.root.position.copy(c.pos);
    }
    let crystalsRestored = false;
    for (const cr of this.crystals) {
      if (!cr.alive) crystalsRestored = true;
      cr.alive = true;
      cr.respawnAt = 0;
      cr.gem.visible = true;
      cr.halo.visible = true;
      cr.gem.scale.set(0.75, 1.55, 0.75);
    }
    if (crystalsRestored) this.onCrystalsChanged?.(this.crystalAliveStates());
    for (const m of this.toadstools) {
      m.bounceAnim = 0;
      m.cooldown = 0;
      m.cap.scale.set(1, 1, 1);
    }
    const g = this.guardian;
    g.pos.copy(g.home);
    g.vel.set(0, 0, 0);
    g.hp = g.maxHp;
    g.state = 'sleep';
    g.slamCooldown = 0;
    g.slammed = false;
    g.root.visible = true;
    g.root.position.copy(g.pos);
    g.root.scale.setScalar(1);
    g.eyeMat.color.setHex(0x78e2ff);
    g.eyeMat.emissive.setHex(0x3eb8ff);
    g.eyeMat.emissiveIntensity = 1.4;
    g.coreMat.emissive.setHex(0x48c6ff);
  }

  /** React hilariously to ANY cast spell! */
  onSpell(spell: SpellKind, origin: THREE.Vector3, target: THREE.Vector3, radius: number, playerPos: THREE.Vector3): void {
    const centre = spell === 'push' ? origin.clone().lerp(target, 0.35) : target;
    const hitR = spell === 'zenith' ? 28 : spell === 'meteor' ? 18 : spell === 'cleave' ? 14 : Math.max(8, radius);

    // ---- Sheep reactions (Earth Meadow) ----
    let shearedAny = false;
    if (this.planet === 'meadow') for (const s of this.sheep) {
      // Check both distance to target AND proximity to beam/slash segment
      const dTarget = s.pos.distanceTo(centre);
      const dSeg = distPointToSegment(s.pos, origin, target);
      const d = spell === 'cleave' || spell === 'bolt' || spell === 'push' ? Math.min(dTarget, dSeg) : dTarget;
      if (d > hitR) continue;

      if (spell === 'cleave' && d < 6.5 && this.time > s.shearedUntil) {
        // Cartoon Cleave wool shear!!
        s.shearedUntil = this.time + REMIX.sheep.regrowSeconds;
        s.woolGroup.visible = false;
        s.state = 'flee';
        s.timer = 4.5;
        const away = s.pos.clone().sub(playerPos).setY(0).normalize();
        s.vel.set(away.x * 7.5, 4.2, away.z * 7.5);
        this.sfx.shearPoof(s.pos);
        // Fluffy wool puff cloud!
        const tuftCol = s.golden ? new THREE.Color(4.5, 3.2, 0.5) : new THREE.Color(0.98, 0.96, 0.92);
        for (let i = 0; i < 24; i++) {
          this.fx.smoke.spawn({
            pos: s.pos.clone().add(new THREE.Vector3(0, 0.7, 0)).add(randomInSphere(new THREE.Vector3(), 0.5)),
            vel: randomInSphere(new THREE.Vector3(), 3.6).add(new THREE.Vector3(0, 3.2, 0)),
            life: 1.6 + Math.random() * 0.9,
            size: 0.42, sizeEnd: 0.18, colour: tuftCol, alpha: 0.9, gravity: 1.5, drag: 1.8,
          });
        }
        if (s.golden) {
          this.goldenFireworks(s.pos);
        } else if (!shearedAny) {
          shearedAny = true;
          this.onEvent?.({ banner: REMIX.sheep.shearedText, colour: '#ffb3c1' });
        }
        continue;
      }

      if (spell === 'bolt' && d < 10) {
        // Electro-poof sheep!!
        s.electroUntil = this.time + 6;
        s.woolGroup.visible = true;
        s.woolGroup.scale.setScalar(1.42);
        this.fx.sparks(s.pos.clone().add(new THREE.Vector3(0, 0.7, 0)), new THREE.Color(1.4, 3.0, 6.2), 26, 9, 0.25, 4);
      }

      // Launch flying ragdoll sheep!!
      const fall = 1 - Math.min(1, d / hitR);
      const out = s.pos.clone().sub(centre).setY(0);
      if (out.lengthSq() < 0.01) out.set(Math.random() - 0.5, 0, Math.random() - 0.5);
      out.normalize();
      const power = spell === 'zenith' ? 24 : spell === 'meteor' ? 18 : spell === 'push' ? 16 : 13;
      s.vel.set(out.x * (6 + power * fall), 7 + power * 0.85 * fall, out.z * (6 + power * fall));
      s.spin.set((Math.random() - 0.5) * 14, (Math.random() - 0.5) * 12, (Math.random() - 0.5) * 14);
      s.state = 'flying';
      s.timer = 3.5;
      if (s.baaCooldown <= 0) {
        this.sfx.sheepBaa(true, s.pos);
        s.baaCooldown = 0.9;
      }
      if (s.golden) this.goldenFireworks(s.pos);
      // Herd domino panic: nearby sheep freak out & scatter too!
      for (const other of this.sheep) {
        if (other !== s && other.state !== 'flying' && other.pos.distanceTo(s.pos) < 9.5) {
          other.state = 'flee';
          other.timer = 3.2 + Math.random() * 1.5;
          if (other.baaCooldown <= 0 && Math.random() < 0.45) {
            this.sfx.sheepBaa(false, other.pos);
            other.baaCooldown = 1.8;
          }
        }
      }
    }

    // ---- Volatile Arcane Mana Crystal chain-detonations! ----
    for (const cr of this.crystals) {
      if (!cr.alive) continue;
      const cp = cr.pos.clone().add(new THREE.Vector3(0, 1.3, 0));
      const dc = Math.min(cp.distanceTo(centre), distPointToSegment(cp, origin, target));
      if (dc < (spell === 'zenith' ? 24 : spell === 'meteor' ? 14 : 6.2)) {
        this.detonateCrystal(cr, playerPos, false);
      }
    }

    // ---- Giant Fairy Toadstool neon spore burst when blasted! ----
    for (const m of this.toadstools) {
      const dm = Math.min(m.pos.distanceTo(centre), distPointToSegment(m.pos, origin, target));
      if (dm < Math.min(12, hitR * 0.85)) {
        m.bounceAnim = 1;
        this.spawnSpores(m.pos.clone().add(new THREE.Vector3(0, 1.4, 0)), 34);
      }
    }

    // ---- Chicken feather panics (Earth Meadow) ----
    if (this.planet === 'meadow') for (const c of this.chickens) {
      const d = Math.min(c.pos.distanceTo(centre), distPointToSegment(c.pos, origin, target));
      if (d > hitR * 1.1) continue;
      const out = c.pos.clone().sub(centre).setY(0);
      if (out.lengthSq() < 0.01) out.set(Math.random() - 0.5, 0, Math.random() - 0.5);
      out.normalize();
      c.vel.set(out.x * (5 + Math.random() * 5), 6.5 + Math.random() * 4.5, out.z * (5 + Math.random() * 5));
      c.state = 'flutter';
      c.timer = 2.6;
      if (c.cluckCooldown <= 0) {
        this.sfx.chickenCluck(true, c.pos);
        c.cluckCooldown = 0.8;
      }
      // Burst of floating white feathers!
      for (let i = 0; i < 14; i++) {
        this.fx.smoke.spawn({
          pos: c.pos.clone().add(new THREE.Vector3(0, 0.5, 0)),
          vel: randomInSphere(new THREE.Vector3(), 3.8).add(new THREE.Vector3(0, 3, 0)),
          life: 1.8 + Math.random() * 0.8,
          size: 0.22, sizeEnd: 0.14, colour: new THREE.Color(1, 0.98, 0.94), alpha: 0.95, gravity: 0.7, drag: 2.2,
        });
      }
    }

    // ---- Martian Jelly-Slime reactions (Crimson Ares) ----
    if (this.planet === 'mars') {
      let slimed = false;
      for (const sl of this.slimes) {
        const d = Math.min(sl.pos.distanceTo(centre), distPointToSegment(sl.pos, origin, target));
        if (d > hitR) continue;
        const out = sl.pos.clone().sub(centre).setY(0);
        if (out.lengthSq() < 0.01) out.set(Math.random() - 0.5, 0, Math.random() - 0.5);
        out.normalize();
        const fall = 1 - Math.min(1, d / hitR);
        sl.vel.set(out.x * (8 + 14 * fall), 11 + 10 * fall, out.z * (8 + 14 * fall));
        sl.flying = true;
        if (!slimed) {
          slimed = true;
          this.sfx.slimeBloop(sl.pos);
          if (spell === 'cleave') this.onEvent?.({ banner: 'SLIME SPLIT! 🟠', colour: '#ff9648' });
        }
        this.fx.sparks(sl.pos.clone().add(new THREE.Vector3(0, 0.5, 0)), new THREE.Color(4.4, 1.8, 0.4), 16, 9, 0.28, 7);
      }
    }

    // ---- Cosmic Jellyfish & Moon-Bunny reactions (Aetheria Prime) ----
    if (this.planet === 'aether') {
      let blooped = false;
      for (const j of this.jellies) {
        const d = Math.min(j.pos.distanceTo(centre), distPointToSegment(j.pos, origin, target));
        if (d > hitR * 1.15) continue;
        const out = j.pos.clone().sub(centre).normalize();
        j.vel.copy(out.multiplyScalar(14)).add(new THREE.Vector3(0, 6, 0));
        if (!blooped) { blooped = true; this.sfx.slimeBloop(j.pos); }
        this.fx.sparks(j.pos, new THREE.Color(0.9, 3.6, 5.4), 22, 10, 0.28, 1.5);
        this.fx.sparks(j.pos, new THREE.Color(4.2, 1.1, 4.8), 16, 8, 0.24, 1.2);
      }
      for (const b of this.bunnies) {
        const d = Math.min(b.pos.distanceTo(centre), distPointToSegment(b.pos, origin, target));
        if (d > hitR) continue;
        const out = b.pos.clone().sub(centre).setY(0).normalize();
        b.vel.set(out.x * 11, 13, out.z * 11);
        this.fx.sparks(b.pos.clone().add(new THREE.Vector3(0, 0.4, 0)), new THREE.Color(1.4, 3.4, 5.2), 14, 7, 0.22, 3);
      }
    }

    // ---- Ancient Stone Guardian awakening & combat! ----
    const g = this.guardian;
    if (g.state === 'dead') return;
    const dg = Math.min(g.pos.distanceTo(centre), distPointToSegment(g.pos.clone().add(new THREE.Vector3(0, 2, 0)), origin, target));
    const directHit = dg < (spell === 'zenith' ? 22 : spell === 'meteor' ? 12 : 6.2);
    const disturb = g.state === 'sleep' && dg < REMIX.guardian.wakeDistance;
    if (directHit) {
      const dmg = spell === 'zenith' ? 5 : spell === 'meteor' ? 2 : 1;
      g.hp -= dmg;
      g.hitFlash = 0.35;
      this.fx.sparks(g.pos.clone().add(new THREE.Vector3(0, 2.2, 0)), new THREE.Color(1.4, 2.8, 5.2), 36, 12, 0.32, 7);
      this.fx.chips(g.pos.clone().add(new THREE.Vector3(0, 2.2, 0)), new THREE.Color(0.55, 0.57, 0.58), 24, 10);
      if (g.hp <= 0) {
        this.fellGuardian(g);
        this.fx.fireBurst(g.pos.clone().add(new THREE.Vector3(0, 2.2, 0)), 5.5);
        this.fx.sparks(g.pos.clone().add(new THREE.Vector3(0, 2.5, 0)), new THREE.Color(1.2, 3.2, 6.0), 80, 16, 0.38, 6);
        this.fx.shake(0.95);
      } else {
        const wasSleep = g.state === 'sleep';
        g.state = 'stagger';
        g.timer = 0.55;
        const knock = g.pos.clone().sub(centre).setY(0).normalize();
        g.vel.set(knock.x * 8, 3.2, knock.z * 8);
        this.wakeGuardianVisuals(g);
        this.sfx.guardianStomp(g.pos);
        if (wasSleep) this.onEvent?.({ banner: REMIX.guardian.wakeText, colour: '#ffae42' });
      }
    } else if (disturb) {
      g.state = 'wake';
      g.timer = 0.85;
      this.wakeGuardianVisuals(g);
      this.sfx.guardianStomp(g.pos);
      this.fx.shakeAt(g.pos, playerPos, 0.55, 45);
      this.onEvent?.({ banner: REMIX.guardian.wakeText, colour: '#ffae42' });
    }
  }

  /** Out of health, by a spell or by a crystal: torso, head, arms and legs become tumbling physics chunks. */
  private fellGuardian(g: Guardian): void {
    g.state = 'dead';
    const stoneCol = new THREE.Color(0.46, 0.50, 0.44);
    for (const piece of [g.head, g.leftArm, g.rightArm, g.leftLeg, g.rightLeg, g.torso]) {
      const vel = randomInSphere(new THREE.Vector3(), 9).add(new THREE.Vector3(0, 8 + Math.random() * 6, 0));
      const ang = randomInSphere(new THREE.Vector3(), 7);
      this.chunks.spawnObject(piece, 'stone', stoneCol, vel, ang);
    }
    g.root.visible = false;
    this.sfx.guardianStomp(g.pos);
    this.sfx.fanfare();
    this.onEvent?.({ banner: REMIX.guardian.fallText, colour: '#8fd8ff' });
  }

  private wakeGuardianVisuals(g: Guardian): void {
    g.eyeMat.color.setHex(0xffd24d);
    g.eyeMat.emissive.setHex(0xff6b1a);
    g.eyeMat.emissiveIntensity = 4.2;
    g.coreMat.emissive.setHex(0xff8c1a);
    g.coreMat.emissiveIntensity = 3.8;
  }

  private goldenFireworks(at: THREE.Vector3): void {
    this.sfx.fanfare();
    this.onEvent?.({ banner: REMIX.sheep.goldenText, colour: '#ffe066' });
    const cols = [
      new THREE.Color(5, 3.8, 0.5),
      new THREE.Color(4.5, 1.2, 3.5),
      new THREE.Color(0.8, 3.5, 5.0),
      new THREE.Color(1.2, 4.5, 1.8),
    ];
    for (let i = 0; i < 65; i++) {
      this.fx.glow.spawn({
        pos: at.clone().add(new THREE.Vector3(0, 1.2, 0)),
        vel: randomInSphere(new THREE.Vector3(), 9).add(new THREE.Vector3(0, 10, 0)),
        life: 0.9 + Math.random() * 0.7,
        size: 0.45, sizeEnd: 0,
        colour: cols[i % cols.length]!,
        gravity: 7, drag: 1.2,
      });
    }
  }

  private detonateCrystal(cr: ArcaneCrystal, playerPos: THREE.Vector3, chained: boolean): void {
    if (!cr.alive) return;
    cr.alive = false;
    cr.respawnAt = this.time + REMIX.crystals.respawnSeconds;
    cr.gem.visible = false;
    cr.halo.visible = false;
    this.onCrystalsChanged?.(this.crystalAliveStates());
    const at = cr.pos.clone().add(new THREE.Vector3(0, 1.4, 0));
    this.sfx.crystalNova(at);
    this.onCrystalNova?.(at);
    this.onEvent?.({ banner: chained ? 'ARCANE CHAIN!! ⚡' : 'ARCANE NOVA! ✨', colour: '#e296ff' });
    // Launch nearby sheep & damage Guardian if caught in the crystal nova!
    for (const s of this.sheep) {
      const d = s.pos.distanceTo(at);
      if (d < 11) {
        const out = s.pos.clone().sub(at).setY(0).normalize();
        const fall = 1 - d / 11;
        s.vel.set(out.x * (7 + 12 * fall), 9 + 8 * fall, out.z * (7 + 12 * fall));
        s.spin.set((Math.random() - 0.5) * 14, (Math.random() - 0.5) * 12, (Math.random() - 0.5) * 14);
        s.state = 'flying';
        s.timer = 3.5;
        if (s.baaCooldown <= 0) { this.sfx.sheepBaa(true, s.pos); s.baaCooldown = 1.0; }
      }
    }
    // Damage & stagger the Ancient Stone Guardian if caught in the crystal nova!
    const g = this.guardian;
    if (g.state !== 'dead' && g.pos.distanceTo(at) < 11.5) {
      g.hp -= 2;
      g.hitFlash = 0.45;
      this.fx.sparks(g.pos.clone().add(new THREE.Vector3(0, 2.2, 0)), new THREE.Color(3.6, 1.2, 5.2), 40, 12, 0.32, 7);
      if (g.hp <= 0) {
        this.fellGuardian(g);
      } else {
        g.state = 'stagger';
        g.timer = 0.65;
        const knock = g.pos.clone().sub(at).setY(0).normalize();
        g.vel.set(knock.x * 9, 3.8, knock.z * 9);
        this.wakeGuardianVisuals(g);
      }
    }
    // Chain-detonate any other crystal within 12m after a juicy staggered 140ms beat!
    for (const other of this.crystals) {
      if (other !== cr && other.alive && other.pos.distanceTo(cr.pos) < 12.5) {
        setTimeout(() => this.detonateCrystal(other, playerPos, true), 140);
      }
    }
  }

  private spawnSpores(at: THREE.Vector3, count: number): void {
    const cols = [
      new THREE.Color(4.5, 1.3, 3.2),
      new THREE.Color(1.2, 4.4, 3.0),
      new THREE.Color(4.6, 3.6, 0.8),
      new THREE.Color(2.2, 1.6, 5.0),
    ];
    for (let i = 0; i < count; i++) {
      this.fx.glow.spawn({
        pos: at.clone().add(randomInSphere(new THREE.Vector3(), 0.9)),
        vel: randomInSphere(new THREE.Vector3(), 4.5).add(new THREE.Vector3(0, 3.8 + Math.random() * 4, 0)),
        life: 0.9 + Math.random() * 0.9,
        size: 0.28 + Math.random() * 0.22,
        sizeEnd: 0,
        colour: cols[i % cols.length]!,
        gravity: 1.8,
        drag: 1.5,
      });
    }
  }

  update(dt: number, playerPos: THREE.Vector3, playerSpeed: number, blackHolePos: THREE.Vector3 | null = null): void {
    this.time += dt;
    if (this.planet === 'meadow') {
      this.updateSheep(dt, playerPos, playerSpeed, blackHolePos);
      this.updateChickens(dt, playerPos);
    } else if (this.planet === 'mars') {
      this.updateMarsSlimes(dt, playerPos, blackHolePos);
    } else {
      this.updateAetherLife(dt, playerPos, blackHolePos);
    }
    this.updateToadstools(dt, playerPos);
    this.updateCrystals(dt);
    this.updateGuardian(dt, playerPos);

    // Occasional cozy ambient creature call so every planet feels alive!
    this.ambientTimer -= dt;
    if (this.ambientTimer <= 0) {
      this.ambientTimer = 6.5 + Math.random() * 7;
      if (this.planet === 'meadow') {
        if (Math.random() < 0.65) {
          const s = this.sheep[Math.floor(Math.random() * this.sheep.length)];
          if (s && s.pos.distanceTo(playerPos) < 28 && s.baaCooldown <= 0) { this.sfx.sheepBaa(false, s.pos); s.baaCooldown = 4; }
        } else {
          const c = this.chickens[Math.floor(Math.random() * this.chickens.length)];
          if (c && c.pos.distanceTo(playerPos) < 24 && c.cluckCooldown <= 0) { this.sfx.chickenCluck(false, c.pos); c.cluckCooldown = 4; }
        }
      } else if (this.planet === 'mars') {
        const sl = this.slimes[Math.floor(Math.random() * this.slimes.length)];
        if (sl && sl.pos.distanceTo(playerPos) < 26) this.sfx.slimeBloop(sl.pos);
      } else {
        const j = this.jellies[Math.floor(Math.random() * this.jellies.length)];
        if (j && j.pos.distanceTo(playerPos) < 30) this.sfx.slimeBloop(j.pos);
      }
    }
  }

  private updateMarsSlimes(dt: number, playerPos: THREE.Vector3, hole: THREE.Vector3 | null): void {
    for (const sl of this.slimes) {
      // Spiral toward an open Black Hole!
      if (hole) {
        _v0.subVectors(hole, sl.pos);
        const d = _v0.length();
        if (d < 22 && d > 1.8) {
          sl.flying = true;
          _v0.divideScalar(d);
          sl.vel.addScaledVector(_v0, (1 - d / 22) * 28 * dt);
        }
      }
      if (sl.flying) {
        sl.vel.y -= 13.5 * dt; // Low Martian gravity!
        sl.pos.addScaledVector(sl.vel, dt);
        const g = heightAt(sl.pos.x, sl.pos.z);
        if (sl.pos.y <= g) {
          sl.pos.y = g;
          if (Math.abs(sl.vel.y) > 3.5) {
            sl.vel.y = Math.abs(sl.vel.y) * 0.58; // Super bouncy jelly rebound!
            sl.vel.x *= 0.72; sl.vel.z *= 0.72;
            this.sfx.slimeBloop(sl.pos);
          } else {
            sl.vel.set(0, 0, 0);
            sl.flying = false;
          }
        }
        sl.body.scale.set(0.85, 1.25, 0.85);
        sl.root.position.copy(sl.pos);
        continue;
      }
      const dP = sl.pos.distanceTo(playerPos);
      const flee = dP < 7.5;
      sl.hopPhase += dt * (flee ? 6.2 : 3.4);
      const hop = Math.max(0, Math.sin(sl.hopPhase));
      const squish = Math.cos(sl.hopPhase);
      if (flee) {
        _v0.subVectors(sl.pos, playerPos);
        _v0.y = 0;
        _v0.normalize();
        sl.rotY = lerpAngle(sl.rotY, Math.atan2(_v0.x, _v0.z), 6 * dt);
      } else if (Math.sin(sl.hopPhase) < -0.95) {
        _v0.subVectors(sl.home, sl.pos);
        _v0.y = 0;
        sl.rotY = _v0.length() > 7 ? Math.atan2(_v0.x, _v0.z) : sl.rotY + (Math.random() - 0.5) * 1.4;
      }
      if (hop > 0.05) {
        const spd = flee ? 4.4 : 1.9;
        sl.pos.x += Math.sin(sl.rotY) * spd * dt;
        sl.pos.z += Math.cos(sl.rotY) * spd * dt;
      }
      sl.pos.y = heightAt(sl.pos.x, sl.pos.z);
      sl.root.position.set(sl.pos.x, sl.pos.y + hop * (flee ? 1.15 : 0.65), sl.pos.z);
      sl.root.rotation.y = sl.rotY;
      // Cartoon squash & stretch jelly bounce!
      sl.body.scale.set(1 - squish * 0.18, 1 + squish * 0.24, 1 - squish * 0.18);
    }
  }

  private updateAetherLife(dt: number, playerPos: THREE.Vector3, hole: THREE.Vector3 | null): void {
    // 10 Giant Hovering Cosmic Jellyfish!
    for (const j of this.jellies) {
      j.phase += dt * 1.65;
      const pulse = Math.sin(j.phase);
      if (hole) {
        _v0.subVectors(hole, j.pos);
        const d = _v0.length();
        if (d < 24 && d > 2.0) j.vel.addScaledVector(_v0.divideScalar(d), (1 - d / 24) * 20 * dt);
      }
      // Gently drift back toward home orbit + bob vertically with pulsing bell!
      const tx = j.home.x + Math.cos(this.time * 0.28 + j.phase) * 5.2;
      const tz = j.home.z + Math.sin(this.time * 0.22 + j.phase) * 5.2;
      const ty = heightAt(tx, tz) + j.baseAlt + Math.sin(j.phase) * 0.75;
      j.vel.x += (tx - j.pos.x) * 0.5 * dt;
      j.vel.y += (ty - j.pos.y) * 0.8 * dt;
      j.vel.z += (tz - j.pos.z) * 0.5 * dt;
      j.vel.multiplyScalar(Math.exp(-2.2 * dt));
      j.pos.addScaledVector(j.vel, dt);
      j.root.position.copy(j.pos);
      j.bell.scale.set(1 + pulse * 0.16, 1 - pulse * 0.14, 1 + pulse * 0.16);
      j.tentacles.forEach((tm, idx) => {
        tm.rotation.x = Math.sin(j.phase * 1.5 + idx) * 0.28;
        tm.rotation.z = Math.cos(j.phase * 1.3 + idx) * 0.24;
      });
    }
    // 8 Glowing Moon-Bunnies bounding in low-gravity arcs!
    for (const b of this.bunnies) {
      b.hopPhase += dt * 3.8;
      const dP = b.pos.distanceTo(playerPos);
      if (dP < 6.5) {
        _v0.subVectors(b.pos, playerPos);
        _v0.y = 0;
        _v0.normalize();
        b.rotY = lerpAngle(b.rotY, Math.atan2(_v0.x, _v0.z), 7 * dt);
      }
      const hop = Math.max(0, Math.sin(b.hopPhase));
      b.vel.y -= 11.5 * dt; // Dreamy low Aether gravity!
      if (hop > 0.1) {
        b.pos.x += Math.sin(b.rotY) * (dP < 6.5 ? 5.2 : 2.4) * dt;
        b.pos.z += Math.cos(b.rotY) * (dP < 6.5 ? 5.2 : 2.4) * dt;
      }
      b.pos.addScaledVector(b.vel, dt);
      const g = heightAt(b.pos.x, b.pos.z);
      if (b.pos.y < g) { b.pos.y = g; b.vel.multiplyScalar(0.5); b.vel.y = 0; }
      b.root.position.set(b.pos.x, Math.max(b.pos.y, g + hop * 1.35), b.pos.z);
      b.root.rotation.y = b.rotY;
      b.ears.rotation.x = -0.25 + hop * 0.4;
    }
  }

  private updateToadstools(dt: number, playerPos: THREE.Vector3): void {
    for (const m of this.toadstools) {
      m.cooldown = Math.max(0, m.cooldown - dt);
      if (m.bounceAnim > 0) {
        m.bounceAnim = Math.max(0, m.bounceAnim - dt * 2.4);
        const w = Math.sin(m.bounceAnim * Math.PI * 3) * m.bounceAnim * 0.28;
        m.cap.scale.set(1 + w, 1 - w * 1.15, 1 + w);
      } else {
        m.cap.scale.set(1, 1, 1);
      }
      // Subtle ambient floating neon fairy spores around each mushroom
      if (Math.random() < dt * 2.2) {
        const a = Math.random() * Math.PI * 2;
        _v0.set(m.pos.x + Math.cos(a) * 1.5, m.pos.y + 0.7 + Math.random() * 0.9, m.pos.z + Math.sin(a) * 1.5);
        _v1.set(0, 0.55 + Math.random() * 0.4, 0);
        this.fx.glow.spawn({
          pos: _v0,
          vel: _v1,
          life: 1.4, size: 0.14, sizeEnd: 0,
          colour: Math.random() < 0.5 ? _colSporeA : _colSporeB,
          drag: 0.8,
        });
      }
      // Step or jump onto the giant toadstool cap -> BOING skyward!!
      if (m.cooldown <= 0) {
        const dx = playerPos.x - m.pos.x;
        const dz = playerPos.z - m.pos.z;
        const dy = playerPos.y - (m.pos.y + 1.1);
        if (dx * dx + dz * dz < 1.65 * 1.65 && dy > -0.7 && dy < 2.2) {
          m.cooldown = 0.85;
          m.bounceAnim = 1;
          this.sfx.boing(m.pos);
          this.spawnSpores(_v0.set(m.pos.x, m.pos.y + 1.5, m.pos.z), 42);
          this.fx.ring(_v0.set(m.pos.x, m.pos.y + 1.2, m.pos.z), _v1.set(0, 1, 0), _colToadRing, 0.5, 4.5, 0.45, 0.25);
          this.fx.shake(0.28);
          this.onPlayerLaunch?.(new THREE.Vector3(dx * 2.4, REMIX.toadstools.launchSpeed, dz * 2.4), 3.4);
          this.onEvent?.({ banner: REMIX.toadstools.text, colour: '#ff8ec7' });
        }
      }
    }
  }

  private updateCrystals(dt: number): void {
    let respawned = false;
    for (const cr of this.crystals) {
      if (!cr.alive) {
        if (this.time >= cr.respawnAt) {
          cr.alive = true;
          cr.gem.visible = true;
          cr.halo.visible = true;
          cr.gem.scale.set(0.1, 0.1, 0.1);
          this.fx.sparks(_v0.set(cr.pos.x, cr.pos.y + 1.4, cr.pos.z), _colCrystalRespawn, 16, 6, 0.22);
          respawned = true;
        }
        continue;
      }
      const hover = 1.52 + Math.sin(this.time * 2.4 + cr.phase) * 0.14;
      cr.gem.position.y = hover;
      cr.gem.rotation.y += dt * 1.4;
      const sx = damp(cr.gem.scale.x, 0.75, 8, dt);
      const sy = damp(cr.gem.scale.y, 1.55, 8, dt);
      cr.gem.scale.set(sx, sy, sx);
      cr.halo.position.y = hover;
      cr.halo.rotation.z -= dt * 2.1;
      cr.halo.rotation.x = Math.PI * 0.36 + Math.sin(this.time * 1.8 + cr.phase) * 0.22;
      if (Math.random() < dt * 3.5) {
        _v0.set(cr.pos.x + (Math.random() - 0.5) * 0.8, cr.pos.y + hover, cr.pos.z + (Math.random() - 0.5) * 0.8);
        _v1.set(0, 0.8, 0);
        this.fx.glow.spawn({
          pos: _v0,
          vel: _v1, life: 0.7, size: 0.15, sizeEnd: 0,
          colour: _colCrystal, drag: 1,
        });
      }
    }
    if (respawned) this.onCrystalsChanged?.(this.crystalAliveStates());
  }

  private updateSheep(dt: number, playerPos: THREE.Vector3, playerSpeed: number, hole: THREE.Vector3 | null): void {
    for (const s of this.sheep) {
      s.baaCooldown = Math.max(0, s.baaCooldown - dt);
      // Swirling Black Hole pulls nearby sheep right off the ground in comedic spiral orbits!
      if (hole) {
        _v0.subVectors(hole, s.pos);
        const d = _v0.length();
        if (d < 22 && d > 1.8) {
          s.state = 'flying';
          _v0.divideScalar(d);
          _v1.set(-_v0.z, 0.35, _v0.x).normalize();
          const pull = (1 - d / 22) * 32 * dt;
          s.vel.addScaledVector(_v0, pull).addScaledVector(_v1, pull * 0.65);
          s.spin.set(8, 10, -7);
          if (s.baaCooldown <= 0) { this.sfx.sheepBaa(true, s.pos); s.baaCooldown = 1.6; }
        }
      }
      // Regrow sheared wool with a cute spring pop!
      if (s.shearedUntil > 0 && this.time > s.shearedUntil) {
        s.shearedUntil = 0;
        s.woolGroup.visible = true;
        s.woolGroup.scale.setScalar(0.2);
      }
      const targetWool = this.time < s.electroUntil ? 1.42 : 1.0;
      const curScale = damp(s.woolGroup.scale.x, targetWool, 7, dt);
      s.woolGroup.scale.setScalar(curScale);
      if (this.time < s.electroUntil && Math.random() < dt * 10) {
        _v0.set(s.pos.x + (Math.random() - 0.5) * 0.8, s.pos.y + 0.75, s.pos.z + (Math.random() - 0.5) * 0.8);
        this.fx.glow.spawn({
          pos: _v0,
          vel: randomInSphere(_v1, 1.8),
          life: 0.22, size: 0.16, sizeEnd: 0, colour: _colElectro, drag: 3,
        });
      }
      // Rare Golden Sheep shimmer motes!
      if (s.golden && s.woolGroup.visible && Math.random() < dt * 5) {
        _v0.set(s.pos.x + (Math.random() - 0.5) * 0.7, s.pos.y + 0.8, s.pos.z + (Math.random() - 0.5) * 0.7);
        _v1.set(0, 0.9, 0);
        this.fx.glow.spawn({
          pos: _v0,
          vel: _v1, life: 0.7, size: 0.14, sizeEnd: 0, colour: _colGold, drag: 1,
        });
      }
      // Big shocked googly eyes when fleeing, flying, sheared or electro-puffed!
      const shocked = s.state === 'flying' || s.state === 'flee' || this.time < s.electroUntil || this.time < s.shearedUntil;
      const eyeS = damp(s.eyes[0]!.scale.x, shocked ? 1.55 : 1.0, 12, dt);
      for (const e of s.eyes) e.scale.setScalar(eyeS);

      if (s.state === 'flying') {
        s.vel.y -= 20 * dt;
        s.pos.addScaledVector(s.vel, dt);
        s.root.rotation.x += s.spin.x * dt;
        s.root.rotation.y += s.spin.y * dt;
        s.root.rotation.z += s.spin.z * dt;
        const g = heightAt(s.pos.x, s.pos.z);
        if (s.pos.y <= g) {
          s.pos.y = g;
          if (Math.abs(s.vel.y) > 4.5) {
            s.vel.y = Math.abs(s.vel.y) * 0.42;
            s.vel.x *= 0.65; s.vel.z *= 0.65;
            if (streamInfo(s.pos.x, s.pos.z).d < STREAM_HALF_WIDTH + 0.6) {
              this.sfx.splash(0.85, s.pos);
              _v0.set(s.pos.x, s.pos.y + 0.3, s.pos.z);
              for (let k = 0; k < 14; k++) {
                randomInSphere(_v1, 2.6).y += 5.5;
                this.fx.smoke.spawn({
                  pos: _v0,
                  vel: _v1,
                  life: 0.7, size: 0.32, sizeEnd: 0.75, colour: _colSplash, alpha: 0.75, gravity: 14, drag: 1,
                });
              }
            } else {
              this.fx.dust(s.pos, 0.9, 6);
            }
          } else {
            s.vel.set(0, 0, 0);
            s.state = 'flee';
            s.timer = 3.2;
            s.root.rotation.set(0, s.rotY, 0);
          }
        }
        s.root.position.copy(s.pos);
        continue;
      }

      // Startle if player runs/walks close!
      const dPlayer = s.pos.distanceTo(playerPos);
      const scareDist = playerSpeed > 5.5 ? REMIX.sheep.scareDistanceRunning : REMIX.sheep.scareDistance;
      if (dPlayer < scareDist && s.state !== 'flee') {
        s.state = 'flee';
        s.timer = 2.8 + Math.random() * 1.5;
        if (s.baaCooldown <= 0) {
          this.sfx.sheepBaa(false, s.pos);
          s.baaCooldown = 2.5;
        }
      }

      s.timer -= dt;
      let moveSpeed = 0;
      if (s.state === 'flee') {
        _v0.subVectors(s.pos, playerPos);
        _v0.y = 0;
        if (_v0.lengthSq() > 0.01) {
          _v0.normalize();
          const wantYaw = Math.atan2(_v0.x, _v0.z);
          s.rotY = lerpAngle(s.rotY, wantYaw, 9 * dt);
        }
        moveSpeed = this.time < s.shearedUntil ? REMIX.sheep.shornFleeSpeed : REMIX.sheep.fleeSpeed;
        if (s.timer <= 0 && dPlayer > 11) { s.state = 'graze'; s.timer = 2 + Math.random() * 3; }
      } else if (s.state === 'wander') {
        _v0.subVectors(s.target, s.pos);
        _v0.y = 0;
        if (_v0.lengthSq() < 0.49 || s.timer <= 0) {
          s.state = 'graze';
          s.timer = 2.5 + Math.random() * 4;
        } else {
          s.rotY = lerpAngle(s.rotY, Math.atan2(_v0.x, _v0.z), 4 * dt);
          moveSpeed = REMIX.sheep.walkSpeed;
        }
      } else {
        // Grazing
        if (s.timer <= 0) {
          s.state = 'wander';
          s.timer = 3 + Math.random() * 4;
          const a = Math.random() * Math.PI * 2, r = 2 + Math.random() * 7;
          s.target.set(s.home.x + Math.cos(a) * r, 0, s.home.z + Math.sin(a) * r);
        }
      }

      if (moveSpeed > 0) {
        const nx = s.pos.x + Math.sin(s.rotY) * moveSpeed * dt;
        const nz = s.pos.z + Math.cos(s.rotY) * moveSpeed * dt;
        // Keep out of the deep stream channel
        if (streamInfo(nx, nz).d > STREAM_HALF_WIDTH + 0.8) {
          s.pos.x = nx; s.pos.z = nz;
        } else {
          s.rotY += Math.PI * 0.65;
        }
      }
      // Subtle vertical bounce + leg trot animation
      s.vel.y = Math.max(-18, s.vel.y - 20 * dt);
      const ground = heightAt(s.pos.x, s.pos.z);
      s.pos.y = Math.max(ground, s.pos.y + s.vel.y * dt);
      if (s.pos.y <= ground) s.vel.y = 0;

      s.hopPhase += dt * (moveSpeed > 3 ? 14 : moveSpeed > 0 ? 7 : 2.5);
      const bounce = moveSpeed > 0 ? Math.abs(Math.sin(s.hopPhase)) * (moveSpeed > 3 ? 0.24 : 0.06) : 0;
      s.root.position.set(s.pos.x, s.pos.y + bounce, s.pos.z);
      s.root.rotation.set(0, s.rotY, moveSpeed > 3 ? Math.sin(s.hopPhase) * 0.08 : 0);

      // Head dips down when grazing, perks up when fleeing!
      const wantHeadX = s.state === 'graze' ? 0.72 + Math.sin(this.time * 4.5 + s.hopPhase) * 0.1 : -0.08;
      s.head.rotation.x = damp(s.head.rotation.x, wantHeadX, 8, dt);
      const swing = moveSpeed > 0 ? Math.sin(s.hopPhase) * (moveSpeed > 3 ? 0.85 : 0.4) : 0;
      s.legs[0]!.rotation.x = swing; s.legs[3]!.rotation.x = swing;
      s.legs[1]!.rotation.x = -swing; s.legs[2]!.rotation.x = -swing;
    }
  }

  private updateChickens(dt: number, playerPos: THREE.Vector3): void {
    for (const c of this.chickens) {
      c.cluckCooldown = Math.max(0, c.cluckCooldown - dt);
      const dPlayer = c.pos.distanceTo(playerPos);
      if (dPlayer < 4.5 && c.state !== 'flutter') {
        _v0.subVectors(c.pos, playerPos);
        _v0.y = 0;
        _v0.normalize();
        c.vel.set(_v0.x * 5.2, 5.2, _v0.z * 5.2);
        c.state = 'flutter';
        c.timer = 1.8;
        if (c.cluckCooldown <= 0) { this.sfx.chickenCluck(true, c.pos); c.cluckCooldown = 1.4; }
      }

      if (c.state === 'flutter') {
        // Gentle chicken glide-gravity!
        c.vel.y -= 9.5 * dt;
        c.pos.addScaledVector(c.vel, dt);
        c.rotY = Math.atan2(c.vel.x, c.vel.z);
        const g = heightAt(c.pos.x, c.pos.z);
        c.flapPhase += dt * 28;
        c.leftWing.rotation.z = 0.6 + Math.sin(c.flapPhase) * 0.85;
        c.rightWing.rotation.z = -0.6 - Math.sin(c.flapPhase) * 0.85;
        if (c.pos.y <= g) {
          c.pos.y = g;
          c.vel.set(0, 0, 0);
          c.state = 'walk';
          c.timer = 2.0;
          const a = Math.random() * Math.PI * 2;
          c.target.set(c.home.x + Math.cos(a) * 5, 0, c.home.z + Math.sin(a) * 5);
        }
        c.root.position.copy(c.pos);
        c.root.rotation.y = c.rotY;
        continue;
      }

      c.timer -= dt;
      c.leftWing.rotation.z = damp(c.leftWing.rotation.z, 0.1, 10, dt);
      c.rightWing.rotation.z = damp(c.rightWing.rotation.z, -0.1, 10, dt);
      if (c.state === 'walk') {
        _v0.subVectors(c.target, c.pos);
        _v0.y = 0;
        if (_v0.lengthSq() < 0.25 || c.timer <= 0) {
          c.state = 'peck';
          c.timer = 1.5 + Math.random() * 2.5;
        } else {
          c.rotY = lerpAngle(c.rotY, Math.atan2(_v0.x, _v0.z), 8 * dt);
          c.pos.x += Math.sin(c.rotY) * 1.9 * dt;
          c.pos.z += Math.cos(c.rotY) * 1.9 * dt;
        }
        c.head.rotation.x = Math.sin(this.time * 14 + c.flapPhase) * 0.2;
      } else {
        // Bobbing peck!
        c.head.rotation.x = Math.max(0, Math.sin(this.time * 9 + c.flapPhase)) * 0.78;
        if (c.timer <= 0) {
          c.state = 'walk';
          c.timer = 2 + Math.random() * 3;
          const a = Math.random() * Math.PI * 2, r = 1.5 + Math.random() * 5;
          c.target.set(c.home.x + Math.cos(a) * r, 0, c.home.z + Math.sin(a) * r);
        }
      }
      c.pos.y = heightAt(c.pos.x, c.pos.z);
      c.root.position.copy(c.pos);
      c.root.rotation.y = c.rotY;
    }
  }

  private updateGuardian(dt: number, playerPos: THREE.Vector3): void {
    const g = this.guardian;
    if (g.state === 'dead') return;
    if (g.hitFlash > 0) {
      g.hitFlash = Math.max(0, g.hitFlash - dt);
      g.coreMat.emissiveIntensity = 3.8 + g.hitFlash * 25;
    }
    if (g.state === 'sleep') {
      // Gentle slumbering rise & fall with sleepy cyan rune glow
      g.torso.position.y = 1.38 + Math.sin(this.time * 1.4) * 0.06;
      g.head.rotation.x = 0.25 + Math.sin(this.time * 1.4) * 0.05;
      g.leftArm.rotation.x = 0.25;
      g.rightArm.rotation.x = 0.25;
      g.root.position.set(g.pos.x, heightAt(g.pos.x, g.pos.z), g.pos.z);
      g.root.rotation.y = g.rotY;
      return;
    }
    if (g.state === 'wake') {
      g.timer -= dt;
      g.torso.position.y = damp(g.torso.position.y, 1.55, 6, dt);
      g.head.rotation.x = damp(g.head.rotation.x, -0.15, 6, dt);
      g.leftArm.rotation.x = damp(g.leftArm.rotation.x, -1.35, 5, dt);
      g.rightArm.rotation.x = damp(g.rightArm.rotation.x, -1.35, 5, dt);
      if (g.timer <= 0) g.state = 'chase';
      return;
    }
    if (g.state === 'stagger') {
      g.timer -= dt;
      g.vel.y -= 18 * dt;
      g.pos.addScaledVector(g.vel, dt);
      const gy = heightAt(g.pos.x, g.pos.z);
      if (g.pos.y < gy) { g.pos.y = gy; g.vel.multiplyScalar(0.5); }
      g.root.position.copy(g.pos);
      if (g.timer <= 0) g.state = 'chase';
      return;
    }
    // Lumber-chasing & telegraphed Ground-Slam attack!
    g.slamCooldown = Math.max(0, g.slamCooldown - dt);
    _v0.subVectors(playerPos, g.pos);
    _v0.y = 0;
    const dist = _v0.length();
    if (dist > 0.1 && g.state !== 'slam') {
      g.rotY = lerpAngle(g.rotY, Math.atan2(_v0.x, _v0.z), 3.2 * dt);
    }
    if (g.state === 'slam') {
      g.timer -= dt;
      if (g.timer > 0.35) {
        // Telegraphed wind-up: hoist both massive stone fists overhead!
        g.leftArm.rotation.x = damp(g.leftArm.rotation.x, -2.55, 8, dt);
        g.rightArm.rotation.x = damp(g.rightArm.rotation.x, -2.55, 8, dt);
        g.torso.position.y = damp(g.torso.position.y, 1.78, 7, dt);
        g.coreMat.emissiveIntensity = 8.5 + Math.sin(this.time * 36) * 2.5;
      } else {
        // SMASH DOWN!
        g.leftArm.rotation.x = damp(g.leftArm.rotation.x, 0.55, 22, dt);
        g.rightArm.rotation.x = damp(g.rightArm.rotation.x, 0.55, 22, dt);
        g.torso.position.y = damp(g.torso.position.y, 1.24, 22, dt);
        if (!g.slammed) {
          g.slammed = true;
          _v1.set(g.pos.x + Math.sin(g.rotY) * 1.4, g.pos.y + 0.25, g.pos.z + Math.cos(g.rotY) * 1.4);
          this.sfx.guardianStomp(_v1);
          this.fx.ring(_v1, _v2.set(0, 1, 0), new THREE.Color(4.0, 1.8, 0.4), 0.8, 9.5, 0.55, 0.28);
          this.fx.dust(_v1, 3.2, 34);
          this.fx.sparks(_v2.set(_v1.x, _v1.y + 0.4, _v1.z), new THREE.Color(4.5, 2.2, 0.5), 32, 12, 0.32, 8);
          this.fx.shakeAt(_v1, playerPos, 0.8, 34);
          // Toss any nearby sheep & playfully bounce the player back!
          for (const s of this.sheep) {
            if (s.pos.distanceTo(_v1) < 10) {
              _v2.subVectors(s.pos, _v1);
              _v2.y = 0;
              _v2.normalize();
              s.vel.set(_v2.x * 11, 11, _v2.z * 11);
              s.spin.set(6, 8, -5);
              s.state = 'flying';
              s.timer = 3.0;
            }
          }
          if (dist < REMIX.guardian.slamReach) {
            const inv = dist > 1e-4 ? 1 / dist : 1;
            this.onPlayerLaunch?.(new THREE.Vector3(_v0.x * inv * 11, 8.2, _v0.z * inv * 11), 1.4);
          }
        }
      }
      if (g.timer <= 0) {
        g.state = 'chase';
        g.slamCooldown = REMIX.guardian.slamPause;
        g.coreMat.emissiveIntensity = 3.8;
      }
    } else if (dist > 5.8) {
      const spd = REMIX.guardian.walkSpeed;
      g.pos.x += Math.sin(g.rotY) * spd * dt;
      g.pos.z += Math.cos(g.rotY) * spd * dt;
      g.walkPhase += dt * 4.2;
      const stepSin = Math.sin(g.walkPhase);
      g.leftLeg.rotation.x = stepSin * 0.45;
      g.rightLeg.rotation.x = -stepSin * 0.45;
      g.leftArm.rotation.x = -0.35 - stepSin * 0.6;
      g.rightArm.rotation.x = -0.35 + stepSin * 0.6;
      g.torso.position.y = 1.48 + Math.abs(stepSin) * 0.14;
      g.torso.rotation.z = stepSin * 0.08;
      // Heavy booming footsteps with camera shake!
      const sign = stepSin >= 0 ? 1 : -1;
      if (sign !== g.lastStepSign) {
        g.lastStepSign = sign;
        this.fx.dust(g.pos, 1.4, 8);
        this.fx.shakeAt(g.pos, playerPos, 0.25, 36);
      }
    } else if (g.slamCooldown <= 0) {
      g.state = 'slam';
      g.timer = 1.05;
      g.slammed = false;
    } else {
      // Menacing chest-pound wait between slams
      g.walkPhase += dt * 5.2;
      const slam = Math.sin(g.walkPhase);
      g.leftArm.rotation.x = -1.1 + Math.max(0, slam) * 1.1;
      g.rightArm.rotation.x = -1.1 + Math.max(0, -slam) * 1.1;
      g.torso.position.y = 1.48;
    }
    g.head.rotation.x = damp(g.head.rotation.x, 0.05, 6, dt);
    g.pos.y = heightAt(g.pos.x, g.pos.z);
    g.root.position.copy(g.pos);
    g.root.rotation.y = g.rotY;
  }
}

function lerpAngle(cur: number, target: number, k: number): number {
  const d = Math.atan2(Math.sin(target - cur), Math.cos(target - cur));
  return cur + d * Math.min(1, k);
}

function distPointToSegment(p: THREE.Vector3, a: THREE.Vector3, b: THREE.Vector3): number {
  const abx = b.x - a.x, aby = b.y - a.y, abz = b.z - a.z;
  const lenSq = abx * abx + aby * aby + abz * abz;
  if (lenSq < 1e-4) return p.distanceTo(a);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * abx + (p.y - a.y) * aby + (p.z - a.z) * abz) / lenSq));
  const dx = p.x - (a.x + abx * t), dy = p.y - (a.y + aby * t), dz = p.z - (a.z + abz * t);
  return Math.hypot(dx, dy, dz);
}
