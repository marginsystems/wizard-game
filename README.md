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
- `src/world/`: terrain, grass, sky, and the village built from the Movement Lab prop kits.
- `src/fx/`: particles, screen shake, hitstop, bloom and the impact pass.

## Credits

The 3D models in `public/assets` come from Movement Lab's kits: CC0 1.0 or made for that project (Quaternius rig and animations, MakeHuman clothing, ambientCG and Poly Haven sources). The trim atlas texture is CC0. All sound is synthesized at runtime.
