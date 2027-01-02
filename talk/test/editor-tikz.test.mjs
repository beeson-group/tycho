import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { byteExact, center, click, drag, editorPage, render } from './helpers/editor.mjs';

const DECK = 'test/pages/tikz.html';
const SLIDE = '.reveal .slides > section.present';
const BOX = '<div class="figure-box tikz" data-figure="two" style="width: 600px; height: 400px">';
const BARE = '<div class="tikz" data-figure="two" style="width: 150px; height: 50px">';

let browser;
before(async () => {
  browser = await launch();
});
after(async () => {
  await browser?.close();
});

const js = (v) => JSON.stringify(v);
const wait = (page, ms = 300) => page.evaluate(`new Promise((d) => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(() => d(true))), ${ms}))`);
const selected = (page, sel) => page.evaluate(`window.BeesonEditor.selection().map((e) => e.matches(${js(sel)}))`);
const errors = (page) => page.errors.filter((e) => !e.includes('missing'));

async function open(t, slide) {
  const page = await editorPage(browser, { deck: DECK, clear: true });
  t.after(() => page.close());
  await page.evaluate(`Reveal.slide(${slide})`);
  await wait(page);
  return page;
}

test('a TikZ figure is shown with every part in the editor, moved as a figure, and written back with every byte outside its tag', { timeout: 120000 }, async (t) => {
  const page = await open(t, 1);
  assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('${SLIDE} .tikz > svg g.tikz-later')].map((g) => g.dataset.part)`), []);
  await click(page, `${SLIDE} .tikz`);
  await wait(page);
  assert.deepEqual(await selected(page, 'div.tikz'), [true]);
  await drag(page, await center(page, `${SLIDE} .tikz`), { dx: -120, dy: 40 });
  await wait(page);
  const moved = (await render(page)).match(/<div class="figure-box tikz" data-figure="two" style="width: 600px; height: 400px; translate: -?\d+px -?\d+px">/);
  assert.ok(moved, 'the drag does not write translate into the tag of the figure');
  await byteExact(page, [[BOX, moved[0]]]);
  assert.ok(!(await render(page)).includes('<svg'), 'the SVG of the figure is written into the file');

  await page.evaluate('Reveal.slide(2)');
  await wait(page);
  await click(page, `${SLIDE} div.tikz:not(.figure-box)`);
  await wait(page);
  assert.deepEqual(await selected(page, 'div.tikz:not(.figure-box)'), [true]);
  await drag(page, await center(page, `${SLIDE} div.tikz:not(.figure-box)`), { dx: 60, dy: 80 });
  await wait(page);
  const bare = (await render(page)).match(/<div class="tikz" data-figure="two" style="width: 150px; height: 50px; translate: -?\d+px -?\d+px">/);
  assert.ok(bare, 'the drag does not write translate into the tag of the bare figure');
  await byteExact(page, [[BOX, moved[0]], [BARE, bare[0]]]);
  assert.deepEqual(errors(page), []);
});

const grip = (page, handle) => page.evaluate(`(() => {
  const g = [...document.querySelectorAll('.beeson-grip[data-handle="${handle}"]')].find((g) => !g.hidden && g.getClientRects().length && !g.classList.contains('locked'));
  if (!g) return null;
  const r = g.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
})()`);

test('a TikZ figure is resized with its grips, which write its new box in px into its style', { timeout: 120000 }, async (t) => {
  const page = await open(t, 1);
  await click(page, `${SLIDE} .tikz`);
  await wait(page);
  const se = await grip(page, 'se');
  assert.ok(se, 'a selected TikZ figure does not have a grip at its lower right corner');
  const scale = await page.evaluate(`(() => { const s = document.querySelector('.reveal .slides'); return s.getBoundingClientRect().width / s.offsetWidth; })()`);
  await drag(page, se, { dx: 100 * scale, dy: -50 * scale });
  await wait(page);
  const resized = (await render(page)).match(/<div class="figure-box tikz" data-figure="two" style="width: (\d+)px; height: (\d+)px">/);
  assert.ok(resized, 'the resize does not write the width and the height of the figure');
  assert.ok(Math.abs(Number(resized[1]) - 700) <= 2 && Math.abs(Number(resized[2]) - 350) <= 2, resized[0]);
  await byteExact(page, [[BOX, resized[0]]]);
  await page.evaluate(`window.BeesonEditor.exec('arrange.setSize', { w: 640 })`);
  await page.evaluate(`window.BeesonEditor.exec('arrange.setSize', { h: 480 })`);
  await wait(page);
  assert.match(await render(page), /<div class="figure-box tikz" data-figure="two" style="width: 640px; height: 480px">/);
  assert.deepEqual(errors(page), []);
});

