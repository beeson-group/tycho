import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { deckSettled, deckUrl, launch, printView } from '../scripts/chrome.mjs';

const DECK = 'test/pages/tikz.html';

let browser;
before(async () => {
  browser = await launch();
});
after(async () => {
  await browser?.close();
});

const errors = (page) => page.errors.filter((e) => !e.includes('missing'));

const open = async (t, query = '', hash = '') => {
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.goto(deckUrl(DECK, query, hash));
  await page.waitFor(deckSettled);
  return page;
};

const figures = `[...Reveal.getCurrentSlide().querySelectorAll('.tikz')].map((el) => {
  const svg = el.querySelector(':scope > svg');
  const rect = (node) => { if (!node) return null; const r = node.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, width: r.width, height: r.height }; };
  return {
    ids: svg ? [...svg.querySelectorAll('[id]')].map((node) => node.id) : [],
    colors: svg ? [...new Set(svg.outerHTML.match(/#[0-9a-f]{6}/gi))].map((c) => c.toLowerCase()).sort() : [],
    box: rect(el),
    svg: rect(svg),
    drawing: rect(svg?.querySelector('g')),
    error: el.querySelector('.tikz-error')?.textContent ?? null,
  };
})`;

const near = (a, b, what) => assert.ok(Math.abs(a - b) <= 1, `${what}: ${a} against ${b}`);

test('a TikZ figure is displayed from its output in the mode of the deck, centered in its box at its size, and again after a flip', { timeout: 60000 }, async (t) => {
  const page = await open(t, 'theme=light', '/1');
  const [light] = await page.evaluate(figures);
  assert.ok(light.ids.length > 0, 'the figure is not drawn');
  for (const id of light.ids) assert.match(id, /^tikz-two-light-/);
  assert.deepEqual(light.colors, ['#141413', '#1f5fd0', '#555555', '#dc4c12']);
  assert.equal(light.error, null);
  near(light.box.width, 600, 'the width of the box');
  near(light.box.height, 400, 'the height of the box');
  near(light.svg.width, 300, 'the width of the figure');
  near(light.svg.height, 200, 'the height of the figure');
  near(light.svg.x, light.box.x, 'the center of the figure in x');
  near(light.svg.y, light.box.y, 'the center of the figure in y');

  await page.evaluate(`Beeson.theme.set('dark')`);
  await page.waitFor(`document.querySelector('.tikz > svg [id]').id.startsWith('tikz-two-dark-')`);
  const [dark] = await page.evaluate(figures);
  for (const id of dark.ids) assert.match(id, /^tikz-two-dark-/);
  assert.deepEqual(dark.colors, ['#4f9df5', '#c8c8c8', '#f2f2ef', '#ff7a3d']);
  near(dark.svg.width, 300, 'the width of the figure after the flip');
  assert.deepEqual(errors(page), []);
});

test('only the SVG of an output is added to the page', { timeout: 60000 }, async (t) => {
  const page = await open(t, 'theme=light', '/1');
  await page.evaluate(`for (const mode of ['light', 'dark']) window.beesonFigures.two[mode] = window.beesonFigures.two[mode].replace('</svg>', '<!--></svg><b>OUT</b><svg>--><g><b>OUT</b></g></svg>')`);
  await page.evaluate(`Beeson.theme.set('dark')`);
  await page.waitFor(`document.querySelector('.tikz > svg [id]').id.startsWith('tikz-two-dark-')`);
  assert.deepEqual(await page.evaluate(`[...document.querySelector('.tikz').children].map((el) => el.localName)`), ['svg', 'span', 'span']);
});

const hidden = `new Promise((done) => setTimeout(() => done([...Reveal.getCurrentSlide().querySelectorAll('.tikz > svg g[data-part]')]
  .filter((g) => g.classList.contains('tikz-later') || getComputedStyle(g).opacity === '0')
  .map((g) => g.dataset.part)), 500))`;

test('a part with a step is hidden until its step and shown from it on, and a part without a step is shown from the start', { timeout: 60000 }, async (t) => {
  const page = await open(t, '', '/1');
  assert.deepEqual(await page.evaluate(hidden), ['a', 'b']);
  assert.equal(await page.evaluate(`Reveal.getCurrentSlide().querySelectorAll('.fragment').length`), 2);
  await page.evaluate('Reveal.next()');
  assert.deepEqual(await page.evaluate(hidden), ['b']);
  await page.evaluate('Reveal.next()');
  assert.deepEqual(await page.evaluate(hidden), []);
  await page.evaluate('Reveal.prev()');
  assert.deepEqual(await page.evaluate(hidden), ['b']);
  await page.evaluate(`Beeson.theme.set('light')`);
  await page.waitFor(`document.querySelector('.tikz > svg [id]').id.startsWith('tikz-two-light-')`);
  assert.deepEqual(await page.evaluate(hidden), ['b']);
  assert.deepEqual(errors(page), []);
});

test('the print view has a page for each step of a part, with the parts of the step and ids of its own', { timeout: 60000 }, async (t) => {
  const page = await browser.newPage();
  t.after(() => page.close());
  await printView(page, deckUrl(DECK, 'print-pdf'));
  const pages = await page.evaluate(`[...document.querySelectorAll('.pdf-page')].map((p) => [...p.querySelectorAll('.tikz > svg g[data-part]')]
    .filter((g) => g.classList.contains('tikz-later')).map((g) => g.dataset.part).join(' ') || (p.querySelector('.tikz > svg') ? 'all' : '-'))`);
  assert.deepEqual(pages, ['-', 'a b', 'b', 'all', 'all', '-']);
  const ids = await page.evaluate(`[...document.querySelectorAll('[id]')].map((node) => node.id)`);
  assert.equal(new Set(ids).size, ids.length, 'an id is drawn twice in the print view');
  assert.deepEqual(errors(page), []);
});

