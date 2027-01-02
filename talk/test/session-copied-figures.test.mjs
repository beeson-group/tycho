import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { figureHash, parseFigure } from '../scripts/figures.mjs';
import { clean, converge, open, sessionUrl } from './helpers/client.mjs';
import { answer, BOX, compiled, deckWith, DIALOG, DRAWING, figureFiles, figureTag, fileOf, giveFolder, plotOf, put, shown, slideWith, talkWith } from './helpers/copied-figures.mjs';
import { copyFigure, copySlide, MARK, pasteElements, pasteSlides, pasted, selectRow, status } from './helpers/cross-deck.mjs';

let browser;
before(async () => {
  browser = await launch({ offline: false });
});
after(() => browser?.close());

const PROBED = /status of 404 .*\/(tikz|data)\//;
const PLOT = 'A plot of talk A';
const DRAWN = 'A drawing of talk A';
const DECK_A = deckWith(slideWith(PLOT, figureTag('figure')), slideWith(DRAWN, figureTag('orbit'), figureTag('figure')));
const CSV_A = 'x,y\n0,1\n1,2\n';
const FILES_A = { 'data/figure.csv': CSV_A, 'tikz/figure.tex': plotOf('data/figure.csv'), 'tikz/orbit.tex': `\\input{tikz/arrows.tex}\n${DRAWING}`, 'tikz/arrows.tex': '% arrows of talk A\n' };
const FIGURES_A = [
  ['figure', 'plot-a', ['data/figure.csv']],
  ['orbit', 'orbit-a', ['tikz/arrows.tex']],
];
const FILES_B = { 'data/figure.csv': 'x,y\n5,5\n', 'tikz/figure.tex': `${DRAWING}% of talk B\n` };
const FIGURES_B = [['figure', 'figure-b', []]];
const DECK_B = deckWith(slideWith('A slide of talk B', figureTag('figure')));

async function copied(t, copy) {
  const a = await talkWith(t, DECK_A, FILES_A, FIGURES_A);
  const page = await open(browser, sessionUrl(a.edit));
  const text = await copy(page);
  await page.close();
  return { a, text };
}

async function other(t, deck, files, figures) {
  const b = await talkWith(t, deck, files, figures);
  const page = await open(browser, sessionUrl(b.edit));
  t.after(() => page.close());
  return { b, page };
}

test('a slide pasted into another talk brings its figure with the files that the figure reads, and one Undo removes the slide', { timeout: 120_000 }, async (t) => {
  const { a, text } = await copied(t, (page) => copySlide(page, DRAWN));
  const { b, page } = await other(t);
  await giveFolder(page, a);
  const before = b.read();
  await pasteSlides(page, 'One', text);
  await answer(page, 'Choose Folder…');
  await pasted(page);
  await page.waitFor(`${shown(DRAWN)}[0] === 'orbit orbit-a-dark, figure plot-a-dark'`, 20_000);
  for (const rel of ['tikz/orbit.tex', 'tikz/orbit.js', 'tikz/arrows.tex', 'tikz/figure.tex', 'tikz/figure.js', 'data/figure.csv']) assert.equal(fileOf(b, rel), fileOf(a, rel), rel);
  assert.equal(await page.evaluate('window.__picks'), 1);
  assert.ok(!(await status(page)).message.includes('not copied'), (await status(page)).message);
  await page.evaluate('window.BeesonEditor.undo()');
  assert.equal(await converge(b, [page]), before);
  clean(page, [PROBED]);
});

test('a pasted figure takes a free name beside another figure of its name, in both modes, and a second paste does not overwrite a figure', { timeout: 120_000 }, async (t) => {
  const { a, text } = await copied(t, async (page) => `${await copySlide(page, PLOT)}\n${(await copySlide(page, DRAWN)).replace(/^[\s\S]*?-->\s*<!--[\s\S]*?-->/, '')}`);
  const { b, page } = await other(t, DECK_B, FILES_B, FIGURES_B);
  const own = ['tikz/figure.tex', 'tikz/figure.js', 'data/figure.csv'].map((rel) => [rel, fileOf(b, rel)]);
  await giveFolder(page, a);
  await pasteSlides(page, 'One', text);
  await answer(page, 'Choose Folder…');
  await pasted(page);
  await page.waitFor(`${shown(PLOT)}[0] === 'figure-2 plot-a-dark' && ${shown(DRAWN)}[0] === 'orbit orbit-a-dark, figure-2 plot-a-dark'`, 20_000);
  assert.deepEqual(await page.evaluate(shown('A slide of talk B')), ['figure figure-b-dark']);
  for (const [rel, text] of own) assert.equal(fileOf(b, rel), text, rel);
  assert.equal(fileOf(b, 'data/figure-2.csv'), CSV_A);
  assert.equal(fileOf(b, 'tikz/figure-2.tex'), plotOf('data/figure-2.csv'));
  const figure = parseFigure(fileOf(b, 'tikz/figure-2.js'), 'figure-2');
  assert.deepEqual(figure.inputs, ['data/figure-2.csv']);
  assert.equal(figure.hash, figureHash({ dir: b.talk, source: plotOf('data/figure-2.csv'), box: BOX, inputs: ['data/figure-2.csv'] }));
  for (const mode of ['dark', 'light']) assert.match(figure[mode], new RegExp(`data-mark='plot-a-${mode}'.*id='tikz-figure-2-${mode}-g0'.*href='#tikz-figure-2-${mode}-g0'`));
  const files = figureFiles(b);
  await pasteSlides(page, 'One', text);
  await pasted(page);
  await page.waitFor(`${shown(PLOT)}.length === 2 && ${shown(PLOT)}.every((s) => s === 'figure-2 plot-a-dark')`, 20_000);
  assert.deepEqual(figureFiles(b), files);
  assert.match(await converge(b, [page]), /data-figure="figure-2"/);
  clean(page, [PROBED]);
});

test('a figure that is copied alone is pasted with its files', { timeout: 120_000 }, async (t) => {
  const { a, text } = await copied(t, (page) => copyFigure(page, PLOT, '.tikz'));
  const { b, page } = await other(t, DECK_B, FILES_B, FIGURES_B);
  await giveFolder(page, a);
  await pasteElements(page, 'One', text);
  await answer(page, 'Choose Folder…');
  await pasted(page);
  await page.waitFor(`${shown('One')}[0] === 'figure-2 plot-a-dark'`, 20_000);
  assert.equal(fileOf(b, 'data/figure-2.csv'), CSV_A);
  assert.deepEqual(await page.evaluate(shown('A slide of talk B')), ['figure figure-b-dark']);
  clean(page, [PROBED]);
});

test('a figure whose files cannot be read never shows a figure of this talk, now or later', { timeout: 120_000 }, async (t) => {
  const { a, text } = await copied(t, (page) => copySlide(page, PLOT));
  const missing = (name) => `${name} figure ${name} is not compiled: run npm run tex`;

  await t.test('without the folder of the other talk, beside another figure of its name', async (t) => {
    const { b, page } = await other(t, DECK_B, FILES_B, FIGURES_B);
    const files = figureFiles(b);
    await pasteSlides(page, 'One', text);
    await answer(page, 'Paste Without Files');
    await pasted(page);
    assert.deepEqual(await page.evaluate(shown(PLOT)), [missing('figure-2')]);
    assert.ok((await status(page)).message.includes('tikz/figure.tex was not copied from the talk folder of the session that you copied from.'), (await status(page)).message);
    assert.deepEqual(figureFiles(b), files);
    clean(page, [PROBED]);
  });

  await t.test('and a figure that is made or pasted later takes another name', async (t) => {
    const { b, page } = await other(t);
    await pasteSlides(page, 'One', text);
    await answer(page, 'Paste Without Files');
    await pasted(page);
    assert.deepEqual(await page.evaluate(shown(PLOT)), [missing('figure')]);
    await converge(b, [page]);
    const made = await page.evaluate(`window.BeesonSession.client().transport.post('figures/source', { token: window.BeesonSession.client().token, stem: 'figure', source: ${JSON.stringify(DRAWING)}, base: null })`);
    assert.equal(made.name ?? made.value?.name, 'figure-2', JSON.stringify(made));
    await giveFolder(page, a);
    await pasteSlides(page, 'One', text);
    await answer(page, 'Choose Folder…');
    await pasted(page);
    await page.waitFor(`${shown(PLOT)}.join() === ${JSON.stringify(['figure-3 plot-a-dark', missing('figure')].join())}`, 20_000);
    clean(page, [PROBED]);
  });

  await t.test('from a clipboard of an editor that does not name the talk', async (t) => {
    const { page } = await other(t, DECK_B, FILES_B, FIGURES_B);
    await pasteSlides(page, 'One', `${MARK}\n${slideWith(PLOT, figureTag('figure'))}`);
    await pasted(page);
    assert.deepEqual(await page.evaluate(shown(PLOT)), [missing('figure-2')]);
    assert.ok((await status(page)).message.includes('tikz/figure.tex was not copied.'), (await status(page)).message);
    clean(page, [PROBED]);
  });
});

test('a slide pasted into its own talk keeps its figure and its files as they are', { timeout: 120_000 }, async (t) => {
  const { b, page } = await other(t, DECK_A, FILES_A, FIGURES_A);
  const files = figureFiles(b);
  const text = await copySlide(page, PLOT);
  await pasteSlides(page, 'One', text);
  await pasted(page);
  assert.deepEqual(await page.evaluate(shown(PLOT)), ['figure plot-a-dark', 'figure plot-a-dark']);
  assert.equal(await page.evaluate(`!!document.querySelector('${DIALOG}')`), false);
  assert.deepEqual(figureFiles(b), files);
  clean(page);
});

const SPEC = (label) => JSON.stringify({ parameter: { label, digits: 2 }, duration: 2, panels: [{ id: 'p', x: { range: [0, 1] }, y: { range: [0, 1] } }], marks: [{ id: 'dot', panel: 'p', kind: 'points' }], tabs: [{ name: 'one', values: [0, 1], data: { dot: [[0, 0], [1, 1]] } }] });
const plotSlide = (title, label) => slideWith(title, '<div class="plot figure-box" data-plot="data" style="width: 300px; height: 200px"></div>', `<script type="application/json" id="data">${SPEC(label)}</script>`);
const plotsOn = (title) => `(() => { const s = [...document.querySelectorAll('.reveal .slides > section')].find((s) => s.querySelector('h2')?.textContent.trim() === ${JSON.stringify(title)}); return [...s.querySelectorAll('.plot')].map((el) => el.querySelector('.plot-error')?.textContent ?? document.getElementById(el.dataset.plot)?.textContent ?? ''); })()`;

test('a plot that is copied alone is pasted with its data, beside another plot of its name', { timeout: 120_000 }, async (t) => {
  const a = await talkWith(t, deckWith(plotSlide(PLOT, 'a')));
  const from = await open(browser, sessionUrl(a.edit));
  await selectRow(from, PLOT);
  const text = await copyFigure(from, PLOT, '.plot');
  const slide = await copySlide(from, PLOT);
  await pasteElements(from, 'One', text);
  await pasted(from);
  assert.equal((await converge(a, [from])).match(/<script type="application\/json"/g).length, 1);
  await from.close();
  for (const deck of [undefined, deckWith(plotSlide('A slide of talk B', 'b'))]) {
    const { b, page } = await other(t, deck);
    await pasteElements(page, 'One', text);
    await pasted(page);
    assert.deepEqual(await page.evaluate(plotsOn('One')), [SPEC('a')]);
    await pasteSlides(page, 'Two', slide);
    await pasted(page);
    assert.deepEqual(await page.evaluate(plotsOn(PLOT)), [SPEC('a')]);
    if (deck) assert.deepEqual(await page.evaluate(plotsOn('A slide of talk B')), [SPEC('b')]);
    assert.ok((await converge(b, [page])).includes(SPEC('a')));
    clean(page);
  }
});
