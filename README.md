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
| Cleave | Swipe an open hand fast: everything on the line you draw is cut in two | 1 / left click |
| Fireball | Point a finger and flick it: blows a hole in walls | 2 / right click |
| Force Push | Push an open palm at the camera: punches through the wall in front | 3 / E |
| Meteor | Make a fist and slam it down: digs a crater, throws everything around | 4 / Q |

WASD to move, Shift to run, Space to jump, V switches first and third person, R rebuilds the village and fills the craters, M turns sound on.

Tracking follows only your right hand, so the other one can hold a mic. If your camera mirrors its own feed and it follows the wrong hand, press J to swap (remembered in the browser).

## Layout

- `src/hand/`: webcam tracking (`tracker.ts`), gesture rules (`gestures.ts`), the webcam inset, and a synthetic hand for testing (`window.__wizard.gesture('cleave')`).
- `src/spells.ts`: the four spells.
- `src/slice.ts`: exact plane cutting. Triangles crossing the plane are clipped with every attribute interpolated, and each cut face gets a cap that glows and cools.
- `src/chunks.ts`: everything breakable after it first breaks. Buildings are one mesh each, fixed until cut; a cut leaves the grounded stump standing and slides the loose part off; explosions carve a box out and shatter it; big pieces crumble when they land hard, then sink away. Every piece can be cut again.
- `src/destructibles.ts`: the props (barrels, crates, fences) and where they stand; their pieces become chunks.
- `src/world/ground.ts`: craters. The terrain mesh, its colours, the grass field and a tiled physics collider are updated in place.
- `src/world/`: terrain, grass, sky, and the village built from the Movement Lab prop kits.
- `src/fx/`: particles, screen shake, hitstop, bloom and the impact pass.

## Credits

The 3D models in `public/assets` come from Movement Lab's kits: CC0 1.0 or made for that project (Quaternius rig and animations, MakeHuman clothing, ambientCG and Poly Haven sources). The trim atlas texture is CC0. All sound is synthesized at runtime.
