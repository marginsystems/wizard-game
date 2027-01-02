import * as THREE from 'three';

const TEXTURE_SLOTS = [
  'map',
  'normalMap',
  'roughnessMap',
  'metalnessMap',
  'emissiveMap',
  'aoMap',
  'alphaMap',
  'bumpMap',
  'envMap',
] as const;

function num(v: number): string {
  return Number.isFinite(v) ? v.toFixed(6) : String(v);
}

function colorKey(c: THREE.Color | undefined): string {
  return c ? `${num(c.r)},${num(c.g)},${num(c.b)}` : '';
}

function textureIdentity(tex: THREE.Texture): string {
  const img = tex.image as { currentSrc?: string; src?: string } | null | undefined;
  const uri = img && typeof img === 'object' ? (img.currentSrc || img.src || '') : '';
  if (uri) return `uri:${uri}`;
  return `src:${tex.source.uuid}`;
}

function textureKey(tex: THREE.Texture | null | undefined): string {
  if (!tex) return '';
  return [
    textureIdentity(tex),
    tex.colorSpace,
    tex.wrapS,
    tex.wrapT,
    tex.flipY ? 1 : 0,
    num(tex.repeat.x),
    num(tex.repeat.y),
    num(tex.offset.x),
    num(tex.offset.y),
    num(tex.rotation),
    num(tex.center.x),
    num(tex.center.y),
    tex.magFilter,
    tex.minFilter,
    tex.anisotropy,
  ].join(',');
}

/**
 * Strict structural signature of a Three.js material covering class, custom shader cache key,
 * textures (source/URI + sampler/UV transform), PBR/Lambert scalars, colours, transparency,
 * shading flags, and gameplay userData markers. Two materials with the same signature draw
 * identically and behave identically in slicing and batching.
 */
export function materialSignature(m: THREE.Material): string {
  const rec = m as unknown as Record<string, unknown>;
  const parts: string[] = [
    m.type,
    m.customProgramCacheKey(),
    m.name === 'HS_painted' ? 'HS_painted' : '',
    m.userData['card'] === true ? 'card' : '',
    m.userData['cutGlow'] === true ? 'cutGlow' : '',
    m.vertexColors ? '1' : '0',
    num(m.alphaTest),
    String(m.side),
    m.transparent ? '1' : '0',
    num(m.opacity),
    m.depthWrite ? '1' : '0',
    m.depthTest ? '1' : '0',
    String(m.blending),
    m.toneMapped ? '1' : '0',
    m.polygonOffset ? `po:${m.polygonOffsetFactor}:${m.polygonOffsetUnits}` : '0',
  ];

  const color = rec['color'];
  parts.push(color instanceof THREE.Color ? colorKey(color) : '');

  const emissive = rec['emissive'];
  parts.push(emissive instanceof THREE.Color ? colorKey(emissive) : '');
  const emissiveIntensity = rec['emissiveIntensity'];
  parts.push(typeof emissiveIntensity === 'number' ? num(emissiveIntensity) : '');

  const roughness = rec['roughness'];
  parts.push(typeof roughness === 'number' ? num(roughness) : '');
  const metalness = rec['metalness'];
  parts.push(typeof metalness === 'number' ? num(metalness) : '');
  const flatShading = rec['flatShading'];
  parts.push(typeof flatShading === 'boolean' ? (flatShading ? '1' : '0') : '');
  const fog = rec['fog'];
  parts.push(typeof fog === 'boolean' ? (fog ? '1' : '0') : '');
  const wireframe = rec['wireframe'];
  parts.push(typeof wireframe === 'boolean' ? (wireframe ? '1' : '0') : '');
  const envMapIntensity = rec['envMapIntensity'];
  parts.push(typeof envMapIntensity === 'number' ? num(envMapIntensity) : '');

  for (const slot of TEXTURE_SLOTS) {
    const tex = rec[slot];
    parts.push(tex instanceof THREE.Texture ? textureKey(tex) : '');
  }

  const normalScale = rec['normalScale'];
  if (rec['normalMap'] instanceof THREE.Texture && normalScale instanceof THREE.Vector2) {
    parts.push(`ns:${num(normalScale.x)},${num(normalScale.y)}`);
  }
  const bumpScale = rec['bumpScale'];
  if (rec['bumpMap'] instanceof THREE.Texture && typeof bumpScale === 'number') {
    parts.push(`bs:${num(bumpScale)}`);
  }
  const aoMapIntensity = rec['aoMapIntensity'];
  if (rec['aoMap'] instanceof THREE.Texture && typeof aoMapIntensity === 'number') {
    parts.push(`ao:${num(aoMapIntensity)}`);
  }

  return parts.join('|');
}

/**
 * Deduplicate structurally identical materials against `canonical`. Returns the canonical
 * material and records any replaced duplicate in `replaced` for safe deferred disposal.
 */
export function canonicalizeMaterial<T extends THREE.Material>(
  canonical: Map<string, THREE.Material>,
  material: T,
  replaced?: Set<THREE.Material>,
): T {
  const key = materialSignature(material);
  const existing = canonical.get(key);
  if (existing) {
    if (existing !== material) replaced?.add(material);
    return existing as T;
  }
  canonical.set(key, material);
  return material;
}

/** Dispose every material in `replaced` that is not retained in `canonical`. */
export function disposeReplacedMaterials(
  replaced: Iterable<THREE.Material>,
  canonical?: Map<string, THREE.Material>,
): void {
  const kept = canonical ? new Set(canonical.values()) : null;
  for (const m of replaced) {
    if (!kept || !kept.has(m)) m.dispose();
  }
}
