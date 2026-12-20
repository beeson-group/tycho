import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { transferSlideAssets } from '../server/transfer.ts';

const talks = (t, files) => {
  const root = mkdtempSync(join(tmpdir(), 'transfer-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const [from, into] = [join(root, 'from'), join(root, 'into')];
  for (const dir of [from, into]) mkdirSync(dir);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(from, name, '..'), { recursive: true });
    writeFileSync(join(from, name), text);
  }
  return { root, from, into };
};

const timed = async (what, work) => {
  const start = performance.now();
  const out = await work();
  assert.ok(performance.now() - start < 5000, `${what} took ${performance.now() - start} ms`);
  return out;
};

test('a slide longer than 4 MiB is refused before it is read', async (t) => {
  const { from, into } = talks(t, {});
  await assert.rejects(transferSlideAssets(from, into, `<section>${'x'.repeat(4 * 1024 * 1024)}</section>`), /too large/);
});

test('the tables of a figure, the entries of a bibliography, and the classes of a stylesheet are read in linear time', async (t) => {
  const head = '<!doctype html><html><head><link rel="stylesheet" href="talk.css"></head><body></body></html>';
  const { from, into } = talks(t, {
    'index.html': head,
    'talk.css': `.kept { margin: 0 }\n${'/*'.repeat(100_000)}${'a'.repeat(200_000)}`,
    'figures/plot.tex': `\\addplot table[x=a] {figures/data.csv};\n${'table{'.repeat(70_000)}${'table['.repeat(70_000)}`,
    'figures/data.csv': 'a,b\n0,1\n',
    'references.bib': `@article{kept, title = {Kept}}\n${'@a{k,{\n'.repeat(60_000)}`,
  });
  mkdirSync(join(into, 'figures'));
  writeFileSync(join(into, 'figures', 'data.csv'), 'other\n');
  const slide = '<section><p class="kept">A<cite data-key="kept"></cite></p><div class="tikz" data-figure="plot"></div></section>';
  const done = await timed('the transfer', () => transferSlideAssets(from, into, slide));
  assert.deepEqual(done.addedCitations, ['kept']);
  assert.equal(readFileSync(join(into, 'references.bib'), 'utf8'), '@article{kept, title = {Kept}}\n');
  assert.match(readFileSync(join(into, 'figures', 'plot.tex'), 'utf8'), /^\\addplot table\[x=a\] \{figures\/data-2\.csv\};\n/);
  assert.deepEqual(done.ownFiles, { classes: ['kept'], styles: ['talk.css'], scripts: [] });
});
