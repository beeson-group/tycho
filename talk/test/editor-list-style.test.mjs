import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { deckSettled, launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { clickText, frames, press, render, saveAndReopen, state, type } from './helpers/editor.mjs';

describe('the chevron, ring, and dash of lists', () => {
  const DECK = 'test/pages/editor-r20-4.html';
  const PLATFORMS = ['mac', 'other'];
  const KINDS = 0;
  const NESTED = 1;
  const DASHES = 3;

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
  const settle = async (page) => {
    await page.evaluate('new Promise((d) => setTimeout(() => d(true), 120))');
    await frames(page);
  };
  const undo = (page) => page.evaluate('Promise.resolve(window.BeesonEditor.undo()).then(() => true)');
  const redo = (page) => page.evaluate('Promise.resolve(window.BeesonEditor.redo()).then(() => true)');
  const undoLabel = (page) => page.evaluate(`window.BeesonEditor.state('edit.undo').label`);
  const exec = (page, id, arg) => page.evaluate(`window.BeesonEditor.exec(${js(id)}${arg === undefined ? '' : `, ${js(arg)}`})`);
  let saves = 0;

  async function load(t, platform, n) {
    const page = await browser.newPage({ width: 1600, height: 1000 });
    t.after(() => page.close().catch(() => {}));
    page.platform = platform;
    const url = `${server.origin}/${DECK}?edit&still&edit-platform=${platform}`;
    await page.send('Storage.clearDataForOrigin', { origin: server.origin, storageTypes: 'local_storage' });
    await page.goto(url);
    await page.waitFor(deckSettled);
    await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
    page.source = readFileSync(DECK, 'utf8');
    const s = await page.evaluate(`window.BeesonEditor.open(${js(page.source)})`);
    assert.deepEqual(s.problems, []);
    await page.evaluate(`Reveal.slide(${n})`);
    await frames(page);
    return page;
  }

  async function roundTrip(page, base = page.source) {
    const edited = await render(page);
    assert.notEqual(edited, base, 'the action does not change the file');
    await undo(page);
    assert.equal(await render(page), base, 'the undo does not give the file back byte for byte');
    await redo(page);
    assert.equal(await render(page), edited, 'the redo does not write the edit again');
    const { text } = await saveAndReopen(page, `r20-4-${++saves}.html`);
    assert.equal(text, edited);
    assert.deepEqual(page.errors, []);
    page.source = text;
    return edited;
  }

  const find = (selector, needle) => `[...document.querySelectorAll(${js(selector)})].find((el) => el.getBoundingClientRect().width && [...el.childNodes].some((n) => n.nodeType === 3 && n.data.includes(${js(needle)})))`;
  const TEXT = '.reveal section.present li, .reveal section.present p';

  async function caretIn(page, needle) {
    await page.evaluate(`(() => {
    const el = ${find(TEXT, needle)};
    const n = [...el.childNodes].find((n) => n.nodeType === 3 && n.data.includes(${js(needle)}));
    el.closest('[contenteditable="true"]').focus();
    getSelection().collapse(n, n.data.indexOf(${js(needle)}) + ${js(needle)}.length);
  })()`);
    await settle(page);
  }

  const pointOf = (page, needle) => page.evaluate(`(() => {
  const el = ${find(TEXT, needle)};
  const n = [...el.childNodes].find((n) => n.nodeType === 3 && n.data.includes(${js(needle)}));
  const r = document.createRange();
  r.setStart(n, n.data.indexOf(${js(needle)}));
  r.setEnd(n, n.data.indexOf(${js(needle)}) + ${js(needle)}.length);
  const b = r.getBoundingClientRect();
  return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
})()`);

  const LIST_IDS = ['text.list.none', 'text.list.ul', 'text.list.ol'];
  const checked = async (page) => {
    const out = [];
    for (const id of LIST_IDS) if ((await state(page, id)).checked) out.push(id.slice(10));
    return out;
  };

  for (const platform of PLATFORMS) {
    if (platform === 'other') test(`Arrows makes a paragraph a list of one item, and retags a numbered list without its start (${platform})`, async (t) => {
      const page = await load(t, platform, KINDS);
      await caretIn(page, 'A lone paragraph');
      assert.deepEqual(await checked(page), ['none']);
      await exec(page, 'text.list.ul');
      await settle(page);
      assert.equal(await render(page), page.source.replace('<p>A lone paragraph</p>', '<ul>\n    <li>A lone paragraph</li>\n  </ul>'));
      assert.equal(await undoLabel(page), 'Undo List Style');
      await roundTrip(page);
      await caretIn(page, 'Four');
      await exec(page, 'text.list.ul');
      await settle(page);
      assert.equal(await render(page), page.source.replace('<ol start="4">\n    <li>Four</li>\n  </ol>', '<ul>\n    <li>Four</li>\n  </ul>'));
      await roundTrip(page);
    });

    if (platform === 'other') test(`Tab in a dash list writes a nested dash list, and Shift+Tab with followers keeps the class on their list (${platform})`, async (t) => {
      const page = await load(t, platform, DASHES);
      const part = (text) => text.slice(text.indexOf('<li>One'), text.indexOf('</section>', text.indexOf('<li>One')));
      await caretIn(page, 'Two');
      await press(page, 'Tab');
      await settle(page);
      const one = await render(page);
      assert.match(part(one), /^<li>One\s*<ul class="dashes">\s*<li>Two<\/li>\s*<\/ul>\s*<\/li>/, `Tab does not write a nested dash list: ${part(one)}`);
      await roundTrip(page);
      await caretIn(page, 'Three');
      await press(page, 'Tab');
      await settle(page);
      const both = await render(page);
      assert.match(part(both), /^<li>One\s*<ul class="dashes">\s*<li>Two<\/li>\s*<li>Three<\/li>\s*<\/ul>\s*<\/li>/, `Tab does not join the nested list: ${part(both)}`);
      await roundTrip(page);
      await caretIn(page, 'Two');
      await press(page, 'Shift+Tab');
      await settle(page);
      const out = await render(page);
      assert.match(part(out), /<\/li>\s*<li>Two\s*<ul class="dashes">\s*<li>Three<\/li>\s*<\/ul>\s*<\/li>/, `the followers lost the kind: ${part(out)}`);
      await roundTrip(page);
    });

    if (platform === 'other') test(`Numbers on a list selected as an object keeps its nested lists, and Arrows gives the list back (${platform})`, async (t) => {
      const page = await load(t, platform, NESTED);
      await clickText(page, await pointOf(page, 'Top two'));
      await press(page, 'Escape');
      await settle(page);
      assert.deepEqual(await page.evaluate('window.BeesonEditor.selection().map((el) => el.localName)'), ['ul']);
      await exec(page, 'text.list.ol');
      await settle(page);
      const want = page.source
        .replace('<ul>\n    <li>Top one', '<ol>\n    <li>Top one')
        .replace('</ol>\n    </li>\n  </ul>', '</ol>\n    </li>\n  </ol>');
      assert.equal(await render(page), want);
      assert.equal(await undoLabel(page), 'Undo List Style');
      assert.deepEqual(await page.evaluate('window.BeesonEditor.selection().map((el) => el.localName)'), ['ol'], 'the list is not selected again');
      assert.equal((await state(page, 'text.list.ol')).checked, true);
      await roundTrip(page);
      await clickText(page, await pointOf(page, 'Top two'));
      await press(page, 'Escape');
      await settle(page);
      await exec(page, 'text.list.ul');
      await settle(page);
      assert.equal(await render(page), readFileSync(DECK, 'utf8'));
    });

  }
});

describe('a moved list kept whole', () => {
  const SLIDE = '.reveal .slides > section.present';
  const DECK = 'test-deck.html';
  const MOVED = 'test/pages/editor-r32-2.html';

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
  const exec = (page, id) => page.evaluate(`Promise.resolve(window.BeesonEditor.exec(${js(id)})).then(() => true)`);

  async function load(t, platform, n, deck = DECK) {
    const source = readFileSync(deck, 'utf8');
    const page = await browser.newPage({ width: 1600, height: 1000 });
    t.after(() => page.close().catch(() => {}));
    const url = `${server.origin}/${deck}?edit&still&edit-platform=${platform}`;
    await page.send('Storage.clearDataForOrigin', { origin: server.origin, storageTypes: 'local_storage' });
    await page.goto(url);
    await page.waitFor(deckSettled);
    await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
    page.source = source;
    assert.deepEqual((await page.evaluate(`window.BeesonEditor.open(${js(source)})`)).problems, []);
    await page.evaluate(`Reveal.slide(${n})`);
    await sleep(150);
    return page;
  }

  const boxes = (page, selector) => page.evaluate(`(() => {
  const slides = document.querySelector('.reveal .slides');
  const s = slides.getBoundingClientRect();
  const k = s.width / slides.offsetWidth;
  const r1 = (v) => Math.round(v * 10) / 10;
  const out = {};
  for (const el of document.querySelectorAll(${js(selector)})) {
    const r = el.getBoundingClientRect();
    if (!r.width || el.closest('[data-generated], .beeson-pending')) continue;
    const words = el.matches('ul, ol') ? el.querySelector('li')?.textContent ?? '' : el.textContent;
    out[el.localName + ' ' + words.trim().slice(0, 24)] = { left: r1((r.left - s.left) / k), top: r1((r.top - s.top) / k), width: r1(r.width / k) };
  }
  return out;
})()`);

  function samePlace(list, p, what) {
    assert.ok(list, `${what} is not drawn`);
    assert.deepEqual([list.left, list.width], [p.left, p.width], `${what} is not drawn at the left edge and with the width of the paragraph`);
    assert.ok(Math.abs(list.top - p.top) <= 10, `${what} is drawn ${list.top - p.top} px under the paragraph`);
  }

  const added = (page, text) => {
    const old = new Set(page.source.split('\n'));
    return text.split('\n').filter((l) => !old.has(l));
  };

  const listLines = (text, words) => {
    const lines = text.split('\n');
    const first = lines.findIndex((l) => l.includes(`>${words}`));
    let start = first;
    while (start > 0 && !/<(ol|ul)\b/.test(lines[start])) start--;
    let end = first;
    while (end < lines.length - 1 && !/<\/(ol|ul)>/.test(lines[end])) end++;
    return lines.slice(start, end + 1).map((l) => l.trim());
  };

  for (const platform of ['other']) {
    test(`1: a paragraph with a translate in the file made a list at the caret gives its translate to the list, and an item made a paragraph takes it back (${platform})`, async (t) => {
      const page = await load(t, platform, 0, MOVED);
      const placed = (await boxes(page, `${SLIDE} > p`))['p A moved paragraph of wor'];
      const others = await boxes(page, `${SLIDE} > *`);
      await clickText(page, await page.evaluate(`(() => { const r = [...document.querySelectorAll(${js(`${SLIDE} > p`)})].find((p) => p.textContent.startsWith('A moved')).getBoundingClientRect(); return { x: r.right - 20, y: r.top + r.height / 2 }; })()`));
      await frames(page);
      await press(page, 'End');
      await exec(page, 'text.list.ol');
      await frames(page);
      const listed = await render(page);
      assert.deepEqual(listLines(listed, 'A moved paragraph of words.'), ['<ol style="translate: 0px 24px">', '<li>A moved paragraph of words.</li>', '</ol>']);
      const list = (await boxes(page, `${SLIDE} > ol`))['ol A moved paragraph of wor'];
      samePlace(list, placed, 'the list');
      const kept = await boxes(page, `${SLIDE} > *`);
      for (const [k, v] of Object.entries(others)) {
        if (k.startsWith('p A moved')) continue;
        if (k.startsWith('p More words')) samePlace(kept[k], v, k);
        else assert.deepEqual(kept[k], v, `${k} is moved`);
      }
      await press(page, 'Enter');
      await type(page, 'Second');
      await sleep(250);
      assert.deepEqual(listLines(await render(page), 'A moved paragraph of words.'), ['<ol style="translate: 0px 24px">', '<li>A moved paragraph of words.</li>', '<li>Second</li>', '</ol>'], 'the new item is written with a translate');
      const second = (await boxes(page, `${SLIDE} li`))['li Second'];
      await exec(page, 'text.list.none');
      await frames(page);
      const out = await render(page);
      assert.ok(out.includes('<p style="translate: 0px 24px">Second</p>'), 'the paragraph does not take the translate of the list');
      assert.equal((await boxes(page, `${SLIDE} > p`))['p Second'].top, second.top, 'the paragraph is not drawn at the height of the item');
      const { text } = await saveAndReopen(page, `r32-2-4-${platform}.html`);
      assert.equal(text, out);
      assert.deepEqual(page.errors, []);
    });
  }

  for (const platform of ['other']) {
    test(`2: a moved list made paragraphs gives each its translate, and Arrows over them gives the list back byte for byte (${platform})`, async (t) => {
      const page = await load(t, platform, 4);
      const tops = Object.values(await boxes(page, `${SLIDE} li`)).map((b) => b.top);
      await clickText(page, await page.evaluate(`(() => { const r = document.querySelector(${js(`${SLIDE} ul > li`)}).getBoundingClientRect(); return { x: r.left + 40, y: r.top + r.height / 2 }; })()`));
      await frames(page);
      await press(page, 'Escape');
      await frames(page);
      assert.deepEqual(await page.evaluate('window.BeesonEditor.selection().map((e) => e.localName)'), ['ul']);
      await exec(page, 'text.list.none');
      await frames(page);
      const paragraphs = added(page, await render(page)).map((l) => l.trim());
      assert.equal(paragraphs.length, 3);
      for (const p of paragraphs) assert.match(p, /^<p class="fragment" data-fragment-index="\d" style="translate: 0px 20px">/, 'a paragraph does not take the translate of the list');
      const now = Object.values(await boxes(page, `${SLIDE} > p.fragment`)).map((b) => b.top);
      assert.equal(now[0], tops[0], 'the first paragraph is not drawn where the first item was');
      await clickText(page, await page.evaluate(`(() => { const r = document.querySelector(${js(`${SLIDE} > p.fragment`)}).getBoundingClientRect(); return { x: r.left + 40, y: r.top + r.height / 2 }; })()`));
      await frames(page);
      await press(page, 'Mod+A');
      await exec(page, 'text.list.ul');
      await frames(page);
      assert.equal(await render(page), page.source, 'Arrows does not give the list back');
      assert.deepEqual(page.errors, []);
    });
  }

});

describe('Start at and starts of cut lists', () => {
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
  const undo = (page) => page.evaluate('Promise.resolve(window.BeesonEditor.undo()).then(() => true)');
  const redo = (page) => page.evaluate('Promise.resolve(window.BeesonEditor.redo()).then(() => true)');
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
    const s = await page.evaluate(`window.BeesonEditor.open(${js(page.source)})`);
    assert.deepEqual(s.problems, []);
    await page.evaluate(`Reveal.slide(${n})`);
    await frames(page);
    return page;
  }

  async function roundTrip(page, base, undos = 1) {
    const edited = await render(page);
    assert.notEqual(edited, base, 'the action does not change the file');
    for (let i = 0; i < undos; i++) await undo(page);
    assert.equal(await render(page), base, 'the undo does not give the file back byte for byte');
    for (let i = 0; i < undos; i++) await redo(page);
    assert.equal(await render(page), edited, 'the redo does not write the edit again');
    const { text } = await saveAndReopen(page, `r15-4-${++saves}.html`);
    assert.equal(text, edited);
    assert.deepEqual(page.errors, []);
    return edited;
  }

  const find = (selector, needle = '') => `[...document.querySelectorAll(${js(selector)})].find((el) => el.getBoundingClientRect().width && el.textContent.includes(${js(needle)}))`;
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

  const starts = (page) => page.evaluate(`[...document.querySelectorAll('.reveal section.present > ol')].map((ol) => ol.start)`);

  const cutPart = (text) => text.slice(text.indexOf('<li>Alpha'), text.indexOf('<li>Echo'));

  async function cutAfterBravo(page) {
    await caretIn(page, 'Bravo');
    await press(page, 'Enter');
    await press(page, 'Enter');
    const cut = await render(page);
    assert.match(cutPart(cut), /<li>Bravo<\/li>\n {2}<\/ol>\n {2}<p><\/p>\n {2}<ol start="3">\n {4}<li>Charlie<\/li>/);
    return cut;
  }

  for (const platform of ['other']) {
    if (platform === 'other') test(`the start of a list cut off by Return goes on with the count of the list before it, at an added and a removed item (${platform})`, async (t) => {
      const page = await load(t, platform, LISTS, 0);
      const cut = await cutAfterBravo(page);
      await caretIn(page, 'Alpha');
      await press(page, 'Enter');
      await type(page, 'Ab');
      const added = await render(page);
      assert.match(cutPart(added), /<li>Ab<\/li>\n {4}<li>Bravo<\/li>\n {2}<\/ol>\n {2}<p><\/p>\n {2}<ol start="4">\n {4}<li>Charlie<\/li>/, `the second list does not go on from 3: ${cutPart(added)}`);
      assert.deepEqual(await starts(page), [1, 4, 7]);
      await roundTrip(page, cut, 2);
      await caretIn(page, 'Bravo', false);
      await press(page, 'Backspace');
      const joined = await render(page);
      assert.match(cutPart(joined), /<li>AbBravo<\/li>\n {2}<\/ol>\n {2}<p><\/p>\n {2}<ol start="3">\n {4}<li>Charlie<\/li>/, `the second list does not go on from 2: ${cutPart(joined)}`);
      assert.deepEqual(await starts(page), [1, 3, 7]);
      await roundTrip(page, added);
    });

  }


});
