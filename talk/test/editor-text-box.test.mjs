import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { readFileSync } from 'node:fs';
import { deckSettled, launch } from '../scripts/chrome.mjs';
import { byteExact, click, editorPage, frames, press, render, type } from './helpers/editor.mjs';
import { serve } from '../scripts/webdriver.mjs';

const DECK = 'test/pages/editor-layouts.html';
const TEXT = 2;

let browser;
before(async () => {
  browser = await launch();
});
after(async () => {
  await browser?.close();
});

const js = (v) => JSON.stringify(v);
const settle = (page) => page.evaluate('new Promise((d) => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(() => d(true)))))');
const exec = (page, id) => page.evaluate(`Promise.resolve(window.BeesonEditor.exec(${js(id)})).then(() => true)`);
const PENDING = `document.querySelector('.reveal section.present .beeson-pending')`;
const emptyParagraphs = (text) => text.match(/<p( [^>]*)?><\/p>/g) ?? [];

async function load(t) {
  const page = await editorPage(browser, { deck: DECK, page: { width: 1600, height: 1000 }, clear: true });
  t.after(() => page.close().catch(() => {}));
  await page.evaluate(`Reveal.slide(${TEXT})`);
  await frames(page);
  return page;
}

test('a new text box left without text by Esc is kept as an empty paragraph, and its undo takes it off', async (t) => {
  const page = await load(t);
  await exec(page, 'insert.text');
  await frames(page);
  assert.equal(await page.evaluate(`${PENDING} === document.activeElement`), true, 'the caret is not in the new box');
  await press(page, 'Escape');
  await settle(page);
  const text = await render(page);
  assert.equal(emptyParagraphs(text).length, 1, 'the empty box is not written into the file');
  assert.equal(await page.evaluate(`document.querySelectorAll('.reveal section.present p:empty').length`), 1, 'the empty box is not on the slide');
  assert.equal(await page.evaluate(`window.BeesonEditor.state('edit.undo').label`), 'Undo Insert Text Box');
  await page.evaluate('window.BeesonEditor.undo()');
  await settle(page);
  assert.equal(await render(page), page.source, 'the undo does not take the empty box off');
});

test('a new text box left without text by a click on the canvas is kept, and is typed into later', async (t) => {
  const page = await load(t);
  await exec(page, 'insert.text');
  await frames(page);
  const at = await page.evaluate(`(() => { const r = document.querySelector('.reveal section.present').getBoundingClientRect(); return { x: r.left - 20, y: r.top + r.height / 2 }; })()`);
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: at.x, y: at.y, button: 'left', buttons: 1, clickCount: 1 });
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: at.x, y: at.y, button: 'left', clickCount: 1 });
  await settle(page);
  assert.equal(emptyParagraphs(await render(page)).length, 1, 'the empty box is not written into the file');
  await page.evaluate(`document.querySelector('.reveal section.present p:empty').focus()`);
  await press(page, 'x');
  await settle(page);
  assert.equal(emptyParagraphs(await render(page)).length, 0);
  assert.match(await render(page), /<p( [^>]*)?>x<\/p>/, 'the text typed later is not written into the box');
});

describe('the first letter undone and a first Paste', () => {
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
  const undo = (page) => press(page, 'Mod+Z').then(() => settle(page));
  const redo = (page) => press(page, 'Mod+Shift+Z').then(() => settle(page));

  async function load(t, platform, n = 0, deck = 'test-deck.html') {
    const text = readFileSync(deck, 'utf8');
    const page = await browser.newPage({ width: 1600, height: 1000 });
    t.after(() => page.close().catch(() => {}));
    const url = `${server.origin}/${deck}?edit&still&theme=light&edit-platform=${platform}`;
    await page.send('Storage.clearDataForOrigin', { origin: server.origin, storageTypes: 'local_storage' });
    await page.goto(url);
    await page.waitFor(deckSettled);
    await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
    page.source = text;
    const s = await page.evaluate(`window.BeesonEditor.open(${js(text)})`);
    assert.deepEqual(s.problems, []);
    if (n) await page.evaluate(`Reveal.slide(${n})`);
    await frames(page);
    return page;
  }

  const BOX = (mark) => `(() => {
  const s = Reveal.getCurrentSlide();
  const p = s.querySelector('p.beeson-pending') ?? [...s.querySelectorAll('p')].find((e) => e.textContent.startsWith(${js(mark)}));
  if (!p) return null;
  const r = p.getBoundingClientRect();
  const a = getSelection().anchorNode;
  return { text: p.textContent, left: r.left, top: r.top, pending: p.classList.contains('beeson-pending'), focused: document.activeElement === p, caret: !!a && p.contains(a) && getSelection().isCollapsed };
})()`;
  const boxOf = (page, mark) => page.evaluate(BOX(mark));
  const labels = (page) => page.evaluate(`({ undo: window.BeesonEditor.state('edit.undo').label, redo: window.BeesonEditor.state('edit.redo').label })`);
  const near = (a, b, tol = 0.6) => Math.abs(a - b) <= tol;
  const kept = (a, b, what) => assert.ok(a && b && near(a.left, b.left) && near(a.top, b.top), `${what} moves the text box from ${js(a)} to ${js(b)}`);

  async function newBox(page) {
    await click(page, '.beeson-edit-top [data-command="insert.text"]');
    await settle(page);
    const empty = await boxOf(page, '\u0000');
    assert.equal(empty?.pending, true, 'Text does not add an empty text box');
    return empty;
  }

  for (const platform of ['other']) {
    test(`an undo of the first letter of a new text box leaves the empty box with the caret (${platform})`, async (t) => {
      for (const n of [4, 0]) {
        const page = await load(t, platform, n);
        const empty = await newBox(page);
        await type(page, 'h');
        await settle(page);
        const written = await render(page);
        assert.notEqual(written, page.source, `the letter is not written on slide ${n + 1}`);
        await undo(page);
        const back = await boxOf(page, 'h');
        assert.deepEqual(back && { text: back.text, pending: back.pending, focused: back.focused, caret: back.caret }, { text: '', pending: true, focused: true, caret: true }, `an undo of the first letter on slide ${n + 1} does not leave the empty box with the caret`);
        kept(empty, back, `an undo of the first letter on slide ${n + 1}`);
        await byteExact(page);
        assert.equal((await labels(page)).undo, 'Undo Insert Text Box', `the entry under the letter on slide ${n + 1} is not the insert of the box`);
        await redo(page);
        assert.equal(await render(page), written);
        const again = await boxOf(page, 'h');
        assert.deepEqual(again && { text: again.text, pending: again.pending, caret: again.caret }, { text: 'h', pending: false, caret: true }, `a redo of the letter on slide ${n + 1} does not put the caret into the text`);
        kept(empty, again, `a redo of the letter on slide ${n + 1}`);
        await undo(page);
        await undo(page);
        assert.equal(await boxOf(page, 'h'), null, `a second undo on slide ${n + 1} does not take the box`);
        await byteExact(page);
        await redo(page);
        const box = await boxOf(page, 'h');
        assert.deepEqual(box && { text: box.text, pending: box.pending, caret: box.caret }, { text: '', pending: true, caret: true }, `a redo of the box on slide ${n + 1}`);
        await redo(page);
        assert.equal(await render(page), written);
        assert.equal((await boxOf(page, 'h'))?.caret, true);
        await undo(page);
        await type(page, 'k');
        await settle(page);
        assert.equal((await boxOf(page, 'k'))?.text, 'k', `the key after the undo on slide ${n + 1} is not typed into the box`);
        assert.match(await render(page), /<p[^>]*>k<\/p>/);
        assert.deepEqual(page.errors, []);
        await page.close();
      }
    });
  }

  for (const platform of ['other']) {
    test(`a new text box emptied by Backspace is taken out of the file when it is left (${platform})`, async (t) => {
      for (const n of [4]) {
        const page = await load(t, platform, n);
        const undoBefore = (await labels(page)).undo;
        await newBox(page);
        await type(page, 'h');
        await settle(page);
        await press(page, 'Backspace');
        await settle(page);
        await press(page, 'Escape');
        await press(page, 'Escape');
        await settle(page);
        await byteExact(page);
        assert.equal(await page.evaluate(`[...Reveal.getCurrentSlide().querySelectorAll('p')].filter((p) => !p.textContent.trim() && !p.closest('.foot, aside') && !p.hasAttribute('data-generated')).length`), 0, `an empty paragraph is left on slide ${n + 1}`);
        assert.equal((await labels(page)).undo, undoBefore, `the entries of the emptied box are left in the history on slide ${n + 1}`);
        assert.deepEqual(page.errors, []);
        await page.close();
      }
    });

  }


});

