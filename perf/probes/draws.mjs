#!/usr/bin/env node
/** Draw calls per frame, scene object counts and chunk counts through the barrage.
 *    node perf/probes/draws.mjs <abs dist> */
import { launch } from '../lib.mjs';
import { serve } from '../serve.mjs';
import { ENTER, BARRAGE } from '../scenarios.mjs';
const [dist] = process.argv.slice(2);
const server = await serve(dist, 8895);
const b = await launch({ port: 9345 });
try {
  await b.cdp.send('Page.navigate', { url: server.url });
  await b.cdp.waitFor('!!(window.__perf && window.__perf.loadedAt) && !!window.__wizard', 180000);
  await b.cdp.eval('window.__wizard.pinResolution(1.25)');
  await b.cdp.eval(ENTER);
  await b.cdp.eval(`(() => { const W = window.__wizard, r = W.renderer; r.info.autoReset = false; window.__draws = [];
    const orig = r.render.bind(r); let shadowCalls = 0;
    r.render = (s, c) => { const before = r.info.render.calls; orig(s, c); window.__curCalls = (window.__curCalls || 0) + (r.info.render.calls - before); };
    const tick = () => { if (window.__curCalls !== undefined) {
        let meshes = 0, vis = 0, cast = 0, inst = 0; W.scene.traverse((o) => { if (o.isMesh) { meshes++; if (o.visible) vis++; if (o.castShadow && o.visible) cast++; if (o.isInstancedMesh) inst++; } });
        window.__draws.push([performance.now(), window.__curCalls, r.info.render.triangles, meshes, vis, cast, W.chunks.list.length, inst, r.info.programs.length, W.chunks.list.filter(c=>c.fixed&&c.fading<0).length, W.chunks.list.filter(c=>!c.fixed&&c.fading<0).length, W.chunks.list.filter(c=>c.fading>=0).length, W.chunks.list.reduce((a,c)=>a+c.object.children.length,0), W.chunks.list.filter(c=>c.fixed&&c.fading<0&&c.extent<1.2).length]); }
      window.__curCalls = 0; r.info.render.triangles = 0; requestAnimationFrame(tick); };
    requestAnimationFrame(tick); })()`);
  const res = await b.cdp.eval(BARRAGE);
  const d = await b.cdp.eval('window.__draws');
  const rows = d.filter((x) => x[1] > 0);
  const pick = (i) => rows.map((x) => x[i]).sort((a, z) => a - z);
  const q = (a, p) => a[Math.floor((a.length - 1) * p)];
  for (const [i, n] of [[1, 'draw calls/frame'], [2, 'triangles/frame'], [3, 'meshes in scene'], [4, 'visible meshes'], [5, 'shadow casters'], [6, 'chunks'], [7, 'instanced meshes'], [8, 'programs'], [9, 'fixed alive'], [10, 'dynamic alive'], [11, 'fading'], [12, 'chunk meshes'], [13, 'fixed small']])
    console.log(`${n.padEnd(18)} p10 ${q(pick(i), 0.1)}  p50 ${q(pick(i), 0.5)}  p90 ${q(pick(i), 0.9)}  max ${q(pick(i), 1)}`);
  console.log('first rows', JSON.stringify(rows.slice(0, 2)), 'last', JSON.stringify(rows.at(-1)));
} finally { await b.close(); await server.close(); }
