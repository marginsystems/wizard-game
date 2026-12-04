/**
 * Page-side scripts. Each runs inside the game page after it has loaded and
 * returns { windows: [[name, fromMs, toMs], ...], extra }. A window name used
 * more than once is measured as one merged window.
 */

const PRELUDE = `
  const w = window.__wizard;
  const P = window.__perf;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const now = () => performance.now();
  const press = async (code) => { window.dispatchEvent(new KeyboardEvent('keydown', { code, key: code })); await sleep(40); window.dispatchEvent(new KeyboardEvent('keyup', { code, key: code })); };
  const hold = async (code, ms) => { window.dispatchEvent(new KeyboardEvent('keydown', { code, key: code })); await sleep(ms); window.dispatchEvent(new KeyboardEvent('keyup', { code, key: code })); };
  const windows = [];
  const measure = async (name, fn) => { const a = now(); await fn(); windows.push([name, a, now()]); };
  const home = async () => { w.teleport(0, 36); w.look(0, -0.08); };
`;

/** Enter play from the title, stand at the spawn facing the town. */
export const ENTER = `(async () => {
  ${PRELUDE}
  await measure('menu', () => sleep(4000));
  const a = now();
  await w.start(false);
  await home();
  await sleep(3000);
  windows.push(['enter', a, now()]);
  await measure('idle', () => sleep(3000));
  return { windows, extra: { menuHidden: document.getElementById('menu').classList.contains('hidden') } };
})()`;

export const SPELLS = [
  ['meteor', "await press('Digit4'); await sleep(4000);"],
  ['zenith', "await hold('Digit5', 1500); await sleep(4000);"],
  ['blackhole', "await press('Digit7'); await sleep(6000);"],
  ['cleave', "await press('Digit1'); await sleep(3500);"],
  ['fireball', "await press('Digit2'); await sleep(3500);"],
  ['bolt', "await press('Digit6'); await sleep(3000);"],
  ['push', "await press('Digit3'); await sleep(3500);"],
];

/** Each spell cast once on a fresh valley, measured on its own; the reset between them is measured too. */
export function spellsScript(only = null) {
  const parts = [];
  for (const [name, body] of SPELLS) {
    if (only && !only.includes(name)) continue;
    parts.push(`
    await measure('reset', async () => { await press('KeyR'); await sleep(1200); });
    await home(); await sleep(1500);
    await measure('${name}', async () => { ${body} });`);
  }
  return `(async () => {
    ${PRELUDE}
    ${parts.join('\n')}
    return { windows, extra: { planet: w.lighting.planet } };
  })()`;
}

/** Sustained chaos: something cast every 100 ms for 16 s while sweeping the view, then the debris settling. */
export const BARRAGE = `(async () => {
  ${PRELUDE}
  await press('KeyR'); await sleep(1200); await home(); await sleep(2000);
  const heapBefore = performance.memory ? performance.memory.usedJSHeapSize : 0;
  const order = ['Digit4', 'Digit1', 'Digit2', 'Digit6', 'Digit3', 'Digit7', 'Digit4', 'Digit1', 'Digit6', 'Digit2'];
  const start = now();
  let i = 0;
  const sweep = setInterval(() => { const t = (now() - start) / 1000; w.look(Math.sin(t * 0.35) * 0.55, -0.08 + Math.sin(t * 0.5) * 0.06); }, 30);
  await measure('barrage', async () => {
    while (now() - start < 16000) {
      const t = now() - start;
      if (t > 3000 && t < 3100 || t > 9000 && t < 9100 || t > 14000 && t < 14100) { await hold('Digit5', 1200); continue; }
      await press(order[i++ % order.length]);
      await sleep(60);
    }
  });
  clearInterval(sweep);
  await measure('aftermath', () => sleep(5000));
  const heapAfter = performance.memory ? performance.memory.usedJSHeapSize : 0;
  return { windows, extra: { heapGrowMB: Math.round((heapAfter - heapBefore) / 1048576), planet: w.lighting.planet, chunks: w.chunks.list.length } };
})()`;
