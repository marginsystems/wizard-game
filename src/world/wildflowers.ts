import * as THREE from 'three';
import { type NatureKit, NatureInstancer, natureTime } from './nature.ts';
import { heightAt, PATHS, pathDistance, STREAM, WATER_RIBBON_HALF_WIDTH, streamInfo } from './terrain.ts';
import type { Town } from './town.ts';
import { mulberry32 } from '../util.ts';

type Point = [number, number, number];

/** Vertex-coloured lupines and reedmace. Each completed plant shares one geometry across all its drifts. */
function plant(kind: 'lupine' | 'reed'): THREE.Mesh {
  const vertices: number[] = [], colours: number[] = [];
  const colour = new THREE.Color();
  function triangle(a: Point, b: Point, c: Point, hex: number): void {
    vertices.push(...a, ...b, ...c);
    colour.setHex(hex);
    for (let i = 0; i < 3; i++) colours.push(colour.r, colour.g, colour.b);
  }
  function stalk(x: number, z: number, low: number, high: number, r: number, hex: number): void {
    for (let i = 0; i < 5; i++) {
      const a = i * Math.PI * 0.4, b = (i + 1) * Math.PI * 0.4;
      const ax = x + r * Math.cos(a), az = z + r * Math.sin(a);
      const bx = x + r * Math.cos(b), bz = z + r * Math.sin(b);
      triangle([ax, low, az], [ax, high, az], [bx, high, bz], hex);
      triangle([ax, low, az], [bx, high, bz], [bx, low, bz], hex);
      triangle([ax, high, az], [x, high + r, z], [bx, high, bz], hex);
    }
  }
  function leaf(angle: number, base: number, reach: number, rise: number, width: number): void {
    const x = Math.cos(angle), z = Math.sin(angle);
    const root: Point = [0, base, 0], tip: Point = [x * reach, base + rise, z * reach];
    const fold: Point = [x * reach * 0.46, base + rise * 0.77, z * reach * 0.46];
    for (const side of [-1, 1]) {
      const edge: Point = [fold[0] - side * z * width, fold[1] - width * 0.6, fold[2] + side * x * width];
      const hex = side > 0 ? 0x779857 : 0x4c7959;
      triangle(root, edge, fold, hex);
      triangle(fold, edge, tip, hex);
    }
  }
  if (kind === 'lupine') {
    stalk(0, 0, 0, 0.82, 0.009, 0x668256);
    for (let i = 0; i < 11; i++) leaf(i * 2.4, 0.12 + i * 0.018, 0.16 - i * 0.006, 0.095, 0.024);
    for (let row = 0; row < 7; row++) {
      const y = 0.43 + row * 0.063, radius = 0.062 - row * 0.0056;
      for (let i = 0; i < 5; i++) {
        const a = i * Math.PI * 0.4 + row * 1.7, x = Math.cos(a), z = Math.sin(a);
        const tip: Point = [x * radius, y + radius * 0.53, z * radius];
        const hood: Point = [x * radius * 0.62, y + radius * 1.05, z * radius * 0.62];
        for (const side of [-1, 1]) {
          const wing: Point = [radius * (x * 0.6 - z * side * 0.42), y + 0.017, radius * (z * 0.6 + x * side * 0.42)];
          triangle([0, y, 0], wing, tip, 0x525cb7);
          triangle(tip, wing, hood, 0x8597ef);
          triangle(hood, wing, [0, y + 0.04, 0], 0xcad5ff);
        }
      }
    }
  } else {
    for (let i = 0; i < 9; i++) leaf(i * 2.4, 0, 0.24 + 0.07 * Math.cos(i), 0.49 + 0.18 * Math.sin(i), 0.016);
    for (const [x, z, h] of [[0, 0, 0.94], [0.085, 0.09, 0.73], [-0.12, 0.045, 0.82]] as const) {
      stalk(x, z, 0, h, 0.008, 0x748657);
      stalk(x, z, h - 0.19, h - 0.035, 0.021, 0x795439);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colours, 3));
  geo.computeVertexNormals();
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
  mat.onBeforeCompile = (shader) => {
    shader.uniforms['uTime'] = natureTime;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uTime;');
    // Offset in world space so rotated instances lean with the same wind front as the grass.
    shader.vertexShader = shader.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
      #ifdef USE_INSTANCING
        vec2 origin = instanceMatrix[3].xz;
        float phase = dot(origin, vec2(0.58, 0.31)) - uTime * 1.95;
        vec3 breeze = vec3(0.89, 0.0, 0.45) * (0.028 + 0.052 * sin(phase));
        transformed += transpose(mat3(instanceMatrix)) * breeze * position.y * position.y
          / max(dot(instanceMatrix[0].xyz, instanceMatrix[0].xyz), 0.001);
      #endif`);
  };
  return new THREE.Mesh(geo, mat);
}

export function dressVerges(kit: NatureKit, inst: NatureInstancer, town: Town): void {
  kit.set('Lupine', plant('lupine'));
  kit.set('Reedmace', plant('reed'));
  const rand = mulberry32(294);
  const tints = [0xffffff, 0xc6dbff, 0xf0ceff].map(hex => new THREE.Color(hex));
  for (const path of PATHS) {
    for (let i = 3; i < path.length; i += 3 + Math.floor(rand() * 5)) {
      const [px, pz] = path[i]!, [ax, az] = path[i - 1]!;
      const heading = Math.atan2(pz - az, px - ax) + (rand() < 0.5 ? 1 : -1) * Math.PI / 2;
      const x = px + Math.cos(heading) * 2.35, z = pz + Math.sin(heading) * 2.35;
      const tint = tints[Math.floor(rand() * tints.length)]!;
      for (let j = 0; j < 12; j++) {
        const dx = x + (rand() - 0.5) * 3.8, dz = z + (rand() - 0.5) * 2.4;
        if (pathDistance(dx, dz) < 1.45 || town.blocked(dx, dz, 0.2) || streamInfo(dx, dz).d < WATER_RIBBON_HALF_WIDTH) continue;
        inst.place('Lupine', dx, heightAt(dx, dz) - 0.035, dz, rand() * Math.PI * 2, 0.63 + rand() * 0.41, tint, false);
      }
    }
  }
  for (let i = 2; i < STREAM.length - 1; i += 3 + Math.floor(rand() * 6)) {
    const [px, pz] = STREAM[i]!, [ax, az] = STREAM[i - 1]!;
    const angle = Math.atan2(pz - az, px - ax), side = rand() < 0.5 ? -1 : 1;
    for (let j = 0; j < 12; j++) {
      const along = (rand() - 0.5) * 5, across = (WATER_RIBBON_HALF_WIDTH + 0.12 + rand() * 0.74) * side;
      const x = px + Math.cos(angle) * along - Math.sin(angle) * across;
      const z = pz + Math.sin(angle) * along + Math.cos(angle) * across;
      if (town.blocked(x, z, 0.2) || streamInfo(x, z).d < WATER_RIBBON_HALF_WIDTH) continue;
      const reed = j % 3 !== 0;
      inst.place(reed ? 'Reedmace' : 'Pebble_Round_2', x, heightAt(x, z) - 0.045, z, rand() * 6.28, (reed ? 0.80 : 0.50) + rand() * 0.46, undefined, false);
    }
  }
}
