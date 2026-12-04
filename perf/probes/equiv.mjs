import { launch, sleep } from '../lib.mjs';
import { serve } from '../serve.mjs';
import { ENTER } from '../scenarios.mjs';
const server = await serve(process.argv[2], 8894);
const b = await launch({ port: 9344 });
const HASH = `const h = (arr) => { let x = 2166136261 >>> 0; const u = new Uint32Array(arr.buffer, arr.byteOffset, arr.byteLength >> 2); for (let i = 0; i < u.length; i++) { x ^= u[i]; x = Math.imul(x, 16777619) >>> 0; } return x.toString(16); };`;
try {
  await b.cdp.send('Page.navigate', { url: server.url });
  await b.cdp.waitFor('!!(window.__perf && window.__perf.loadedAt) && !!window.__wizard', 180000);
  await b.cdp.eval(ENTER);
  const snap = async (label) => b.cdp.eval(`(() => { ${HASH} const w = window.__wizard; const g = w.scene.children.find((o) => o.isMesh && o.geometry.getAttribute('farColor'));
    const geo = g.geometry; const t = {};
    for (const n of ['position', 'normal', 'color', 'farColor']) t[n] = h(geo.getAttribute(n).array);
    const bs = geo.boundingSphere; t.sphere = bs ? [bs.center.x, bs.center.y, bs.center.z, bs.radius].join(',') : '';
    const chunks = w.chunks.list.map((c) => [c.name ?? '-', c.fixed, c.alive, c.object.position.toArray().map((v) => v.toFixed(5)).join(','), c.object.scale.x, c.extent.toFixed(6), c.radius.toFixed(6), c.parts.map((p) => h(p.geometry.getAttribute('position').array) + '/' + h(p.geometry.getAttribute('normal').array) + '/' + (p.geometry.boundingSphere ? p.geometry.boundingSphere.radius.toFixed(6) : '?')).join(' '), c.alive ? c.body.body.numColliders() : 0, !c.alive ? "-" : c.body.body.collider(0).shape.vertices ? h(c.body.body.collider(0).shape.vertices) : c.body.body.collider(0).shape.type].join(' '));
    return { label: '${label}', terrain: t, chunks: chunks.length, chunkList: chunks.filter((r) => !r.startsWith('- ')), tiles: w.ground.tiles.length };
  })()`);
  const press = (code, ms = 2500) => b.cdp.eval(`(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { code: '${code}' })); await new Promise(r => setTimeout(r, 40)); window.dispatchEvent(new KeyboardEvent('keyup', { code: '${code}' })); await new Promise(r => setTimeout(r, ${ms})); })()`);
  const out = [];
  out.push(await snap('start'));
  for (const yaw of [0, 0.4, -0.4, 0.2]) { await b.cdp.eval(`window.__wizard.look(${yaw}, -0.1)`); await press('Digit4', 1400); await press('Digit1', 600); await press('Digit2', 600); }
  await sleep(3000);
  await press('KeyR', 2500);
  out.push(await snap('after-reset'));
  await b.cdp.eval(`window.__wizard.setPlanet('mars')`);
  await sleep(2000);
  out.push(await snap('after-planet'));
  console.log(JSON.stringify(out));
} finally { await b.close(); await server.close(); }
