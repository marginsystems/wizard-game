import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export { sleep };

export const PERF_DIR = fileURLToPath(new URL('.', import.meta.url));
export const OUT_DIR = join(PERF_DIR, 'out');

export function chromePath() {
  if (process.env.PERF_CHROME) return process.env.PERF_CHROME;
  const root = join(homedir(), 'Library/Caches/ms-playwright');
  const builds = existsSync(root) ? readdirSync(root).filter((d) => /^chromium-\d+$/.test(d)).sort((a, b) => Number(a.match(/\d+/)[0]) - Number(b.match(/\d+/)[0])) : [];
  for (const b of builds.reverse()) {
    const p = join(root, b, 'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing');
    if (existsSync(p)) return p;
  }
  const system = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  if (existsSync(system)) return system;
  throw new Error('No Chromium found: set PERF_CHROME');
}

/** Runs in the page before any game script: seeded randomness, frame recorder, shader-link and long-frame capture. */
export function injectSource(seed) {
  return `(() => {
  if (window.__perf) return;
  let s = ${seed >>> 0} || 1;
  Math.random = () => { s |= 0; s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const P = (window.__perf = { frames: [], marks: [], links: [], loaf: [], cb: 0 });
  P.mark = (name) => P.marks.push([name, performance.now()]);
  const raf = window.requestAnimationFrame.bind(window);
  let last = 0;
  const tick = (t) => {
    if (last) P.frames.push(t, t - last, P.cb);
    P.cb = 0;
    last = t;
    raf(tick);
  };
  raf(tick);
  window.requestAnimationFrame = (cb) => raf((t) => {
    const st = performance.now();
    try { cb(t); } finally { P.cb += performance.now() - st; }
  });
  if (window.WebGL2RenderingContext) {
    const proto = WebGL2RenderingContext.prototype;
    const link = proto.linkProgram;
    proto.linkProgram = function (program) {
      const st = performance.now();
      try { return link.call(this, program); } finally { P.links.push([st, performance.now() - st]); }
    };
    const param = proto.getProgramParameter;
    proto.getProgramParameter = function (program, pname) {
      const st = performance.now();
      try { return param.call(this, program, pname); } finally { const d = performance.now() - st; if (d > 4) P.links.push([st, d, 'wait']); }
    };
  }
  document.addEventListener('DOMContentLoaded', () => {
    const l = document.getElementById('loading');
    if (!l) return;
    new MutationObserver(() => { if (!P.loadedAt && l.style.opacity === '0') P.loadedAt = performance.now(); }).observe(l, { attributes: true });
  });
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        const scripts = (e.scripts || []).slice().sort((a, b) => b.duration - a.duration).slice(0, 4).map((x) => ({ fn: x.sourceFunctionName || x.invoker || '', url: (x.sourceURL || '').split('/').pop(), char: x.sourceCharPosition, d: Math.round(x.duration) }));
        P.loaf.push({ t: e.startTime, d: e.duration, block: e.blockingDuration, render: e.renderStart ? e.startTime + e.duration - e.renderStart : 0, style: e.styleAndLayoutStart ? e.startTime + e.duration - e.styleAndLayoutStart : 0, scripts });
      }
    }).observe({ type: 'long-animation-frame', buffered: true });
  } catch {}
})();`;
}

export class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.listeners = new Map();
    this.closed = false;
    // A dead socket (Chromium exited) never replies: fail outstanding and later commands instead of hanging.
    const fail = () => {
      this.closed = true;
      for (const waiter of this.pending.values()) waiter.reject(new Error(`${waiter.method}: CDP connection closed`));
      this.pending.clear();
    };
    ws.addEventListener('close', fail);
    ws.addEventListener('error', fail);
    ws.addEventListener('message', (event) => {
      const message = JSON.parse(event.data);
      if (message.id !== undefined) {
        const waiter = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (!waiter) return;
        if (message.error) waiter.reject(new Error(`${waiter.method}: ${message.error.message}`));
        else waiter.resolve(message.result);
        return;
      }
      for (const listener of this.listeners.get(message.method) ?? []) listener(message.params);
    });
  }
  send(method, params = {}) {
    if (this.closed) return Promise.reject(new Error(`${method}: CDP connection closed`));
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  on(method, listener) {
    this.listeners.set(method, [...(this.listeners.get(method) ?? []), listener]);
  }
  async eval(expression, awaitPromise = true) {
    const result = await this.send('Runtime.evaluate', { expression, awaitPromise, returnByValue: true, userGesture: true });
    if (result.exceptionDetails) throw new Error(`eval failed: ${result.exceptionDetails.exception?.description ?? result.exceptionDetails.text}\n${expression.slice(0, 300)}`);
    return result.result.value;
  }
  async waitFor(expression, timeoutMs = 60000, everyMs = 100) {
    const started = Date.now();
    for (;;) {
      const value = await this.eval(expression);
      if (value) return value;
      if (Date.now() - started > timeoutMs) throw new Error(`timed out waiting for ${expression}`);
      await sleep(everyMs);
    }
  }
}

export async function launch({ port = 9340, width = 1440, height = 860, seed = 1, extra = [] } = {}) {
  // A CDP server already on this port would be attached to below as if it were our browser.
  const occupied = await fetch(`http://127.0.0.1:${port}/json/version`).then(() => true, () => false);
  if (occupied) throw new Error(`port ${port} already serves CDP; refusing to attach to another browser`);
  const profile = join(OUT_DIR, `profile-${port}`);
  rmSync(profile, { recursive: true, force: true });
  mkdirSync(profile, { recursive: true });
  const child = spawn(chromePath(), [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    `--window-size=${width},${height}`,
    '--window-position=0,0',
    '--no-first-run',
    '--no-default-browser-check',
    '--mute-audio',
    '--autoplay-policy=no-user-gesture-required',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--disable-background-timer-throttling',
    '--disable-features=CalculateNativeWinOcclusion,Translate',
    '--enable-precise-memory-info',
    '--disable-extensions',
    ...extra,
    'about:blank',
  ], { stdio: 'ignore' });
  // A missing or non-executable PERF_CHROME reports here instead of crashing the process.
  let spawnError = null;
  child.on('error', (e) => { spawnError = e; });
  const stop = () => {
    try { child.kill('SIGKILL'); } catch {}
    // Chrome's helpers can still be writing into the profile for a moment after the kill.
    try { rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch {}
  };
  let cdp;
  try {
    let target = null;
    for (let attempt = 0; attempt < 120 && !target && !spawnError; attempt++) {
      await sleep(150);
      try {
        const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
        target = list.find((e) => e.type === 'page') ?? null;
      } catch {}
    }
    if (spawnError) throw spawnError;
    if (!target) throw new Error('Chromium did not start');
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.addEventListener('open', resolve); ws.addEventListener('error', reject); });
    cdp = new Cdp(ws);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Network.enable');
    await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: injectSource(seed) });
  } catch (e) {
    stop();
    throw e;
  }
  const logs = [];
  cdp.on('Runtime.consoleAPICalled', (p) => { if (p.type === 'error' || p.type === 'warning') logs.push(`${p.type}: ${p.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 300)}`); });
  cdp.on('Runtime.exceptionThrown', (p) => logs.push(`exception: ${(p.exceptionDetails.exception?.description ?? p.exceptionDetails.text).slice(0, 400)}`));
  let bytes = 0;
  let requests = 0;
  cdp.on('Network.loadingFinished', (p) => { bytes += p.encodedDataLength; requests++; });
  const close = async () => {
    try { await cdp.send('Browser.close'); } catch {}
    await sleep(300);
    stop();
  };
  return { cdp, child, logs, net: () => ({ bytes, requests }), close };
}

export async function startProfile(cdp, intervalUs = 250) {
  await cdp.send('Profiler.enable');
  await cdp.send('Profiler.setSamplingInterval', { interval: intervalUs });
  await cdp.send('Profiler.start');
}

export async function stopProfile(cdp) {
  const { profile } = await cdp.send('Profiler.stop');
  return profile;
}

/** Self time per function, and inclusive time per game function, over [fromMs, toMs] of page time, from a CPU profile. */
export function profileSelf(profile, timeOriginDelta, fromMs, toMs, top = 25) {
  const nodes = new Map(profile.nodes.map((n) => [n.id, n]));
  if (!profile.parent) {
    profile.parent = new Map();
    for (const n of profile.nodes) for (const c of n.children ?? []) profile.parent.set(c, n.id);
  }
  const self = new Map();
  const incl = new Map();
  const key = (cf) => `${cf.functionName || '(anon)'} ${cf.url.split('/').pop()}:${cf.lineNumber + 1}`;
  let t = profile.startTime;
  let total = 0;
  for (let i = 0; i < profile.samples.length; i++) {
    t += profile.timeDeltas[i];
    const pageMs = t / 1000 - timeOriginDelta;
    if (pageMs < fromMs || pageMs > toMs) continue;
    const dt = (profile.timeDeltas[i + 1] ?? 0) / 1000;
    let id = profile.samples[i];
    const cf = nodes.get(id).callFrame;
    // (program) is native time outside JS (GL calls blocking, uploads, layout): counted, so long frames add up.
    if (cf.functionName === '(idle)') continue;
    self.set(key(cf), (self.get(key(cf)) ?? 0) + dt);
    total += dt;
    const seen = new Set();
    while (id !== undefined) {
      const c = nodes.get(id).callFrame;
      if (/index-/.test(c.url)) { const k = key(c); if (!seen.has(k)) { seen.add(k); incl.set(k, (incl.get(k) ?? 0) + dt); } }
      id = profile.parent.get(id);
    }
  }
  const list = (m) => [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, top).map(([k, v]) => [k, Math.round(v * 10) / 10]);
  return { total, top: list(self), incl: list(incl) };
}

export function quantile(sorted, q) {
  if (!sorted.length) return 0;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1));
  return sorted[i];
}

const FRAME_MS = 1000 / 60;

/** Frame statistics over one or more [from, to] ranges of page time (ms); a frame counts where it ends. */
export function windowStats(frames, ranges) {
  const dts = [];
  const cbs = [];
  let span = 0;
  for (const [from, to] of ranges) {
    span += (to - from) / 1000;
    for (let i = 0; i < frames.length; i += 3) {
      const t = frames[i];
      if (t < from || t > to) continue;
      dts.push(frames[i + 1]);
      cbs.push(frames[i + 2]);
    }
  }
  const sorted = [...dts].sort((a, b) => a - b);
  const cbSorted = [...cbs].sort((a, b) => a - b);
  const r1 = (x) => Math.round(x * 10) / 10;
  return {
    fps: r1(dts.length / Math.max(span, 1e-3)),
    p50: r1(quantile(sorted, 0.5)),
    p95: r1(quantile(sorted, 0.95)),
    p99: r1(quantile(sorted, 0.99)),
    worst: r1(sorted.at(-1) ?? 0),
    over33: dts.filter((d) => d > 34).length,
    over50: dts.filter((d) => d > 50).length,
    over100: dts.filter((d) => d > 100).length,
    jankMs: Math.round(dts.reduce((a, d) => a + Math.max(0, d - FRAME_MS * 1.5), 0)),
    cbMean: r1(cbs.reduce((a, b) => a + b, 0) / Math.max(1, cbs.length)),
    cbP95: r1(quantile(cbSorted, 0.95)),
    frames: dts.length,
  };
}

/** Cumulative CPU seconds per process, taken now. `ps %cpu` is a lifetime average, so use CPU-time deltas instead. */
export function cpuSnapshot() {
  const procs = new Map();
  try {
    const out = execFileSync('ps', ['-A', '-o', 'pid=,time=,comm='], { encoding: 'utf8' });
    for (const line of out.split('\n')) {
      // macOS prints CPU time as [d-]hh:mm:ss[.ss] once a process passes 24 hours of CPU.
      const m = /^\s*(\d+)\s+(?:(\d+)-)?([\d:.]+)\s+(.*)$/.exec(line);
      if (!m) continue;
      const secs = m[3].split(':').reduce((a, p) => a * 60 + Number(p), 0) + Number(m[2] ?? 0) * 86400;
      procs.set(m[1], { secs, comm: m[4] });
    }
  } catch {}
  return { at: performance.now(), procs };
}

/** Percent of one core used by other processes since `from` (a cpuSnapshot), plus the new snapshot to pass next time. */
export function otherCpu(from) {
  try {
    // The selected browser (Chrome for Testing or regular Chrome) and its helpers are not "other" CPU.
    const browser = basename(chromePath());
    const now = cpuSnapshot();
    const wall = Math.max(1e-3, (now.at - from.at) / 1000);
    let total = 0;
    const top = [];
    for (const [pid, p] of now.procs) {
      // A process absent from `from` (or a reused pid) started during the interval, so all its CPU time counts.
      const before = from.procs.get(pid);
      const base = before && before.comm === p.comm ? before.secs : 0;
      if (p.comm.includes(browser) || /\/node$|^node$|WindowServer|kernel_task|Claude|claude/.test(p.comm)) continue;
      const cpu = Math.max(0, ((p.secs - base) / wall) * 100);
      total += cpu;
      if (cpu > 5) top.push(`${p.comm.split('/').pop()} ${Math.round(cpu)}`);
    }
    return { total: Math.round(total), top, snap: now };
  } catch {
    return { total: 0, top: [], snap: from };
  }
}

/** Time for a fixed integer loop: a slower result than the best seen means a hot (throttled) or busy machine. */
export function speedProbe() {
  const t = performance.now();
  let x = 1;
  for (let i = 0; i < 60_000_000; i++) x = (x * 1103515245 + 12345) | 0;
  if (x === 42) console.log('');
  return performance.now() - t;
}

/** Wait until the machine runs the probe within `tolerance` of its best, recorded in out/speed.json. */
export async function waitCool({ tolerance = 0.06, maxWaitMs = 8 * 60 * 1000, log = console.log } = {}) {
  const file = join(OUT_DIR, 'speed.json');
  let best = Infinity;
  try { best = JSON.parse(readFileSync(file, 'utf8')).best; } catch {}
  const started = Date.now();
  for (;;) {
    const ms = Math.min(speedProbe(), speedProbe(), speedProbe());
    if (ms < best) { best = ms; mkdirSync(OUT_DIR, { recursive: true }); writeFileSync(file, JSON.stringify({ best })); }
    if (ms <= best * (1 + tolerance)) return ms / best;
    if (Date.now() - started > maxWaitMs) { log(`  still ${Math.round((ms / best - 1) * 100)}% slower than the best after waiting; running anyway`); return ms / best; }
    log(`  machine ${Math.round((ms / best - 1) * 100)}% slower than its best (hot or busy); cooling down`);
    await sleep(20000);
  }
}

export async function waitQuiet({ limit = 60, maxWaitMs = 10 * 60 * 1000, log = console.log } = {}) {
  const started = Date.now();
  for (;;) {
    const a = cpuSnapshot();
    await sleep(1500);
    const b = otherCpu(a);
    const avg = b.total;
    if (avg < limit) return avg;
    if (Date.now() - started > maxWaitMs) { log(`  machine still busy (${avg}% other CPU: ${b.top.slice(0, 4).join(', ')}); running anyway`); return avg; }
    log(`  waiting for a quiet machine: ${avg}% other CPU (${b.top.slice(0, 4).join(', ')})`);
    await sleep(15000);
  }
}
