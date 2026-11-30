/**
 * Craters punched into the ground. Kept free of imports so terrain height
 * queries can include them without an import cycle.
 */

export interface Crater { x: number; z: number; r: number; depth: number; rim: number }

export const craters: Crater[] = [];

/** Height change of one crater at distance d (in crater radii) from its centre. */
export function craterProfile(d: number, c: Crater): number {
  const bowl = d < 1 ? -c.depth * Math.pow(1 - d * d, 1.4) : 0;
  const rim = c.rim * Math.exp(-(((d - 0.98) / 0.3) ** 2));
  return bowl + rim;
}

/** Total height change from every crater at (x, z). */
export function craterDelta(x: number, z: number): number {
  let h = 0;
  for (const c of craters) {
    const dx = x - c.x, dz = z - c.z;
    const r2 = dx * dx + dz * dz, reach = c.r * 2;
    if (r2 > reach * reach) continue;
    h += craterProfile(Math.sqrt(r2) / c.r, c);
  }
  return Math.max(-9, h);
}
