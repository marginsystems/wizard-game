#!/usr/bin/env node
/** Logs every textContent/innerHTML write during the given spells, with the frame time around it.
 *    node perf/probes/text-writes.mjs <abs dist> zenith,meteor */
import { launch } from '../lib.mjs';
import { serve } from '../serve.mjs';
import { ENTER, spellsScript } from '../scenarios.mjs';
const [dist, list = 'zenith,meteor'] = process.argv.slice(2);
const server = await serve(dist, 8893);
const b = await launch({ port: 9343 });
try {
  await b.cdp.send('Page.navigate', { url: server.url });
  await b.cdp.waitFor('!!(window.__perf && window.__perf.loadedAt) && !!window.__wizard', 180000);
  await b.cdp.eval('window.__wizard.pinResolution(1.25)');
  await b.cdp.eval(ENTER);
  await b.cdp.eval(`(() => { window.__writes = [];
    for (const [proto, prop] of [[Node.prototype, 'textContent'], [Element.prototype, 'innerHTML']]) {
      const d = Object.getOwnPropertyDescriptor(proto, prop);
      Object.defineProperty(proto, prop, { configurable: true, get: d.get, set(v) { window.__writes.push([performance.now(), (this.id || this.className || this.tagName) + '', String(v).slice(0, 60)]); d.set.call(this, v); } });
    } })()`);
  const r = await b.cdp.eval(spellsScript(list.split(',')));
  const frames = await b.cdp.eval('window.__perf.frames');
  const writes = await b.cdp.eval('window.__writes');
  for (const [name, from, to] of r.windows) {
    console.log(`== ${name}`);
    for (let i = 0; i < frames.length; i += 3) if (frames[i] >= from && frames[i] <= to && frames[i + 1] > 45) console.log(`  long frame ${Math.round(frames[i + 1])} ms ending ${Math.round(frames[i] - from)}`);
    for (const [t, el, v] of writes) if (t >= from && t <= to) console.log(`  write ${Math.round(t - from)} ${el}: ${v}`);
  }
} finally { await b.close(); await server.close(); }
