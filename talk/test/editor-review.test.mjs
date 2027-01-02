import assert from 'node:assert/strict';
import { readFileSync,  } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { deckSettled, launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { seconds,  } from '../src/editor/present.ts';
import { byteExact, click, clickText, drag, frames, press, render, saveAndReopen, undo } from './helpers/editor.mjs';
import { js, menuLabels, pickStep, rowMenu, stepRows } from './helpers/steps.mjs';

const TRANSITION = '#beeson-edit-panel-format [aria-label="Transition"]';
const ITEMS = `[...document.querySelectorAll('.beeson-edit-menu .item')]`;
const transition = (page) => page.evaluate(`(() => { const b = document.querySelector('${TRANSITION}'); return { text: b.textContent.trim(), disabled: b.disabled }; })()`);

async function openFormat(page) {
  if (!(await page.evaluate(`window.BeesonEditor.state('shell.format').checked`))) await page.evaluate(`window.BeesonEditor.exec('shell.format')`);
  await frames(page);
}

async function transitions(page) {
  await click(page, TRANSITION);
  await page.waitFor(`${ITEMS}.length > 0`);
  const labels = await menuLabels(page);
  await press(page, 'Escape');
  await page.waitFor(`${ITEMS}.length === 0`);
  return labels;
}

async function pickTransition(page, label) {
  await click(page, TRANSITION);
  await page.waitFor(`${ITEMS}.length > 0`);
  await click(page, await page.evaluate(`(() => { const r = ${ITEMS}.find((i) => i.querySelector('.label').textContent === ${js(label)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`));
  await page.evaluate('window.BeesonEditor.status()');
  await frames(page);
}

const LAYOUTS = 'test/pages/editor-layouts.html';
const PLATFORMS = ['mac', 'other'];
const SOURCE = readFileSync(LAYOUTS, 'utf8');
const NARROW = '<section class="narrow">';
const WIDE = '<section class="wide">';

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

async function reviewPage(platform, n, text = SOURCE, change = '') {
  await last?.close().catch(() => {});
  const page = await browser.newPage();
  last = page;
  await page.goto(`${server.origin}/${LAYOUTS}?edit&still&edit-platform=${platform}`);
  await page.waitFor(deckSettled);
  await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
  page.source = text;
  if (change) await page.evaluate(change);
  const status = await page.evaluate(`window.BeesonEditor.open(${JSON.stringify(text)})`);
  assert.deepEqual(status.problems, []);
  await page.evaluate(`Reveal.slide(${n})`);
  await frames(page);
  return page;
}

const exec = (page, id, arg) => page.evaluate(`window.BeesonEditor.exec(${JSON.stringify(id)}${arg ? `, ${JSON.stringify(arg)}` : ''})`);
const state = (page, id) => page.evaluate(`window.BeesonEditor.state(${JSON.stringify(id)})`);
const redo = (page) => page.evaluate('window.BeesonEditor.redo()');
const wait = (ms) => new Promise((done) => setTimeout(done, ms));

async function roundTrip(page, edits) {
  await byteExact(page, edits);
  await undo(page);
  await byteExact(page);
  await redo(page);
  await byteExact(page, edits);
}

let saves = 0;
async function saved(page) {
  const before = await render(page);
  const { text } = await saveAndReopen(page, `review-${++saves}.html`);
  assert.equal(text, before);
  page.source = text;
}

async function menuOf(page, name) {
  await click(page, await page.evaluate(`(() => {
    const t = [...document.querySelectorAll('.beeson-edit-header [aria-haspopup="menu"]')].find((b) => b.textContent === ${JSON.stringify(name)});
    const r = t.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`));
  await frames(page);
  return page.evaluate(`[...document.querySelectorAll('[role="menu"] .item')].map((i) => i.textContent.trim())`);
}

for (const platform of PLATFORMS) {
  test(`the Play menu contains Present and the presenter view, and Mod+Enter plays the saved deck in place at the current slide on ${platform}`, async () => {
    const page = await reviewPage(platform, 4);
    const titles = await page.evaluate(`[...document.querySelectorAll('.beeson-edit-menubar [aria-haspopup="menu"]')].map((b) => b.textContent)`);
    assert.deepEqual(titles.slice(-3), ['View', 'Play', 'Help']);
    const items = await menuOf(page, 'Play');
    for (const name of ['Present', 'Present from Start', 'Presenter View', 'Rehearse Timings', 'Clear Timings']) assert.ok(items.some((i) => i.startsWith(name)), `the Play menu does not have ${name}`);
    assert.ok(!(await menuOf(page, 'File')).some((i) => i.startsWith('Present')), 'Present is still in the File menu');
    await press(page, 'Escape');
    await page.evaluate(`window.open = (url) => { window.__opened = url; return null; }`);
    await press(page, 'Mod+Enter');
    await page.waitFor(`!!document.querySelector('.beeson-edit-show iframe')?.getAttribute('src')`);
    assert.ok((await page.evaluate(`document.querySelector('.beeson-edit-show iframe').getAttribute('src')`)).endsWith(`?still&edit-platform=${platform}&from-editor#/4`));
    assert.equal(await page.evaluate('window.__opened ?? null'), null);
    assert.equal(await page.evaluate(`!!document.querySelector('dialog.beeson-edit-presenter[open]')`), false);
    await page.waitFor(`(() => { const w = document.querySelector('.beeson-edit-show iframe').contentWindow; return !!w.Reveal?.isReady() && (w.MathJax?.startup?.promise?.then(() => true) ?? false); })()`);
    await press(page, 'Escape');
    await page.waitFor(`!document.querySelector('.beeson-edit-show')`);
    await press(page, 'Alt+Enter');
    await page.waitFor(`!!document.querySelector('dialog.beeson-edit-presenter[open]')`);
    assert.ok((await page.evaluate('window.__opened')).endsWith('#/4'));
    const text = await page.evaluate(`document.querySelector('dialog.beeson-edit-presenter').textContent`);
    assert.match(text, /Current: Slide 3 of 13/);
    assert.match(text, /A wide slide with a table and code|Next/);
    assert.equal(await page.evaluate(`document.querySelector('dialog.beeson-edit-presenter .count').textContent`), '3 / 13', 'the presenter view does not count the slides as the show does (#329)');
    await press(page, 'ArrowRight');
    await frames(page);
    assert.match(await page.evaluate(`document.querySelector('dialog.beeson-edit-presenter').textContent`), /Current: Slide 4 of 13/);
    await press(page, 'Escape');
    await page.waitFor(`!document.querySelector('dialog.beeson-edit-presenter[open]')`);
    await byteExact(page);
    assert.deepEqual(page.errors, []);
  });

  test(`a rehearsal writes data-timing on each slide shown, as one entry of the history, on ${platform}`, async () => {
    const page = await reviewPage(platform, 4);
    await page.evaluate(`(() => {
      window.__keys = [];
      window.addEventListener('keydown', (ev) => window.__keys.push({ key: ev.key, at: performance.now() }), true);
      window.__before = performance.now();
      window.BeesonEditor.exec('play.rehearse');
      window.__start = performance.now();
    })()`);
    await page.waitFor(`!!document.querySelector('dialog.beeson-edit-presenter[open].rehearse')`);
    await wait(1100);
    await press(page, 'ArrowRight');
    await wait(1100);
    await press(page, 'ArrowRight');
    await press(page, 'Escape');
    await page.waitFor(`!!document.querySelector('dialog.beeson-edit-presenter.asking')`);
    await press(page, 'Enter');
    await page.waitFor(`!document.querySelector('dialog.beeson-edit-presenter[open]')`);
    const times = await page.evaluate(`[4, 5].map((i) => document.querySelectorAll('.reveal .slides > section')[i].getAttribute('data-timing'))`);
    const [before, after, arrow, escape] = await page.evaluate(`[window.__before, window.__start, ...['ArrowRight', 'Escape'].map((key) => window.__keys.find((k) => k.key === key).at)]`);
    const ok = (t, lo, hi) => Number(t) >= seconds(lo - 50) && Number(t) <= seconds(hi + 50);
    assert.match(times[0] ?? '', /^\d+$/);
    assert.ok(ok(times[0], arrow - after, arrow - before), `slide 5 is shown for ${Math.round(arrow - after)} to ${Math.round(arrow - before)} ms, and its data-timing is ${times[0]}`);
    assert.match(times[1] ?? '', /^\d+$/);
    assert.ok(ok(times[1], escape - arrow, escape - arrow), `slide 6 is shown for ${Math.round(escape - arrow)} ms, and its data-timing is ${times[1]}`);
    const edits = [[NARROW, `<section class="narrow" data-timing="${times[0]}">`], [WIDE, `<section class="wide" data-timing="${times[1]}">`]];
    await roundTrip(page, edits);
    assert.equal((await state(page, 'play.clearTimings')).enabled, true);
    await saved(page);
    await exec(page, 'play.clearTimings');
    assert.ok(!(await render(page)).includes('data-timing'));
    await undo(page);
    await byteExact(page);
    assert.deepEqual(page.errors, []);
  });

  if (platform === 'other') test(`the transitions None and Fade are written as data-transition of the next slide on ${platform}`, async () => {
    const page = await reviewPage(platform, 4);
    assert.equal((await state(page, 'slide.transition.fade')).checked, true);
    await exec(page, 'slide.transition.none');
    assert.equal((await state(page, 'slide.transition.none')).checked, true);
    const none = [[WIDE, '<section class="wide" data-transition="none">']];
    await roundTrip(page, none);
    await exec(page, 'slide.transition.fade');
    await byteExact(page);
    await undo(page);
    await byteExact(page, none);
    await saved(page);
    await openFormat(page);
    assert.deepEqual(await transition(page), { text: 'None', disabled: false });
    assert.deepEqual(await transitions(page), ['✓ None', 'Fade', 'Magic Move', 'Push ←', 'Push ↑']);
    await pickTransition(page, 'Fade');
    await byteExact(page, [[none[0][1], WIDE]]);
    assert.deepEqual(await transition(page), { text: 'Fade', disabled: false });
    await undo(page);
    await byteExact(page);
    assert.deepEqual(await transition(page), { text: 'None', disabled: false });
    assert.deepEqual(page.errors, []);
  });

  if (platform === 'other') test(`Magic Move writes data-auto-animate and shared data-id on heading, text, list, and figure on ${platform}`, async () => {
    const page = await reviewPage(platform, 3);
    const count = await page.evaluate(`document.querySelectorAll('.reveal .slides > section').length`);
    await exec(page, 'slide.magicMove');
    await frames(page);
    assert.equal(await page.evaluate(`document.querySelectorAll('.reveal .slides > section').length`), count + 1);
    assert.equal(await page.evaluate('Reveal.getIndices().h'), 4, 'the copy is not shown');
    const text = await render(page);
    const occurrences = (s) => text.split(s).length - 1;
    const heading = '<h2 data-id="magic-1">Math, an ordered list, and a zone</h2>';
    assert.equal(occurrences(`<section data-auto-animate>\n  ${heading}`), 2);
    assert.equal(occurrences('<p data-id="magic-2">The lead-in of a display</p>'), 2);
    assert.equal(occurrences('data-id="magic-3"'), 2);
    assert.equal(occurrences('data-id="magic-4"'), 2);
    assert.equal(occurrences('<ol data-id="magic-5">'), 2);
    assert.equal(occurrences('<figure class="figure-box fragment" data-fragment-index="2" data-id="magic-6">'), 2);
    assert.doesNotMatch(text, /<li[^>]*data-id=/);
    assert.equal(await page.evaluate(`window.BeesonEditor.state('slide.transition.magic').checked`), false, 'the check is not on the copy');
    await page.evaluate('Reveal.slide(3)');
    await frames(page);
    assert.equal((await state(page, 'slide.transition.magic')).checked, true);
    await undo(page);
    await byteExact(page);
    await redo(page);
    assert.equal(await render(page), text);
    await saved(page);
    await exec(page, 'slide.transition.fade');
    const off = await render(page);
    assert.equal(off.split('data-auto-animate>\n  <h2 data-id="magic-1">').length - 1, 0);
    assert.equal(off.split(heading).length - 1, 2);
    assert.deepEqual(page.errors, []);
  });

  if (platform === 'other') test(`the Slide Sorter groups the slides under the section slides, and a drag moves a slide on ${platform}`, async () => {
    const page = await reviewPage(platform, 4);
    await exec(page, 'view.lightTable');
    await frames(page);
    const heads = await page.evaluate(`[...document.querySelectorAll('.beeson-edit-sorter .head > .name')].map((h) => h.textContent)`);
    assert.deepEqual(heads, ['Opening', 'Content', 'Appendix']);
    const tile = (n) => `.beeson-edit-sorter .tile[aria-label^="Slide ${n}:"]`;
    assert.equal(await page.evaluate(`document.querySelector('${tile(5)}').getAttribute('aria-selected')`), 'true');
    assert.equal(await page.evaluate(`document.activeElement === document.querySelector('${tile(5)}')`), true);
    await press(page, 'ArrowRight');
    await frames(page);
    assert.equal(await page.evaluate('Reveal.getIndices().h'), 5);
    await press(page, 'ArrowLeft');
    await frames(page);
    const from = await page.evaluate(`(() => { const r = document.querySelector('${tile(5)} .frame').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    const to = await page.evaluate(`(() => { const r = document.querySelector('${tile(7)} .frame').getBoundingClientRect(); return { x: r.left + r.width * 0.8, y: r.top + r.height / 2 }; })()`);
    await drag(page, from, { dx: to.x - from.x, dy: to.y - from.y });
    await page.waitFor(`document.querySelectorAll('.reveal .slides > section')[6].matches('.narrow')`);
    const moved = await render(page);
    assert.ok(moved.indexOf(WIDE) < moved.indexOf(NARROW));
    await undo(page);
    await byteExact(page);
    await redo(page);
    assert.equal(await render(page), moved);
    await saved(page);
    await page.evaluate(`document.querySelector('${tile(3)}').focus()`);
    await press(page, 'Enter');
    await frames(page);
    assert.equal(await page.evaluate(`document.querySelector('.beeson-edit-sorter').hidden`), true);
    assert.equal(await page.evaluate('Reveal.getIndices().h'), 2);
    assert.deepEqual(page.errors, []);
  });
}

describe('Present in place over the editor', () => {
  const PLATFORMS = ['mac', 'other'];
  const PRESENT = 'test/pages/editor-present.html';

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
  let saves = 0;

  async function load(t, platform, { deck = 'test-deck.html', n = 0, mode = 'light', width = 1600, height = 1000 } = {}) {
    const page = await browser.newPage({ width, height });
    t.after(() => page.close().catch(() => {}));
    await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: mode }] });
    const url = `${server.origin}/${deck}?edit&still&theme=${mode}&edit-platform=${platform}`;
    await page.send('Storage.clearDataForOrigin', { origin: server.origin, storageTypes: 'local_storage' });
    await page.goto(url);
    await page.waitFor(deckSettled);
    await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
    page.source = readFileSync(deck, 'utf8');
    const s = await page.evaluate(`window.BeesonEditor.open(${js(page.source)})`);
    assert.deepEqual(s.problems, []);
    if (n) await page.evaluate(`Reveal.slide(${n})`);
    await page.evaluate(`(() => { const real = window.open; window.__shows = []; window.open = function (...a) { const w = real.apply(window, a); window.__shows.push(w); return w; }; return true; })()`);
    await frames(page);
    return page;
  }

  async function roundTrip(page, undos = 1) {
    const edited = await render(page);
    assert.notEqual(edited, page.source, 'the action does not change the file');
    for (let i = 0; i < undos; i++) await page.evaluate('window.BeesonEditor.undo()');
    await byteExact(page);
    for (let i = 0; i < undos; i++) await page.evaluate('window.BeesonEditor.redo()');
    assert.equal(await render(page), edited);
    const { text } = await saveAndReopen(page, `r9-8-${++saves}.html`);
    assert.equal(text, edited);
    assert.deepEqual(page.errors, []);
    page.source = text;
    return edited;
  }

  const SHOW = `(document.querySelector('.beeson-edit-show iframe.finished')?.contentWindow ?? window.__shows?.at(-1))`;
  const showReady = `(() => { try { const w = ${SHOW}; if (!w?.Reveal?.isReady()) return false; return !w.MathJax || (w.MathJax.startup?.promise?.then(() => true) ?? false); } catch { return false; } })()`;
  const showHeading = (page) => page.evaluate(`${SHOW}.Reveal.getCurrentSlide().querySelector('h1, h2').textContent.trim()`);
  const editorHeading = (page) => page.evaluate(`Reveal.getCurrentSlide().querySelector('h1, h2').textContent.trim()`);

  const stageGone = `!document.querySelector('.beeson-edit-show')`;

  for (const platform of ['other']) {
    test(`Present plays the show in place over the whole screen, and Esc ends it at the slide shown last (${platform})`, async (t) => {
      const page = await load(t, platform, { n: 2 });
      await press(page, 'Mod+Enter');
      await page.waitFor(showReady, 20000);
      assert.equal(await page.evaluate('window.__shows.length'), 0, 'Present opens the show in a new tab');
      assert.equal(await page.evaluate(`document.fullscreenElement?.className ?? null`), 'beeson-edit-show', 'the show is not full screen');
      assert.equal(await showHeading(page), 'Show your steps one at a time');
      assert.equal(await page.evaluate(`!!${SHOW}.BeesonEditor || !!${SHOW}.document.querySelector('script[src$="editor.js"]')`), false, 'the editor is loaded in the show');
      await press(page, 'ArrowRight');
      await page.waitFor(`${SHOW}.Reveal.getIndices().f === 0`);
      await page.evaluate(`${SHOW}.Reveal.slide(6), true`);
      await sleep(300);
      await press(page, 'Escape');
      await page.waitFor(stageGone);
      assert.equal(await page.evaluate('document.fullscreenElement'), null);
      assert.equal(await editorHeading(page), 'Chapter two', 'the editor is not at the slide shown last');
      await byteExact(page);
      assert.deepEqual(page.errors, []);
    });

    test(`a show that the browser does not take into full screen fills the window, and Esc ends it (${platform})`, async (t) => {
      const page = await load(t, platform, { deck: PRESENT, n: 2 });
      await page.evaluate(`Element.prototype.requestFullscreen = function () { return Promise.reject(new TypeError('refused')); }, true`);
      await press(page, 'Mod+Enter');
      await page.waitFor(showReady, 20000);
      const box = await page.evaluate(`(() => { const r = document.querySelector('.beeson-edit-show iframe').getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; })()`);
      assert.deepEqual(box, [0, 0, 1600, 1000], 'the show does not fill the window');
      await page.evaluate(`${SHOW}.Reveal.slide(9), true`);
      await sleep(300);
      await press(page, 'Escape');
      await page.waitFor(stageGone);
      assert.equal(await editorHeading(page), 'Five');
      await byteExact(page);
      assert.deepEqual(page.errors, []);
    });

    test(`Present with unsaved changes asks first, and the saved file is then played in place over the whole screen (${platform})`, async (t) => {
      const page = await load(t, platform, { n: 2 });
      await page.evaluate(`window.BeesonEditor.exec('slide.hide')`);
      await press(page, 'Mod+Enter');
      await page.waitFor(`[...document.querySelectorAll('dialog[open] button')].some((b) => b.textContent === 'Discard changes')`);
      const at = await page.evaluate(`(() => { const r = [...document.querySelectorAll('dialog[open] button')].find((b) => b.textContent === 'Discard changes').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
      await clickText(page, at);
      await page.waitFor(showReady, 20000);
      assert.equal(await page.evaluate('window.__shows.length'), 0, 'Present opens the show in a new tab');
      assert.equal(await page.evaluate(`document.fullscreenElement?.className ?? null`), 'beeson-edit-show', 'the show is not full screen');
      assert.equal(await showHeading(page), 'Show your steps one at a time');
      await press(page, 'Escape');
      await page.waitFor(stageGone);
      assert.equal(await page.evaluate('window.BeesonEditor.status().dirty'), false);
      assert.equal(await page.evaluate(`document.querySelector('.reveal .slides [data-visibility="hidden"]')`), null);
      assert.deepEqual(page.errors, []);
    });
  }

  const inShow = (expression) => `(() => { const w = ${SHOW}; return ${expression}; })()`;
  const stageUp = `!!document.querySelector('.beeson-edit-show')`;
  async function present(t, platform, options) {
    const page = await load(t, platform, { n: 2, ...options });
    await press(page, 'Mod+Enter');
    await page.waitFor(showReady, 20000);
    await sleep(300);
    return page;
  }

  for (const platform of ['other']) {
    test(`in the show in place, s opens the speaker view with the notes, and the show goes on (${platform})`, async (t) => {
      const page = await present(t, platform);
      await page.evaluate(inShow(`(() => { const real = w.open; w.open = function (...a) { const v = real.apply(w, a); w.__speaker = v; return v; }; return true; })()`));
      await press(page, 's');
      await sleep(1000);
      assert.ok(await page.evaluate(stageUp), 'the speaker view ends the show');
      await page.waitFor(inShow(`/A new element is faded in/.test(w.__speaker?.document.querySelector('.speaker-controls-notes .value')?.textContent ?? '')`), 60000);
      await press(page, 'ArrowRight');
      await page.waitFor(`${SHOW}.Reveal.getIndices().f === 0`, 3000);
      await page.evaluate(inShow('(w.__speaker.close(), true)'));
      await press(page, 'Escape');
      await page.waitFor(stageGone);
      assert.equal(await editorHeading(page), 'Show your steps one at a time');
      assert.deepEqual(page.errors, []);
    });

  }

  const VIEW = `(() => {
  const d = document.querySelector('dialog.beeson-edit-presenter');
  const m = /Step (\\d+) of (\\d+)/.exec(d.textContent);
  const clone = d.querySelector('.shot.current .pic').shadowRoot.querySelector('.slides > section');
  const heading = (s) => s.querySelector('h1, h2')?.textContent;
  const at = [...document.querySelectorAll('.reveal .slides > section')].findIndex((s) => heading(s) === heading(clone)) + 1;
  const opacity = [...clone.querySelectorAll('.fragment')].map((f) => (getComputedStyle(f).visibility === 'hidden' ? 0 : Number(getComputedStyle(f).opacity)));
  return { at, step: m ? Number(m[1]) : 0, n: m ? Number(m[2]) : 0, opacity };
})()`;
  const TAB = `window.__shows.at(-1)`;

  for (const platform of ['other']) {
    test(`the presenter view counts and displays the steps of each slide as the show plays them, the restore step included (${platform})`, async (t) => {
      const page = await load(t, platform, { n: 2 });
      await press(page, 'Alt+Enter');
      await page.waitFor(`!!document.querySelector('dialog.beeson-edit-presenter[open]') && !!${TAB}?.Reveal?.isReady()`, 20000);
      await sleep(300);
      let view = await page.evaluate(VIEW);
      assert.deepEqual([view.at, view.step, view.n], [3, 0, 4], 'the view does not count the restore step of slide 3');
      await press(page, 'ArrowRight');
      await press(page, 'ArrowRight');
      view = await page.evaluate(VIEW);
      assert.deepEqual(view.opacity, [0.45, 1, 0], 'the view does not dim the earlier step of slide 3 as the show does');
      await press(page, 'ArrowRight');
      await press(page, 'ArrowRight');
      view = await page.evaluate(VIEW);
      assert.deepEqual(view.opacity, [1, 1, 1], 'the restore step of slide 3 does not show every step at full opacity');
      assert.deepEqual(await page.evaluate(`${TAB}.Reveal.getIndices()`), { h: 2, v: 0, f: 3 }, 'the show does not play the restore step of slide 3');
      for (let i = 0; i < 60 && !(await page.evaluate(`/End of the show/.test(document.querySelector('dialog.beeson-edit-presenter').textContent)`)); i++) {
        await press(page, 'ArrowRight');
        view = await page.evaluate(VIEW);
        const show = await page.evaluate(`${TAB}.Reveal.getIndices()`);
        assert.deepEqual([show.h, show.f ?? -1], [view.at - 1, view.step - 1], `the show is not at slide ${view.at}, step ${view.step} of the view`);
        const steps = await page.evaluate(`new Set([...${TAB}.Reveal.getCurrentSlide().querySelectorAll('.fragment')].map((f) => f.dataset.fragmentIndex)).size`);
        assert.equal(view.n, steps, `the view counts ${view.n} steps on slide ${view.at}, and the show ${steps}`);
      }
      await page.evaluate(`${TAB}.Reveal.slide(2, 0, -1), true`);
      await sleep(600);
      for (let k = 1; k <= 4; k++) {
        await page.evaluate(`${TAB}.Reveal.next(), true`);
        await page.waitFor(`(() => { const v = ${VIEW}; return v.at === 3 && v.step === ${k}; })()`, 5000).catch(() => {});
        view = await page.evaluate(VIEW);
        assert.deepEqual([view.at, view.step, view.n], [3, k, 4], `the view does not follow step ${k} of the show`);
      }
      await press(page, 'Escape');
      await page.waitFor(`!document.querySelector('dialog.beeson-edit-presenter[open]')`);
      await page.evaluate(`${TAB}.close(), true`);
      await byteExact(page);
      assert.deepEqual(page.errors, []);
    });
  }


  const SELECTED_ROWS = `[...document.querySelectorAll('.beeson-edit-side .rows .row.selected')].map((r) => r.title.slice(0, 15))`;
  const openSteps = async (page) => {
    if (!(await page.evaluate(`window.BeesonEditor.state('view.steps').checked`))) await page.evaluate(`window.BeesonEditor.exec('view.steps')`);
    await frames(page);
  };
  const [HEADING, PARA, LAST] = ['Show your steps', 'Design the comp', 'When exporting '];
  for (const platform of PLATFORMS) {
    if (platform === 'other') test(`the menu of a selected row gives every selected element one step together, as one entry of the history (${platform})`, async (t) => {
      const page = await load(t, platform, { n: 2 });
      await openSteps(page);
      await clickText(page, '.reveal section.present > p');
      await press(page, 'Escape');
      await click(page, '.reveal section.present > h2', { modifiers: 'Shift' });
      await frames(page);
      assert.deepEqual(await page.evaluate(SELECTED_ROWS), [HEADING, PARA]);
      await rowMenu(page, PARA);
      assert.deepEqual(await page.evaluate(SELECTED_ROWS), [HEADING, PARA], 'the menu selects its row alone');
      await press(page, 'Escape');
      await pickStep(page, PARA, 'Step', 'New Step');
      const rows = await stepRows(page);
      const steps = [HEADING, PARA, LAST].map((text) => rows.find((r) => r.text.startsWith(text)).step);
      assert.equal(steps[0], steps[1], 'the two elements are not given one step');
      assert.equal(Number(steps[0]), Number(steps[2]) + 1, 'the step is not new at the end');
      await roundTrip(page, 1);
    });
  }

});

