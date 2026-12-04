# Wizard

A wizard game you play with your hand. Raise your hand to the webcam and cast spells in a Three.js world. Hand tracking runs in the browser with Google's MediaPipe Hand Landmarker; physics is Rapier.

If you enjoy the game or find the code useful, please [star the repository](https://github.com/marginsystems/wizard-game): it helps other players and developers find it.

## Run it

```bash
npm install
npm run dev
```

Open http://localhost:8793, pick **Play with hand tracking**, and allow the camera.

## Spells

| Spell | Gesture | Key |
| --- | --- | --- |
| Cleave | Pinch & drag a line in time-slow, release to slice (or fast open-hand chop) | 1 / hold & drag left click |
| Fireball | Point an index finger and flick forward: blasts through walls | 2 / right click |
| Force Push | Push an open palm at the camera: telekinetic shockwave | 3 / E |
| Meteor | Make a fist and slam it down: digs a crater, throws everything around | 4 / Q |
| Zenith | Hold a Peace sign ✌ to levitate & summon a blazing sun over a golden sigil, release to hurl | 5 / F / - (hold & release) |
| Lightning | Horns sign 🤘 (index & pinky) and flick: branching chain lightning bolt | 6 / G / middle click |

WASD to move, Shift to run, Space to jump, V switches first and third person (with stylized first-person wizard staff), R rebuilds the valley and fills the craters, M turns sound on.

Tracking follows only your right hand, so the other one can hold a mic. If your camera mirrors its own feed and it follows the wrong hand, press J to swap (remembered in the browser).

## Layout

- `src/hand/`: webcam tracking (`tracker.ts`), gesture rules (`gestures.ts`), the webcam inset, and a synthetic hand for testing (`window.__wizard.gesture('cleave')`).
- `src/spells.ts`: the four spells.
- `src/slice.ts`: exact plane cutting. Triangles crossing the plane are clipped with every attribute interpolated, and each cut face gets a cap that glows and cools.
- `src/chunks.ts`: everything breakable after it first breaks. Buildings are one mesh each, fixed until cut; a cut leaves the grounded stump standing and slides the loose part off; explosions carve a box out and shatter it; big pieces crumble when they land hard, then sink away. Every piece can be cut again.
- `src/destructibles.ts`: the props (barrels, crates, fences) and where they stand; their pieces become chunks.
- `src/world/ground.ts`: craters. The terrain mesh, its colours, the grass field and a tiled physics collider are updated in place.
- `src/world/`: the valley. `terrain.ts` (spawn rise, stream channel, paths, ground colour), `grass.ts` (instanced grass and flower drifts that wrap around the camera), `sky.ts` (painted sky dome, clouds, haze, far mountains, lights), `water.ts` (the stream), `nature.ts` and `scatter.ts` (Quaternius trees, bushes, flowers and rocks), `town.ts` (cottage, stone house, stone tower and well).
- `src/fx/`: particles, screen shake, hitstop, bloom and the impact pass.

## Credits

Trees, bushes, flowers, ferns, rocks and pebbles in `public/assets/nature` are from Quaternius' [Stylized Nature MegaKit](https://quaternius.com/packs/stylizednaturemegakit.html) (free Standard version, CC0 1.0; see `LICENSE-Quaternius.txt` there). The glTF files are unchanged except that normal maps were dropped and textures downscaled to 512 or 1024 px.

The path and riverbank use the colour and OpenGL normal maps from [Rocky Trail 02 by Amal Kumar, Poly Haven](https://polyhaven.com/a/rocky_trail_02), CC0 1.0.

The grass shading follows SimonDev's [Quick_Grass](https://github.com/simondevyoutube/Quick_Grass) (MIT License, Copyright (c) 2023 simondevyoutube): curved multi-segment blades, normals rounded across the blade and blended toward the sky, wrap lighting, back-scatter, and view-space thickening of edge-on blades.

The other 3D models in `public/assets` come from Movement Lab's kits: CC0 1.0 or made for that project (Quaternius rig and animations, MakeHuman clothing, ambientCG and Poly Haven sources). The trim atlas texture is CC0. Sound effects, the meadow ambience and the music in `public/assets/audio` were generated with the ElevenLabs sound effects and music APIs. If a sound effect fails to load, the game falls back to WebAudio synthesis; the ambience and music have no synthesized fallback and stay silent if their file fails to load.
