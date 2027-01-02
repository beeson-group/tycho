import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { deckSettled, launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { byteExact, clickText, frames, press, render, saveAndReopen, type, undo } from './helpers/editor.mjs';

describe('Return on an empty item mid-list', () => {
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
  const redo = (page) => page.evaluate('window.BeesonEditor.redo()');
  const undoLabel = (page) => page.evaluate(`window.BeesonEditor.state('edit.undo').label`);
  const exec = (page, id, arg = '') => page.evaluate(`window.BeesonEditor.exec(${js(id)}${arg ? `, ${arg}` : ''})`);
  const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let saves = 0;

  async function load(t, platform, n = 4) {
    const page = await browser.newPage({ width: 1600, height: 1000 });
    t.after(() => page.close().catch(() => {}));
    const url = `${server.origin}/test-deck.html?edit&still&edit-platform=${platform}`;
    await page.send('Storage.clearDataForOrigin', { origin: server.origin, storageTypes: 'local_storage' });
    await page.goto(url);
    await page.waitFor(deckSettled);
    await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
    page.source = readFileSync('test-deck.html', 'utf8');
    const s = await page.evaluate(`window.BeesonEditor.open(${js(page.source)})`);
    assert.deepEqual(s.problems, []);
    await page.evaluate(`Reveal.slide(${n})`);
    await frames(page);
    return page;
  }

  async function roundTrip(page, undos = 1) {
    const edited = await render(page);
    assert.notEqual(edited, page.source, 'the action does not change the file');
    for (let i = 0; i < undos; i++) await undo(page);
    await byteExact(page);
    for (let i = 0; i < undos; i++) await redo(page);
    assert.equal(await render(page), edited);
    const { text } = await saveAndReopen(page, `r11-2-${++saves}.html`);
    assert.equal(text, edited);
    assert.deepEqual(page.errors, []);
    page.source = text;
    return edited;
  }

  const find = (selector, needle = '') => `[...document.querySelectorAll(${js(selector)})].find((el) => el.getBoundingClientRect().width && el.textContent.includes(${js(needle)}))`;

  const pointOf = (page, selector, needle, k = 0, edge = false) => page.evaluate(`(() => {
  const el = ${find(selector, needle)};
  const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let n = w.nextNode(); n; n = w.nextNode()) {
    const i = n.data.indexOf(${js(needle)});
    if (i < 0) continue;
    const r = document.createRange();
    r.setStart(n, i + ${k});
    r.setEnd(n, i + ${k} + 1);
    const b = r.getBoundingClientRect();
    return { x: ${edge} ? b.left + 2 : b.left + b.width / 2, y: b.top + b.height / 2 };
  }
})()`);

  const caretAt = (page, selector, needle, k) => page.evaluate(`(() => {
  const el = ${find(selector, needle)};
  const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let n = w.nextNode(); n; n = w.nextNode()) {
    const i = n.data.indexOf(${js(needle)});
    if (i >= 0) return void getSelection().collapse(n, i + ${k});
  }
})()`);

  const ITEM = '.reveal section.present ul > li, .reveal section.present ol > li';
  const ITEMS = [
    '<li class="fragment" data-fragment-index="1">Dark and light mode: export one file per mode, marked <code>for-dark</code> and <code>for-light</code>.</li>',
    '<li class="fragment" data-fragment-index="2">You might have noticed a toggle on the top right: try clicking it on this slide.</li>',
    '<li class="fragment" data-fragment-index="3">You should give black-on-white plots the class <code>invert</code> to invert them in dark mode.</li>',
  ];

  const caretAtEnd = (page, i) => page.evaluate(`(() => {
  const li = document.querySelectorAll(${js(ITEM)})[${i}];
  const w = document.createTreeWalker(li, NodeFilter.SHOW_TEXT);
  let last = null;
  for (let n = w.nextNode(); n; n = w.nextNode()) if (n.data.trim()) last = n;
  li.closest('[contenteditable="true"]').focus();
  getSelection().collapse(last, last.length);
})()`);

  const caretElement = (page) => page.evaluate(`(() => {
  const n = getSelection().focusNode;
  const host = (n.nodeType === 1 ? n : n.parentElement).closest('[contenteditable="true"]');
  return host ? { tag: host.localName, text: host.textContent.trim() } : null;
})()`);

  for (const platform of ['other']) {
    for (const kind of ['ul', 'ol']) {
      test(`Return on an empty item in the middle of a list of kind ${kind} cuts the list at a new paragraph (${platform})`, async (t) => {
        const page = await load(t, platform);
        await clickText(page, await pointOf(page, ITEM, 'Dark and light', 2));
        if (kind === 'ol') {
          await exec(page, 'text.list.ol');
          page.source = await render(page);
        }
        const open = `<${kind} style="translate: 0px 20px">`;
        const second = kind === 'ol' ? open.replace('>', ' start="2">') : open;
        assert.ok(page.source.includes(open));
        await caretAtEnd(page, 0);
        await press(page, 'Enter');
        const added = await render(page);
        assert.ok(added.includes('<li class="fragment" data-fragment-index="1"></li>'), 'Return at the end of an item does not add an empty item');
        page.source = added;
        await press(page, 'Enter');
        const cut = await render(page);
        const shape = new RegExp(`${escape(ITEMS[0])}\\n  </${kind}>\\n  <p style="translate: 0px 20px"></p>\\n  ${escape(second)}\\n    ${escape(ITEMS[1])}\\n    ${escape(ITEMS[2])}\\n  </${kind}>`);
        assert.match(cut, shape, `the list is not cut at a paragraph: ${cut.match(/for-light<\/code>\.[\s\S]{0,220}/)?.[0]}`);
        assert.equal(await undoLabel(page), 'Undo New Paragraph');
        assert.deepEqual(await caretElement(page), { tag: 'p', text: '' }, 'the caret is not in the new paragraph');
        await type(page, 'Z');
        const typed = await render(page);
        assert.ok(typed.includes(`</${kind}>\n  <p style="translate: 0px 20px">Z</p>\n  ${second}`), 'the typed text is not in the new paragraph');
        await undo(page);
        assert.equal(await render(page), cut);
        await undo(page);
        assert.equal(await render(page), added, 'the cut of the list is not one entry of the history');
        await redo(page);
        assert.equal(await render(page), cut);
        await redo(page);
        assert.equal(await render(page), typed);
        const { text } = await saveAndReopen(page, `r11-2-${++saves}.html`);
        assert.equal(text, typed);
        assert.deepEqual(page.errors, []);
      });
    }

    test(`Return on an empty nested item in the middle of its list moves it out one level (${platform})`, async (t) => {
      const page = await load(t, platform);
      await clickText(page, await pointOf(page, ITEM, 'toggle', 2));
      await press(page, 'Tab');
      await caretAt(page, ITEM, 'You should', 2);
      await press(page, 'Tab');
      await caretAtEnd(page, 1);
      await press(page, 'Enter');
      const added = await render(page);
      assert.match(added, /this slide\.<\/li>\s*<li class="fragment" data-fragment-index="2"><\/li>\s*<li class="fragment" data-fragment-index="3">You should/, 'the empty item is not added between the two nested items');
      page.source = added;
      await press(page, 'Enter');
      const out = await render(page);
      assert.match(out, /for-light<\/code>\.\s*<ul>\s*<li class="fragment" data-fragment-index="2">You might[^\n]*<\/li>\s*<\/ul>\s*<\/li>\s*<li class="fragment" data-fragment-index="2">\s*<ul>\s*<li class="fragment" data-fragment-index="3">You should/, `the empty item is not moved out one level: ${out.match(/for-light<\/code>\.[\s\S]{0,300}/)?.[0]}`);
      assert.equal(await undoLabel(page), 'Undo New Paragraph');
      assert.equal(await page.evaluate(`(() => { const n = getSelection().focusNode; const li = (n.nodeType === 1 ? n : n.parentElement).closest('[contenteditable="true"]'); return li.localName === 'li' && li.textContent.trim().startsWith('You should') && !li.parentElement.closest('li'); })()`), true, 'the caret is not in the outdented item');
      await roundTrip(page);
    });
  }


});

