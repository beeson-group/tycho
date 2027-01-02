import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { resolve } from 'node:path';
import { deckSettled, launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { textProblems, themeClasses } from '../src/editor/model/scope.ts';
import { byteExact, captured, choose, click, clickText, editorPage, frames, panes, press, render, saveAndReopen, selectFigure, showPane, state, type, typeKeys, undo } from './helpers/editor.mjs';
import { substitution } from '../src/editor/text/substitute.ts';

const LAYOUTS = 'test/pages/editor-layouts.html';
const PLATFORMS = ['mac', 'other'];
const THEME = new Set(themeClasses(readFileSync('theme/beeson.css', 'utf8')));

const FIGURE = '<figure class="figure-box fragment" data-fragment-index="2">';
const LEAD = '<p>The lead-in of a display</p>';

const P = '.reveal section.present > p';
const FIGURE_BOX = '.reveal section.present .figure-box';
const IMG = '.reveal section.present .figure-box > img';
const PANEL = '#beeson-edit-panel-format';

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

let last = null;

async function inspectorPage(platform, n) {
  await last?.close().catch(() => {});
  const page = await browser.newPage();
  last = page;
  await page.goto(`${server.origin}/${LAYOUTS}?edit&still&edit-platform=${platform}`);
  await page.waitFor(deckSettled);
  await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
  page.source = readFileSync(LAYOUTS, 'utf8');
  const status = await page.evaluate(`window.BeesonEditor.open(${JSON.stringify(page.source)})`);
  assert.deepEqual(status.problems, []);
  if (!(await state(page, 'shell.format')).checked) await exec(page, 'shell.format');
  await page.evaluate(`Reveal.slide(${n})`);
  await frames(page);
  return page;
}

const exec = (page, id, arg) => page.evaluate(`window.BeesonEditor.exec(${JSON.stringify(id)}${arg ? `, ${JSON.stringify(arg)}` : ''})`);
const redo = (page) => page.evaluate('window.BeesonEditor.redo()');

const slideWith = (selector) => {
  const sections = readFileSync(LAYOUTS, 'utf8').split('<section').slice(1);
  return sections.findIndex((s) => s.includes(selector));
};

async function tap(page, name) {
  const at = await page.evaluate(`(() => {
    const b = [...document.querySelectorAll('${PANEL} button, ${PANEL} label.ed-check')].find((b) => b.textContent.trim() === ${JSON.stringify(name)} || b.title === ${JSON.stringify(name)} || b.getAttribute('aria-label') === ${JSON.stringify(name)});
    if (!b) return null;
    const r = b.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  assert.ok(at, `the inspector does not have a button ${name}`);
  await click(page, at);
  await frames(page);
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
async function framed(page, selectors) {
  const shown = await shownFrames(page);
  const out = [];
  for (const s of selectors) {
    const box = await boxOf(page, s);
    if (shown.some((f) => around(f, box))) out.push(s);
  }
  return out;
}

async function inScope(page) {
  const now = textProblems(await page.evaluate('window.BeesonEditor.render()'), THEME);
  for (const p of textProblems(page.source, THEME)) {
    const i = now.indexOf(p);
    if (i >= 0) now.splice(i, 1);
  }
  assert.deepEqual(now, []);
}

async function roundTrip(page, edits) {
  await byteExact(page, edits);
  await inScope(page);
  await undo(page);
  await byteExact(page);
  await redo(page);
  await byteExact(page, edits);
}

let saves = 0;
async function saved(page, edits) {
  const { text } = await saveAndReopen(page, `inspector-${++saves}.html`);
  page.source = text;
  await byteExact(page);
  assert.ok(edits.every(([, after]) => text.includes(after)));
}

async function typeInto(page, selector, text) {
  await click(page, `${PANEL} ${selector}`);
  await page.evaluate(`document.querySelector('${PANEL} ${selector}').select()`);
  await type(page, text);
  await press(page, 'Enter');
  await frames(page);
}

for (const platform of PLATFORMS) {
  test(`a click in the inspector keeps the selected figure, and X typed 40 px to the right writes its translate on ${platform}`, async () => {
    const page = await inspectorPage(platform, slideWith(FIGURE));
    await selectFigure(page, IMG);
    assert.deepEqual(await framed(page, [FIGURE_BOX]), [FIGURE_BOX], 'the figure is not selected by a click on its image and Esc');
    assert.deepEqual(await panes(page), ['image', 'arrange']);
    await showPane(page, 'arrange');
    assert.deepEqual(await framed(page, [FIGURE_BOX]), [FIGURE_BOX], 'a click on Arrange clears the selection');
    const field = (n) => page.evaluate(`Number(document.querySelector('${PANEL} #beeson-edit-num-${n}').value)`);
    const x0 = await field('x'), y0 = await field('y');
    await typeInto(page, '#beeson-edit-num-x', String(x0 + 40));
    assert.deepEqual(await framed(page, [FIGURE_BOX]), [FIGURE_BOX], 'a value typed into X clears the selection');
    const moved = [FIGURE, '<figure class="figure-box fragment" data-fragment-index="2" style="translate: 40px 0px">'];
    await roundTrip(page, [moved]);
    assert.equal(await field('x'), x0 + 40);
    await typeInto(page, '#beeson-edit-num-y', String(y0 - 12));
    const both = [FIGURE, '<figure class="figure-box fragment" data-fragment-index="2" style="translate: 40px -12px">'];
    await byteExact(page, [both]);
    await undo(page);
    await byteExact(page, [moved]);
    await exec(page, 'arrange.resetPosition');
    await frames(page);
    await byteExact(page);
    await undo(page);
    await byteExact(page, [moved]);
    await saved(page, [moved]);
    assert.deepEqual(page.errors, []);
  });

  if (platform === 'other') test(`a click on Bold in the Text pane keeps the range of the text, and formats it on ${platform}`, async () => {
    const page = await inspectorPage(platform, 2);
    await page.evaluate(`(() => {
      const p = [...document.querySelectorAll('.reveal section.present > p')].find((e) => e.textContent.startsWith('A paragraph'));
      p.focus();
      const t = p.firstChild;
      const r = document.createRange();
      r.setStart(t, 2);
      r.setEnd(t, 11);
      getSelection().removeAllRanges();
      getSelection().addRange(r);
    })()`);
    await frames(page);
    await frames(page);
    assert.deepEqual(await panes(page), ['text', 'arrange']);
    assert.equal(await page.evaluate(`document.querySelector('${PANEL} [data-command="text.bold"]').disabled`), false);
    await tap(page, 'Bold');
    const bold = ['<p>A paragraph with', '<p>A <strong>paragraph</strong> with'];
    await byteExact(page, [bold]);
    assert.equal(await page.evaluate('getSelection().toString()'), 'paragraph', 'a click on Bold loses the range');
    assert.equal(await page.evaluate(`document.querySelector('${PANEL} [data-command="text.bold"]').getAttribute('aria-pressed')`), 'true');
    await inScope(page);
    await undo(page);
    await byteExact(page);
    await redo(page);
    await byteExact(page, [bold]);
    await saved(page, [bold]);
    assert.deepEqual(page.errors, []);
  });

  test(`Align Left of two elements writes both offsets as one entry of the history on ${platform}`, async () => {
    const page = await inspectorPage(platform, slideWith(FIGURE));
    const p = await boxOf(page, P);
    const f = await boxOf(page, FIGURE_BOX);
    await selectFigure(page, IMG);
    await click(page, { x: p.right + 3, y: (p.top + p.bottom) / 2 }, { modifiers: 'Shift' });
    assert.deepEqual(await framed(page, [P, FIGURE_BOX]), [P, FIGURE_BOX]);
    assert.deepEqual(await panes(page), ['arrange']);
    await tap(page, 'Align Left');
    assert.deepEqual(await framed(page, [P, FIGURE_BOX]), [P, FIGURE_BOX], 'Align Left clears the selection');
    const text = await page.evaluate('window.BeesonEditor.render()');
    const x = (tag) => Number(text.match(new RegExp(`${tag.slice(0, -1)} style="translate: (-?\\d+)px 0px">`))?.[1]);
    const [px, fx] = [x(LEAD.slice(0, 3)), x(FIGURE)];
    assert.ok(px < 0 && fx === px, `the offsets of the paragraph and the figure are ${px} and ${fx}`);
    const edits = [
      [LEAD, `<p style="translate: ${px}px 0px">The lead-in of a display</p>`],
      [FIGURE, `${FIGURE.slice(0, -1)} style="translate: ${fx}px 0px">`],
    ];
    await byteExact(page, edits);
    await inScope(page);
    await undo(page);
    await byteExact(page);
    await redo(page);
    await byteExact(page, edits);
    const left = await page.evaluate(`document.querySelector('.reveal .slides').getBoundingClientRect().left`);
    const [p2, f2] = [await boxOf(page, P), await boxOf(page, FIGURE_BOX)];
    assert.ok(Math.abs(Math.min(p2.left, f2.left) - left) <= 1, 'the pair is not at the left edge');
    assert.ok(Math.abs(f2.left - p2.left - (f.left - p.left)) <= 1, 'the figure did not keep its distance from the paragraph');
    await saved(page, edits);
    assert.deepEqual(page.errors, []);
  });

  if (platform === 'other') test(`Narrow in the Slide pane writes the class of the section on ${platform}`, async () => {
    const page = await inspectorPage(platform, 2);
    assert.deepEqual(await panes(page), ['slide']);
    await choose(page, 'Text Column', 'Narrow');
    const narrow = ['<section data-timing="40">', '<section data-timing="40" class="narrow">'];
    await roundTrip(page, [narrow]);
    await choose(page, 'Text Column', 'Wide');
    await byteExact(page, [['<section data-timing="40">', '<section data-timing="40" class="wide">']]);
    await choose(page, 'Text Column', 'Normal');
    await byteExact(page);
    await undo(page);
    await undo(page);
    await byteExact(page, [narrow]);
    await saved(page, [narrow]);
    assert.deepEqual(page.errors, []);
  });
}

test('the text of a QR code is written into its data-qr and displayed again, also after an undo', async () => {
  const page = await inspectorPage('mac', 0);
  await click(page, '.reveal section.present .qr');
  assert.deepEqual(await panes(page), ['qr', 'arrange']);
  const modules = () => page.evaluate(`document.querySelector('.reveal section.present .qr svg')?.outerHTML.length ?? 0`);
  const before = await modules();
  await typeInto(page, 'textarea[name="qr"]', 'https://example.com/a/much/longer/address/for/a/larger/code');
  const qr = ['<div class="qr" data-qr="https://github.com/beeson-group/slides">', '<div class="qr" data-qr="https://example.com/a/much/longer/address/for/a/larger/code">'];
  await roundTrip(page, [qr]);
  const drawn = await modules();
  assert.ok(drawn > 0 && drawn !== before, 'the QR code is not drawn again from its new text');
  await undo(page);
  await frames(page);
  assert.equal(await modules(), before, 'the QR code is not drawn again after an undo');
  await typeInto(page, 'textarea[name="qr"]', ' ');
  await byteExact(page);
  assert.deepEqual(page.errors, []);
});

describe('the Text pane with several text blocks', () => {
  const SLIDE = '.reveal section.present';
  const TITLE = `${SLIDE} > h2`;

  async function mathPage(platform) {
    const page = await inspectorPage(platform, slideWith('<h2>Math, an ordered list, and a zone</h2>'));
    await clickText(page, `${SLIDE} > p`);
    await press(page, 'Escape');
    await frames(page);
    return page;
  }

  async function shiftClick(page, selector) {
    await click(page, selector, { modifiers: 'Shift' });
    await frames(page);
  }

  async function checkEdit(page, edited, base) {
    assert.notEqual(edited, base);
    await undo(page);
    assert.equal(await render(page), base);
    await redo(page);
    assert.equal(await render(page), edited);
    assert.equal((await saveAndReopen(page, 'several-blocks.html')).text, edited);
    assert.deepEqual(page.errors, []);
  }

  const inspector = (page) =>
    page.evaluate(`({
    panes: [...document.querySelectorAll('.beeson-edit-inspector [data-pane]')].map((el) => el.dataset.pane),
    style: document.querySelector('.beeson-edit-inspector [aria-label="Paragraph Style"]')?.textContent ?? null,
    on: [...document.querySelectorAll('.beeson-edit-inspector [data-command^="text."][aria-pressed]')].filter((b) => b.getAttribute('aria-pressed') !== 'false').map((b) => b.dataset.command + '=' + b.getAttribute('aria-pressed')),
  })`);

  for (const platform of ['other']) {
    async function mixedBlocks() {
      const page = await mathPage(platform);
      await exec(page, 'text.tone.accent');
      await exec(page, 'text.bold');
      await shiftClick(page, TITLE);
      return page;
    }

    test(`the Text pane shows the values that several text blocks do not share as mixed, and Bold sets bold on each (${platform})`, async () => {
      const page = await mixedBlocks();
      assert.deepEqual(await inspector(page), { panes: ['text', 'arrange'], style: 'Mixed', on: ['text.bold=mixed', 'text.tone.text=mixed', 'text.tone.accent=mixed', 'text.align.left=true'] });
      const base = await render(page);
      await click(page, '.beeson-edit-inspector button[data-command="text.bold"]');
      assert.equal((await inspector(page)).on[0], 'text.bold=true');
      const bold = await render(page);
      assert.match(bold, /<h2><strong>Math, an ordered list, and a zone<\/strong><\/h2>/);
      assert.match(bold, /<strong><span class="tone-accent">The lead-in of a display<\/span><\/strong>|<span class="tone-accent"><strong>The lead-in of a display<\/strong><\/span>/);
      await checkEdit(page, bold, base);
    });

  }
});

describe('the Text and Code panes in new boxes', () => {
  const LAYOUTS = 'test/pages/editor-layouts.html';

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

  let last = null;

  async function editor(platform, index = 2) {
    await last?.close().catch(() => {});
    const page = await browser.newPage();
    last = page;
    await page.send('Page.bringToFront');
    await page.goto(`${server.origin}/${LAYOUTS}?edit&still&edit-platform=${platform}`);
    await page.waitFor(deckSettled);
    await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
    page.source = readFileSync(LAYOUTS, 'utf8');
    const status = await page.evaluate(`window.BeesonEditor.open(${JSON.stringify(page.source)})`);
    assert.deepEqual(status.problems, []);
    if (!(await state(page, 'shell.format')).checked) await exec(page, 'shell.format');
    await page.evaluate(`Reveal.slide(${index})`);
    await frames(page);
    return page;
  }

  const exec = (page, id, arg) => page.evaluate(`window.BeesonEditor.exec(${JSON.stringify(id)}${arg ? `, ${JSON.stringify(arg)}` : ''})`);
  const redo = (page) => page.evaluate('window.BeesonEditor.redo()');

  let saves = 0;
  async function saved(page) {
    const { text } = await saveAndReopen(page, `r5-5-${++saves}.html`);
    page.source = text;
    await byteExact(page);
    return text;
  }

  test('an en dash keeps the space typed after it, whatever space the browser typed', () => {
    const on = { quotes: true, dashes: true };
    assert.deepEqual(substitution('done -', ' ', on), { remove: 2, insert: '– ' });
    assert.deepEqual(substitution('done -', ' ', on), { remove: 2, insert: '– ' });
    assert.deepEqual(substitution('done -', ' ', on), { remove: 2, insert: '– ' });
    assert.equal(substitution('done-', ' ', on), null);
  });

  const liveControls = (page) =>
    page.evaluate(`[...document.querySelectorAll('#beeson-edit-panel-format .ed-panes button')].filter((b) => !b.disabled).map((b) => b.getAttribute('aria-label') || b.title || b.textContent)`);

  async function tap(page, title) {
    const at = await page.evaluate(`(() => {
    const b = [...document.querySelectorAll('#beeson-edit-panel-format button')].find((b) => (b.getAttribute('aria-label') || b.title || b.textContent) === ${JSON.stringify(title)});
    if (!b || b.disabled) return null;
    const r = b.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
    assert.ok(at, `the Format tab does not have a live ${title}`);
    await click(page, at);
    await frames(page);
  }

  for (const platform of ['other']) {
    test(`the Text pane is live in a new text box, and a format chosen before typing is typed on ${platform}`, async () => {
      const page = await editor(platform);
      await exec(page, 'insert.text');
      await frames(page);
      const live = await liveControls(page);
      for (const title of ['Bold', 'Italic', 'Accent', 'Paragraph Style']) assert.ok(live.includes(title), `${title} is dimmed in a new text box`);
      await tap(page, 'Bold');
      assert.equal((await state(page, 'text.bold')).checked, true);
      await tap(page, 'Accent');
      await typeKeys(page, 'Hi there');
      const text = await page.evaluate('window.BeesonEditor.render()');
      assert.ok(text.includes('<p><strong><span class="tone-accent">Hi there</span></strong></p>'), 'the new text is not bold and orange');
      await undo(page);
      await undo(page);
      await byteExact(page);
      await redo(page);
      await redo(page);
      assert.equal(await page.evaluate('window.BeesonEditor.render()'), text);
      await saved(page);
      assert.deepEqual(page.errors, []);
    });

  }

});

describe('popovers, zoom levels, and the poster frame slider', () => {
  const THEME = new Set(themeClasses(readFileSync('theme/beeson.css', 'utf8')));
  const PANEL = '#beeson-edit-panel-format';
  const EQUATIONS = 3;
  const VIDEOS = 10;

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

  const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
  const js = (v) => JSON.stringify(v);
  const settle = (page) => page.evaluate('new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(window.BeesonEditor.status()))))');
  const exec = (page, id, arg) => page.evaluate(`window.BeesonEditor.exec(${js(id)}${arg === undefined ? '' : `, ${js(arg)}`})`);

  async function open(platform, { deck = 'test-deck.html', size = { width: 1440, height: 900 } } = {}) {
    const page = await browser.newPage(size);
    await page.send('Storage.clearDataForOrigin', { origin: server.origin, storageTypes: 'local_storage' });
    await page.goto(`${server.origin}/${deck}?edit&still&edit-platform=${platform}`);
    await page.waitFor(deckSettled);
    await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
    page.source = readFileSync(deck, 'utf8');
    const status = await page.evaluate(`window.BeesonEditor.open(${js(page.source)})`);
    assert.deepEqual(status.problems, []);
    if (!(await state(page, 'shell.format')).checked) await exec(page, 'shell.format');
    return page;
  }

  async function show(page, h) {
    await page.evaluate(`Reveal.slide(${h})`);
    await sleep(150);
    await settle(page);
  }

  const boxOf = (page, selector) => page.evaluate(`(() => {
  const el = [...document.querySelectorAll(${js(selector)})].find((e) => e.getClientRects().length);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
})()`);
  const middle = (r) => ({ x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 });

  let saves = 0;
  async function roundTrip(page, undos = 1) {
    const edited = await render(page);
    assert.notEqual(edited, page.source, 'the edit did not change the text');
    const added = textProblems(edited, THEME);
    for (const p of textProblems(page.source, THEME)) if (added.includes(p)) added.splice(added.indexOf(p), 1);
    assert.deepEqual(added, [], 'the edit is out of the scope rule');
    for (let i = 0; i < undos; i++) await page.evaluate('window.BeesonEditor.undo()');
    await byteExact(page);
    assert.equal((await settle(page)).undo, false, `the edit is more than ${undos} entries of the history`);
    for (let i = 0; i < undos; i++) await page.evaluate('window.BeesonEditor.redo()');
    assert.equal(await render(page), edited);
    const { text } = await saveAndReopen(page, `r6-3-${++saves}.html`);
    assert.equal(text, edited);
    assert.deepEqual(page.errors, []);
    return edited;
  }


  async function videoOfSlide(page) {
    const mode = await page.evaluate(`[...document.querySelectorAll('.reveal section.present video')].find((v) => v.getClientRects().length && v.getBoundingClientRect().width).classList.contains('for-dark') ? 'dark' : 'light'`);
    return { mode, video: `.reveal section.present video.for-${mode}`, clip: `clip-${mode}` };
  }
  const clipOf = (mode) => `<video class="for-${mode}" src="videos/clip-${mode}.mp4" poster="videos/clip-${mode}.png" muted loop data-autoplay></video>`;
  const SLIDER = `${PANEL} input[name="poster-frame"]`;
  const posterBytes = (page, video) => page.evaluate(`fetch(document.querySelector(${js(video)}).poster).then((r) => r.arrayBuffer()).then((b) => [...new Uint8Array(b)].reduce((h, x) => (h * 31 + x) >>> 0, b.byteLength))`);
  async function slideTo(page, fraction) {
    const r = await boxOf(page, SLIDER);
    await clickText(page, { x: r.left + 8 + (r.right - r.left - 16) * fraction, y: (r.top + r.bottom) / 2 });
  }
  const ASK = 'dialog.beeson-edit-dialog.beeson-poster-ask[open]';

  for (const platform of ['other']) {
    test(`the poster frame slider captures the frame at its time as the poster (${platform})`, async (t) => {
      const page = await open(platform);
      t.after(() => page.close?.());
      await show(page, VIDEOS);
      const { mode, video, clip } = await videoOfSlide(page);
      await clickText(page, video);
      await settle(page);
      assert.deepEqual(await panes(page), ['video', 'arrange']);
      await page.waitFor(`!document.querySelector(${js(SLIDER)}).disabled`);
      const length = await page.evaluate(`document.querySelector(${js(video)}).duration`);
      await slideTo(page, 0.5);
      await captured(page, `window.BeesonEditor.render().includes('poster="videos/${clip}-2.png"')`);
      await settle(page);
      const time = await page.evaluate(`Number(document.querySelector(${js(SLIDER)}).value)`);
      assert.ok(Math.abs(time - length / 2) < length * 0.1, `the slider is at ${time} of ${length} s`);
      assert.match(await page.evaluate(`document.querySelector('${PANEL} .ed-frame output').textContent`), /^0:\d\d\.\d$/);
      const half = await posterBytes(page, video);
      assert.equal(await page.evaluate(`window.BeesonEditor.state('edit.undo').label`), 'Undo Poster Frame');
      const edited = page.source.replace(clipOf(mode), clipOf(mode).replace(`poster="videos/${clip}.png"`, `poster="videos/${clip}-2.png"`));
      assert.equal(await render(page), edited);
      await page.evaluate(`document.querySelector(${js(SLIDER)}).focus()`);
      await press(page, 'Home');
      await captured(page, `window.BeesonEditor.render().includes('poster="videos/${clip}-3.png"')`);
      assert.notEqual(await posterBytes(page, video), half);
      await page.evaluate('window.BeesonEditor.undo()');
      await settle(page);
      await page.evaluate('window.showDirectoryPicker = () => navigator.storage.getDirectory()');
      await roundTrip(page);
    });

    test(`in a deck opened from a file, the Video pane offers a way to set the poster, and the slider captures through the chosen file (${platform})`, async (t) => {
      const page = await editorPage(browser, { query: `edit&still&edit-platform=${platform}`, page: { width: 1440, height: 900 }, clear: true });
      t.after(() => page.close?.());
      assert.equal(await page.evaluate('location.protocol'), 'file:');
      if (!(await state(page, 'shell.format')).checked) await exec(page, 'shell.format');
      await show(page, VIDEOS);
      const { mode, video, clip } = await videoOfSlide(page);
      await clickText(page, video);
      await settle(page);
      const before = (await page.evaluate('window.BeesonEditor.status()')).message;
      await page.waitFor(`document.querySelector(${js(SLIDER)})?.disabled === false`);
      await slideTo(page, 0.5);
      await page.waitFor(`!!document.querySelector(${js(ASK)}) || window.BeesonEditor.status().message !== ${js(before)}`, 8000);
      const asked = await page.evaluate(`document.querySelector(${js(ASK)})?.textContent ?? null`);
      assert.ok(asked, `the pane did not offer a way to set the poster: ${(await page.evaluate('window.BeesonEditor.status()')).message}`);
      assert.ok(asked.includes(`${clip}.mp4`), asked);
      await page.send('Page.setInterceptFileChooserDialog', { enabled: true });
      await clickText(page, `${ASK} button.primary`);
      await page.waitFor(`!!document.querySelector('input.beeson-media-input')`);
      const { result } = await page.send('Runtime.evaluate', { expression: `document.querySelector('input.beeson-media-input')` });
      await page.send('DOM.setFileInputFiles', { files: [resolve(`videos/${clip}.mp4`)], objectId: result.objectId });
      await captured(page, `window.BeesonEditor.render().includes('poster="videos/${clip}-2.png"')`);
      const half = await posterBytes(page, video);
      await page.evaluate(`document.querySelector(${js(SLIDER)}).focus()`);
      await press(page, 'Home');
      await captured(page, `window.BeesonEditor.render().includes('poster="videos/${clip}-3.png"')`);
      assert.equal(await page.evaluate(`!!document.querySelector(${js(ASK)})`), false);
      assert.notEqual(await posterBytes(page, video), half);
      const edited = page.source.replace(clipOf(mode), clipOf(mode).replace(`poster="videos/${clip}.png"`, `poster="videos/${clip}-3.png"`));
      assert.equal(await render(page), edited);
      assert.deepEqual(page.errors, []);
    });
  }

  const cells = (page) => page.evaluate(`[...document.querySelector('.reveal section.present table').rows].map((tr) => [...tr.cells].map((c) => c.textContent))`);

  for (const platform of ['other']) {
    test(`the Insert Table grid has 10 columns by 8 rows, and Insert Table… inserts a larger table (${platform})`, async (t) => {
      const page = await open(platform);
      t.after(() => page.close?.());
      await show(page, EQUATIONS);
      await click(page, '.beeson-edit-top [data-command="insert.table"]');
      await page.waitFor(`!!document.querySelector('dialog.beeson-table-picker[open]')`);
      assert.equal(await page.evaluate(`document.querySelectorAll('.beeson-table-picker .grid > div').length`), 80);
      const { x, y } = middle(await boxOf(page, '.beeson-table-picker .grid > :last-child'));
      await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
      assert.equal(await page.evaluate(`document.querySelector('.beeson-table-picker .size').textContent`), '10 × 8 Table');
      await clickText(page, '.beeson-table-picker .more');
      await page.waitFor(`!!document.querySelector('dialog.beeson-table-size[open]')`);
      assert.equal(await page.evaluate('document.activeElement.name'), 'columns');
      await type(page, '12');
      await press(page, 'Tab');
      await type(page, '9');
      await press(page, 'Enter');
      await page.waitFor(`!!document.querySelector('.reveal section.present table')`);
      await settle(page);
      const shape = await cells(page);
      assert.equal(shape.length, 9);
      assert.ok(shape.every((r) => r.length === 12), js(shape.map((r) => r.length)));
      assert.equal(await page.evaluate(`document.querySelectorAll('.reveal section.present table tr:first-child th').length`), 12);
      assert.equal(await page.evaluate(`window.BeesonEditor.state('edit.undo').label`), 'Undo Insert Table');
      await roundTrip(page);
    });
  }
});
