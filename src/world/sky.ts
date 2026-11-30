import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';

export interface Lighting {
  sun: THREE.DirectionalLight;
  sunDir: THREE.Vector3;
  /** Keeps the shadow frustum centred on the player. */
  follow(target: THREE.Vector3): void;
}

export function setupSky(scene: THREE.Scene, renderer: THREE.WebGLRenderer): Lighting {
  const sky = new Sky();
  sky.scale.setScalar(4000);
  const u = sky.material.uniforms;
  u['turbidity']!.value = 2.2;
  u['rayleigh']!.value = 2.1;
  u['mieCoefficient']!.value = 0.004;
  u['mieDirectionalG']!.value = 0.82;
  const sunDir = new THREE.Vector3().setFromSphericalCoords(1, THREE.MathUtils.degToRad(90 - 40), THREE.MathUtils.degToRad(35));
  u['sunPosition']!.value.copy(sunDir);
  u['cloudCoverage']!.value = 0.42;
  u['cloudDensity']!.value = 0.5;
  // The sun disc is thousands of times brighter than the screen can show; clamp
  // it so bloom only catches the spells.
  sky.material.onBeforeCompile = (sh) => {
    sh.fragmentShader = sh.fragmentShader.replace('gl_FragColor = vec4( texColor, 1.0 );', 'gl_FragColor = vec4( min( texColor, vec3( 1.6 ) ), 1.0 );');
  };
  scene.add(sky);

  // Image-based light from the sky itself.
  const envScene = new THREE.Scene();
  const envSky = new Sky();
  envSky.scale.setScalar(1000);
  Object.assign(envSky.material.uniforms['sunPosition']!.value, sunDir);
  for (const k of ['turbidity', 'rayleigh', 'mieCoefficient', 'mieDirectionalG']) envSky.material.uniforms[k]!.value = u[k]!.value;
  envScene.add(envSky);
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(envScene, 0.02).texture;
  scene.environmentIntensity = 0.35;
  pmrem.dispose();

  scene.fog = new THREE.Fog(new THREE.Color().setRGB(0.62, 0.76, 0.94, THREE.SRGBColorSpace), 110, 460);

  const hemi = new THREE.HemisphereLight(new THREE.Color().setRGB(0.72, 0.83, 1, THREE.SRGBColorSpace), new THREE.Color().setRGB(0.28, 0.4, 0.12, THREE.SRGBColorSpace), 0.75);
  scene.add(hemi);

  const sun = new THREE.DirectionalLight(new THREE.Color().setRGB(1, 0.9, 0.74, THREE.SRGBColorSpace), 3.6);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  const cam = sun.shadow.camera;
  cam.left = -48; cam.right = 48; cam.top = 48; cam.bottom = -48; cam.near = 1; cam.far = 260;
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.04;
  scene.add(sun, sun.target);

  const texel = 96 / 2048;
  return {
    sun,
    sunDir,
    follow(target) {
      const x = Math.round(target.x / texel) * texel, z = Math.round(target.z / texel) * texel;
      sun.target.position.set(x, target.y, z);
      sun.position.set(x + sunDir.x * 120, target.y + sunDir.y * 120, z + sunDir.z * 120);
    },
  };
}
