# Performance loop

A hill-climbing harness for the game's frame rate, built for an M2 MacBook Air (8 GB, 60 Hz). It plays the production build in a real Chrome window (GPU on, vsync on), records every frame, and compares builds. One change at a time, measured against the last good build, kept only when the numbers say so, then held by a ratchet so it never slides back.

## Run it

```bash
node perf/loop.mjs run                     # build this checkout, play it 3 times, compare to perf/ratchets.json
node perf/loop.mjs run --tighten           # same, then move the ratchets to what all three runs beat
node perf/loop.mjs ab --a=<dir> --b=<dir>  # build both, play them interleaved A B B A A B, verdict per metric
node perf/loop.mjs profile                 # one run with the CPU profiler: long frames and JS self time per window
node perf/trace.mjs --dist=<abs dist dir> --spells=meteor   # Chrome trace: what each thread did in each long frame
```

Options: `--repeat=N`, `--scenarios=spells,barrage`, `--dist=<built dir>` to skip the build, `--label=name`. Builds go to `perf/work/`, runs to `perf/out/` (both ignored). Chrome for Testing from the Playwright cache is used (or `PERF_CHROME`).

The window opens at the top left of the screen. Leave it visible and do not use the machine while it runs: before each run the harness waits for other processes to fall under 60% CPU, and a run during which they averaged over 80% is run again.

## What one run does

Every run is a fresh browser profile with the cache off, `Math.random` seeded, and the render resolution pinned at 1.25 (`__wizard.pinResolution`) so the adaptive resolution does not hide or move the cost.

| Window | What happens |
|---|---|
| `load` | Navigation to the loading screen fading out: `loadMs`, worst frame, blocked main-thread time, MB and requests |
| `menu` | 4 s of the title fly-over |
| `enter` | Play (mouse) pressed, 3 s of the swoop into the wizard |
| `idle` | 3 s standing at the spawn facing the town |
| `meteor`, `zenith`, `blackhole`, `cleave`, `fireball`, `bolt`, `push` | Each spell cast once with its key (Zenith held 1.5 s) on a freshly reset valley, measured until it has played out; `allspells` merges them |
| `reset` | Every R press between spells, merged |
| `barrage` | 16 s of a key every 100 ms over every spell (Zenith held three times) while the view sweeps across the town |
| `aftermath` | 5 s after the barrage while debris settles |
| `memory` | After the aftermath: R, 4 s to settle, two forced GCs, then `retainedMB` (JS heap what a fight leaves behind) |

Per window: `fps`, frame-time `p50/p95/p99/worst`, frames over 33/50/100 ms, `jankMs` (time beyond 25 ms summed over frames), `links` (shader programs linked), `cbMean/cbP95` (JS in animation frames), `blockMs` (long-animation-frame blocking time).

## Ratchets

`perf/ratchets.json` holds the best value of each held metric (`HELD` in `loop.mjs`). A metric fails when its median is worse than `best + max(abs, rel x best)`:

| Kind | abs | rel |
|---|---|---|
| counts (`over*`, `links`) | 2 | 30% |
| `jankMs`, `blockMs` | 25 | 25% |
| milliseconds | 5 | 20% |
| `fps` (higher is better) | 3 | 10% |
| `retainedMB` | 10 | 10% |

`--tighten` moves a ratchet only when all three runs beat it, and only to the worst of the three, so one lucky run cannot set a bar that later fails on noise. Ratchets belong to this machine.

An A/B verdict is `B BETTER` only when every B run beats every A run and the medians are more than 5% apart.

## Log

Newest first: the target, the data that pointed at it, the change, the A/B result.

### Bounds measured once per piece (aa10973)
- **Data:** the barrage CPU profile (unminified build) put 332 ms in `boundsOf` and 298 ms in three's `computeBoundingSphere`. A cut measured each half's bounds three or four times: volume, grounded, velocity, then again in `spawn`.
- **Change:** cut and carve measure each piece once and hand the box to `spawn`, which reuses it when the parts come through unmerged. `computeSphere` replaces three's `computeBoundingSphere` with the same arithmetic read straight from the array. It is bit-identical on 600/600 cases, including -0, NaN and empty geometry (`perf/probes/sphere-bench.ts`), and 3.3× faster.
- **A/B:** nothing changed beyond noise. Barrage medians went fps 54.9 → 55.4 and jank 805 → 676 ms, but the runs overlapped. Kept as a CPU saving that is identical in output.
- **Tried and dropped:** taking the allocations out of `clipGeometry`'s loops (an array per triangle, closures per vertex, a subarray per run) was bit-identical (`perf/probes/clip-bench.ts`, 500/500 splits, 100/100 shatters) but 15–30% *slower* on building-sized cuts: V8 already inlined the closures. Reverted.
- **Also tried and dropped:** BatchedMesh sorts opaque instances front to back on every pass. Turning that off made the barrage worse: over50 3 → 6, worst 66 → 98 ms and blocking 43 → 131 ms, all B WORSE. The GPU needs the order. Skipping the sort only in the shadow pass showed nothing beyond noise. Both were reverted.

### Zenith carves spread over frames (eb8faae)
- **Data:** `perf/probes/frame-parts.mjs` (wall time per subsystem in each long frame) put Zenith's ~117 ms impact frame in `spells.update` 84 ms → `breakChunks` 71 → `chunks.carve` 69, of which `spawn` was 32. A Zenith carves up to six buildings in that one frame.
- **Change:** the nearest building is carved at once; further carves run while the blast is under a 10 ms budget, and the rest are queued and run at the start of later frames, 10 ms a frame. Queued carves are dropped on reset and on planet warp.
- **A/B:** zenith worst went 85 → 67 ms and blocking 50 → 25 ms; allspells worst 85 → 67 ms and blocking 78 → 30 ms; bolt worst 50 → 33 ms. All are B BETTER. Bolt p99 went 18 → 33 ms because its second carve now gets its own frame. Cleave and fireball p95 also came out about 1 ms worse; cleave never carves, so that is noise across ~100 metrics compared 3 against 3.

### Batches give back spare room (31b560a)
- **Data:** with batching, retained heap after a barrage and a reset climbed 467 → 502 → 526 MB over three cycles; before batching it held flat at ~190 MB (`perf/probes/heap.mjs`). The frame-time ratchets did not see it. Batches doubled to each fight's peak, never shrank, and each kept a 32k-vertex floor; there are 36–79 of them.
- **Change:** a batch with nothing added for ~2 s is fitted to its live size plus an eighth, one batch a frame, and the floor is 2k vertices. A `memory.retainedMB` ratchet now holds the result.
- **Result:** retained heap went 231 → 233 → 234 MB over three cycles. The ~40 MB above the old build is the batches' copy of the buildings. **A/B:** barrage JS went 14.0 → 12.4 ms a frame, frames over 50 ms 6 → 2, and loading 2.32 → 2.16 s. Fireball and Push JS p95 rose 1 ms.

### Stream and path distances from a grid (load, aacf4ce)
- **Data:** a whole-load CPU profile (`perf/probes/load-profile.mjs`) put about 950 ms in `buildTerrain`. Most of it was `streamInfo`/`distToSegment` (619 ms) and `pathDistance` (298 ms): every terrain vertex scanned all ~400 stream and path segments, several times, allocating an object per segment.
- **Change:** a lazily built two-level grid lists, per 8 m cell, only the segments that can be nearest there; the bound is conservative. The kept segments are scanned in their original order with the same arithmetic, so the result is bit-identical. `perf/probes/stream-bench.ts` matched at 259,273 points, and `perf/probes/equiv.mjs` showed identical terrain and building hashes at start, after a reset and after a planet warp. A cold pass over the terrain went 297 → 90 ms.
- **A/B (load only, 3+3):** load time went 2,868 → 2,168 ms, load jank 2,301 → 1,584 ms and load p95 933 → 317 ms, all B BETTER, with nothing worse.

### Draw debris through batches (d575bb0)
- **Data:** in the barrage, draw calls per frame had a median of 1,200–2,700 and a peak of 3,800–7,500 (`perf/probes/draws.mjs`). With up to 1,200 chunks of ~2.6 meshes each, plus every caster drawn again into the shadow map, debris drawing is the bulk of it. Hiding the chunk group during the barrage raised fps from 52 to 58, dropped p95 from 33 to 18 ms and cut jank from 1,200 to 300 ms. Turning off chunk shadows alone barely helped (52 → 53.8 fps).
- **Change:** `src/chunk-batches.ts` puts every chunk into one `BatchedMesh` per material and shadow setting, so each batch is one multi-draw per pass. Each cut's glowing cap material becomes a shared batch whose per-instance color carries that cap's emissive. The trim-atlas shader patch now applies the batching matrix.
- **Result:** barrage draw calls fell to a median of 784 and a peak of 1,406, with more debris alive. The town and cuts render the same (`perf/probes/shots.mjs`). No spell links a program (`perf/probes/links.mjs`).
- **A/B:** barrage fps went 50.8 → 55.3, jank 1,353 → 769 ms and JS per frame 17.6 → 12.9 ms. Cleave, Black Hole, Push and aftermath JS time also fell. Load links went 150 → 166. Barrage worst frame was 100 and 133 ms in two runs; `perf/probes/batch-growth.mjs` traced it to one batch holding the whole town and growing by doubling, which copied and re-uploaded up to 73 MB in a frame.
- **Faster translate (5de0ce7):** chunks translate their parts without three's per-vertex Vector3 round trip. The result is bit-identical (`perf/probes/translate-bench.ts`, 400/400) and 2.4× faster.

### Warm every on-the-fly spell material during loading (b4a3c68)
- **Data:** Zenith, Black Hole and Cleave linked shader programs on their first cast (1, 3 and 1), and the Zenith link held a frame for 100–117 ms.
- **Change:** each of those materials comes from a factory that the loader compiles once.
- **A/B:** links went allspells 7 → 1, barrage 22 → 2, zenith 1 → 0, blackhole 3 → 0, cleave 3 → 1 (all B BETTER). Zenith worst frame went 117 → 100 ms. Load links went 139 → 150, as expected; load time was unchanged (2.80 s).

### Hull search and the combo counter (e52f226)
- **Data:** the debris profile showed hull-point search and a forced page layout per break (the combo counter restarted its pop animation on every break).
- **Change:** `hullPoints` takes one dot product per pair of opposite directions; its output is bit-identical (`perf/probes/hull-bench.ts`, 1204/1204) and it runs 4.6× faster. The combo counter pops once a frame.
- **A/B:** aftermath p95 went 33.3 → 18.6 ms and jank 240 → 75 ms.

### Reset and planet warp (c80e9c6)
- **Data:** R (and every planet warp) rebuilt all 73 buildings and restored and re-normalled the whole 160k-vertex terrain in one frame: about 35 ms of ground plus 65–78 ms of buildings (`perf/probes/reset-parts.mjs`).
- **Change:** standing buildings are kept, each building's prepared parts and hull are reused, and only the dug region of the ground is restored. `perf/probes/equiv.mjs` confirms the result is bit-identical.

### Not acted on
- Paged chunk batches, with standing buildings split from debris so no frame re-uploads more than one page: in the A/B (3+3) nothing improved. Barrage fps was 55.8 vs 55.4, worst frame 83 vs 100 ms, and Zenith p95 was slightly worse. Reverted; batch growth is not what causes the barrage's worst frames.
- A Chrome trace showed 200–350 ms text-shaping and raster frames when emoji banners first appeared. Timed directly without the tracer, they cost about 1 ms, so the hitch was a tracing artifact.
