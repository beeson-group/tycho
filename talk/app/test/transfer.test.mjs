import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { launch } from '../../scripts/chrome.mjs';
import { callIn, waitIn } from '../../test/helpers/apply.mjs';
import { compiled, put } from '../../test/helpers/copied-figures.mjs';
import { type } from '../../test/helpers/editor.mjs';
import { figureScript, parseFigure } from '../../scripts/figures.mjs';
import { transferSlideAssets } from '../server/transfer.ts';
import { call, deckWith, openTalk, rig, slide, SLIDES } from './helpers/history.mjs';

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
  mkdirSync(join(into, 'data'));
  writeFileSync(join(into, 'data', 'data.csv'), 'other\n');
  const slide = '<section><p class="kept">A<cite data-key="kept"></cite></p><div class="tikz" data-figure="plot"></div></section>';
  const done = await timed('the transfer', () => transferSlideAssets(from, into, slide));
  assert.deepEqual(done.addedCitations, ['kept']);
  assert.equal(readFileSync(join(into, 'references.bib'), 'utf8'), '@article{kept, title = {Kept}}\n');
  assert.match(readFileSync(join(into, 'tikz', 'plot.tex'), 'utf8'), /^\\addplot table\[x=a\] \{data\/data-2\.csv\};\n/);
  assert.deepEqual(done.ownFiles, { classes: ['kept'], styles: ['talk.css'], scripts: [] });
});

test('a paste writes each carried file into the folder of its role, and rewrites its path in the slide', async (t) => {
  const figure = { hash: 'abc', dark: '<svg/>', light: '<svg/>' };
  const { from, into } = talks(t, {
    'index.html': '<!doctype html><html><body></body></html>',
    'media/orbit.png': 'orbit',
    'figures/logos/beeson.png': 'logo',
    'pdfs/map.pdf': 'pdf',
    'media/clip.mp4': 'clip',
    'media/clip.png': 'poster',
    'backdrops/broucke.js': 'broucke',
    'tikz/cr3bp.tex': '\\begin{tikzpicture}\\draw (0,0) -- (1,1);\\end{tikzpicture}\n',
    'tikz/cr3bp.js': figureScript('cr3bp', figure),
  });
  const slide = [
    '<section>',
    '<img src="media/orbit.png">',
    '<img src="figures/logos/beeson.png">',
    '<img src="media/orbit.png" data-pdf="pdfs/map.pdf" data-page="1">',
    '<video src="media/clip.mp4" poster="media/clip.png"></video>',
    '<div class="backdrop" data-trajectories="backdrops/broucke.js"></div>',
    '<div class="tikz" data-figure="cr3bp"></div>',
    '</section>',
  ].join('');
  const done = await transferSlideAssets(from, into, slide);
  assert.equal(
    done.slideHtml,
    [
      '<section>',
      '<img src="figures/orbit.png">',
      '<img src="figures/logos/beeson.png">',
      '<img src="figures/orbit.png" data-pdf="figures/map.pdf" data-page="1">',
      '<video src="videos/clip.mp4" poster="videos/clip.png"></video>',
      '<div class="backdrop" data-trajectories="src/backdrops/broucke.js"></div>',
      '<div class="tikz" data-figure="cr3bp"></div>',
      '</section>',
    ].join(''),
  );
  for (const [rel, text] of Object.entries({
    'figures/orbit.png': 'orbit',
    'figures/logos/beeson.png': 'logo',
    'figures/map.pdf': 'pdf',
    'videos/clip.mp4': 'clip',
    'videos/clip.png': 'poster',
    'src/backdrops/broucke.js': 'broucke',
  })) {
    assert.equal(readFileSync(join(into, rel), 'utf8'), text, rel);
  }
  assert.match(readFileSync(join(into, 'tikz', 'cr3bp.tex'), 'utf8'), /\\draw/);
  assert.deepEqual(parseFigure(readFileSync(join(into, 'tikz', 'cr3bp.js'), 'utf8'), 'cr3bp'), figure);
  assert.deepEqual(done.copiedFigures, [
    { from: 'tikz/cr3bp.tex', to: 'tikz/cr3bp.tex' },
    { from: 'tikz/cr3bp.js', to: 'tikz/cr3bp.js' },
  ]);
});

test('two figures of one name that are imported from two talks do not share the ids of their drawings', async (t) => {
  const { root, into } = talks(t, { 'index.html': '<!doctype html><html><body></body></html>' });
  const slide = '<section><div class="tikz" data-figure="figure"></div></section>';
  const ids = [];
  for (const talk of ['one', 'two', 'three']) {
    const from = join(root, talk);
    put(from, { 'tikz/figure.tex': `% ${talk}\n` });
    compiled(from, 'figure', talk);
    const name = /data-figure="([^"]+)"/.exec((await transferSlideAssets(from, into, slide)).slideHtml)[1];
    ids.push(/id='([^']+)'/.exec(parseFigure(readFileSync(join(into, 'tikz', `${name}.js`), 'utf8'), name).dark)[1]);
  }
  assert.deepEqual(ids, ['tikz-figure-dark-g0', 'tikz-figure-2-dark-g0', 'tikz-figure-3-dark-g0']);
});

test('a slide is imported after the current one, and one Undo removes it and keeps the words typed before', { timeout: 180_000 }, async (t) => {
  const talk = await rig(t, { connected: false, slides: SLIDES.slice(0, 3) });
  const made = await call(talk.app.url, '/api/projects', { method: 'POST', cookie: talk.cookie, body: { title: 'other', template: 'blank' } });
  writeFileSync(join(talk.app.pool.projectDir(made.data.project.id), 'index.html'), deckWith(talk.read(), [slide(8)]));
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const { page, run, until } = await openTalk(browser, talk);
  const inApp = 'function (code) { return (0, eval)(code); }';
  const saved = async (order) => {
    const titles = () => [...talk.read().matchAll(/<h2>(.*?)<\/h2>/g)].map((m) => m[1]).join();
    for (let i = 0; i < 100 && titles() !== order.join(); i++) await new Promise((done) => setTimeout(done, 100));
    assert.equal(titles(), order.join());
    assert.match(talk.read(), /The text of slide 2, typed before/);
  };
  await run(`Reveal.slide(1), window.focus()`);
  await run(`(() => { const p = Reveal.getCurrentSlide().querySelector('p'); p.focus(); getSelection().selectAllChildren(p); getSelection().collapseToEnd(); })()`);
  await type(page, ', typed before');
  await run(`void window.BeesonEditor.exec('app.slides')`);
  await waitIn(page, inApp, [`document.querySelectorAll('.dialog .list button').length === 1`, []], 20_000);
  await callIn(page, inApp, `document.querySelector('.dialog .list button').click()`, []);
  await until(`Reveal.getCurrentSlide().querySelector('h2').textContent === 'The Transfer'`);
  await saved(['A Talk with Versions', 'Outline', 'The Transfer', 'A Halo Orbit']);
  await run(`window.BeesonEditor.exec('edit.undo')`);
  await until(`document.querySelectorAll('.reveal .slides > section').length === 3`);
  await saved(['A Talk with Versions', 'Outline', 'A Halo Orbit']);
});
