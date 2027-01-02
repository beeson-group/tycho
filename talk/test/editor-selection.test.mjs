import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { readFileSync } from 'node:fs';
import { deckSettled, launch } from '../scripts/chrome.mjs';
import { byteExact, center, click, clickText, drag, editorPage, press, render, selectFigure } from './helpers/editor.mjs';
import { serve } from '../scripts/webdriver.mjs';

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function figureSlide(page) {
  await page.evaluate(`(() => { const img = document.querySelector('.reveal .slides section .figure-box > img'); Reveal.slide(Reveal.getIndices(img.closest('section')).h); })()`);
  await sleep(200);
}

const shownFrames = (page) => page.evaluate(`[...document.querySelectorAll('.beeson-frame.selected')].filter((f) => !f.hidden && f.getBoundingClientRect().width).map((f) => { const r = f.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; })`);
const boxOf = (page, selector) => page.evaluate(`(() => {
  let el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => e.getBoundingClientRect().width);
  const caps = el.matches('figure, .figure-box, .plate') && window.BeesonEditor.selection().includes(el) ? [...el.querySelectorAll(':scope > figcaption, :scope > .caption')].map((c) => c.getBoundingClientRect()).filter((c) => c.width) : [];
  const out = (b) => ({ left: Math.min(b.left, ...caps.map((c) => c.left)), top: Math.min(b.top, ...caps.map((c) => c.top)), right: Math.max(b.right, ...caps.map((c) => c.right)), bottom: Math.max(b.bottom, ...caps.map((c) => c.bottom)) });
  const pic = el.matches('figure, .figure-box, .plate') ? [...el.querySelectorAll(':scope > img, :scope > video')].find((m) => m.getBoundingClientRect().width) : null;
  el = pic ?? el;
  const r = el.getBoundingClientRect();
  const [w, h] = el instanceof HTMLImageElement ? [el.naturalWidth, el.naturalHeight] : el instanceof HTMLVideoElement ? [el.videoWidth, el.videoHeight] : [0, 0];
  const fit = getComputedStyle(el).objectFit;
  if (!w || !h || (fit !== 'contain' && fit !== 'scale-down')) return out({ left: r.left, top: r.top, right: r.right, bottom: r.bottom });
  const s = Math.min(r.width / w, r.height / h, fit === 'scale-down' ? 1 : Infinity);
  const [px, py] = getComputedStyle(el).objectPosition.split(/\\s+/).map((v) => (v.endsWith('%') ? parseFloat(v) / 100 : 0.5));
  const left = r.left + (r.width - w * s) * px, top = r.top + (r.height - h * s) * py;
  return out({ left, top, right: left + w * s, bottom: top + h * s });
})()`);
const around = (frame, box) => ['left', 'top'].every((k) => box[k] - frame[k] >= -1 && box[k] - frame[k] <= 9) && ['right', 'bottom'].every((k) => frame[k] - box[k] >= -1 && frame[k] - box[k] <= 9);

const P = '.reveal section.present > p';
const FIGURE_BOX = '.reveal section.present .figure-box';
const IMG = '.reveal section.present .figure-box > img';
async function framed(page, selectors) {
  const frames = await shownFrames(page);
  const out = [];
  for (const s of selectors) {
    const box = await boxOf(page, s);
    if (frames.some((f) => around(f, box))) out.push(s);
  }
  return out;
}
const caretIn = (page, selector) => page.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); const s = getSelection(); return document.activeElement === el && !!s.rangeCount && el.contains(s.anchorNode); })()`);
const margin = async (page) => {
  const p = await boxOf(page, P);
  return { x: p.left - 60, y: p.top + 4 };
};

for (const platform of ['mac', 'other']) {
  const query = `edit&still&edit-platform=${platform}`;

  test(`${platform}: Shift-click adds an element and removes it again, and a marquee selects the elements it touches`, async (t) => {
    const browser = await launch();
    t.after(() => browser.close());
    const page = await editorPage(browser, { query });
    await figureSlide(page);
    const p = await boxOf(page, P);
    await clickText(page, { x: p.right + 3, y: (p.top + p.bottom) / 2 });
    await click(page, IMG, { modifiers: 'Shift' });
    assert.deepEqual(await framed(page, [P, FIGURE_BOX]), [P, FIGURE_BOX], 'Shift-click does not add the figure');
    await click(page, IMG, { modifiers: 'Shift' });
    assert.deepEqual(await framed(page, [P, FIGURE_BOX]), [P], 'a second Shift-click does not remove the figure');
    await click(page, IMG, { modifiers: 'Mod' });
    assert.deepEqual(await framed(page, [P, FIGURE_BOX]), [P, FIGURE_BOX], 'the command modifier does not add the figure');
    await clickText(page, await margin(page));
    assert.equal((await shownFrames(page)).length, 0, 'a click on an empty point keeps the selection');
    const ul = await boxOf(page, '.reveal section.present > ul');
    const from = await margin(page);
    await drag(page, from, { dx: p.left + 40 - from.x, dy: ul.top + 10 - from.y });
    assert.deepEqual(await framed(page, ['.reveal section.present > h2', P, '.reveal section.present > ul', FIGURE_BOX]), [P, '.reveal section.present > ul']);
    assert.deepEqual(page.errors, []);
  });

  test(`${platform}: Select All selects every movable element of the slide, and Esc goes from a text to its block to nothing`, async (t) => {
    const browser = await launch();
    t.after(() => browser.close());
    const page = await editorPage(browser, { query });
    await figureSlide(page);
    const all = ['h2', 'p', 'ul', '.figure-box'].map((s) => `.reveal section.present > ${s}`);
    await clickText(page, await margin(page));
    await press(page, 'Mod+A');
    assert.deepEqual(await framed(page, all), all, `${platform === 'mac' ? '⌘A' : 'Ctrl+A'} does not select every element`);
    await clickText(page, P);
    assert.equal(await caretIn(page, P), true);
    await press(page, 'Escape');
    assert.equal(await caretIn(page, P), false, 'Esc does not leave the text');
    assert.deepEqual(await framed(page, all), [P], 'Esc does not select the block of the text');
    await press(page, 'Escape');
    assert.equal((await shownFrames(page)).length, 0, 'a second Esc does not clear the selection');
    assert.deepEqual(page.errors, []);
  });
}

test('Return enters the text of a selected block, Tab walks the elements, and a click on a toolbar button keeps the selection', async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await editorPage(browser);
  await figureSlide(page);
  const [h2, p, ul] = ['h2', 'p', 'ul'].map((s) => `.reveal section.present > ${s}`);
  await clickText(page, await margin(page));
  await press(page, 'Tab');
  assert.deepEqual(await framed(page, [h2, p, ul]), [h2], 'Tab does not select the first element');
  await press(page, 'Tab');
  assert.deepEqual(await framed(page, [h2, p, ul]), [p], 'Tab does not select the next element');
  await press(page, 'Shift+Tab');
  assert.deepEqual(await framed(page, [h2, p, ul]), [h2], 'Shift+Tab does not select the element before');
  await press(page, 'Tab');
  const autosave = await page.evaluate(`(() => { const r = [...document.querySelectorAll('.beeson-edit-header button')].find((b) => b.textContent === 'Autosave').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await clickText(page, autosave);
  assert.deepEqual(await framed(page, [h2, p, ul]), [p], 'a click on Autosave clears the selection');
  await press(page, 'Enter');
  assert.equal(await caretIn(page, p), true, 'Return does not put the caret into the paragraph');
  assert.deepEqual(page.errors, []);
});

const translates = (page, selectors) => page.evaluate(`${JSON.stringify(selectors)}.map((s) => [...document.querySelectorAll(s)].find((el) => el.getBoundingClientRect().width).style.translate)`);

test('a drag of two elements writes two translate declarations, undone as one entry', async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await editorPage(browser, { query: 'edit&still&edit-platform=other' });
  await figureSlide(page);
  const p = await boxOf(page, P);
  await selectFigure(page, IMG);
  await click(page, { x: p.right + 3, y: (p.top + p.bottom) / 2 }, { modifiers: 'Shift' });
  await drag(page, IMG, { dx: -30, dy: 40, modifiers: 'Alt' });
  const [tp, tz] = await translates(page, [P, FIGURE_BOX]);
  assert.match(tp, /^-?\d+px \d+px$/);
  assert.equal(tp, tz, 'the two elements are not moved by the same offset');
  const text = await page.evaluate('window.BeesonEditor.render()');
  assert.ok(text.includes(`<p style="translate: ${tp}">Export`), 'the translate of the paragraph is not written');
  assert.ok(text.includes(`<figure class="figure-box" style="translate: ${tz}">`), 'the translate of the figure is not written');
  await page.evaluate('window.BeesonEditor.undo()');
  assert.equal(await page.evaluate('window.BeesonEditor.render()'), page.source, 'one undo does not undo the drag of both');
  assert.deepEqual(page.errors, []);
});


describe('frames of the selection on dark and light', () => {
  const DECK = 'test/pages/editor-184-frames.html';

  let browser;
  before(async () => { browser = await launch(); });
  after(async () => { await browser?.close(); });

  const settle = (page) => page.evaluate('new Promise((d) => requestAnimationFrame(() => requestAnimationFrame(() => d(true))))');

  async function load(t, theme = 'dark') {
    const page = await editorPage(browser, { deck: DECK, query: `edit&still&theme=${theme}&edit-platform=mac`, page: { width: 1600, height: 1000 }, clear: true });
    t.after(() => page.close().catch(() => {}));
    await settle(page);
    return page;
  }

  const at = (page, selector) => center(page, `.reveal section.present ${selector}`);
  async function pick(page, selector, modifiers = '') {
    await click(page, await at(page, selector), { modifiers });
    await settle(page);
  }
  async function clear(page) {
    await page.evaluate(`window.BeesonEditor.exec('selection.clear').then(() => true)`);
    await settle(page);
  }

  const looks = (page, selector) => page.evaluate(`[...document.querySelectorAll(${JSON.stringify(selector)})].filter((d) => !d.hidden && d.getClientRects().length).map((d) => {
  const s = getComputedStyle(d);
  return { width: s.borderTopWidth, style: s.borderTopStyle, color: s.borderTopColor, shadow: s.boxShadow, opacity: s.opacity, background: s.backgroundColor, size: d.getBoundingClientRect().width };
})`);

  const padlocks = (page) => page.evaluate(`[...document.querySelectorAll('.beeson-overlay .beeson-lock')].filter((d) => !d.hidden).map((d) => {
  const r = d.getBoundingClientRect(), s = getComputedStyle(d);
  return { label: d.getAttribute('aria-label'), title: d.title, left: r.left, top: r.top, width: r.width, closed: s.backgroundColor === s.borderTopColor || s.backgroundColor === getComputedStyle(document.querySelector('.beeson-overlay .beeson-handle')).color, x: r.left + r.width / 2, y: r.top + r.height / 2 };
})`);
  const box = (page, selector) => page.evaluate(`(() => { const r = document.querySelector('.reveal section.present ${selector}').getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; })()`);
  const locked = (page, selector) => page.evaluate(`[...document.querySelectorAll('.reveal section.present ${selector}')].map((el) => el.hasAttribute('data-locked'))`);
  const selection = (page) => page.evaluate(`window.BeesonEditor.selection().map((el) => el.classList[0] === 'shape' ? [...el.classList].slice(0, 3).join(' ') : el.classList[0] ?? el.localName)`);
  const shownGrips = (page) => page.evaluate(`[...document.querySelectorAll('.beeson-overlay .beeson-grip')].filter((g) => !g.hidden).length`);
  const undo = async (page) => { await page.evaluate('window.BeesonEditor.undo()'); await settle(page); };
  const redo = async (page) => { await page.evaluate('window.BeesonEditor.redo()'); await settle(page); };

  test('a padlock left of each frame locks and unlocks its element, as one entry of the history', async (t) => {
    const page = await load(t);
    await pick(page, 'p.plain');
    let locks = await padlocks(page);
    assert.equal(locks.length, 1, 'a selected paragraph does not have one padlock');
    assert.equal(locks[0].label, 'Lock');
    assert.equal(locks[0].title, 'Lock');
    assert.equal(locks[0].closed, false, 'the padlock of an element that is not locked is drawn closed');
    assert.equal(Math.round(locks[0].width), 22, 'the size of the padlock');
    const p = await box(page, 'p.plain');
    assert.ok(Math.abs(locks[0].left - (p.left - 6 - 10 - 22)) <= 1, `the padlock is not in the column of the handle: ${locks[0].left} for a paragraph at ${p.left}`);
    assert.ok(Math.abs(locks[0].top - (p.top - 6 + 23)) <= 1, `the padlock is not a row under the handle: ${locks[0].top} for a paragraph at ${p.top}`);

    await click(page, locks[0]);
    await settle(page);
    assert.deepEqual(await locked(page, 'p.plain'), [true], 'the padlock does not lock the paragraph');
    assert.deepEqual(await selection(page), ['plain'], 'the selection is not kept');
    locks = await padlocks(page);
    assert.equal(locks.length, 1);
    assert.equal(locks[0].label, 'Unlock');
    assert.equal(locks[0].closed, true, 'the padlock of a locked element is drawn open');
    assert.equal(await shownGrips(page), 0, 'a locked element has grips');
    assert.equal(await page.evaluate(`document.querySelectorAll('.beeson-grip.locked').length`), 0, 'the crosses of a locked element are drawn');
    const frame = await looks(page, '.beeson-overlay .beeson-frame.selected');
    assert.equal(frame[0].opacity, '0.45', 'the opacity of the frame of a locked element');
    await undo(page);
    await byteExact(page);
    await redo(page);
    assert.deepEqual(await locked(page, 'p.plain'), [true], 'a redo does not lock the paragraph again');
    await click(page, (await padlocks(page))[0]);
    await settle(page);
    assert.deepEqual(await locked(page, 'p.plain'), [false], 'the padlock does not unlock the paragraph');
    await undo(page);
    await undo(page);
    await byteExact(page);

    await clear(page);
    await pick(page, 'p.plain');
    await page.evaluate(`document.querySelector('.beeson-overlay .beeson-lock:not([hidden])').focus()`);
    await press(page, 'Enter');
    await settle(page);
    assert.deepEqual(await locked(page, 'p.plain'), [true], 'Enter on the padlock does not lock the paragraph');
    await page.evaluate(`document.querySelector('.beeson-overlay .beeson-lock:not([hidden])').focus()`);
    await press(page, 'Space');
    await settle(page);
    assert.deepEqual(await locked(page, 'p.plain'), [false], 'Space on the padlock does not unlock the paragraph');
    await undo(page);
    await undo(page);
    await byteExact(page);

    await clear(page);
    await pick(page, 'p.plain');
    await pick(page, 'p.plain');
    assert.equal(await page.evaluate(`document.activeElement.matches('p.plain')`), true, 'the paragraph does not have the caret');
    assert.equal((await padlocks(page)).length, 1, 'the text element of the caret does not have a padlock');
    assert.deepEqual(page.errors, []);
  });

});

describe('Select All with a line, the menu of an element, and the keys of the order', () => {
  const DECK = 'test/pages/editor-r20-7.html';
  const SOURCE = readFileSync(DECK, 'utf8');
  const PLATFORMS = ['mac', 'other'];

  let browser;
  let server;
  before(async () => {
    browser = await launch({ offline: false });
    server = await serve('.');
  });
  after(async () => {
    await browser?.close();
    server?.close();
  });

  const js = (v) => JSON.stringify(v);
  const frames = (page) => page.evaluate('new Promise((d) => requestAnimationFrame(() => requestAnimationFrame(() => d(true))))');
  const undo = (page) => page.evaluate('Promise.resolve(window.BeesonEditor.undo()).then(() => true)');
  const selected = (page) => page.evaluate(`window.BeesonEditor.selection().map((el) => el.localName + (el.querySelector('img') ? ':' + el.querySelector('img').alt : '')).sort()`);
  async function load(t, platform, n) {
    const page = await browser.newPage({ width: 1600, height: 1000 });
    t.after(() => page.close().catch(() => {}));
    const url = `${server.origin}/${DECK}?edit&still&edit-platform=${platform}`;
    await page.send('Storage.clearDataForOrigin', { origin: server.origin, storageTypes: 'local_storage' });
    await page.goto(url);
    await page.waitFor(deckSettled);
    await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
    page.source = SOURCE;
    const s = await page.evaluate(`window.BeesonEditor.open(${js(SOURCE)})`);
    assert.deepEqual(s.problems, []);
    await page.evaluate(`Reveal.slide(${n})`);
    await frames(page);
    return page;
  }

  const copyPaste = (page) =>
    page.evaluate(`(() => {
    const data = new DataTransfer();
    const at = () => document.activeElement ?? document.body;
    at().dispatchEvent(new ClipboardEvent('copy', { clipboardData: data, bubbles: true, cancelable: true }));
    const back = new DataTransfer();
    for (const type of data.types) back.setData(type, data.getData(type));
    at().dispatchEvent(new ClipboardEvent('paste', { clipboardData: back, bubbles: true, cancelable: true }));
  })()`);

  async function empty(page) {
    const at = await page.evaluate(`(() => { const r = Reveal.getCurrentSlide().getBoundingClientRect(); return { x: r.left + 30, y: r.bottom - 30 }; })()`);
    await clickText(page, at);
  }


  for (const platform of PLATFORMS) {
    test(`Select All selects the lines of the slide, which a drag, Delete, and Copy then take with the rest (${platform})`, async (t) => {
      const page = await load(t, platform, 1);
      await empty(page);
      await press(page, 'Mod+A');
      await frames(page);
      assert.deepEqual(await selected(page), ['figure:A figure at the arrow', 'h2', 'p', 'svg']);
      const p = await page.evaluate(`(() => { const r = Reveal.getCurrentSlide().querySelector(':scope > p').getBoundingClientRect(); return { x: r.left + 20, y: r.top + r.height / 2 }; })()`);
      await drag(page, p, { dx: 40, dy: 30 });
      await frames(page);
      assert.doesNotMatch(await render(page), /style="translate: 600px 700px"/, 'the drag left the line in place');
      await undo(page);
      assert.equal(await render(page), SOURCE);

      await empty(page);
      await press(page, 'Mod+A');
      await copyPaste(page);
      await frames(page);
      assert.equal((await render(page)).match(/<svg class="line"/g)?.length, 2, 'Copy and Paste leave the line out');
      await undo(page);
      assert.equal(await render(page), SOURCE);

      await empty(page);
      await press(page, 'Mod+A');
      await press(page, 'Backspace');
      await frames(page);
      assert.doesNotMatch(await render(page), /<svg class="line"/, 'Delete leaves the line');
      await undo(page);
      assert.equal(await render(page), SOURCE);
      assert.deepEqual(page.errors, []);
    });

  }

});

