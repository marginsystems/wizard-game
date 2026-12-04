import { launch, sleep } from '../lib.mjs';
import { serve } from '../serve.mjs';
import { ENTER } from '../scenarios.mjs';
const server = await serve(process.argv[2], 8893);
const b = await launch({ port: 9343 });
try {
  await b.cdp.send('Page.navigate', { url: server.url });
  await b.cdp.waitFor('!!(window.__perf && window.__perf.loadedAt) && !!window.__wizard', 180000);
  await b.cdp.eval(ENTER);
  for (let round = 0; round < 4; round++) {
    await b.cdp.eval(`(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Digit4' })); await new Promise(r => setTimeout(r, 40)); window.dispatchEvent(new KeyboardEvent('keyup', { code: 'Digit4' })); await new Promise(r => setTimeout(r, 3000)); })()`);
    const t = await b.cdp.eval(`(() => { const w = window.__wizard; const out = {}; let a = performance.now();
      w.ground.reset(); out.ground = performance.now() - a; a = performance.now();
      w.props.resetAll(); out.props = performance.now() - a; a = performance.now();
      w.chunks.rebuild(); out.chunks = performance.now() - a; a = performance.now();
      w.creatures.reset(); out.creatures = performance.now() - a; a = performance.now();
      w.renderer.shadowMap.needsUpdate = true; w.post.composer.render(0.016); out.render = performance.now() - a; a = performance.now();
      w.renderer.shadowMap.needsUpdate = true; w.post.composer.render(0.016); out.render2 = performance.now() - a;
      for (const k in out) out[k] = Math.round(out[k] * 10) / 10; return out; })()`);
    console.log(JSON.stringify(t));
    await sleep(1500);
  }
  for (const p of ['mars', 'aether', 'meadow']) {
    const t = await b.cdp.eval(`(() => { const w = window.__wizard; const a = performance.now(); w.setPlanet('${p}'); const m = performance.now() - a; const c = performance.now(); w.renderer.shadowMap.needsUpdate = true; w.post.composer.render(0.016); return { planet: '${p}', applyPlanet: Math.round(m), render: Math.round(performance.now() - c) }; })()`);
    console.log(JSON.stringify(t));
    await sleep(1500);
  }
} finally { await b.close(); await server.close(); }
