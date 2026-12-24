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

They are all in `src/remix.config.ts`, with the unit and a sensible range next to each. Change values, never delete keys. If you rename a group, say `sheep` to `cats`, rename it in this guide too: `tests/remix.test.ts` compares the two. The most fun ones:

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
| Stone guardian | `createGuardian` | `torso` with `head`, `leftArm`, `rightArm` in it, `leftLeg`, `rightLeg`, `eyeMat`, `coreMat`; about 4 m tall. See "The stone guardian" | `guardianStomp` |
| Mushrooms, crystals | `spawnToadstools`, `spawnCrystals` | `cap`; `gem` and `halo` | `boing`, `crystalNova` |

- **The wizard**: `Player.load` in `src/player.ts` loads `public/assets/character.glb`, scales it to 1.8 m and plays the clips named there. The hat is in `dressUp`, the staff in `buildStylizedStaff` in `src/fp-staff.ts`. Keep the bones and clips; swapping what hangs on `DEF-head` and `DEF-hand` is the easy way to a new hero.
- **Spells**: one method each in `src/spells.ts` (`cleave`, `fireball`, `push`, `meteor`, `zenith`, `bolt`, `blackhole`). Their glow on the staff is `SPELL_HEX` in `src/player.ts` and `SPELL_GLOW` in `src/fp-staff.ts`, their icons are `ICONS` in `src/hud.ts`. The keys in the code (`fireball` and so on) stay; only the names change.
- **Barrels, crates, scarecrows**: `placeDestructibles` in `src/destructibles.ts` says what stands where. The names are pieces of the files in `public/assets/props/`.
- **Buildings**: `HOUSES`, `buildWindmill`, `stoneTower` and `buildTown` in `src/world/town.ts`. `src/landmarks.ts` finds each landmark by the name of its building, so keep those names, or change both.
- **A model of your own**: put a `.glb` with plain meshes (no skeleton) in `public/assets/props/`, add a line for it to `loadKits` in `src/main.ts`, and `piece(kit, 'Name of the top node')` gives you the object. Origin at the feet, facing +z, in metres. Keep it under 2 MB and 20,000 triangles.

### The stone guardian

It is all in `src/world/creatures.ts`, and it is the largest thing you can change.

- **States** in `updateGuardian`: `sleep`, `wake` (0.85 s), `chase`, `slam` (1.05 s, the blow lands when 0.35 s are left, 1.4 m in front of it), `stagger` after a hit (0.55 s), `dead`. It stops 5.8 m from the player to slam. Longer arms need those two distances changed.
- **How it moves**: arms turn around the shoulder (x from -2.55, up, to 0.55, down), legs swing, `torso` goes up and down between 1.24 and 1.78 m. Limbs that bend, like tentacles, are best one `SkinnedMesh` for each material, with a row of bones for each limb; set `frustumCulled = false` on it. Turn the bones in one function of your own that you call from `update`, right after `updateGuardian`, so that it runs in every state.
- **Its size**: the crosshair (`aimQuery`) and the sparks (`onSpell`, `detonateCrystal`) aim 2 m above its feet. A spell hits it from 6.2 m, a meteor from 12, Zenith from 22: `directHit` in `onSpell`.
- **Its colors**: `stone` (most of the body) and `moss` (the second color) of each world in the config, through `guardianStoneMat` and `guardianMossMat`. `wakeGuardianVisuals` and `reset` color `eyeMat` and `coreMat`. Use all four on your model.
- **How it breaks**: `fellGuardian` turns it into rubble, for spells and crystals alike. For wood or metal change `'stone'` and `stoneCol` there. For something soft take out the loop and `g.root.visible = false`, and `collect(creatures.group)` in `src/main.ts`. The build then says that `chunks` is unused: remove it from the constructor and the imports, and where `src/main.ts` passes it. Let it fall over in your own function (`updateGuardian` does nothing in the state `dead`), and stand it up again in `reset`. Stone also flies at every hit (`this.fx.chips`), and a fire burst at the last one: both in `onSpell`.
- **Where it sleeps**: behind a tree beyond the village, hardly to be seen from the start at [0, 36]. If it is the point of your remix, move it: `guardian.spot` at [9.5, 20.5] is in plain sight, though on an upright phone the player has to look right. Set `guardian.wakeDistance` to about 8 there, or the first fireball at the town wakes it. Take six barrels out of its way (the line with `d.add('Barrel', 12 +` in `placeDestructibles`), and move the `spots` of sheep, slimes and bunnies near it. `rotY: 2.5` at the end of `createGuardian` is the way it faces: 0 looks toward the start.
- **Every spot** has to be free of buildings, stream, barrels, crates and trees. Props with fixed places are in `placeDestructibles`; the ones `placeMore` strews keep clear of everything in its list `taken`, so start that list with your spot: `{ x, z, r }`, where `r` is how far it reaches. Large trees are `HERO` and `TWISTED_SPOTS` in `src/world/scatter.ts`. Awake, it walks through all of them.
- **Its words and sound**: `guardian.name`, `guardian.wakeText`, `guardian.fallText`, the line `.sub` in `index.html`, and `guardianStomp`, which plays when it wakes, is hit, slams and falls.

### Materials with a shader of your own

The easy way is a `MeshStandardMaterial` changed in `onBeforeCompile`: it keeps the light, the shadows and everything below. A `ShaderMaterial` meets two things that happen before play:

- **Repeated parts**: `src/render/auto-instance.ts` draws equal parts (same shape, same material) of all creatures as one instanced mesh. A shader that ignores `instanceMatrix` then loses them, and vertices you move by hand stay still. To keep a mesh out, give it a function of its own: `mesh.onBeforeRender = () => {}`. Skinned and transparent meshes are left alone anyway.
- **Rubble**: `collect(creatures.group)` in `src/main.ts` also compiles every creature material as rubble, which is drawn through a `BatchedMesh`. If nothing with your shader breaks into pieces, take that line out.

### Example: turn the sheep into cats

1. Make this new file. The game moves the parts it returns: `root` (place and direction), `woolGroup` (hidden when shorn, blown up by lightning), `head` (nods), four `legs` (swing) and two `eyes` (grow when scared). Any other animal works the same way.

`updateSheep` in `src/world/creatures.ts` then does this with it: legs swing and the body bobs while it walks, the head goes down while it stands. It never sits. Thrown by a spell, the whole animal spins stiffly, bounces, and is upright again in a single frame. For cats that sit, wash, bend their legs and land on their feet, see how Whisker Valley, a full remix of this game, does it: [cat-model.ts](https://github.com/marginsystems/whisker-valley/blob/main/src/world/cat-model.ts) is the body, [cat.ts](https://github.com/marginsystems/whisker-valley/blob/main/src/world/cat.ts) the movement.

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
  - call the only button left "Play": in `src/main.ts` change `fingers ? 'Play' : 'Play with mouse & keys'` to `'Play'`, and the text of `#play-mouse` in `index.html`;
  - in `index.html` reword the lines about hands and the webcam: the `meta` lines, `.title-kicker`, `.sub`, `.howto`, `#toggle-controls` and `.load-how.hands`. Do not delete elements there: the code looks them up by id.
- **Storage works** on the arcade, for each game and player. Keep every `localStorage` call inside `try`, as the code does: elsewhere it can be blocked.
- **Scores**: keep the call to `window.OWA?.score` in `src/main.ts`. Your remix gets leaderboards of its own.
- **Phones**: the spell bar becomes buttons and the left thumb walks. Look at your remix at 390 x 844 too.
- **Looks unused, is needed**: `tools/copy-mediapipe.mjs` (runs after `npm ci`), `public/assets/models/hand_landmarker.bin`, `src/render/bounce-worker.ts`, and `window.__wizard` in `src/main.ts` (test hooks).

## Check your remix

1. `npm test` and `npm run build` pass.
2. `npx vite preview` prints an address. Open it (a browser of your own: start it with `--mute-audio`; the menu also has a Sound switch) and press "Play with mouse & keys" ("Play" on a phone). Walk with WASD, press 1 to 7 for the spells. Your animals are ahead on both sides of the path. Hit one with Cleave (1), wake the guardian on the right of the village, near the temple, and bring all landmarks down to see the last line. The browser console stays free of errors.
3. For a script, wait until `window.__wizard` exists and `#loading` is gone, then use this. Angles are radians, yaw 0 looks toward smaller z, and a banner stays for about a second.

```js
const w = window.__wizard;
w.start(false);                       // play with mouse and keys
const a = w.creatures.sheep[0].pos;   // also chickens, slimes, jellies, bunnies, guardian
w.teleport(a.x - 1.5, a.z + 4);       // stand beside it, so the wizard does not hide it; it runs away, so take the picture soon
w.look(0, -0.3);                      // yaw, pitch
w.cast('cleave');                     // or fireball, push, meteor, zenith, bolt, blackhole
w.setPlanet('mars');                  // or meadow, aether
```

   Without a graphics card one picture takes 2 to 5 seconds, sometimes far more, and the game runs in slow motion. Load the page anew when it gets slower. Two calls help: `w.pinResolution(0.5)` draws fewer pixels (1 for a sharp picture), and `w.step(3)` plays three seconds at once (60 at most) without drawing them. Cast, step, wait for the next picture, take it. A few things run on the real clock and do not speed up: words on the screen, crystals that set each other off.

4. Is it as fast as the original? Run this in both, at the same place:

```js
const info = w.renderer.info, seen = [];
info.autoReset = false;
for (let i = 0; i < 4; i++) { info.reset(); await new Promise(requestAnimationFrame); seen.push([info.render.calls, info.render.triangles]); }
const t = performance.now(); w.step(15);
console.log(seen, (performance.now() - t) / 900);  // draw calls and triangles of four frames, milliseconds of code per frame
```

   Standing at the start, Wizard needs 741 draw calls and 3.1 million triangles, and about 1 ms of code (that depends on the machine). Whisker Valley, with 15 cats of 26 bones each, needs 572 calls, 6% more triangles and 5% more time. Stay under 750 calls, 3.4 million triangles and 10% more time. The time jumps about from run to run: measure both games in turn, five times each, and compare the middle values. `heightAt` is slow, so do not call it for every limb in every frame. With a graphics card, `node perf/loop.mjs ab --a=<folder of the original> --b=<folder of your remix>` plays both and compares every spell; `perf/README.md` explains it.

5. Get the uploader outside the repository and let it check the build (only the build, not your listing):

```bash
curl -o ../openwebarcade.mjs https://openwebarcade.com/cli/openwebarcade.mjs
node ../openwebarcade.mjs check dist
```

## Credit

`LICENSE` (MIT) and every copyright line stay as they are. The Credits part of `README.md` stays, and `public/assets/nature/LICENSE-Quaternius.txt` stays in the build. Add your own name in a line of its own at the end of the Credits, not in their place. Please also keep the "Built by Mergestorm" line at the bottom of the menu (`#maker` in `index.html`) and add your own name beside it.
