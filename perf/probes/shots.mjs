#!/usr/bin/env node
/** Screenshots of the same seeded moments in two builds, for a visual diff.
 *    node perf/probes/shots.mjs <abs dist A> <abs dist B> <out dir> */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, sleep } from '../lib.mjs';
import { serve } from '../serve.mjs';
import { ENTER } from '../scenarios.mjs';
const [distA, distB, out] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
for (const [tag, dist] of [['A', distA], ['B', distB]]) {
  const server = await serve(dist, 8897);
  const b = await launch({ port: 9347, seed: 3 });
  try {
    await b.cdp.send('Page.navigate', { url: server.url });
    await b.cdp.waitFor('!!(window.__perf && window.__perf.loadedAt) && !!window.__wizard', 180000);
    await b.cdp.eval('window.__wizard.pinResolution(1.25)');
    await b.cdp.eval(ENTER);
    const shot = async (name) => { const r = await b.cdp.send('Page.captureScreenshot', { format: 'png' }); writeFileSync(join(out, `${name}-${tag}.png`), Buffer.from(r.data, 'base64')); };
    await shot('idle');
    await b.cdp.eval(`window.__wizard.look(0.35, -0.05)`); await sleep(600); await shot('town');
    await b.cdp.eval(`window.__wizard.slash(0.5, 0.45, 1, 0.1)`); await sleep(250); await shot('cut');
    await sleep(2500); await shot('after');
  } finally { await b.close(); await server.close(); }
}
