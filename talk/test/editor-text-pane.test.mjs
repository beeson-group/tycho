import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { click, editorPage, frames, places, render, showPane, undo, VALUE } from './helpers/editor.mjs';

const DECK = 'test/pages/editor-locks.html';
const LINE = 'section > p:nth-of-type(4)';
const TEXT = '#beeson-edit-panel-format [data-pane="text"]';
const STEP = `${TEXT} [aria-label="Step of the color"]`;
const COLORS = `${TEXT} [aria-label="Color at a Step"]`;
const SIZES = [['a desktop', { width: 1440, height: 1200 }], ['a phone', { width: 390, height: 844, mobile: true }]];
const STYLE = ['Paragraph Style'];
const FONT = ['Bold', 'Italic', 'Underline', 'Code', 'Add Link…'];
const TONES = ['Text', 'Subtle', 'Muted', 'Accent', 'Violet', 'Blue', 'Red'];
const ALIGNMENT = ['Align Left', 'Center'];
const LIST = ['Bullets', 'Numbers'];

let browser;
before(async () => {
  browser = await launch();
});
after(() => browser?.close());

const js = JSON.stringify;

async function open(t, size) {
  const page = await editorPage(browser, { deck: DECK, query: 'edit&still&edit-platform=mac', page: size });
  t.after(() => page.close());
  return page;
}

async function mark(page, selector, from, to = from) {
  await page.evaluate(`(() => {
    const el = document.querySelector('.reveal ${selector}');
    Reveal.slide(Reveal.getIndices(el.closest('section')).h);
    (el.closest('[contenteditable="true"]') ?? el).focus({ preventScroll: true });
    const n = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode();
    getSelection().setBaseAndExtent(n, ${from}, n, ${to});
  })()`);
  await frames(page);
  await showPane(page, 'text');
}

const controls = (page, rows = `${TEXT} .ed-rows > :not(.ed-step)`) => page.evaluate(`[...document.querySelectorAll('${rows}')].flatMap((el) => [...el.querySelectorAll('button, input')]).filter((el) => el.checkVisibility({ visibilityProperty: true })).map((el) => {
  const r = el.getBoundingClientRect();
  return { name: el.getAttribute('aria-label') || el.title || el.name, at: [r.left, r.top, r.height, el.hasAttribute('aria-haspopup') ? 0 : r.width].join(' ') };
})`);
const spots = async (page, changed = VALUE) => (await places(page, changed)).map((part) => part.replace(' off ', ' '));
const live = (page, selector) => page.evaluate(`!!document.querySelector('${selector}')?.checkVisibility({ visibilityProperty: true })`);
const text = (page, selector) => page.evaluate(`document.querySelector('${selector}').textContent`);

async function choose(page, selector, label) {
  await click(page, selector);
  const item = `[...document.querySelectorAll('.beeson-edit-menu .item')].find((i) => i.querySelector('.label').textContent.startsWith(${js(label)}))`;
  assert.ok(await page.evaluate(`!!${item}`), `the menu does not have ${label}`);
  await page.evaluate(`${item}.click()`);
  await frames(page);
}

for (const [where, size] of SIZES) {
  test(`the row Step is displayed only while words are selected, and its colors only after a step is chosen, and the rows above stay in place on ${where}`, async (t) => {
    const page = await open(t, size);
    await mark(page, LINE, 2);
    const caret = await spots(page, VALUE);
    const rows = await controls(page);
    assert.deepEqual(rows.map((c) => c.name), [...STYLE, ...FONT, ...TONES, ...ALIGNMENT, ...LIST]);
    assert.equal(await live(page, STEP), false, 'Step is displayed for a caret');
    await mark(page, LINE, 2, 7);
    assert.equal(await live(page, STEP), true, 'Step is not displayed for selected words');
    assert.equal(await live(page, COLORS), false);
    assert.deepEqual(await spots(page, VALUE), caret, 'a part is moved by the selection of words');
    await choose(page, STEP, 'New Step');
    assert.equal(await live(page, COLORS), true);
    assert.deepEqual(await controls(page), rows, 'a part is moved by the choice of a step');
    const colors = await spots(page, `${VALUE}, .ed-colored li`);
    await click(page, `${COLORS} [aria-label="Violet"]`);
    await frames(page);
    assert.equal(await page.evaluate(`document.querySelectorAll('${TEXT} .ed-colored li').length`), 1);
    assert.match(await text(page, STEP), /^Step \d/);
    assert.deepEqual(await spots(page, `${VALUE}, .ed-colored li`), colors, 'a part is moved by the color');
    await mark(page, LINE, 1);
    assert.equal(await live(page, STEP), false);
    assert.equal(await live(page, COLORS), false);
    assert.deepEqual(await spots(page, `${VALUE}, .ed-colored li`), colors, 'a part is moved when no words are selected any more');
    await undo(page);
    assert.equal(await render(page), page.source);
    assert.deepEqual(page.errors, []);
  });

}

