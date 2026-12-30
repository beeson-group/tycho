import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { editorPage } from './helpers/editor.mjs';

let browser;
before(async () => {
  browser = await launch({ timeout: 180000 });
});
after(async () => {
  await browser?.close();
});

const DECK = 'test/pages/editor-far-thumbs.html';
const CANVAS = 6;
const PLOT = 7;
const PAINTED = `(() => {
  const copy = document.querySelectorAll('.beeson-edit-nav .row .pic')[${CANVAS}]?.shadowRoot?.querySelector('.beeson-thumb .own canvas');
  if (!copy) return 0;
  const { data } = copy.getContext('2d').getImageData(0, 0, copy.width, copy.height);
  let painted = 0;
  for (let i = 3; i < data.length; i += 4) painted += data[i] / 255;
  return painted / (data.length / 4);
})()`;

async function open(t) {
  const page = await editorPage(browser, { deck: DECK, query: 'edit', clear: true });
  t.after(() => page.close().catch(() => {}));
  return page;
}

const complete = (page) => page.waitFor(`${PAINTED} > 0.98`, 8000).then(() => true, () => false);

test('the thumbnail of a slide that was never shown displays the canvas that a script of the talk paints when the deck is ready', { timeout: 120000 }, async (t) => {
  const page = await open(t);
  assert.ok(await complete(page), `${await page.evaluate(PAINTED)} of the canvas of the script is painted in the thumbnail`);
  assert.equal(await page.evaluate(`Reveal.getSlides()[${CANVAS}].offsetWidth`), 0, 'the slide of the canvas is still laid out after the deck is ready');
  assert.deepEqual(page.errors, []);
});

test('the thumbnail of the current slide displays the canvas of a script of the talk once its animation is over', { timeout: 120000 }, async (t) => {
  const page = await open(t);
  await page.evaluate(`(Reveal.slide(${CANVAS}), true)`);
  await page.waitFor(`(() => { const p = ${PAINTED}; return p > 0 && p < 0.9; })()`, 8000).catch(() => {});
  assert.ok(await complete(page), `${await page.evaluate(PAINTED)} of the canvas of the script is painted in the thumbnail`);
  assert.deepEqual(page.errors, []);
});

test('the thumbnail of a slide that was never shown displays the marks of its plot', { timeout: 120000 }, async (t) => {
  const page = await open(t);
  const marks = `document.querySelectorAll('.beeson-edit-nav .row .pic')[${PLOT}]?.shadowRoot?.querySelectorAll('.beeson-thumb .plot path.plot-trace[d*="L"]').length ?? 0`;
  const drawn = await page.waitFor(`${marks} > 0`, 8000).then(() => true, () => false);
  assert.equal(await page.evaluate(`Reveal.getSlides()[${PLOT}].offsetWidth`), 0, 'the slide of the plot is laid out, and the case is not checked');
  assert.ok(drawn, 'the thumbnail of the plot has no mark');
  assert.deepEqual(page.errors, []);
});
