/**
 * Craters and Earth-Rending Cleave Trenches carved into the ground.
 * Kept free of imports so terrain height queries can include them without an import cycle.
 */

export interface Crater { x: number; z: number; r: number; depth: number; rim: number }
export interface SlashGash { ax: number; az: number; bx: number; bz: number; width: number; depth: number }

export const craters: Crater[] = [];
export const slashes: SlashGash[] = [];

/** Height change of one crater at distance d (in crater radii) from its centre. */
export function craterProfile(d: number, c: Crater): number {
  const bowl = d < 1 ? -c.depth * Math.pow(1 - d * d, 1.4) : 0;
  const rim = c.rim * Math.exp(-(((d - 0.98) / 0.3) ** 2));
  return bowl + rim;
}

/** Perpendicular distance from point (x, z) to segment A->B, plus segment parameter t in [0..1]. */
export function distToSlash(x: number, z: number, s: SlashGash): { dist: number; t: number } {
  const abx = s.bx - s.ax, abz = s.bz - s.az;
  const lenSq = abx * abx + abz * abz;
  const t = lenSq > 1e-4 ? Math.max(0, Math.min(1, ((x - s.ax) * abx + (z - s.az) * abz) / lenSq)) : 0;
  const px = s.ax + abx * t, pz = s.az + abz * t;
  return { dist: Math.hypot(x - px, z - pz), t };
}

/** V-shaped torn trench with raised soil banks along a Cleave slash! */
export function slashProfile(dist: number, t: number, s: SlashGash): number {
  const endTaper = Math.sin(Math.min(1, Math.max(0, t)) * Math.PI);
  const w = s.width * (0.45 + 0.55 * Math.sqrt(endTaper));
  const u = dist / Math.max(0.25, w);
  if (u > 2.4) return 0;
  const trench = u < 1 ? -s.depth * Math.pow(1 - u * u, 1.6) * (0.4 + 0.6 * endTaper) : 0;
  const bank = s.depth * 0.24 * Math.exp(-(((u - 1.12) / 0.38) ** 2)) * endTaper;
  return trench + bank;
}

/** Total height change from every crater and Cleave ground trench at (x, z). */
export function craterDelta(x: number, z: number): number {
  let h = 0;
  for (const c of craters) {
    const dx = x - c.x, dz = z - c.z;
    const r2 = dx * dx + dz * dz, reach = c.r * 2;
    if (r2 > reach * reach) continue;
    h += craterProfile(Math.sqrt(r2) / c.r, c);
  }
  for (const s of slashes) {
    const minX = Math.min(s.ax, s.bx) - s.width * 2.5;
    const maxX = Math.max(s.ax, s.bx) + s.width * 2.5;
    const minZ = Math.min(s.az, s.bz) - s.width * 2.5;
    const maxZ = Math.max(s.az, s.bz) + s.width * 2.5;
    if (x < minX || x > maxX || z < minZ || z > maxZ) continue;
    const { dist, t } = distToSlash(x, z, s);
    h += slashProfile(dist, t, s);
  }
  return Math.max(-9, h);
}
