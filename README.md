# Wizard

A wizard game you play with your hand. Raise your hand to the webcam and cast spells in a Three.js world. Hand tracking runs in the browser with Google's MediaPipe Hand Landmarker; physics is Rapier.

## Run it

```bash
npm install
npm run dev
```

Open http://localhost:8793, pick **Play with hand tracking**, and allow the camera.

## Spells

| Spell | Gesture | Key |
| --- | --- | --- |
| Cleave | Swipe an open hand fast | 1 / left click |
| Fireball | Point a finger and flick it | 2 / right click |
| Force Push | Push an open palm at the camera | 3 / E |
| Meteor | Make a fist and slam it down | 4 / Q |

WASD to move, Shift to run, Space to jump, V switches first and third person, R resets the props, M turns sound on.

## Layout

- `src/hand/`: webcam tracking (`tracker.ts`), gesture rules (`gestures.ts`), the webcam inset, and a synthetic hand for testing (`window.__wizard.gesture('cleave')`).
- `src/spells.ts`: the four spells; `src/destructibles.ts` and `src/slice.ts` split and shatter props into physics shards.
- `src/world/`: the valley. `terrain.ts` (spawn rise, stream channel, paths, ground colour), `grass.ts` (instanced grass and flower drifts that wrap around the camera), `sky.ts` (painted sky dome, clouds, haze, far mountains, lights), `water.ts` (the stream), `nature.ts` and `scatter.ts` (Quaternius trees, bushes, flowers and rocks), `town.ts` (cottage, stone house, stone tower and well).
- `src/fx/`: particles, screen shake, hitstop, bloom and the impact pass.

## Credits

Trees, bushes, flowers, ferns, rocks and pebbles in `public/assets/nature` are from Quaternius' [Stylized Nature MegaKit](https://quaternius.com/packs/stylizednaturemegakit.html) (free Standard version, CC0 1.0; see `LICENSE-Quaternius.txt` there). The glTF files are unchanged except that normal maps were dropped and textures downscaled to 512 or 1024 px.

The path and riverbank use the colour and OpenGL normal maps from [Rocky Trail 02 by Amal Kumar, Poly Haven](https://polyhaven.com/a/rocky_trail_02), CC0 1.0.

The grass shading follows SimonDev's [Quick_Grass](https://github.com/simondevyoutube/Quick_Grass) (MIT License, Copyright (c) 2023 simondevyoutube): curved multi-segment blades, normals rounded across the blade and blended toward the sky, wrap lighting, back-scatter, and view-space thickening of edge-on blades.

The other 3D models in `public/assets` come from Movement Lab's kits: CC0 1.0 or made for that project (Quaternius rig and animations, MakeHuman clothing, ambientCG and Poly Haven sources). The trim atlas texture is CC0. All sound is synthesized at runtime.
