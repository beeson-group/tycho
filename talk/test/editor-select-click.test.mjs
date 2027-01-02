import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { click, drag, editorPage, press } from './helpers/editor.mjs';

const DECK = 'test/pages/editor-overlap.html';
const BACK = '.reveal section.present > p:nth-of-type(1)';
const FRONT = '.reveal section.present > p:nth-of-type(2)';
const SHAPE = '.reveal section.present > .shape';
const js = (v) => JSON.stringify(v);

let browser;
before(async () => {
  browser = await launch();
});
after(() => browser?.close());

async function open(t, platform = 'other', options) {
  const page = await editorPage(browser, { deck: DECK, query: `edit&still&edit-platform=${platform}`, page: options });
  t.after(() => page.close().catch(() => {}));
  return page;
}

const selected = (page, selectors) => page.evaluate(`${js(selectors)}.filter((s) => window.BeesonEditor.selection().includes(document.querySelector(s)))`);
const caretIn = (page, selector) => page.evaluate(`(() => { const el = document.querySelector(${js(selector)}); const s = getSelection(); return !!el && document.activeElement === el && !!s.rangeCount && el.contains(s.anchorNode); })()`);
const count = (page, selector) => page.evaluate(`document.querySelectorAll(${js(selector)}).length`);
const onWords = (page, selector, fx = 0.3) => page.evaluate(`(() => {
  const el = document.querySelector(${js(selector)});
  const r = document.createRange();
  r.selectNodeContents(el);
  const b = r.getClientRects()[0];
  return { x: b.left + b.width * ${fx}, y: b.top + b.height / 2 };
})()`);
const overlap = (page) => page.evaluate(`(() => {
  const [a, b, c] = [${js(BACK)}, ${js(FRONT)}, ${js(SHAPE)}].map((s) => document.querySelector(s).getBoundingClientRect());
  const left = Math.max(a.left, b.left, c.left), right = Math.min(a.right, b.right, c.right);
  const top = Math.max(a.top, b.top, c.top), bottom = Math.min(a.bottom, b.bottom, c.bottom);
  return right > left && bottom > top ? { x: (left + right) / 2, y: (top + bottom) / 2 } : null;
})()`);

for (const platform of ['mac', 'other']) {
  if (platform === 'other') test(`${platform}: one click on a paragraph selects it as a box, a second click puts the caret in, and one click and Delete remove it`, async (t) => {
    const page = await open(t, platform);
    const at = await onWords(page, BACK);
    await click(page, at);
    assert.deepEqual(await selected(page, [BACK]), [BACK], 'the first click does not select the paragraph');
    assert.equal(await caretIn(page, BACK), false, 'the first click puts a caret into the paragraph');
    await click(page, at);
    assert.equal(await caretIn(page, BACK), true, 'a click on the selected paragraph does not put the caret in');
    await press(page, 'Escape');
    assert.deepEqual(await selected(page, [BACK]), [BACK], 'Esc does not select the paragraph as a box');
    await click(page, await onWords(page, FRONT, 0.2));
    assert.deepEqual(await selected(page, [BACK, FRONT]), [FRONT]);
    await press(page, 'Backspace');
    assert.equal(await count(page, '.reveal section.present > p'), 1, 'one click and Backspace do not delete the paragraph');
    assert.deepEqual(page.errors, []);
  });

  test(`${platform}: Alt-click selects the element behind, one layer further back at each click, and the front one after the last`, async (t) => {
    const page = await open(t, platform);
    const at = await overlap(page);
    assert.ok(at, 'the three elements do not overlap');
    await click(page, at);
    assert.deepEqual(await selected(page, [SHAPE, FRONT, BACK]), [SHAPE], 'a click does not select the front element');
    const order = [];
    for (let i = 0; i < 3; i++) {
      await click(page, at, { modifiers: 'Alt' });
      order.push(...(await selected(page, [SHAPE, FRONT, BACK])));
    }
    assert.deepEqual(order, [FRONT, BACK, SHAPE], 'Alt-click does not go from front to back and around');
    await press(page, 'Escape');
    await click(page, at, { modifiers: 'Alt' });
    assert.deepEqual(await selected(page, [SHAPE, FRONT, BACK]), [FRONT], 'Alt-click without a selection does not select the second from the front');
    assert.equal((await caretIn(page, FRONT)) || (await caretIn(page, BACK)), false, 'Alt-click puts a caret in');
    assert.deepEqual(page.errors, []);
  });
}

test('a drag from a paragraph that is not selected moves it, and a drag in the text of the caret selects words', async (t) => {
  const page = await open(t);
  await drag(page, await onWords(page, BACK, 0.2), { dx: 0, dy: 300 });
  const moved = await page.evaluate(`document.querySelector(${js(BACK)}).style.translate`);
  assert.ok(parseFloat(moved.split(' ')[1]) > 50, `a drag from the words of the paragraph does not move it: ${moved}`);
  const now = await onWords(page, BACK, 0.2);
  await click(page, now);
  assert.equal(await caretIn(page, BACK), true);
  await drag(page, now, { dx: 120, dy: 0 });
  assert.equal(await page.evaluate(`document.querySelector(${js(BACK)}).style.translate`), moved, 'a drag in the text moves the paragraph');
  assert.ok((await page.evaluate('getSelection().toString()')).length > 3, 'a drag in the text does not select words');
  assert.deepEqual(page.errors, []);
});

test('the context menu lists the elements under the pointer in its submenu Select, front to back, and a choice selects one', async (t) => {
  const page = await open(t);
  await click(page, await overlap(page), { button: 'right' });
  await page.waitFor(`!!document.querySelector('.beeson-edit-menu.context')`);
  const item = await page.evaluate(`(() => {
    const i = [...document.querySelectorAll('.beeson-edit-menu.context .item')].find((x) => x.querySelector('.label').textContent.trim() === 'Select');
    if (!i) return null;
    const r = i.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  assert.ok(item, 'the context menu does not have the submenu Select');
  await click(page, item);
  await page.waitFor(`document.querySelectorAll('.beeson-edit-menu').length === 2`);
  const labels = await page.evaluate(`[...[...document.querySelectorAll('.beeson-edit-menu')].at(-1).querySelectorAll('.item .label')].map((l) => l.textContent.trim())`);
  assert.deepEqual(labels, ['Rectangle', 'Text: A front paragraph, over the back…', 'Text: A back paragraph, under the other…'], 'Select does not list the elements from front to back');
  const third = await page.evaluate(`(() => { const r = [...document.querySelectorAll('.beeson-edit-menu')].at(-1).querySelectorAll('.item')[2].getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await click(page, third);
  assert.deepEqual(await selected(page, [SHAPE, FRONT, BACK]), [BACK], 'a choice in Select does not select the element');
  assert.deepEqual(page.errors, []);
});

async function tap(page, { x, y }) {
  await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, radiusX: 4, radiusY: 4, force: 1, id: 1 }] });
  await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

test('on a phone, a tap selects a paragraph as a box, and a second tap puts the caret in', async (t) => {
  const page = await open(t, 'other', { width: 390, height: 844, mobile: true });
  const at = await onWords(page, BACK, 0.5);
  await tap(page, at);
  await page.waitFor(`window.BeesonEditor.selection().includes(document.querySelector(${js(BACK)}))`);
  assert.equal(await caretIn(page, BACK), false, 'the first tap puts a caret into the paragraph');
  await page.evaluate('new Promise((d) => setTimeout(() => d(true), 600))');
  await tap(page, at);
  await page.waitFor(`document.activeElement === document.querySelector(${js(BACK)})`);
  assert.equal(await caretIn(page, BACK), true, 'the second tap does not put the caret in');
  assert.deepEqual(page.errors, []);
});

