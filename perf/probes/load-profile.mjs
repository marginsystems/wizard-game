import { launch, startProfile, stopProfile } from '../lib.mjs';
import { serve } from '../serve.mjs';
const server = await serve(process.argv[2], 8896);
const b = await launch({ port: 9346 });
try {
  await startProfile(b.cdp, 200);
  await b.cdp.send('Page.navigate', { url: server.url });
  await b.cdp.waitFor('!!(window.__perf && window.__perf.loadedAt) && !!window.__wizard', 180000, 50);
  const prof = await stopProfile(b.cdp);
  const nodes = new Map(prof.nodes.map((n) => [n.id, n]));
  const parent = new Map();
  for (const n of prof.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
  const self = new Map(), incl = new Map();
  for (let i = 0; i < prof.samples.length; i++) {
    const dt = (prof.timeDeltas[i + 1] ?? 0) / 1000;
    let id = prof.samples[i];
    const cf = nodes.get(id).callFrame;
    if (cf.functionName === '(idle)' || cf.functionName === '(program)') continue;
    const key = (c) => `${c.functionName || '(anon)'} ${c.url.split('/').pop()}:${c.lineNumber + 1}`;
    self.set(key(cf), (self.get(key(cf)) ?? 0) + dt);
    const seen = new Set();
    while (id !== undefined) { const k = key(nodes.get(id).callFrame); if (!seen.has(k)) { seen.add(k); incl.set(k, (incl.get(k) ?? 0) + dt); } id = parent.get(id); }
  }
  const top = (m, n) => [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => `  ${Math.round(v)} ${k}`).join('\n');
  console.log('loadedAt', Math.round(await b.cdp.eval('window.__perf.loadedAt')));
  console.log('-- self\n' + top(self, 30));
  console.log('-- inclusive (game code)\n' + [...incl.entries()].filter(([k]) => /index-/.test(k)).sort((a, b) => b[1] - a[1]).slice(0, 40).map(([k, v]) => `  ${Math.round(v)} ${k}`).join('\n'));
} finally { await b.close(); await server.close(); }
