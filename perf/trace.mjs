#!/usr/bin/env node
/**
 * Chrome trace of single spells: for every long frame in a spell's window, what each
 * browser thread (main, GPU, compositor) was busy with. Use it when a long frame is
 * not explained by JavaScript (LoAF script time far below the frame time).
 *
 *   node perf/trace.mjs --dist=<abs dist> --spells=meteor,zenith [--long=40]
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { launch, sleep, OUT_DIR } from './lib.mjs';
import { serve } from './serve.mjs';
import { ENTER, spellsScript } from './scenarios.mjs';

function arg(name, fallback) {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
}

const dist = arg('dist');
const spells = arg('spells', 'meteor').split(',');
const longMs = Number(arg('long', 40));
const CATEGORIES = [
  'toplevel', 'v8', 'blink', 'cc', 'gpu', 'viz', 'benchmark', 'devtools.timeline',
  'disabled-by-default-devtools.timeline', 'disabled-by-default-gpu.service', 'disabled-by-default-gpu.decoder',
].join(',');

const server = await serve(dist, 8892);
const b = await launch({ port: 9342 });
mkdirSync(OUT_DIR, { recursive: true });
try {
  await b.cdp.send('Page.navigate', { url: server.url });
  await b.cdp.waitFor('!!(window.__perf && window.__perf.loadedAt) && !!window.__wizard', 180000);
  await b.cdp.eval('window.__wizard.pinResolution && window.__wizard.pinResolution(1.25)');
  await b.cdp.eval(ENTER);
  for (const spell of spells) {
    const events = [];
    b.cdp.listeners.delete('Tracing.dataCollected');
    b.cdp.on('Tracing.dataCollected', (p) => events.push(...p.value));
    await b.cdp.send('Tracing.start', { categories: CATEGORIES, transferMode: 'ReportEvents' });
    await sleep(300);
    const syncPage = await b.cdp.eval(`(() => { const t = performance.now(); console.timeStamp('perfsync'); return t; })()`);
    const r = await b.cdp.eval(spellsScript([spell]));
    const done = new Promise((resolve) => b.cdp.on('Tracing.tracingComplete', resolve));
    await b.cdp.send('Tracing.end');
    await done;
    const frames = await b.cdp.eval('window.__perf.frames');
    const sync = events.find((e) => e.name === 'TimeStamp' && e.args?.data?.message === 'perfsync');
    if (!sync) { console.log(`${spell}: no sync mark in the trace`); continue; }
    const toTrace = (pageMs) => sync.ts + (pageMs - syncPage) * 1000;
    const [, from, to] = r.windows.find((x) => x[0] === spell);
    const threads = new Map();
    for (const e of events) if (e.ph === 'M' && e.name === 'thread_name') threads.set(`${e.pid}:${e.tid}`, e.args.name);
    const complete = [];
    const open = new Map();
    for (const e of events) {
      const key = `${e.pid}:${e.tid}`;
      if (e.ph === 'X' && e.dur) complete.push({ key, name: e.name, ts: e.ts, end: e.ts + e.dur });
      else if (e.ph === 'B') { if (!open.has(key)) open.set(key, []); open.get(key).push(e); }
      else if (e.ph === 'E') { const st = open.get(key)?.pop(); if (st) complete.push({ key, name: st.name, ts: st.ts, end: e.ts }); }
    }
    const lines = [`== ${spell}`];
    for (let i = 0; i < frames.length; i += 3) {
      const end = frames[i], dt = frames[i + 1];
      if (end < from || end > to || dt < longMs) continue;
      const a = toTrace(end - dt), z = toTrace(end);
      lines.push(`\n-- frame ending ${Math.round(end - from)} ms into ${spell}: ${Math.round(dt)} ms`);
      const per = new Map();
      for (const ev of complete) {
        const overlap = Math.min(ev.end, z) - Math.max(ev.ts, a);
        if (overlap <= 0) continue;
        const thread = threads.get(ev.key) ?? ev.key;
        if (!/CrRendererMain|CrGpuMain|VizCompositor|Compositor|DedicatedWorker|ThreadPool/.test(thread)) continue;
        if (!per.has(thread)) per.set(thread, new Map());
        const m = per.get(thread);
        m.set(ev.name, (m.get(ev.name) ?? 0) + overlap / 1000);
      }
      for (const [thread, m] of per) {
        const top = [...m.entries()].sort((x, y) => y[1] - x[1]).slice(0, 12).filter(([, v]) => v >= 1);
        if (top.length) lines.push(`  ${thread}: ${top.map(([n, v]) => `${n} ${v.toFixed(1)}`).join(', ')}`);
      }
    }
    const text = lines.join('\n');
    console.log(text);
    writeFileSync(join(OUT_DIR, `trace-${spell}.txt`), text);
    writeFileSync(join(OUT_DIR, `trace-${spell}.json`), JSON.stringify({ traceEvents: events }));
  }
} finally {
  await b.close();
  await server.close();
}
