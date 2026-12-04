#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { launch, sleep, windowStats, cpuSnapshot, otherCpu, waitQuiet, waitCool, startProfile, stopProfile, profileSelf, PERF_DIR, OUT_DIR } from './lib.mjs';
import { serve } from './serve.mjs';
import { ENTER, spellsScript, BARRAGE } from './scenarios.mjs';

const RATCHETS = join(PERF_DIR, 'ratchets.json');
const WORK = join(PERF_DIR, 'work');
const SPELL_NAMES = ['meteor', 'zenith', 'blackhole', 'cleave', 'fireball', 'bolt', 'push'];
const SCENARIOS = ['spells', 'barrage'];

/** Metrics the ratchet holds. Everything else is reported but not held. */
const HELD = [
  'load.loadMs', 'load.worst', 'load.blockMs',
  'menu.p95', 'enter.worst', 'idle.fps',
  ...SPELL_NAMES.flatMap((s) => [`${s}.worst`, `${s}.jankMs`]),
  'allspells.fps', 'allspells.p95', 'allspells.over50', 'allspells.links',
  'reset.worst',
  'barrage.fps', 'barrage.p95', 'barrage.p99', 'barrage.worst', 'barrage.jankMs', 'barrage.over50', 'barrage.links',
  'aftermath.p95', 'aftermath.worst',
  'memory.retainedMB',
];

function arg(name, fallback) {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  if (hit) return hit.slice(name.length + 3);
  if (process.argv.includes(`--${name}`)) return true;
  return fallback;
}

function kind(metric) {
  const stat = metric.split('.').pop();
  if (stat === 'fps' || stat === 'frames') return { higher: true, abs: 3, rel: 0.1 };
  if (['over33', 'over50', 'over100', 'links', 'waits', 'requests'].includes(stat)) return { higher: false, abs: 2, rel: 0.3 };
  if (stat === 'jankMs' || stat === 'blockMs') return { higher: false, abs: 25, rel: 0.25 };
  if (stat === 'MB') return { higher: false, abs: 0.5, rel: 0.1 };
  if (stat === 'retainedMB') return { higher: false, abs: 10, rel: 0.1 };
  return { higher: false, abs: 5, rel: 0.2 };
}

export function build(dir, label, { minify = true } = {}) {
  const out = join(WORK, `dist-${label}`);
  execFileSync('npx', ['vite', 'build', '--outDir', out, '--emptyOutDir', '--logLevel', 'error', ...(minify ? [] : ['--minify', 'false'])], { cwd: dir, stdio: ['ignore', 'ignore', 'inherit'] });
  return out;
}

const median = (xs) => { const s = [...xs].sort((a, b) => a - b); const m = Math.floor(s.length / 2); return s.length === 0 ? 0 : s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

/** One full session: cold load, title, enter play, scenarios. Returns flat metrics and details. */
export async function runOnce(dist, { scenarios = SCENARIOS, profile = false, label = 'run', pin = 1.25, log = console.log } = {}) {
  const server = await serve(dist, 8891);
  const b = await launch({ port: 9341 }).catch(async (e) => { await server.close(); throw e; });
  const cpu = [];
  let cpuPrev = cpuSnapshot();
  const sampler = setInterval(() => { const s = otherCpu(cpuPrev); cpuPrev = s.snap; cpu.push(s.total); }, 2000);
  const metrics = {};
  const detail = { windows: {}, loaf: {}, profile: {} };
  try {
    await b.cdp.send('Page.navigate', { url: server.url });
    await b.cdp.waitFor('!!(window.__perf && window.__perf.loadedAt) && !!window.__wizard', 180000);
    const net = b.net();
    const hasPin = await b.cdp.eval(`typeof window.__wizard.pinResolution === 'function'`);
    if (hasPin && pin) await b.cdp.eval(`window.__wizard.pinResolution(${pin})`);
    const windows = [];
    const loadedAt = await b.cdp.eval('window.__perf.loadedAt');
    let profStartPage = 0;
    if (profile) { await startProfile(b.cdp); profStartPage = await b.cdp.eval('performance.now()'); }
    windows.push(['load', 0, loadedAt]);
    const enter = await b.cdp.eval(ENTER);
    windows.push(...enter.windows);
    if (!enter.extra.menuHidden) log('  warning: the menu did not close');
    if (scenarios.includes('spells')) windows.push(...(await b.cdp.eval(spellsScript())).windows);
    if (scenarios.includes('barrage')) {
      const r = await b.cdp.eval(BARRAGE);
      windows.push(...r.windows);
      Object.assign(detail, { barrage: r.extra });
      metrics['barrage.heapGrowMB'] = r.extra.heapGrowMB;
      // What a fight leaves behind: reset the valley, let it settle, collect garbage, weigh the heap.
      // Frame time alone missed batches that kept the peak of every fight.
      await b.cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', code: 'KeyR', key: 'r', windowsVirtualKeyCode: 82 });
      await b.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', code: 'KeyR', key: 'r', windowsVirtualKeyCode: 82 });
      await sleep(4000);
      await b.cdp.send('HeapProfiler.collectGarbage');
      await sleep(300);
      await b.cdp.send('HeapProfiler.collectGarbage');
      metrics['memory.retainedMB'] = Math.round((await b.cdp.eval('performance.memory.usedJSHeapSize')) / 1048576);
    }
    const P = await b.cdp.eval('(() => { const P = window.__perf; return { frames: P.frames, links: P.links, loaf: P.loaf, dpr: window.__wizard.resolution() }; })()');
    let prof = null;
    if (profile) prof = await stopProfile(b.cdp);
    const groups = new Map();
    for (const [name, from, to] of windows) {
      for (const g of [name, SPELL_NAMES.includes(name) ? 'allspells' : null]) {
        if (!g) continue;
        if (!groups.has(g)) groups.set(g, []);
        groups.get(g).push([from, to]);
      }
    }
    for (const [name, ranges] of groups) {
      const st = windowStats(P.frames, ranges);
      const inRange = (t) => ranges.some(([a, z]) => t >= a && t <= z);
      st.links = P.links.filter((l) => l[2] !== 'wait' && inRange(l[0])).length;
      st.waits = P.links.filter((l) => l[2] === 'wait' && inRange(l[0])).length;
      const loafs = P.loaf.filter((l) => inRange(l.t + l.d));
      st.blockMs = Math.round(loafs.reduce((a, l) => a + l.block, 0));
      for (const [k, v] of Object.entries(st)) metrics[`${name}.${k}`] = v;
      detail.windows[name] = st;
      detail.loaf[name] = loafs.sort((x, y) => y.d - x.d).slice(0, 6).map((l) => ({ d: Math.round(l.d), block: Math.round(l.block), render: Math.round(l.render), style: Math.round(l.style), scripts: l.scripts }));
      if (prof) {
        const offset = prof.startTime / 1000 - profStartPage;
        // Keep every function per range so the merged totals are complete before the top-N cut.
        const parts = ranges.map(([a, z]) => profileSelf(prof, offset, a, z, Infinity));
        const merged = new Map();
        for (const p of parts) for (const [k, v] of p.top) merged.set(k, (merged.get(k) ?? 0) + v);
        detail.profile[name] = { totalMs: Math.round(parts.reduce((a, p) => a + p.total, 0)), top: [...merged.entries()].sort((x, y) => y[1] - x[1]).slice(0, 30).map(([k, v]) => [k, Math.round(v)]) };
        const long = [];
        for (let i = 0; i < P.frames.length; i += 3) if (P.frames[i + 1] > 45 && inRange(P.frames[i])) long.push([P.frames[i] - P.frames[i + 1], P.frames[i], P.frames[i + 1]]);
        detail.profile[name].longFrames = long.sort((x, y) => y[2] - x[2]).slice(0, 4).map(([a, z, d]) => { const r = profileSelf(prof, offset, a, z, 14); return { at: Math.round(a), ms: Math.round(d), self: r.top, incl: r.incl }; });
      }
    }
    metrics['load.loadMs'] = Math.round(loadedAt);
    metrics['load.MB'] = Math.round(net.bytes / 104857.6) / 10;
    metrics['load.requests'] = net.requests;
    detail.dpr = P.dpr;
    detail.logs = b.logs.slice(0, 30);
    if (prof) detail.profileRaw = prof;
  } finally {
    clearInterval(sampler);
    await b.close();
    await server.close();
  }
  const busy = cpu.length ? Math.round(cpu.reduce((a, c) => a + c, 0) / cpu.length) : 0;
  return { metrics, detail, busy, label };
}

function loadRatchets() {
  return existsSync(RATCHETS) ? JSON.parse(readFileSync(RATCHETS, 'utf8')) : {};
}

function judge(metric, value, best) {
  const k = kind(metric);
  const slack = Math.max(k.abs, k.rel * Math.abs(best));
  if (k.higher) return value < best - slack ? 'REGRESSED' : value > best ? 'better' : 'ok';
  return value > best + slack ? 'REGRESSED' : value < best ? 'better' : 'ok';
}

const WINDOWS = ['load', 'menu', 'enter', 'idle', ...SPELL_NAMES, 'allspells', 'reset', 'barrage', 'aftermath'];
const STATS = ['fps', 'p50', 'p95', 'p99', 'worst', 'over33', 'over50', 'over100', 'jankMs', 'links', 'cbMean', 'cbP95', 'blockMs'];

export function windowTable(m) {
  const rows = [['window', ...STATS]];
  for (const w of WINDOWS) if (m[`${w}.fps`] !== undefined) rows.push([w, ...STATS.map((s) => m[`${w}.${s}`] ?? '')]);
  return table(rows) + `\nload ${m['load.loadMs']} ms, ${m['load.MB']} MB, ${m['load.requests']} requests; barrage heap growth ${m['barrage.heapGrowMB'] ?? '-'} MB`;
}

function table(rows) {
  const widths = rows[0].map((_, i) => Math.max(...rows.map((r) => String(r[i]).length)));
  return rows.map((r) => r.map((c, i) => (i === 0 ? String(c).padEnd(widths[i]) : String(c).padStart(widths[i]))).join('  ')).join('\n');
}

function saveRun(r, tag) {
  mkdirSync(OUT_DIR, { recursive: true });
  const { profileRaw, ...rest } = r.detail;
  const file = join(OUT_DIR, `${tag}.json`);
  writeFileSync(file, JSON.stringify({ metrics: r.metrics, busy: r.busy, speed: r.speed, detail: rest }, null, 1));
  if (profileRaw) writeFileSync(join(OUT_DIR, `${tag}.cpuprofile`), JSON.stringify(profileRaw));
  return file;
}

async function runChecked(dist, opts, tag, log) {
  let r;
  for (let attempt = 0; attempt < 3; attempt++) {
    await sleep(Number(arg('cooldown', 30)) * 1000);
    await waitQuiet({ log });
    const speed = await waitCool({ log });
    r = await runOnce(dist, opts);
    r.speed = Math.round(speed * 100) / 100;
    saveRun(r, tag);
    if (r.busy <= 80) return r;
    log(`  ${tag}: other processes averaged ${r.busy}% CPU, so this run is noisy; running it again`);
  }
  log(`  ${tag}: still noisy after 3 tries; keeping the last run`);
  return r;
}

async function cmdRun() {
  const dir = resolve(arg('dir', process.cwd()));
  const label = arg('label', 'head');
  const repeat = Number(arg('repeat', 3));
  const scenarios = String(arg('scenarios', SCENARIOS.join(','))).split(',');
  const profile = !!arg('profile', false);
  const tighten = !!arg('tighten', false);
  const dist = arg('dist', null) ?? build(dir, label);
  console.log(`build ${dist}`);
  const runs = [];
  for (let i = 0; i < repeat; i++) {
    const r = await runChecked(dist, { scenarios, profile, label }, `${label}-${i}`, console.log);
    runs.push(r);
    console.log(`  run ${i + 1}/${repeat} done (other CPU ${r.busy}%)`);
  }
  const ratchets = loadRatchets();
  const keys = [...new Set(runs.flatMap((r) => Object.keys(r.metrics)))].filter((k) => HELD.includes(k) || ratchets[k] !== undefined || k === 'load.MB').sort();
  const medians = {};
  for (const k of new Set(runs.flatMap((r) => Object.keys(r.metrics)))) medians[k] = median(runs.map((r) => r.metrics[k]).filter((v) => v !== undefined));
  console.log(windowTable(medians) + '\n');
  const rows = [['metric', 'median', 'runs', 'ratchet', 'status']];
  let regressed = 0;
  for (const k of keys) {
    const vals = runs.map((r) => r.metrics[k]).filter((v) => v !== undefined);
    const m = median(vals);
    const best = ratchets[k];
    const status = best === undefined ? (HELD.includes(k) ? 'new' : '') : judge(k, m, best);
    if (status === 'REGRESSED') regressed++;
    rows.push([k, m, vals.join(' '), best ?? '', status]);
  }
  console.log(table(rows));
  if (tighten) {
    const next = { ...ratchets };
    let moved = 0;
    for (const k of HELD) {
      const vals = runs.map((r) => r.metrics[k]).filter((v) => v !== undefined);
      if (vals.length < 3) continue;
      const kd = kind(k);
      const worstOfRuns = kd.higher ? Math.min(...vals) : Math.max(...vals);
      const best = ratchets[k];
      if (best === undefined || (kd.higher ? worstOfRuns > best : worstOfRuns < best)) { next[k] = worstOfRuns; moved++; }
    }
    writeFileSync(RATCHETS, JSON.stringify(Object.fromEntries(Object.entries(next).sort()), null, 1) + '\n');
    console.log(`ratchets: ${moved} moved (${RATCHETS})`);
  }
  if (regressed) { console.log(`${regressed} metric(s) REGRESSED`); process.exitCode = 1; }
}

async function cmdAb() {
  const a = resolve(String(arg('a')));
  const bDir = resolve(String(arg('b', process.cwd())));
  const repeat = Number(arg('repeat', 3));
  const scenarios = String(arg('scenarios', SCENARIOS.join(','))).split(',');
  const distA = arg('distA', null) ?? build(a, 'A');
  const distB = arg('distB', null) ?? build(bDir, 'B');
  const runs = { A: [], B: [] };
  const order = [];
  for (let i = 0; i < repeat; i++) order.push(...(i % 2 === 0 ? ['A', 'B'] : ['B', 'A']));
  for (const [i, side] of order.entries()) {
    const r = await runChecked(side === 'A' ? distA : distB, { scenarios, label: side }, `ab-${side}-${i}`, console.log);
    runs[side].push(r);
    console.log(`  ${i + 1}/${order.length} ${side} done (other CPU ${r.busy}%, speed ${r.speed})`);
  }
  const keys = [...new Set([...runs.A, ...runs.B].flatMap((r) => Object.keys(r.metrics)))].sort();
  const rows = [['metric', 'A median', 'B median', 'A runs', 'B runs', 'verdict']];
  const summary = { better: [], worse: [] };
  for (const k of keys) {
    const av = runs.A.map((r) => r.metrics[k]).filter((v) => v !== undefined);
    const bv = runs.B.map((r) => r.metrics[k]).filter((v) => v !== undefined);
    const am = median(av), bm = median(bv);
    const kd = kind(k);
    const beats = (x, y) => (kd.higher ? x > y : x < y);
    const apart = Math.abs(am - bm) > 0.05 * Math.max(Math.abs(am), Math.abs(bm), 1e-9) && Math.abs(am - bm) >= (kd.abs / 5);
    let verdict = '';
    if (apart && bv.every((x) => av.every((y) => beats(x, y)))) { verdict = 'B BETTER'; summary.better.push(k); }
    else if (apart && av.every((x) => bv.every((y) => beats(x, y)))) { verdict = 'B WORSE'; summary.worse.push(k); }
    rows.push([k, am, bm, av.join(' '), bv.join(' '), verdict]);
  }
  const mA = {}, mB = {};
  for (const k of keys) { mA[k] = median(runs.A.map((r) => r.metrics[k]).filter((v) => v !== undefined)); mB[k] = median(runs.B.map((r) => r.metrics[k]).filter((v) => v !== undefined)); }
  console.log('A (medians)\n' + windowTable(mA) + '\n\nB (medians)\n' + windowTable(mB) + '\n');
  console.log(table(rows.filter((r, i) => i === 0 || r[5] || HELD.includes(r[0]))));
  console.log(`\nB better: ${summary.better.join(', ') || 'none'}\nB worse: ${summary.worse.join(', ') || 'none'}`);
  writeFileSync(join(OUT_DIR, 'ab-last.txt'), table(rows) + `\n\nB better: ${summary.better.join(', ')}\nB worse: ${summary.worse.join(', ')}\n`);
}

async function cmdProfile() {
  const dir = resolve(arg('dir', process.cwd()));
  const label = arg('label', 'prof');
  const scenarios = String(arg('scenarios', SCENARIOS.join(','))).split(',');
  const dist = arg('dist', null) ?? build(dir, label, { minify: false });
  const r = await runOnce(dist, { scenarios, profile: true, label });
  const file = saveRun(r, `${label}-profiled`);
  console.log(`saved ${file}`);
  console.log(windowTable(r.metrics));
  for (const [name, loafs] of Object.entries(r.detail.loaf)) {
    if (!loafs.length) continue;
    console.log(`\n== ${name}: ${JSON.stringify(r.detail.windows[name])}`);
    for (const l of loafs.slice(0, 4)) console.log(`  ${l.d} ms (block ${l.block}, render ${l.render}, style ${l.style}) ${l.scripts.map((s) => `${s.fn}@${s.url}:${s.char} ${s.d}ms`).join(' | ')}`);
    const pr = r.detail.profile[name];
    if (pr) console.log(`  JS self time ${pr.totalMs} ms: ${pr.top.slice(0, 14).map(([k, v]) => `${k} ${v}`).join('; ')}`);
    for (const lf of pr?.longFrames ?? []) console.log(`  long frame ${lf.ms} ms at ${lf.at}\n    game code (inclusive): ${lf.incl.map(([k, v]) => `${k} ${v}`).join('; ')}\n    self: ${lf.self.map(([k, v]) => `${k} ${v}`).join('; ')}`);
  }
}

const cmd = process.argv[2];
const commands = { run: cmdRun, ab: cmdAb, profile: cmdProfile };
if (!commands[cmd]) {
  console.log('usage: node perf/loop.mjs run|ab|profile [--dir=] [--a= --b=] [--repeat=3] [--scenarios=spells,barrage] [--tighten] [--dist=]');
  process.exit(1);
}
mkdirSync(WORK, { recursive: true });
await commands[cmd]();
void sleep;
