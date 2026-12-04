import { launch, sleep } from '../lib.mjs';
import { serve } from '../serve.mjs';
import { ENTER, SPELLS } from '../scenarios.mjs';
const server = await serve(process.argv[2], 8895);
const b = await launch({ port: 9345 });
const order = (process.argv[3] ?? SPELLS.map((s) => s[0]).join(',')).split(',');
try {
  await b.cdp.send('Page.navigate', { url: server.url });
  await b.cdp.waitFor('!!(window.__perf && window.__perf.loadedAt) && !!window.__wizard', 180000);
  await b.cdp.eval(ENTER);
  const known = async () => b.cdp.eval(`window.__wizard.renderer.info.programs.map((p) => p.id)`);
  let before = new Set(await known());
  for (const name of order) {
    const body = SPELLS.find((s) => s[0] === name)[1];
    await b.cdp.eval(`(async () => { const sleep = (ms) => new Promise((r) => setTimeout(r, ms)); const press = async (code) => { window.dispatchEvent(new KeyboardEvent('keydown', { code })); await sleep(40); window.dispatchEvent(new KeyboardEvent('keyup', { code })); }; const hold = async (code, ms) => { window.dispatchEvent(new KeyboardEvent('keydown', { code })); await sleep(ms); window.dispatchEvent(new KeyboardEvent('keyup', { code })); }; ${body} })()`);
    const fresh = await b.cdp.eval(`(() => { const seen = new Set(${JSON.stringify([...before])}); return window.__wizard.renderer.info.programs.filter((p) => !seen.has(p.id)).map((p) => ({ id: p.id, name: p.name, key: p.cacheKey.slice(0, 160).replace(/\\s+/g, ' '), frag: (p.cacheKey.match(/uniform [^;]+;/g) || []).slice(0, 5).join(' ') })); })()`);
    console.log(`== ${name}: ${fresh.length} new programs`);
    for (const f of fresh) console.log(`  ${f.id} ${f.name} | ${f.frag || f.key}`);
    before = new Set(await known());
    await sleep(500);
  }
} finally { await b.close(); await server.close(); }
