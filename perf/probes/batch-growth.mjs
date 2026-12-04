#!/usr/bin/env node
/** When chunk batches compact or grow during the barrage, how long that took, and the long frames around it.
 *    node perf/probes/batch-growth.mjs <abs dist> */
import { launch } from '../lib.mjs';
import { serve } from '../serve.mjs';
import { ENTER, BARRAGE } from '../scenarios.mjs';
const [dist] = process.argv.slice(2);
const server = await serve(dist, 8898);
const b = await launch({ port: 9348 });
try {
  await b.cdp.send('Page.navigate', { url: server.url });
  await b.cdp.waitFor('!!(window.__perf && window.__perf.loadedAt) && !!window.__wizard', 180000);
  await b.cdp.eval('window.__wizard.pinResolution(1.25)');
  await b.cdp.eval(ENTER);
  await b.cdp.eval(`(() => { window.__grow = []; const seen = new WeakSet(); const B = window.__wizard.chunks.batches;
    const hook = () => { for (const [key, v] of B.batches) for (const bt of [].concat(v)) { const m = bt.mesh; if (seen.has(m)) continue; seen.add(m);
      for (const fn of ['optimize', 'setGeometrySize', 'setInstanceCount']) { const o = m[fn].bind(m); m[fn] = (...a) => { const t = performance.now(); const r = o(...a); window.__grow.push([t, fn, +(performance.now() - t).toFixed(2), m.name, a[0], bt.live]); return r; }; } } requestAnimationFrame(hook); };
    hook(); })()`);
  const r = await b.cdp.eval(BARRAGE);
  const frames = await b.cdp.eval('window.__perf.frames');
  const grow = await b.cdp.eval('window.__grow');
  const w = r.windows.find((x) => x[0] === 'barrage');
  const long = [];
  for (let i = 0; i < frames.length; i += 3) if (frames[i] >= w[1] && frames[i] <= r.windows.at(-1)[2] && frames[i + 1] > 45) long.push([frames[i] - frames[i + 1], frames[i]]);
  console.log(`${grow.length} grow/compact calls, ${long.length} frames over 45 ms`);
  for (const g of grow) { const hit = long.find(([a, z]) => g[0] >= a - 2 && g[0] <= z); console.log(`  ${Math.round(g[0] - w[1])} ${g[1]} ${g[2]} ms ${g[3]} arg ${g[4]} live ${g[5]}${hit ? `  IN LONG FRAME ${Math.round(hit[1] - hit[0])} ms` : ''}`); }
  for (const [a, z] of long) console.log(`  long ${Math.round(z - a)} ms at ${Math.round(a - w[1])}`);
} finally { await b.close(); await server.close(); }
