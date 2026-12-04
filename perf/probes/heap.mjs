#!/usr/bin/env node
/** Retained JS heap (after a forced GC) across repeated barrage + reset cycles: leak or plateau?
 *    node perf/probes/heap.mjs <abs dist> [cycles=3] */
import { launch, sleep } from '../lib.mjs';
import { serve } from '../serve.mjs';
import { ENTER, BARRAGE } from '../scenarios.mjs';
const [dist, cycles = '3'] = process.argv.slice(2);
const server = await serve(dist, 8899);
const b = await launch({ port: 9349 });
const heap = async () => { await b.cdp.send('HeapProfiler.collectGarbage'); await sleep(300); await b.cdp.send('HeapProfiler.collectGarbage'); return Math.round((await b.cdp.eval('performance.memory.usedJSHeapSize')) / 1048576); };
try {
  await b.cdp.send('Page.navigate', { url: server.url });
  await b.cdp.waitFor('!!(window.__perf && window.__perf.loadedAt) && !!window.__wizard', 180000);
  await b.cdp.eval('window.__wizard.pinResolution(1.25)');
  await b.cdp.eval(ENTER);
  const row = [`start ${await heap()}`];
  for (let i = 0; i < Number(cycles); i++) {
    await b.cdp.eval(BARRAGE);
    row.push(`after barrage ${i + 1}: ${await heap()}`);
    await b.cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', code: 'KeyR', key: 'r', windowsVirtualKeyCode: 82 });
    await b.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', code: 'KeyR', key: 'r', windowsVirtualKeyCode: 82 });
    await sleep(4000);
    row.push(`after reset: ${await heap()}`);
  }
  console.log(row.join(' | '), 'MB');
} finally { await b.close(); await server.close(); }
