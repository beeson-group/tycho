import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { deckSettled, launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { byteExact, click, clickText, frames, openTurned, press, render, saveAndReopen, showPane, state, type } from './helpers/editor.mjs';

describe('a figure with a caption in the fields', () => {
  const DECK = 'test-deck.html';
  const FIGURES = 4;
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
  const exec = (page, id, arg) => page.evaluate(`Promise.resolve(window.BeesonEditor.exec(${js(id)}${arg !== undefined ? `, ${js(arg)}` : ''})).then(() => true)`);
  const undo = (page) => page.evaluate('Promise.resolve(window.BeesonEditor.undo()).then(() => true)');
  const redo = (page) => page.evaluate('Promise.resolve(window.BeesonEditor.redo()).then(() => true)');
  const near = (a, b, by = 2) => Math.abs(a - b) <= by;

  async function fieldValue(page, id) {
    await showPane(page, 'arrange');
    return Number(await page.evaluate(`document.querySelector('#beeson-edit-num-${id}')?.value`));
  }
  async function typeField(page, id, value) {
    await fieldValue(page, id);
    await page.evaluate(`(() => { const i = document.querySelector('#beeson-edit-num-${id}'); i.focus(); i.select(); })()`);
    await type(page, String(value));
    await press(page, 'Enter');
    await frames(page);
  }

  async function load(t, platform, n, size = { width: 1600, height: 1000 }) {
    const page = await browser.newPage(size);
    t.after(() => page.close().catch(() => {}));
    await page.send('Storage.clearDataForOrigin', { origin: server.origin, storageTypes: 'local_storage' });
    await page.goto(`${server.origin}/${DECK}?edit&still&theme=light&edit-platform=${platform}`);
    await page.waitFor(deckSettled);
    await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
    page.source = readFileSync(DECK, 'utf8');
    const s = await page.evaluate(`window.BeesonEditor.open(${js(page.source)})`);
    assert.deepEqual(s.problems, []);
    await page.evaluate(`Reveal.slide(${n})`);
    await frames(page);
    return page;
  }

  async function checkEdit(page, name, before = page.source) {
    const edited = await render(page);
    assert.notEqual(edited, before);
    await undo(page);
    assert.equal(await render(page), before);
    await redo(page);
    assert.equal(await render(page), edited);
    const { text } = await saveAndReopen(page, name);
    assert.equal(text, edited);
  }



  const pointOf = (page, selector, needle, k = 0) => page.evaluate(`(() => {
  const el = [...document.querySelectorAll(${js(selector)})].find((el) => el.getBoundingClientRect().width && el.textContent.includes(${js(needle)}));
  const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let n = w.nextNode(); n; n = w.nextNode()) {
    const i = n.data.indexOf(${js(needle)});
    if (i < 0) continue;
    const r = document.createRange();
    r.setStart(n, i + ${k});
    r.setEnd(n, i + ${k} + 1);
    const b = r.getBoundingClientRect();
    return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
  }
})()`);
  const selected = (page) => page.evaluate(`(() => {
  const s = getSelection();
  const el = s.focusNode && (s.focusNode.nodeType === 1 ? s.focusNode : s.focusNode.parentElement);
  return { text: s.toString(), block: el?.closest('p, li, h2')?.localName ?? null, editing: !!el?.closest('[contenteditable="true"]') };
})()`);

  const word = async (page) => {
    const s = await selected(page);
    return { ...s, text: s.text.trimEnd() };
  };

  for (const platform of PLATFORMS) {
    for (const [id, block, back] of [['text.list.ul', 'li', 'p'], ['text.list.ol', 'li', 'p']]) {
      if (platform === 'other') test(`an undo and a redo of ${id} on a word of a paragraph select the word again (${platform})`, async (t) => {
        const page = await load(t, platform, FIGURES);
        await click(page, await pointOf(page, '.reveal section.present > p', 'styles', 2), { count: 2 });
        assert.deepEqual(await word(page), { text: 'styles', block: back, editing: true });
        await exec(page, id);
        assert.deepEqual(await word(page), { text: 'styles', block, editing: true }, 'the list style keeps the word');
        await undo(page);
        await frames(page);
        assert.deepEqual(await word(page), { text: 'styles', block: back, editing: true }, 'the undo selects the word again');
        assert.equal(await render(page), page.source);
        await redo(page);
        await frames(page);
        assert.deepEqual(await word(page), { text: 'styles', block, editing: true }, 'the redo selects the word again');
        await checkEdit(page, `r13-2-list-${id}-${platform}.html`);
        assert.deepEqual(page.errors, []);
      });
    }

  }

  const placeFields = async (page) => ({ x: await fieldValue(page, 'x'), y: await fieldValue(page, 'y') });
  const FIGURE = '<figure class="figure-box">';
  const PICTURE = 'section.present figure img.for-light';
  const SHIFT = { 30: '39px 10px', 60: '67px 39px', 90: '78px 78px', 200: '-27px 150px' };
  async function turnedFigure(t, platform, deg) {
    const page = await load(t, platform, FIGURES);
    await openTurned(page, 'section.present figure.figure-box', FIGURE, `rotate: ${deg}deg; translate: ${SHIFT[deg]}`);
    await clickText(page, PICTURE);
    await frames(page);
    return page;
  }

  for (const platform of ['other']) {
    test(`a typed Width or Height of a turned figure comes back as typed and keeps its X and Y (${platform})`, async (t) => {
      for (const deg of [30, 90, 200]) {
        const page = await turnedFigure(t, platform, deg);
        const rest = await placeFields(page);
        await typeField(page, 'height', 875);
        assert.equal(await render(page), page.source, 'a typed Height of 875 changes the file');
        for (const [id, v] of [['width', 500], ['height', 700]]) {
          const before = await render(page);
          await typeField(page, id, v);
          assert.ok(near(await fieldValue(page, id), v, 1), `a typed ${id} of ${v} at ${deg} degrees reads ${await fieldValue(page, id)}`);
          const at = await placeFields(page);
          assert.ok(near(at.x, rest.x, 1) && near(at.y, rest.y, 1), `a typed ${id} at ${deg} degrees moves the figure from ${js(rest)} to ${js(at)}`);
          await checkEdit(page, `turned-${id}-${deg}-${platform}.html`, before);
          await clickText(page, PICTURE);
          await frames(page);
        }
        assert.match(await render(page), new RegExp(`<figure class="figure-box" style="[^"]*rotate: ${deg}deg`), 'the figure loses its rotation');
        assert.deepEqual(page.errors, []);
      }
    });

  }
});

describe('Height typed into the Arrange pane', () => {
  const FIGURES = 4;
  const IMG = 'section.present figure img.for-light';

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
  const undo = (page) => page.evaluate('Promise.resolve(window.BeesonEditor.undo()).then(() => true)');
  const redo = (page) => page.evaluate('Promise.resolve(window.BeesonEditor.redo()).then(() => true)');

  async function load(t, platform, deck = 'test-deck.html', slide = FIGURES) {
    const page = await browser.newPage({ width: 1600, height: 1000 });
    t.after(() => page.close().catch(() => {}));
    await page.send('Storage.clearDataForOrigin', { origin: server.origin, storageTypes: 'local_storage' });
    await page.goto(`${server.origin}/${deck}?edit&still&theme=light&edit-platform=${platform}`);
    await page.waitFor(deckSettled);
    await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
    page.source = readFileSync(deck, 'utf8');
    const s = await page.evaluate(`window.BeesonEditor.open(${js(page.source)})`);
    assert.deepEqual(s.problems, []);
    await page.evaluate(`Reveal.slide(${slide})`);
    await frames(page);
    return page;
  }

  async function fieldValue(page, id) {
    await showPane(page, 'arrange');
    return Number(await page.evaluate(`document.querySelector('#beeson-edit-num-${id}')?.value`));
  }
  async function typeField(page, id, value) {
    await fieldValue(page, id);
    await page.evaluate(`(() => { const i = document.querySelector('#beeson-edit-num-${id}'); i.focus(); i.select(); })()`);
    await type(page, String(value));
    await press(page, 'Enter');
    await frames(page);
  }
  const size = async (page) => ({ w: await fieldValue(page, 'width'), h: await fieldValue(page, 'height') });

  const pictureAspect = (page) => page.evaluate(`(() => {
  const img = document.querySelector(${js(`.reveal ${IMG}`)});
  const r = img.getBoundingClientRect();
  const k = getComputedStyle(img).objectFit === 'contain' ? Math.min(r.width / img.naturalWidth, r.height / img.naturalHeight) : 0;
  return k ? img.naturalWidth / img.naturalHeight : r.width / r.height;
})()`);
  const NATURAL = 1200 / 1440;

  for (const platform of ['other']) {
    test(`a typed Height of 700 and then of 875 gives back 600 by 875 and the file byte for byte (${platform})`, async (t) => {
      const page = await load(t, platform);
      await click(page, `.reveal ${IMG}`);
      assert.deepEqual(await size(page), { w: 600, h: 875 });
      await typeField(page, 'height', 700);
      assert.equal(await fieldValue(page, 'height'), 700);
      assert.ok(Math.abs((await pictureAspect(page)) - NATURAL) < 0.01, 'the typed height did not keep the aspect of the picture');
      const at700 = await render(page);
      await typeField(page, 'height', 875);
      assert.deepEqual(await size(page), { w: 600, h: 875 });
      assert.equal(await render(page), page.source, 'the height typed back did not give the file back');
      await typeField(page, 'width', 600);
      assert.deepEqual(await size(page), { w: 600, h: 875 });
      await byteExact(page);
      await undo(page);
      assert.equal(await render(page), at700, 'the first undo did not take off the typed height of 875');
      await undo(page);
      await byteExact(page);
      assert.equal((await state(page, 'edit.undo')).enabled, false, 'the values typed are more than two entries of the history');
      await redo(page);
      await redo(page);
      await byteExact(page);
      assert.deepEqual(await size(page), { w: 600, h: 875 });
      assert.deepEqual(page.errors, []);
    });

  }
});

