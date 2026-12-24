# Remix Wizard

Wizard is a sandbox in a storybook valley: the player walks around as a wizard and casts seven spells that cut, burn and blow up twelve landmarks, throw sheep about and wake a stone guardian. When all twelve are down, the game says "The valley is yours" and a black hole leads to the next of three worlds; there is no way to lose. It is built with TypeScript, Vite, Three.js and Rapier physics, plus MediaPipe for optional play by hand in front of a camera.

## Start here

Node 22.12 or newer. No key, no Blender and no other download is needed.

```bash
npm ci            # also copies the hand tracking files into public/mediapipe
npm run dev       # http://localhost:8793
npm test          # must stay green
npm run build     # type check, then the finished game in dist/ (a warning about large chunks is normal)
```

To publish, follow `https://openwebarcade.com/games/wizard/remix.md`.

## Change the numbers

They are all in `src/remix.config.ts`, with the unit and a sensible range next to each. Change values, never delete keys. The most fun ones:

| Value | What a player notices | Range |
| --- | --- | --- |
| `player.walkSpeed`, `player.runSpeed` | How fast the wizard is, in metres a second | 2 to 10, 4 to 16 |
| `player.jumpSpeed`, `player.gravity` | How high and how floaty a jump is | 5 to 20, 8 to 40 |
| `player.robeColor`, `player.hatColor`, `player.hatBandColor` | The clothes; red, green, blue | 0 to 1 each |
| `spells.cleave`, `spells.fireball`, `spells.push`, `spells.meteor`, `spells.zenith`, `spells.bolt`, `spells.blackhole` | `name`, `colour` and `cooldown` (seconds) of each spell | cooldown 0.1 to 5 |
| `spellPower.fireballSpeed`, `spellPower.fireballRadius`, `spellPower.pushRange`, `spellPower.meteorRadius`, `spellPower.zenithRadius` | Speed, reach and size of the blasts | in the config |
| `sheep.spots`, `sheep.goldenOne` | How many sheep, where, and which one is golden | 1 to 30 spots; golden one: counted from 0, -1 for none |
| `sheep.walkSpeed`, `sheep.fleeSpeed`, `sheep.shornFleeSpeed`, `sheep.scareDistance`, `sheep.scareDistanceRunning`, `sheep.regrowSeconds` | How fast and how shy they are, how long they stay bald | in the config |
| `sheep.woolColor`, `sheep.goldenColor`, `sheep.skinColor`, `sheep.faceColor`, `sheep.shearedText`, `sheep.goldenText` | Their colors, and the words when one is shorn or the golden one is hit | hex, short |
| `chickens.spots`, `slimes.spots`, `jellyfish.spots`, `bunnies.spots` | The other animals: one for each spot | 1 to 20 |
| `guardian.health`, `guardian.walkSpeed`, `guardian.slamReach`, `guardian.slamPause` | How tough and fast the giant is, how far and how often it hits | 1 to 9, 1 to 8, 6 to 20, 0.5 to 8 |
| `guardian.spot`, `guardian.wakeDistance`, `guardian.name`, `guardian.wakeText`, `guardian.fallText` | Where it sleeps, how lightly, its name and its two lines | distance 6 to 40 |
| `toadstools.spots`, `toadstools.launchSpeed`, `toadstools.text` | The jumping mushrooms | 1 to 8 spots, 10 to 35 |
| `crystals.respawnSeconds`, `town.propRespawnSeconds` | When crystals, barrels and crates are back | 5 to 120, 3 to 120 |
| `worlds.meadow`, `worlds.mars`, `worlds.aether` | `name`, `gravity`, soil and label colors, guardian colors of each world | gravity 0.3 to 1.5 |
| `town.roofColors`, `town.landmarkNames`, `town.allDownText` | Roofs, the names of the twelve landmarks, the last line | hex, short |
| `sound.master`, `sound.music`, `sound.ambience` | Loudness | 0 to 1 |

## Change what things are

Everything alive is built from simple shapes in `src/world/creatures.ts`. One unit is a metre, y is up, models face +z, and y = 0 of a `root` is the ground under it.

| Thing | Look | What the animation needs | Sound in `src/audio.ts` |
| --- | --- | --- | --- |
| Sheep | `spawnSheep` | see the example | `sheepBaa`, `shearPoof` |
| Chickens | `spawnChickens` | `root`, `head`, `leftWing`, `rightWing` (turn on z) | `chickenCluck` |
| Slimes | `spawnMarsSlimes` | `body` (gets squashed) in `root` | `slimeBloop` |
| Jellyfish, bunnies | `spawnAetherLife` | `bell` and `tentacles`; `ears` | `slimeBloop` |
| Stone guardian | `createGuardian` | `torso` with `head`, `leftArm`, `rightArm` in it, `leftLeg`, `rightLeg`, `eyeMat`, `coreMat`; about 4 m tall. Each part flies off as rubble when it falls | `guardianStomp` |
| Mushrooms, crystals | `spawnToadstools`, `spawnCrystals` | `cap`; `gem` and `halo` | `boing`, `crystalNova` |

- **The wizard**: `Player.load` in `src/player.ts` loads `public/assets/character.glb`, scales it to 1.8 m and plays the clips named there. The hat is in `dressUp`, the staff in `buildStylizedStaff` in `src/fp-staff.ts`. Keep the bones and clips; swapping what hangs on `DEF-head` and `DEF-hand` is the easy way to a new hero.
- **Spells**: one method each in `src/spells.ts` (`cleave`, `fireball`, `push`, `meteor`, `zenith`, `bolt`, `blackhole`). Their glow on the staff is `SPELL_HEX` in `src/player.ts` and `SPELL_GLOW` in `src/fp-staff.ts`, their icons are `ICONS` in `src/hud.ts`. The keys in the code (`fireball` and so on) stay; only the names change.
- **Barrels, crates, scarecrows**: `placeDestructibles` in `src/destructibles.ts` says what stands where. The names are pieces of the files in `public/assets/props/`.
- **Buildings**: `HOUSES`, `buildWindmill`, `stoneTower` and `buildTown` in `src/world/town.ts`. `src/landmarks.ts` finds each landmark by the name of its building, so keep those names, or change both.
- **A model of your own**: put a `.glb` with plain meshes (no skeleton) in `public/assets/props/`, add a line for it to `loadKits` in `src/main.ts`, and `piece(kit, 'Name of the top node')` gives you the object. Origin at the feet, facing +z, in metres. Keep it under 2 MB and 20,000 triangles.

### Example: turn the sheep into cats

1. Make this new file. The game moves the parts it returns: `root` (place and direction), `woolGroup` (hidden when shorn, blown up by lightning), `head` (nods), four `legs` (swing) and two `eyes` (grow when scared). Any other animal works the same way.

```ts
// src/world/cat.ts
import * as THREE from 'three';
import { REMIX } from '../remix.config.ts';

const matte = (color: number) => new THREE.MeshStandardMaterial({ color, roughness: 0.9 });
// Ginger, grey, black, cream. Cats of one coat share a material, so they are drawn together.
const COATS = [0xe0873a, 0x8d9099, REMIX.sheep.faceColor, REMIX.sheep.woolColor].map(matte);
const GOLD = new THREE.MeshStandardMaterial({ color: REMIX.sheep.goldenColor, emissive: 0xffa818, emissiveIntensity: 0.55, roughness: 0.35, metalness: 0.45 });
const SKIN = matte(REMIX.sheep.skinColor), WHITE = matte(0xfffaf0), NOSE = matte(0xf07a8c);
const IRIS = new THREE.MeshBasicMaterial({ color: 0xa8e05a }), PUPIL = new THREE.MeshBasicMaterial({ color: 0x111111 });
function add(to: THREE.Object3D, geometry: THREE.BufferGeometry, material: THREE.Material, x = 0, y = 0, z = 0): THREE.Mesh {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.set(x, y, z);
  mesh.castShadow = true;
  return to.add(mesh), mesh;
}
/** A cat about 1.1 m long that faces +z, with its paws at y = 0 of `root`. */
export function buildCat(i: number, golden: boolean) {
  const coat = golden ? GOLD : COATS[i % COATS.length]!;
  const root = new THREE.Group(), body = new THREE.Group(), woolGroup = new THREE.Group(), head = new THREE.Group();
  root.add(body.add(woolGroup, head));
  body.position.y = 0.56;
  head.position.set(0, 0.26, 0.5);
  // The bald cat that Cleave leaves, and the coat around it.
  add(body, new THREE.CapsuleGeometry(0.15, 0.56, 6, 10), SKIN).rotation.x = Math.PI / 2;
  add(woolGroup, new THREE.CapsuleGeometry(0.21, 0.54, 6, 12), coat).rotation.x = Math.PI / 2;
  const tail = [[0.05, -0.42], [0.18, -0.66], [0.5, -0.72], [0.74, -0.6]].map(([y, z]) => new THREE.Vector3(0, y, z));
  add(body, new THREE.TubeGeometry(new THREE.CatmullRomCurve3(tail), 12, 0.055, 7), coat);
  add(head, new THREE.SphereGeometry(0.24, 14, 10), coat);
  add(head, new THREE.SphereGeometry(0.1, 10, 8), WHITE, 0, -0.08, 0.18);
  add(head, new THREE.SphereGeometry(0.03, 8, 6), NOSE, 0, -0.04, 0.275);
  const eyes = [-1, 1].map((side) => {
    add(head, new THREE.ConeGeometry(0.1, 0.2, 4), coat, side * 0.15, 0.24, 0).rotation.z = -side * 0.25;
    const eye = add(head, new THREE.SphereGeometry(0.06, 10, 8), IRIS, side * 0.1, 0.04, 0.185);
    add(eye, new THREE.SphereGeometry(0.034, 8, 6), PUPIL, 0, 0, 0.034);
    return eye;
  });
  // Front left, front right, back left, back right. A leg turns around its top, so it hangs below its own origin.
  const legs = [[-0.12, 0.26], [0.12, 0.26], [-0.12, -0.26], [0.12, -0.26]].map(([x, z]) => {
    const leg = add(body, new THREE.CylinderGeometry(0.055, 0.05, 0.48, 8).translate(0, -0.24, 0), coat, x, -0.08, z);
    add(leg, new THREE.SphereGeometry(0.07, 8, 6), WHITE, 0, -0.43, 0.03);
    return leg;
  });
  return { root, body, woolGroup, head, legs, eyes };
}
```

2. In `src/world/creatures.ts` add `import { buildCat } from './cat.ts';` at the top and replace the whole method `spawnSheep` with:

```ts
  private spawnSheep(rand: () => number): void {
    REMIX.sheep.spots.forEach(([x, z], i) => {
      const golden = i === REMIX.sheep.goldenOne, cat = buildCat(i, golden);
      const pos = new THREE.Vector3(x, heightAt(x, z), z), rotY = rand() * Math.PI * 2;
      cat.root.position.copy(pos); cat.root.rotation.y = rotY;
      this.meadowGroup.add(cat.root);
      this.sheep.push({
        ...cat, golden, pos, rotY, home: pos.clone(), target: pos.clone(), vel: new THREE.Vector3(), spin: new THREE.Vector3(),
        state: rand() < 0.5 ? 'graze' : 'wander', timer: 1 + rand() * 4, shearedUntil: 0, electroUntil: 0,
        hopPhase: rand() * Math.PI * 2, baaCooldown: 2 + rand() * 8,
      });
    });
  }
```

3. In `src/audio.ts` replace the whole method `sheepBaa` and the comment above it with a meow (keep the name, others call it):

```ts
  sheepBaa(panicked = false, at?: THREE.Vector3): void {
    if (!this.ctx) return;
    const t = this.ctx.currentTime, long = panicked ? 0.45 : 0.6, base = (panicked ? 620 : 430) + Math.random() * 90;
    const osc = this.ctx.createOscillator(), mouth = this.ctx.createBiquadFilter(), g = this.ctx.createGain();
    osc.type = 'sawtooth'; mouth.type = 'bandpass';
    // "mee" goes up, "ow" goes down, while the mouth opens and closes.
    for (const [when, pitch, open] of [[0, 0.8, 900], [0.35, 1.25, 2300], [1, 0.65, 800]] as const) {
      osc.frequency.linearRampToValueAtTime(base * pitch, t + long * when);
      mouth.frequency.linearRampToValueAtTime(open, t + long * when);
    }
    this.env(g, t, (panicked ? 0.4 : 0.22) * this.distanceGain(at, 0.2), 0.06, long);
    osc.connect(mouth).connect(g).connect(this.sfxBus);
    osc.start(t); osc.stop(t + long + 0.1);
  }
```

4. Change the words: `sheep.shearedText` to `'BALD CAT!'` and `sheep.goldenText` to `'GOLDEN CAT! ✨'` in the config, and `Waking the sheep` in `src/main.ts` to `Waking the cats`. Those are all the words a player sees. `sheep.faceColor` and `sheep.woolColor` now color the dark and the light cats. The puff when one is shorn is `tuftCol` in `src/world/creatures.ts`.

## Change the look, the sound and the levels

- **Sky and light**: `MOODS` in `src/world/sky.ts` (meadow, sunset, twilight, mars, aether). Clouds and stars are in the shader `SKY_FRAG` there.
- **Grass and flowers**: `PLANET_GRASS` in `src/world/grass.ts`. Water: `src/world/water.ts`. Ground: `groundColours` in `src/world/terrain.ts`. Trees and rocks: `src/world/scatter.ts`. Butterflies and birds: `src/world/life.ts`.
- **Shape of the valley**: `PATHS`, `STREAM` and `baseHeight` in `src/world/terrain.ts`. The far castle and the stargate: `src/world/monuments.ts`.
- **Light that bounces off things**: `src/render/valley-bounce-scene.ts` has its own list of lamps and crystals. If you move one, move it there too.
- **Music and sounds**: replace the files in `public/assets/audio/` under the same name, or edit `BANK` in `src/audio.ts`. Sounds without a file are made in code.
- **Words**: give your remix its own title, and remove the `canonical`, `og:url` and `og:image` lines from `index.html`, which point to the original. Title, menu and first loading line in `index.html` (`h1`, `.sub`, `.load-title`, `<title>` and the `meta` lines), tips in `src/coach.ts` (its test checks some of them), hints for the hand in `CUE_LABEL` and the names of the skies in `src/main.ts`. The look of the menu: `src/style.css`.

## How the code is laid out

`src/main.ts` loads, wires everything together and runs the frame loop. `src/chunks.ts` and `src/slice.ts` cut and break things, `src/physics.ts` wraps Rapier, `src/fx/` holds particles and camera shake, `src/hud.ts` draws the interface, `src/input.ts` and `src/touch.ts` read keys, mouse and fingers, `src/hand/` is the camera play, and `src/chain.ts` counts the score. The README says more.

## Keep it working

- **Paths stay relative** (`assets/...`, never `/assets/...`): the game runs from a subfolder. No requests to other servers, so no fonts, scripts or pictures from a CDN.
- **No camera in a remix**, and no multiplayer server. Mouse, keys and touch do everything. If you change nothing, a player who picks hand tracking reads that there is no camera and can play with the mouse, so it still works. It is better to leave the choice out:
  - in `src/main.ts` change `paused ? handMode : !fingers` to `paused ? handMode : false`;
  - at the end of `src/style.css` add `#play-hand, .note, .pick:has(#hand-seg) { display: none; }`;
  - in `index.html` reword the lines about hands and the webcam: the `meta` lines, `.title-kicker`, `.sub`, `.howto`, `#toggle-controls` and `.load-how.hands`. Do not delete elements there: the code looks them up by id.
- **No storage** on the arcade: wrap `localStorage` in `try`, as the code does.
- **Phones**: the spell bar becomes buttons and the left thumb walks. Look at your remix at 390 x 844 too.
- **Looks unused, is needed**: `tools/copy-mediapipe.mjs` (runs after `npm ci`), `public/assets/models/hand_landmarker.bin`, `src/render/bounce-worker.ts`, and `window.__wizard` in `src/main.ts` (test hooks).

## Check your remix

1. `npm test` and `npm run build` pass.
2. `npx vite preview` prints an address. Open it (a browser of your own: start it with `--mute-audio`; the menu also has a Sound switch) and press "Play with mouse & keys", or "Play" on a phone. Walk with WASD, press 1 to 7 for the spells. Your animals are ahead on both sides of the path. Hit one with Cleave (1), wake the guardian on the right of the village, near the temple, and bring all landmarks down to see the last line. The browser console stays free of errors.
3. For a script, wait until `window.__wizard` exists and `#loading` is gone, then use this. Angles are radians, yaw 0 looks toward smaller z, and a banner stays for about a second. Without a graphics card the game runs in slow motion, so wait for things to happen instead of counting seconds.

```js
const w = window.__wizard;
w.start(false);                       // play with mouse and keys
const a = w.creatures.sheep[0].pos;   // also chickens, slimes, jellies, bunnies, guardian
w.teleport(a.x - 1.5, a.z + 4);       // stand beside it, so the wizard does not hide it; it runs away, so take the picture soon
w.look(0, -0.3);                      // yaw, pitch
w.cast('cleave');                     // or fireball, push, meteor, zenith, bolt, blackhole
w.setPlanet('mars');                  // or meadow, aether
```

4. Get the uploader outside the repository and let it check the build:

```bash
curl -o ../openwebarcade.mjs https://openwebarcade.com/cli/openwebarcade.mjs
node ../openwebarcade.mjs check dist
```

## Credit

`LICENSE` (MIT) and every copyright line stay as they are. The Credits part of `README.md` stays, and `public/assets/nature/LICENSE-Quaternius.txt` stays in the build. Add your own name in a line of its own at the end of the Credits, not in their place. Please also keep the "Built by Mergestorm" line at the bottom of the menu (`#maker` in `index.html`) and add your own name beside it.
