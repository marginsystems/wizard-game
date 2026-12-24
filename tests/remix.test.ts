import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { REMIX } from '../src/remix.config.ts';

const ROOT = new URL('../', import.meta.url);
const guide = readFileSync(new URL('REMIX.md', ROOT), 'utf8');
/** What stands between backticks, outside the code blocks: those hold files a remixer still has to make. */
const named = [...guide.replace(/^```[\s\S]*?^```/gm, '').matchAll(/`([^`\n]+)`/g)].map((m) => m[1]!);

test('every file the remix guide names exists', () => {
  const files = named.filter((n) => /^[\w-]+(\/[\w.-]+)*\/$|^([\w-]+\/)*[\w-]+\.(ts|js|mjs|json|html|css|md|glb|bin|txt)$/.test(n) || n === 'LICENSE');
  assert.ok(files.includes('src/world/creatures.ts') && files.includes('public/assets/props/'));
  assert.deepEqual(files.filter((f) => !existsSync(new URL(f, ROOT))), []);
});

test('every config value the remix guide names is in the config', () => {
  const table = guide.slice(guide.indexOf('## Change the numbers'), guide.indexOf('## Change what things are'));
  const values = named.filter((n) => /^\w+(\.\w+)+$/.test(n) && (table.includes(`\`${n}\``) || Object.hasOwn(REMIX, n.split('.')[0]!)));
  assert.ok(values.length > 20);
  const at = (path: string): unknown => path.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], REMIX);
  assert.deepEqual(values.filter((v) => at(v) === undefined), []);
});

test('every group of the config is in the remix guide', () => {
  assert.deepEqual(Object.keys(REMIX).filter((group) => !guide.includes(`\`${group}.`)), []);
});
