import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('the menu says who built the game, with a link', () => {
  const html = read('index.html').replace(/<!--[\s\S]*?-->/g, '');
  const menu = html.slice(html.indexOf('<div id="menu"'), html.indexOf('<div id="loading"'));
  const [, attributes, words] = /<a id="maker"([^>]*)>([\s\S]*?)<\/a>/.exec(menu) ?? assert.fail('#maker is gone from the menu');
  assert.equal(words!.replace(/<[^>]*>/g, ''), 'Built by Mergestorm');
  assert.ok(attributes!.includes('href="https://mergestorm.ai/?utm_source=wizard&amp;utm_medium=game&amp;utm_campaign=built-by"'));
  assert.ok(attributes!.includes('target="_blank"') && attributes!.includes('rel="noopener"'));
});

test('inside the arcade, where a frame blocks links, the arcade opens the link', () => {
  assert.match(read('src/main.ts'), /OWA\?\.open\?\.\(maker\.href\)/);
});
