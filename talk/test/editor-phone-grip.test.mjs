import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { center, editorPage, render } from './helpers/editor.mjs';

let browser;
before(async () => {
  browser = await launch();
});
after(async () => {
  await browser?.close();
});

const PARA = '.reveal section.present > p';
const GRIP = '.beeson-grip[data-handle="e"]';
const js = (v) => JSON.stringify(v);

async function touchDrag(page, { x, y }, dx, dy) {
  const at = (k) => [{ x: x + (dx * k) / 8, y: y + (dy * k) / 8, radiusX: 4, radiusY: 4, force: 1, id: 1 }];
  await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(0) });
  for (let k = 1; k <= 8; k++) await page.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(k) });
  await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

async function selected(t, pane) {
  const page = await editorPage(browser, { page: { width: 390, height: 844, mobile: true } });
  t.after(() => page.close());
  if (pane) await page.evaluate(`(() => { const e = window.BeesonEditor; if (!e.state(${js(pane)}).checked) e.exec(${js(pane)}); return true; })()`);
  await page.evaluate('new Promise((d) => setTimeout(() => d(true), 500))');
  await page.evaluate(`(() => {
    const s = [...document.querySelectorAll('.reveal .slides > section')].find((s) => s.querySelector(':scope > p'));
    const { h, v } = Reveal.getIndices(s);
    Reveal.slide(h, v);
    window.__slide = s;
    return true;
  })()`);
  await page.waitFor('Reveal.getCurrentSlide() === window.__slide');
  await page.evaluate('new Promise((d) => setTimeout(() => d(true), 500))');
  const at = await center(page, PARA);
  await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...at, radiusX: 4, radiusY: 4, force: 1, id: 1 }] });
  await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitFor(`window.BeesonEditor.selection().includes(document.querySelector(${js(PARA)}))`);
  await page.waitFor(`[...document.querySelectorAll(${js(GRIP)})].some((g) => g.getClientRects()[0]?.width)`);
  const grip = await page.evaluate(`(() => { const r = [...document.querySelectorAll(${js(GRIP)})].map((g) => g.getBoundingClientRect()).find((r) => r.width); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  return { page, grip };
}

for (const pane of ['view.navigator', 'shell.format']) {
  test(`on a phone with ${pane} open, a touch drag of the east grip of a paragraph widens it and keeps the slide (#61)`, { timeout: 120000 }, async (t) => {
    const { page, grip } = await selected(t, pane);
    const width = await page.evaluate(`document.querySelector(${js(PARA)}).getBoundingClientRect().width`);
    await touchDrag(page, grip, 48, 24);
    await page.evaluate('new Promise((d) => setTimeout(() => d(true), 800))');
    assert.equal(await page.evaluate('Reveal.getCurrentSlide() === window.__slide'), true, 'the drag changes the slide');
    const wider = await page.evaluate(`window.__slide.querySelector(':scope > p').getBoundingClientRect().width`);
    assert.ok(wider > width + 20, `the paragraph is ${wider} px wide after the drag, and ${width} px before it`);
    assert.deepEqual(page.errors, []);
  });
}

test('on a phone, a tap on a grip of a selected paragraph puts the caret into it and keeps its width (#61)', { timeout: 120000 }, async (t) => {
  const { page, grip } = await selected(t, null);
  const width = await page.evaluate(`document.querySelector(${js(PARA)}).getBoundingClientRect().width`);
  await page.evaluate('new Promise((d) => setTimeout(() => d(true), 600))');
  await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...grip, radiusX: 4, radiusY: 4, force: 1, id: 1 }] });
  await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitFor(`(() => { const p = document.querySelector(${js(PARA)}); return document.activeElement === p && p.contains(getSelection().focusNode); })()`);
  assert.equal(await page.evaluate(`document.querySelector(${js(PARA)}).getBoundingClientRect().width`), width);
  assert.deepEqual(page.errors, []);
});

const HANDLE = '.beeson-handle';
const SLIDE = `(() => { const r = window.__slide.getBoundingClientRect(); return { left: r.left, top: r.top, width: r.width, height: r.height }; })()`;
const WORDS = `(() => { const r = document.querySelector(${js(PARA)}).getBoundingClientRect(); return { left: r.left, top: r.top }; })()`;
const HANDLED = `(() => { const h = [...document.querySelectorAll(${js(HANDLE)})].find((n) => n.getClientRects().length); if (!h) return null; const r = h.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, width: r.width, height: r.height, bottom: r.bottom }; })()`;
const SCROLLED = `[scrollX, scrollY, document.documentElement.scrollTop, document.body.scrollTop, visualViewport.offsetTop]`;
const settle = (page) => page.evaluate('new Promise((d) => setTimeout(() => d(true), 700))');

test('on a phone, the element moves only by the 44 px grip above it, and a drag on its words selects text, and moves and scrolls nothing (#1173)', { timeout: 120000 }, async (t) => {
  const { page } = await selected(t, null);
  const scrolled = await page.evaluate(SCROLLED);
  const before = await page.evaluate(WORDS);
  const grip = await page.evaluate(HANDLED);
  assert.deepEqual([grip.width, grip.height], [44, 44]);
  assert.ok(grip.bottom <= before.top + 1, `the grip ends at ${grip.bottom} px and the paragraph starts at ${before.top} px`);
  const source = await render(page);
  await touchDrag(page, grip, 12, 60);
  await settle(page);
  const moved = await page.evaluate(WORDS);
  assert.ok(Math.abs(moved.top - before.top - 60) < 8, `the paragraph moved by ${moved.top - before.top} px`);
  const put = await render(page);
  assert.notEqual(put, source);
  await touchDrag(page, { x: moved.left + 24, y: (await center(page, PARA)).y }, 60, 2);
  await settle(page);
  assert.deepEqual(await page.evaluate(WORDS), moved);
  assert.equal(await render(page), put);
  assert.ok((await page.evaluate('String(getSelection())')).trim());
  assert.deepEqual(await page.evaluate(SCROLLED), scrolled);
  assert.equal(await page.evaluate('Reveal.getCurrentSlide() === window.__slide'), true);
  assert.deepEqual(page.errors, []);
});

test('on a phone, one finger pans a zoomed slide and keeps it, and two fingers zoom it (#1173)', { timeout: 120000 }, async (t) => {
  const { page } = await selected(t, null);
  const fit = await page.evaluate(SLIDE);
  const pinch = async (from, to) => {
    const at = (gap) => [{ x: 195 - gap, y: 330, radiusX: 4, radiusY: 4, force: 1, id: 1 }, { x: 195 + gap, y: 330, radiusX: 4, radiusY: 4, force: 1, id: 2 }];
    await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(from).slice(0, 1) });
    await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(from) });
    for (let k = 1; k <= 8; k++) await page.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(from + ((to - from) * k) / 8) });
    await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await settle(page);
  };
  await pinch(40, 120);
  const zoomed = await page.evaluate(SLIDE);
  assert.ok(Math.abs(zoomed.width / fit.width - 3) < 0.3, `two fingers that part from 80 to 240 px scale the slide by ${zoomed.width / fit.width}`);
  await touchDrag(page, { x: 250, y: 330 }, -90, 0);
  await settle(page);
  const panned = await page.evaluate(SLIDE);
  assert.ok(Math.abs(panned.left - zoomed.left + 90) < 8, `the slide moved by ${panned.left - zoomed.left} px`);
  assert.equal(panned.width, zoomed.width);
  assert.equal(await page.evaluate('Reveal.getCurrentSlide() === window.__slide'), true, 'the pan changes the slide');
  await pinch(120, 20);
  assert.ok(Math.abs((await page.evaluate(SLIDE)).width - fit.width) < 1, 'the slide does not return to Fit');
  assert.deepEqual(page.errors, []);
});
