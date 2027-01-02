import * as THREE from 'three';

/**
 * Loads each model and picture once.
 *
 * The arcade plays games in a sandbox that keeps no HTTP cache, so a picture named by ten models used to be ten
 * downloads, ten decodes and ten copies on the graphics card.
 */

const sources = new Map<unknown, THREE.Texture['source']>();
const byName = new Map<string, THREE.Texture>();

/** Share downloads until the returned function is called, which also lets go of the files. */
export function shareDownloads(): () => void {
  THREE.Cache.enabled = true;
  return () => {
    THREE.Cache.enabled = false;
    THREE.Cache.clear();
    sources.clear();
    byName.clear();
  };
}

/** Point textures that show the same picture at one source, so it is uploaded once. Call before the first draw. */
export function sharePicture(tex: THREE.Texture | null): void {
  if (!tex) return;
  if (tex.image) {
    const known = sources.get(tex.image);
    if (known) tex.source = known;
    else sources.set(tex.image, tex.source);
  }
  if (tex.name && !byName.has(tex.name)) byName.set(tex.name, tex);
}

/** Return an already-loaded shared texture by glTF image name, if available. */
export function sharedPicture(name: string): THREE.Texture | null {
  return byName.get(name) ?? null;
}

/**
 * Reuse an already-loaded nature texture's GPU source with custom tiling repeat,
 * falling back to TextureLoader when the nature kit has not been loaded (e.g. isolated tests).
 */
export function cloneSharedTexture(
  name: string,
  fallbackUrl: string,
  repeatX: number,
  repeatY: number,
): THREE.Texture {
  const base = sharedPicture(name);
  const tex = base ? base.clone() : new THREE.TextureLoader().load(fallbackUrl);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
