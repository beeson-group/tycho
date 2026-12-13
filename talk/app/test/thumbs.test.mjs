import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { projectTex } from '../server/exports.ts';
import { Thumbs } from '../server/verify.ts';

const HTML = '<div class="reveal"><div class="slides"><section><h2>\\(\\inside + \\outside\\)</h2></section></div></div>';

function folder(t) {
  const base = mkdtempSync(join(tmpdir(), 'slides-thumbs-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, 'talk');
  mkdirSync(join(root, 'media'), { recursive: true });
  writeFileSync(join(root, 'index.html'), HTML);
  writeFileSync(join(root, 'media', 'orbit.png'), 'one');
  return { base, root, cache: join(base, 'thumbs') };
}

const settle = () => new Promise((done) => setTimeout(done, 20));

test('the TeX of a thumbnail, a check, or an export reads only files inside the talk folder', (t) => {
  const { base, root } = folder(t);
  writeFileSync(join(base, 'outside.tex'), '\\newcommand{\\outside}{\\mathrm{secret}}\n');
  writeFileSync(join(root, 'preamble.tex'), '\\newcommand{\\inside}{x}\n\\input{../outside}\n');
  const text = projectTex(root, HTML);
  assert.match(text ?? '', /inside/);
  assert.doesNotMatch(text ?? '', /secret/);
});

test('a thumbnail is rendered again once a file of its talk changes, not only its index.html', async (t) => {
  const { root, cache } = folder(t);
  let drawn = 0;
  const thumbs = new Thumbs(cache, async () => Buffer.from(`image ${++drawn}`));
  assert.equal(thumbs.get('p1', root, '1.0.0', 'dark'), null);
  await settle();
  assert.equal(String(thumbs.get('p1', root, '1.0.0', 'dark')), 'image 1');
  writeFileSync(join(root, 'media', 'orbit.png'), 'a new picture');
  assert.equal(thumbs.get('p1', root, '1.0.0', 'dark'), null);
  await settle();
  assert.equal(String(thumbs.get('p1', root, '1.0.0', 'dark')), 'image 2');
});

test('a thumbnail that failed is tried again after the retry delay, not refused for the life of the server', async (t) => {
  const { root, cache } = folder(t);
  let calls = 0;
  const thumbs = new Thumbs(cache, async () => {
    if (++calls === 1) throw new Error('Chrome did not start');
    return Buffer.from('image');
  }, () => {}, 50);
  assert.equal(thumbs.get('p1', root, '1.0.0', 'light'), null);
  await settle();
  assert.equal(thumbs.get('p1', root, '1.0.0', 'light'), null);
  assert.equal(calls, 1, 'a failed thumbnail is drawn again at once');
  await new Promise((done) => setTimeout(done, 60));
  assert.equal(thumbs.get('p1', root, '1.0.0', 'light'), null);
  await settle();
  assert.equal(String(thumbs.get('p1', root, '1.0.0', 'light')), 'image');
});
