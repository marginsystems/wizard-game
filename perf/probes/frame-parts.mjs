#!/usr/bin/env node
/** Wall time per subsystem in each long frame of the given spells (wraps the game's own objects).
 *    node perf/probes/frame-parts.mjs <abs dist> zenith,meteor|barrage [minMs=45] [extra: spells.onCrater,chunks.batches.add,...] */
import { launch } from '../lib.mjs';
import { serve } from '../serve.mjs';
import { ENTER, BARRAGE, spellsScript } from '../scenarios.mjs';
const [dist, list = 'zenith', minMs = '45', extra = ''] = process.argv.slice(2);
const server = await serve(dist, 8901);
const b = await launch({ port: 9351 });
try {
  await b.cdp.send('Page.navigate', { url: server.url });
  await b.cdp.waitFor('!!(window.__perf && window.__perf.loadedAt) && !!window.__wizard', 180000);
  await b.cdp.eval('window.__wizard.pinResolution(1.25)');
  await b.cdp.eval(ENTER);
  await b.cdp.eval(`(() => {
    const W = window.__wizard; window.__parts = []; let cur = new Map();
    const wrap = (obj, name, label) => { if (!obj || typeof obj[name] !== 'function') return; const o = obj[name].bind(obj);
      obj[name] = (...a) => { const t = performance.now(); try { return o(...a); } finally { cur.set(label, (cur.get(label) || 0) + performance.now() - t); } }; };
    for (const k of ['spells', 'chunks', 'props', 'fx', 'creatures', 'player', 'lighting', 'monuments', 'ground', 'gestures', 'tracker']) {
      const obj = W[k]; if (!obj) continue;
      for (const m of ['update', 'draw', 'step', 'animate']) wrap(obj, m, k + '.' + m);
    }
    for (const spec of ${JSON.stringify(extra)}.split(',').filter(Boolean)) { const path = spec.split('.'), m = path.pop(); wrap(path.reduce((o, k) => o && o[k], W), m, spec); }
    const phys = W.chunks && W.chunks.physics; if (phys) wrap(phys, 'step', 'physics.step');
    wrap(W.post.composer, 'render', 'composer.render');
    wrap(W.renderer.shadowMap, 'render', 'shadowMap.render');
    const tick = (t) => { window.__parts.push([performance.now(), Object.fromEntries(cur)]); cur = new Map(); requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  })()`);
  const r = await b.cdp.eval(list === 'barrage' ? BARRAGE : spellsScript(list.split(',')));
  const frames = await b.cdp.eval('window.__perf.frames');
  const parts = await b.cdp.eval('window.__parts');
  for (const [name, from, to] of r.windows) {
    if (name === 'reset') continue;
    // Every frame of the window: mean and p95 of each part, the steady costs behind the long frames.
    const inWin = parts.filter(([t]) => t >= from && t <= to), by = new Map();
    for (const [, p] of inWin) for (const [k, v] of Object.entries(p)) { if (!by.has(k)) by.set(k, []); by.get(k).push(v); }
    const stat = [...by.entries()].map(([k, v]) => { const all = [...v, ...Array(inWin.length - v.length).fill(0)].sort((a, z) => a - z); return [k, all.reduce((a, x) => a + x, 0) / all.length, all[Math.floor(all.length * 0.95)]]; });
    console.log(`${name} per frame (${inWin.length} frames), mean/p95 ms: ` + stat.sort((a, z) => z[1] - a[1]).slice(0, 12).map(([k, m, q]) => `${k} ${m.toFixed(1)}/${q.toFixed(1)}`).join(', '));
    for (let i = 0; i < frames.length; i += 3) {
      const end = frames[i], dt = frames[i + 1];
      if (end < from || end > to || dt < Number(minMs)) continue;
      // The parts recorded by the tick that ran in the long frame's callback.
      const p = parts.filter(([t]) => t <= end && t >= end - dt).at(-1) ?? parts.find(([t]) => t > end - dt);
      const top = p ? Object.entries(p[1]).sort((a, z) => z[1] - a[1]).slice(0, 14).map(([k, v]) => `${k} ${v.toFixed(1)}`).join(', ') : '-';
      console.log(`${name} long frame ${Math.round(dt)} ms at ${Math.round(end - dt - from)}: ${top}`);
    }
  }
} finally { await b.close(); await server.close(); }
