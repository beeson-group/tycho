import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { deckSettled, launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { press, render, saveAndReopen, type } from './helpers/editor.mjs';

describe('two lists of one kind joined', () => {
  const LISTS = 'test/pages/editor-r13-3.html';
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
  const settle = (page) => page.evaluate('new Promise((d) => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(() => d(true))), 100))');
  const undo = (page) => page.evaluate('Promise.resolve(window.BeesonEditor.undo()).then(() => true)');
  const redo = (page) => page.evaluate('Promise.resolve(window.BeesonEditor.redo()).then(() => true)');
  const undoLabel = (page) => page.evaluate(`window.BeesonEditor.state('edit.undo').label`);
  const exec = (page, id) => page.evaluate(`window.BeesonEditor.exec(${js(id)})`);
  let saves = 0;

  async function load(t, platform, deck, n) {
    const page = await browser.newPage({ width: 1600, height: 1000 });
    t.after(() => page.close().catch(() => {}));
    const url = `${server.origin}/${deck}?edit&still&edit-platform=${platform}`;
    await page.send('Storage.clearDataForOrigin', { origin: server.origin, storageTypes: 'local_storage' });
    await page.goto(url);
    await page.waitFor(deckSettled);
    await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
    page.source = readFileSync(deck, 'utf8');
    page.platform = platform;
    const s = await page.evaluate(`window.BeesonEditor.open(${js(page.source)})`);
    assert.deepEqual(s.problems, []);
    await page.evaluate(`Reveal.slide(${n})`);
    await settle(page);
    return page;
  }

  async function roundTrip(page, base) {
    const edited = await render(page);
    assert.notEqual(edited, base, 'the action does not change the file');
    await undo(page);
    assert.equal(await render(page), base, 'the undo does not give the file back byte for byte');
    await redo(page);
    assert.equal(await render(page), edited, 'the redo does not write the edit again');
    const { text } = await saveAndReopen(page, `r15-11-${++saves}.html`);
    assert.equal(text, edited);
    assert.deepEqual(page.errors, []);
    return edited;
  }

  const find = (selector, needle) => `[...document.querySelectorAll(${js(selector)})].find((el) => el.getBoundingClientRect().width && el.textContent.includes(${js(needle)}))`;
  const ITEM = '.reveal section.present ol > li, .reveal section.present ul > li';

  const caretIn = (page, needle, end = true) => page.evaluate(`(() => {
  const li = ${find(ITEM, needle)};
  const w = document.createTreeWalker(li, NodeFilter.SHOW_TEXT);
  const texts = [];
  for (let n = w.nextNode(); n; n = w.nextNode()) if (n.data.trim()) texts.push(n);
  li.closest('[contenteditable="true"]').focus();
  const n = ${end} ? texts.at(-1) : texts[0];
  getSelection().collapse(n, ${end} ? n.length : 0);
})()`);

  const lists = (page) => page.evaluate(`[...document.querySelectorAll('.reveal section.present > :is(ul, ol)')].map((l) => l.localName + (l.start > 1 ? ':' + l.start : '') + ' ' + [...l.children].filter((c) => c.localName === 'li').map((li) => li.textContent.trim().split(' ')[0]).join(','))`);

  async function clip(page, command) {
    const [key, code, kc] = command === 'cut' ? ['x', 'KeyX', 88] : ['c', 'KeyC', 67];
    const modifiers = page.platform === 'mac' ? 4 : 2;
    await page.evaluate(`(() => { window.__w = []; const o = DataTransfer.prototype.setData; DataTransfer.prototype.setData = function (t, v) { window.__w.push([t, v]); return o.call(this, t, v); }; })()`);
    await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code, windowsVirtualKeyCode: kc, modifiers, commands: [command] });
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: kc, modifiers });
    await settle(page);
    const w = await page.evaluate('window.__w');
    return { plain: w.find((x) => x[0] === 'text/plain')?.[1] ?? '', html: w.find((x) => x[0] === 'text/html')?.[1] ?? '' };
  }

  async function selectParagraph(page) {
    await press(page, 'Escape');
    await settle(page);
    assert.deepEqual(await page.evaluate(`window.BeesonEditor.selection().map((el) => el.localName)`), ['p'], 'the paragraph is not selected');
  }

  const listPart = (text) => {
    const at = text.indexOf('<h2>Show your steps one at a time');
    return text.slice(text.indexOf('<ul>', at), text.indexOf('<div class="backdrop"', at));
  };

  async function cutDemoList(page) {
    await caretIn(page, 'Two elements with the same');
    await press(page, 'Enter');
    await press(page, 'Enter');
    await settle(page);
    assert.deepEqual(await lists(page), ['ul Each,Two', 'ul When']);
  }

  for (const platform of PLATFORMS) {
    if (platform === 'other') test(`two dash lists are joined after Delete of the paragraph between them, and after Backspace in an empty one, and a dash list and a numbered list are left apart (${platform})`, async (t) => {
      const page = await load(t, platform, 'test-deck.html', 2);
      await cutDemoList(page);
      const empty = await render(page);
      await press(page, 'Backspace');
      await settle(page);
      assert.equal(await render(page), page.source, `Backspace does not give the one list back: ${listPart(await render(page))}`);
      assert.deepEqual(await lists(page), ['ul Each,Two,When']);
      assert.equal(await undoLabel(page), 'Undo Join Paragraphs');
      await roundTrip(page, empty);
      await undo(page);
      await undo(page);
      assert.equal(await render(page), page.source);
      await caretIn(page, 'Two elements with the same');
      await press(page, 'Enter');
      await press(page, 'Enter');
      await type(page, 'Between');
      await settle(page);
      const between = await render(page);
      assert.match(listPart(between), /together\.<\/li>\n {2}<\/ul>\n {2}<p>Between<\/p>\n {2}<ul>/);
      await selectParagraph(page);
      await press(page, 'Delete');
      await settle(page);
      assert.equal(await render(page), page.source, `Delete does not give the one list back: ${listPart(await render(page))}`);
      assert.deepEqual(await lists(page), ['ul Each,Two,When']);
      assert.equal(await undoLabel(page), 'Undo Delete');
      await roundTrip(page, between);
      await cutDemoList(page);
      await type(page, 'Between');
      await caretIn(page, 'When exporting');
      await exec(page, 'text.list.ol');
      await settle(page);
      assert.deepEqual(await lists(page), ['ul Each,Two', 'ol When']);
      const numbered = await render(page);
      await page.evaluate(`(() => { const p = ${find('.reveal section.present > p', 'Between')}; p.focus(); getSelection().collapse(p.firstChild, 3); })()`);
      await selectParagraph(page);
      await press(page, 'Delete');
      await settle(page);
      assert.deepEqual(await lists(page), ['ul Each,Two', 'ol When']);
      assert.match(listPart(await render(page)), /together\.<\/li>\n {2}<\/ul>\n {2}<ol>\n {4}<li class="fragment" data-fragment-index="3">When/);
      await roundTrip(page, numbered);
    });

    test(`two numbered lists are joined after Cut of the paragraph between them, with the count continued and the start of the second dropped (${platform})`, async (t) => {
      const page = await load(t, platform, LISTS, 0);
      await caretIn(page, 'Seventh', false);
      await press(page, 'Backspace');
      await settle(page);
      const parted = await render(page);
      assert.ok(parted.includes('<li>Echo</li>\n  </ol>\n  <p>Seventh</p>\n  <ol start="7">\n    <li>Eighth</li>\n  </ol>'), parted);
      await selectParagraph(page);
      await clip(page, 'cut');
      await settle(page);
      const joined = await render(page);
      assert.ok(joined.includes('<li>Echo</li>\n    <li>Eighth</li>\n  </ol>\n</section>'), `the lists are not joined: ${joined.slice(joined.indexOf('<li>Echo'), joined.indexOf('</section>') + 10)}`);
      assert.ok(!joined.includes('start='), 'the start of the second list is kept');
      assert.deepEqual(await lists(page), ['ol Alpha,Bravo,Charlie,Delta,Echo,Eighth']);
      assert.equal(await undoLabel(page), 'Undo Cut');
      await roundTrip(page, parted);
    });
  }

});

describe('blank-line pastes and Delete between lists', () => {
  const PLATFORMS = ['mac', 'other'];
  const LISTS = 'test/pages/editor-r13-3.html';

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
  const wait = (page, ms = 0) => page.evaluate(`new Promise((d) => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(() => d(true))), ${ms}))`);
  const undo = (page) => page.evaluate('Promise.resolve(window.BeesonEditor.undo()).then(() => true)');
  const redo = (page) => page.evaluate('Promise.resolve(window.BeesonEditor.redo()).then(() => true)');
  const undoLabel = (page) => page.evaluate(`window.BeesonEditor.state('edit.undo').label`);
  const exec = (page, id, arg) => page.evaluate(`window.BeesonEditor.exec(${js(id)}${arg === undefined ? '' : `, ${js(arg)}`})`);

  async function load(t, platform, deck, slide) {
    const page = await browser.newPage({ width: 1600, height: 1000 });
    t.after(() => page.close().catch(() => {}));
    const url = `${server.origin}/${deck}?edit&still&edit-platform=${platform}`;
    await page.send('Storage.clearDataForOrigin', { origin: server.origin, storageTypes: 'local_storage' });
    await page.goto(url);
    await page.waitFor(deckSettled);
    await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
    page.source = readFileSync(deck, 'utf8');
    const s = await page.evaluate(`window.BeesonEditor.open(${js(page.source)})`);
    assert.deepEqual(s.problems, []);
    await page.evaluate(`Reveal.slide(${slide})`);
    await wait(page);
    return page;
  }

  const SLIDE = '.reveal .slides section.present';
  const find = (needle) => `[...document.querySelectorAll('${SLIDE} li')].find((el) => el.getBoundingClientRect().width && el.textContent.includes(${js(needle)}))`;


  const selectText = (page, needle, from, to) => page.evaluate(`(() => {
  const li = ${find(needle)};
  const n = [...li.childNodes].find((c) => c.nodeType === 3 && c.data.trim());
  li.closest('[contenteditable="true"]').focus();
  getSelection().setBaseAndExtent(n, ${from}, n, ${to});
})()`);

  for (const platform of PLATFORMS) {
    const PASTES = [
      ['\nAone\nBtwo', 1, 3, '<li>B</li>\n    <li>Aone</li>\n    <li>Btwovo</li>'],
      ['\nAone', 3, 5, '<li>Bra</li>\n    <li>Aone</li>'],
    ];
    for (const [text, from, to, items] of PASTES) {
      if (platform === 'other') test(`a paste of ${js(text)} over a selected text after other text of an item is undone byte for byte (${platform})`, async (t) => {
        const page = await load(t, platform, LISTS, 0);
        await selectText(page, 'Bravo', from, to);
        await exec(page, 'edit.paste', text);
        await wait(page);
        assert.equal(await render(page), page.source.replace('<li>Bravo</li>', items));
        assert.equal(await undoLabel(page), 'Undo Paste');
        await undo(page);
        assert.equal(await render(page), page.source, 'one undo does not give the file back byte for byte');
        await redo(page);
        assert.equal(await render(page), page.source.replace('<li>Bravo</li>', items));
        assert.deepEqual(page.errors, []);
      });
    }

  }

});
