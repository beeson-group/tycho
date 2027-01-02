import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { deckSettled, launch, printView } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { byteExact, click, clickText, frames, press, render, saveAndReopen, state, type } from './helpers/editor.mjs';

describe('a formula as an object with its menu', () => {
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
  let saves = 0;

  async function load(t, platform, { n = 0, edit = true } = {}) {
    const page = await browser.newPage({ width: 1600, height: 1000 });
    t.after(() => page.close().catch(() => {}));
    const url = `${server.origin}/test-deck.html?${edit ? 'edit&' : ''}still&theme=light&edit-platform=${platform}`;
    await page.send('Storage.clearDataForOrigin', { origin: server.origin, storageTypes: 'local_storage' });
    await page.goto(url);
    await page.waitFor(deckSettled);
    if (edit) {
      await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
      page.source = readFileSync('test-deck.html', 'utf8');
      const s = await page.evaluate(`window.BeesonEditor.open(${js(page.source)})`);
      assert.deepEqual(s.problems, []);
    }
    if (n) await page.evaluate(`Reveal.slide(${n})`);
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
    const { text } = await saveAndReopen(page, `r9-4-${++saves}.html`);
    assert.equal(text, edited);
    assert.deepEqual(page.errors, []);
    page.source = text;
    return edited;
  }

  const selected = (page) => page.evaluate(`window.BeesonEditor.selection().map((e) => e.localName + (e.getAttribute('class') ? '.' + e.getAttribute('class').split(' ')[0] : ''))`);

  const styleOf = (page, sel) => page.evaluate(`document.querySelector(${js(sel)}).getAttribute('style')`);
  const sheetOpen = (page) => page.evaluate(`!!document.querySelector('.beeson-math')`);

  const framed = (page) => page.evaluate(`document.querySelectorAll('.beeson-frame.selected:not([hidden])').length`);

  for (const platform of ['other']) {
    test(`Esc from the sheet of a display selects it as an object for Delete and the arrow keys (${platform})`, async (t) => {
      const page = await load(t, platform, { n: 3 });
      const math = '.reveal section.present div.math';
      for (const how of ['the key', 'Cancel']) {
        await clickText(page, math);
        await page.waitFor(`!!document.querySelector('.beeson-math')`);
        assert.equal(await sheetOpen(page), true, 'a click on a formula does not open its sheet');
        if (how === 'Cancel') await click(page, '.beeson-math button:not(.primary)');
        else await press(page, 'Escape');
        await frames(page);
        assert.equal(await sheetOpen(page), false);
        assert.deepEqual(await selected(page), ['div.math'], `the formula is not selected after ${how}`);
        assert.equal(await framed(page), 1);
        await press(page, 'ArrowRight');
        await frames(page);
        assert.match((await styleOf(page, math)) ?? '', /translate/, `an arrow key after ${how} does not nudge the formula`);
        await roundTrip(page);
        await clickText(page, math);
        await page.waitFor(`!!document.querySelector('.beeson-math')`);
        await press(page, 'Escape');
        await frames(page);
        await press(page, 'Escape');
        await frames(page);
        assert.deepEqual(await selected(page), [], `a second Esc after ${how} does not clear the selection`);
        assert.equal(await framed(page), 0);
        assert.equal(await page.evaluate(`document.activeElement.closest('mjx-container') === null`), true, 'the formula keeps the focus after the selection is cleared');
      }
      await clickText(page, math);
      await page.waitFor(`!!document.querySelector('.beeson-math')`);
      await press(page, 'Escape');
      await frames(page);
      await press(page, 'Backspace');
      await frames(page);
      assert.equal(await page.evaluate(`document.querySelectorAll(${js(math)}).length`), 0, 'Backspace does not delete the formula');
      await roundTrip(page);
    });

  }


});

describe('the TeX popover by the keyboard', () => {
  const OUTLINE = 'test/pages/editor-outline.html';
  const LAYOUTS = 'test/pages/editor-layouts.html';
  const MATH = 3;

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
  const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
  const undo = (page) => page.evaluate('Promise.resolve(window.BeesonEditor.undo()).then(() => true)');
  const redo = (page) => page.evaluate('Promise.resolve(window.BeesonEditor.redo()).then(() => true)');
  const selected = (page) => page.evaluate(`window.BeesonEditor.selection().map((el) => el.matches('div.math') ? 'math' : el.localName)`);

  async function load(t, platform, { deck = OUTLINE, n = 0, size = { width: 1600, height: 1000 } } = {}) {
    const page = await browser.newPage(size);
    t.after(() => page.close().catch(() => {}));
    await page.goto(`${server.origin}/theme/beeson.css`);
    await page.evaluate('localStorage.clear()');
    await page.goto(`${server.origin}/${deck}?edit&still&edit-platform=${platform}`);
    await page.waitFor(deckSettled);
    await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
    page.source = readFileSync(deck, 'utf8');
    const s = await page.evaluate(`window.BeesonEditor.open(${js(page.source)})`);
    assert.deepEqual(s.problems, []);
    await page.evaluate(`Reveal.slide(${n})`);
    await frames(page);
    return page;
  }

  async function checkEdit(page, before, edited, name) {
    assert.equal(await render(page), edited);
    await undo(page);
    assert.equal(await render(page), before);
    await redo(page);
    assert.equal(await render(page), edited);
    const { text } = await saveAndReopen(page, name);
    assert.equal(text, edited);
  }

  const SHEET = '.beeson-math';
  const focused = (page) => page.evaluate(`(() => { const a = document.activeElement; return a?.matches('textarea, .cm-content') ? 'field' : a?.localName === 'button' ? a.textContent : a?.localName ?? null; })()`);
  const typeset = (page) => page.waitFor(`(() => { const b = document.querySelector('${SHEET} button.primary'); return !!b && !b.disabled; })()`);

  async function tabTo(page, stop) {
    for (let i = 0; i < 6 && (await focused(page)) !== stop; i++) await press(page, 'Tab');
    assert.equal(await focused(page), stop, `Tab does not reach ${stop}`);
  }

  async function enter(page) {
    const base = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 };
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', ...base, text: '\r', unmodifiedText: '\r' });
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  }

  const TEX = String.raw`\[\ddot x - \class{coriolis}{2\dot y} = -\frac{\partial \tilde U}{\partial x},\]`;
  const LIVE_MATH = '.reveal section.present div.math mjx-container';

  async function openTex(page) {
    await click(page, LIVE_MATH, { count: 2 });
    await page.waitFor(`!!document.querySelector(${js(SHEET)}) && !!document.querySelector('${SHEET} .preview mjx-container')`);
    await frames(page);
  }

  for (const platform of ['other']) {
    test(`Return on Apply of the TeX popover applies the TeX, and the formula is then selected for the keys of the editor (${platform})`, async (t) => {
      const page = await load(t, platform, { deck: LAYOUTS, n: MATH });
      await openTex(page);
      await page.evaluate(`document.querySelector('${SHEET} textarea').select()`);
      await type(page, String.raw`\ddot x = 0,`);
      await sleep(300);
      await typeset(page);
      await tabTo(page, 'Apply');
      await enter(page);
      await page.waitFor(`!document.querySelector(${js(SHEET)})`);
      await frames(page);
      const applied = page.source.replace(TEX, () => String.raw`\[\ddot x = 0,\]`);
      assert.equal(await render(page), applied, 'Return on Apply does not apply the TeX');
      assert.deepEqual(await selected(page), ['math'], 'the formula is not selected after the popover closes');
      await press(page, 'ArrowRight');
      await sleep(1100);
      const nudged = await render(page);
      assert.match(nudged, /<div class="math fragment" data-fragment-index="1" data-keep style="translate: [^"]+">/, 'the arrow key does not nudge the formula');
      await checkEdit(page, applied, nudged, `r11-4-nudge-${platform}.html`);
      await page.evaluate(`Reveal.slide(${MATH})`);
      await frames(page);
      await openTex(page);
      await press(page, 'Escape');
      await frames(page);
      await press(page, 'Delete');
      await frames(page);
      const removed = await render(page);
      assert.ok(!removed.includes(String.raw`\ddot x = 0,`), 'Delete does not remove the formula after the popover closes');
      await checkEdit(page, nudged, removed, `r11-4-delete-${platform}.html`);
      assert.deepEqual(page.errors, []);
    });

  }

});

describe('a formula sheet replaced by another', () => {
  const PLATFORMS = ['mac', 'other'];
  const SLIDE = '.reveal .slides > section.present';
  const DECK = 'test/pages/editor-r29-1.html';
  const SOURCE = readFileSync(DECK, 'utf8');
  const [FORMULA, BREAKS] = [0, 1];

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
  const sleep = (ms) => new Promise((d) => setTimeout(d, ms));
  const undo = (page) => page.evaluate('Promise.resolve(window.BeesonEditor.undo()).then(() => true)');
  const redo = (page) => page.evaluate('Promise.resolve(window.BeesonEditor.redo()).then(() => true)');
  const status = (page) => page.evaluate('window.BeesonEditor.status()');

  async function load(t, platform, n) {
    const page = await browser.newPage({ width: 1600, height: 1000 });
    t.after(() => page.close().catch(() => {}));
    const url = `${server.origin}/${DECK}?edit&still&edit-platform=${platform}`;
    await page.send('Storage.clearDataForOrigin', { origin: server.origin, storageTypes: 'local_storage' });
    await page.goto(url);
    await page.waitFor(deckSettled);
    await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
    page.source = SOURCE;
    assert.deepEqual((await page.evaluate(`window.BeesonEditor.open(${js(SOURCE)})`)).problems, []);
    await page.evaluate(`Reveal.slide(${n})`);
    await sleep(150);
    return page;
  }

  const changed = (text, file) => {
    const was = file.split('\n');
    return text.split('\n').filter((l, i) => l !== was[i]).join('\n');
  };

  async function formulaKey(page, platform) {
    if (platform === 'mac') return press(page, 'Mod+Alt+E');
    const base = { key: '=', code: 'Equal', windowsVirtualKeyCode: 187, modifiers: 1 };
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', ...base, text: '=', unmodifiedText: '=' });
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  }

  async function clickAway(page) {
    const at = await page.evaluate(`(() => { const r = document.querySelector(${js(SLIDE)}).getBoundingClientRect(); return { x: r.left + 40, y: r.bottom - 30 }; })()`);
    await clickText(page, at);
    await frames(page);
  }

  const ROUTES = [
    ['a new text box', async (page) => {
      await click(page, '.beeson-edit-top [data-command="insert.text"]');
      await frames(page);
      assert.equal(await page.evaluate(`!!document.querySelector(${js(`${SLIDE} .beeson-pending`)})`), true, 'the box is not drawn');
    }, `${SLIDE} .beeson-pending`, true],
    ['the empty words of a shape', async (page) => {
      await clickText(page, `${SLIDE} > .shape`);
      await frames(page);
      await press(page, 'Enter');
      await frames(page);
      assert.equal(await page.evaluate(`!!document.activeElement?.matches(${js(`${SLIDE} > .shape > p`)})`), true, 'the caret is not in the words of the shape');
    }, `${SLIDE} > .shape > p[data-generated]`, false],
  ];

  for (const platform of PLATFORMS) {
    for (const [name, open, left, kept] of ROUTES) {
      test(`1: the sheet of a formula in ${name} replaced by the sheet of another formula ${kept ? 'keeps it empty' : 'drops it, and the file and the history are kept'} (${platform})`, async (t) => {
        const page = await load(t, platform, FORMULA);
        const label = (await state(page, 'edit.undo')).label;
        await open(page);
        await formulaKey(page, platform);
        await page.waitFor(`!!document.querySelector('.beeson-math textarea')`);
        await type(page, 'x^2');
        await sleep(300);
        await clickText(page, `${SLIDE} > p mjx-container`);
        await sleep(400);
        assert.equal(await page.evaluate(`document.querySelector('.beeson-math .title')?.textContent ?? null`), 'Edit Formula', 'the sheet of the formula of the slide is not open');
        assert.equal(await page.evaluate(`document.querySelector('.beeson-math textarea').value`), 'a', 'the sheet does not hold the TeX of the formula of the slide');
        assert.equal(await page.evaluate(`document.querySelector(${js(left)})?.outerHTML ?? null`), null, 'the box is left when its sheet is replaced');
        for (const k of [1, 2]) {
          await clickAway(page);
          assert.equal(await page.evaluate(`!!document.querySelector('.beeson-math')`), false, 'the sheet is still open');
          assert.equal(await page.evaluate(`document.querySelector(${js(left)})?.outerHTML ?? null`), null, `the box is left after click away ${k}`);
          if (kept) {
            assert.equal((await render(page)).match(/<p( [^>]*)?><\/p>/g)?.length, 1, 'the empty box is not written as an empty paragraph');
            assert.equal((await state(page, 'edit.undo')).label, 'Undo Insert Text Box');
          } else {
            assert.equal(await render(page), page.source, 'the file is changed');
            assert.equal((await state(page, 'edit.undo')).label, label, 'the history has an entry');
            assert.equal((await status(page)).dirty, false, 'the editor reports unsaved changes');
          }
        }
        assert.deepEqual(page.errors, []);
      });
    }
  }

  let saves = 0;
  async function show(t, text, n, query = '') {
    const file = `test/pages/editor-r29-1-${process.pid}-${++saves}.html`;
    writeFileSync(file, text);
    t.after(() => rmSync(file, { force: true }));
    const page = await browser.newPage({ width: 1600, height: 900 });
    t.after(() => page.close().catch(() => {}));
    if (query === '?print-pdf') {
      await printView(page, `${server.origin}/${file}${query}`);
      return page;
    }
    await page.goto(`${server.origin}/${file}${query}#/${n}`);
    await page.waitFor(deckSettled);
    await sleep(200);
    return page;
  }

  const textElementOf = (selector, needle) => `[...document.querySelectorAll(${js(selector)})].find((el) => el.getBoundingClientRect().width && el.textContent.includes(${js(needle)}))`;

  async function erase(page, selector, needle, count) {
    const at = await page.evaluate(`(() => { const r = ${textElementOf(selector, needle)}.getBoundingClientRect(); return { x: r.right - 4, y: r.bottom - 12 }; })()`);
    await clickText(page, at);
    await frames(page);
    await page.evaluate(`(() => { const el = ${textElementOf(selector, needle)}; const r = document.createRange(); r.selectNodeContents(el); r.collapse(false); getSelection().removeAllRanges(); getSelection().addRange(r); })()`);
    await press(page, 'Backspace', { count });
    await press(page, 'Escape');
    await frames(page);
  }

  const marks = (root) => `[...${root}.querySelectorAll('li, p')].map((el) => [el.localName, el.innerHTML, el.localName === 'li' ? getComputedStyle(el, '::before').content : '', Math.round(el.getBoundingClientRect().height) > 0])`;

  for (const platform of ['other']) {
    test(`2: an item and a paragraph with a line break, emptied in the editor, are saved empty (${platform})`, async (t) => {
      const page = await load(t, platform, BREAKS);
      await erase(page, `${SLIDE} li`, 'First line', 'First line'.length + 1 + 'second line'.length);
      await erase(page, `${SLIDE} li`, 'Words', ' here'.length);
      await erase(page, `${SLIDE} > p`, 'Para one', 'Para one'.length + 1 + 'Para two'.length);
      const edited = await render(page);
      assert.equal(changed(edited, page.source), '    <li></li>\n    <li>Words<br>kept</li>\n  <p></p>', 'the emptied blocks are not saved empty');
      for (let i = 0; i < 3; i++) await undo(page);
      assert.equal(await render(page), page.source, 'three undos do not give the file back');
      for (let i = 0; i < 3; i++) await redo(page);
      assert.equal(await render(page), edited, 'three redos do not write the edits again');
      const { text } = await saveAndReopen(page, 'r29-1-breaks.html');
      assert.equal(text, edited);
      assert.deepEqual(page.errors, []);
      const expected = [['li', '', 'none', true], ['li', 'Keep', '""', true], ['li', 'Words<br>kept', '""', true], ['p', '', '', true], ['p', 'Tail', '', true]];
      const shown = await show(t, edited, BREAKS);
      assert.deepEqual(await shown.evaluate(marks(`document.querySelector(${js(SLIDE)})`)), expected, 'the show draws the emptied item with its dash');
      assert.deepEqual(shown.errors, []);
      const print = await show(t, edited, BREAKS, '?print-pdf');
      const pages = await print.evaluate(`[...document.querySelectorAll('.pdf-page section')].filter((s) => s.querySelector('h2')?.textContent === 'Breaks').map((s) => ${marks('s')})`);
      assert.ok(pages.length >= 1, 'the print view does not have the slide Breaks');
      for (const p of pages) assert.deepEqual(p, expected, 'the print view draws the emptied item with its dash');
    });
  }
});

