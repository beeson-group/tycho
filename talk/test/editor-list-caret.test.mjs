import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { deckSettled, launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { clickText, frames, press, render, saveAndReopen, type } from './helpers/editor.mjs';

describe('the caret after undo of Return or typing', () => {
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
  const state = (page, id) => page.evaluate(`window.BeesonEditor.state(${js(id)})`);
  const exec = (page, id, arg) => page.evaluate(`window.BeesonEditor.exec(${js(id)}${arg === undefined ? '' : `, ${js(arg)}`})`);
  const undo = (page) => page.evaluate('Promise.resolve(window.BeesonEditor.undo()).then(() => true)');
  const redo = (page) => page.evaluate('Promise.resolve(window.BeesonEditor.redo()).then(() => true)');
  let saves = 0;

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
  const find = (needle) => `[...document.querySelectorAll('${SLIDE} p, ${SLIDE} li')].find((el) => el.getBoundingClientRect().width && el.textContent.includes(${js(needle)}))`;

  const pointOf = (page, needle) => page.evaluate(`(() => {
  const r = ${find(needle)}.getClientRects()[0];
  return { x: r.left + Math.min(r.width / 2, 80), y: r.top + r.height / 2 };
})()`);

  const selected = (page) => page.evaluate(`(() => {
  const el = document.activeElement;
  return { els: window.BeesonEditor.selection().map((e) => e.localName), caret: !!el && !!el.closest('.reveal .slides') && el.isContentEditable };
})()`);

  async function key(page, ch) {
    const base = { key: ch, code: `Key${ch.toUpperCase()}`, windowsVirtualKeyCode: ch.toUpperCase().charCodeAt(0), modifiers: 0 };
    const before = await render(page);
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', ...base, text: ch, unmodifiedText: ch });
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
    await page.waitFor(`window.BeesonEditor.render() !== ${js(before)}`);
    await frames(page);
  }

  async function typedIn(page, base, needle, ch) {
    await key(page, ch);
    const text = await render(page);
    assert.equal(text.length, base.length + 1, `the key ${ch} is not typed`);
    let i = 0;
    while (text[i] === base[i]) i++;
    assert.equal(text[i], ch);
    assert.equal(text.slice(0, i) + text.slice(i + 1), base);
    const at = base.indexOf(needle);
    assert.ok(i >= at && i <= at + needle.length, `the key ${ch} is not typed into the text of ${needle}`);
  }

  const DESIGN = "Design the complete slide first, then break it up into steps. Direct the viewer's attention.";
  const SAME = 'Two elements with the same index are shown together.';

  for (const platform of PLATFORMS) {
    test(`after an undo and a redo of Return in a paragraph or in a list item, the caret stays in the text (${platform})`, async (t) => {
      const page = await load(t, platform, 'test-deck.html', 2);
      for (const needle of [DESIGN, SAME]) {
        await clickText(page, await pointOf(page, needle));
        await caretIn(page, needle);
        await press(page, 'Enter');
        await wait(page);
        const split = await render(page);
        assert.notEqual(split, page.source, 'Return does not change the file');
        await press(page, 'Mod+Z');
        await wait(page);
        assert.equal(await render(page), page.source);
        assert.deepEqual(await selected(page), { els: [], caret: true }, 'the caret is not in the text after the undo');
        await press(page, 'Mod+Shift+Z');
        await wait(page);
        assert.equal(await render(page), split);
        assert.deepEqual(await selected(page), { els: [], caret: true }, 'the caret is not in the text after the redo');
        await press(page, 'Mod+Z');
        await wait(page);
        await typedIn(page, page.source, needle, 'q');
        await undo(page);
        assert.equal(await render(page), page.source);
      }
      assert.deepEqual(page.errors, []);
    });

  }

  const caretIn = (page, needle, all = false) => page.evaluate(`(() => {
  const li = ${find(needle)};
  const n = [...li.childNodes].find((c) => c.nodeType === 3 && c.data.trim());
  li.closest('[contenteditable="true"]').focus();
  if (${all}) getSelection().setBaseAndExtent(n, 0, n, n.length);
  else getSelection().collapse(n, n.length);
})()`);

  const cutPart = (text) => text.slice(text.indexOf('<li>Alpha'), text.indexOf('<li>Echo'));

  async function roundTrip(page, base) {
    const edited = await render(page);
    assert.notEqual(edited, base, 'the action does not change the file');
    await undo(page);
    assert.equal(await render(page), base, 'the undo does not give the file back byte for byte');
    await redo(page);
    assert.equal(await render(page), edited, 'the redo does not write the edit again');
    const { text } = await saveAndReopen(page, `r15-13-${++saves}.html`);
    assert.equal(text, edited);
    assert.deepEqual(page.errors, []);
  }

  for (const platform of ['other']) {
    for (const [text, items] of [['\nA\nB', ['A', 'B']], ['\n\nA', ['A']], [' \r\nA\n', ['A']]]) {
      test(`a paste of ${js(text)} into an empty item makes an item for each line with text, in the same list (${platform})`, async (t) => {
        const page = await load(t, platform, LISTS, 0);
        await caretIn(page, 'Bravo');
        await press(page, 'Enter');
        await wait(page);
        const empty = await render(page);
        await exec(page, 'edit.paste', text);
        await wait(page);
        const part = cutPart(await render(page));
        assert.equal(part, `<li>Alpha</li>\n    <li>Bravo</li>\n    ${items.map((i) => `<li>${i}</li>\n    `).join('')}<li>Charlie</li>\n    <li>Delta</li>\n    `, `the paste does not make items of the list: ${part}`);
        assert.equal((await state(page, 'edit.undo')).label, 'Undo Paste');
        await roundTrip(page, empty);
      });
    }

  }

});

describe('pastes with blank lines, and undo of Return', () => {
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
  let saves = 0;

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

  async function roundTrip(page, base) {
    const edited = await render(page);
    assert.notEqual(edited, base, 'the action does not change the file');
    await undo(page);
    assert.equal(await render(page), base, 'the undo does not give the file back byte for byte');
    await redo(page);
    assert.equal(await render(page), edited, 'the redo does not write the edit again');
    const { text } = await saveAndReopen(page, `r17-7-${++saves}.html`);
    assert.equal(text, edited);
    assert.deepEqual(page.errors, []);
    return edited;
  }

  async function undoAll(page) {
    for (let n = 0; n < 20 && (await state(page)).enabled; n++) await undo(page);
    assert.equal(await render(page), page.source, 'the undo of every entry does not give the file back byte for byte');
  }
  const state = (page) => page.evaluate(`window.BeesonEditor.state('edit.undo')`);

  const SLIDE = '.reveal .slides section.present';
  const find = (needle) => `[...document.querySelectorAll('${SLIDE} li')].find((el) => el.getBoundingClientRect().width && el.textContent.includes(${js(needle)}))`;

  const caretIn = (page, needle, at = null) => page.evaluate(`(() => {
  const li = ${find(needle)};
  const n = [...li.childNodes].filter((c) => c.nodeType === 3 && c.data.trim()).at(${at === null ? -1 : 0});
  li.closest('[contenteditable="true"]').focus();
  if (${at === true}) getSelection().setBaseAndExtent(n, 0, n, n.length);
  else getSelection().collapse(n, ${at === null ? 'n.length' : Number(at)});
})()`);

  const caretInParagraph = (page, text) => page.evaluate(`(() => {
  const p = [...document.querySelectorAll('${SLIDE} > p')].find((p) => p.textContent.trim() === ${js(text)});
  p.closest('[contenteditable="true"]').focus();
  getSelection().collapse(p.firstChild ?? p, 0);
})()`);

  async function key(page, ch) {
    const base = { key: ch, code: `Key${ch.toUpperCase()}`, windowsVirtualKeyCode: ch.toUpperCase().charCodeAt(0), modifiers: ch === ch.toUpperCase() ? 8 : 0 };
    const before = await render(page);
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', ...base, text: ch, unmodifiedText: ch });
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
    await page.waitFor(`window.BeesonEditor.render() !== ${js(before)}`);
    await frames(page);
  }

  async function typedAt(page, base, where, ch) {
    await key(page, ch);
    const text = await render(page);
    const at = base.indexOf(where.replace('|', ''));
    assert.ok(at >= 0, `${where} is not in the file`);
    const i = at + where.indexOf('|');
    let d = 0;
    while (d < text.length && text[d] === base[d]) d++;
    const got = text.length === base.length ? 'nowhere' : js(text.slice(Math.max(0, d - 30), d + 30));
    assert.ok(text === base.slice(0, i) + ch + base.slice(i), `the key ${ch} is not typed at ${js(where)} but ${got}`);
  }

  const SAME = 'Two elements with the same index are shown together.';

  const STEPS = [
    ['the first undo', [undo1], (n) => `<li>${n}</li>\n    <li>|</li>`],
    ['the second undo', [undo1, undo1], (n) => `<li>${n}|</li>`],
    ['the first redo', [undo1, undo1, redo1], (n) => `<li>${n}</li>\n    <li>|</li>`],
    ['the second redo', [undo1, undo1, redo1, redo1], (n) => `<li>${n}</li>\n  </ol>\n  <p>|</p>`],
  ];
  async function undo1(page) { await press(page, 'Mod+Z'); await wait(page); }
  async function redo1(page) { await press(page, 'Mod+Shift+Z'); await wait(page); }

  for (const platform of PLATFORMS) {
    test(`after Return twice at the end of an item, or once in its middle, and each undo and redo, a typed key is written in the text of the step (${platform})`, async (t) => {
      const page = await load(t, platform, LISTS, 0);
      for (const [name, steps, where] of STEPS) {
        await caretIn(page, 'Echo');
        await press(page, 'Enter');
        await wait(page);
        const one = await render(page);
        await press(page, 'Enter');
        await wait(page);
        const two = await render(page);
        for (const step of steps) await step(page);
        const base = [one, page.source, one, two][steps.length - 1];
        assert.equal(await render(page), base, `the text after ${name}`);
        assert.deepEqual(await page.evaluate('window.BeesonEditor.selection().map((el) => el.localName)'), [], `a block is selected after ${name}`);
        await typedAt(page, base, where('Echo'), 'q');
        await undo(page);
        assert.equal(await render(page), base);
        await undoAll(page);
      }
      await caretIn(page, 'Bravo', 2);
      await press(page, 'Enter');
      await wait(page);
      const split = await render(page);
      assert.ok(split.includes('<li>Br</li>\n    <li>avo</li>'));
      await undo1(page);
      assert.equal(await render(page), page.source);
      await redo1(page);
      assert.equal(await render(page), split);
      await typedAt(page, split, '<li>|avo</li>', 'q');
      await undo(page);
      await undoAll(page);
    });

  }

  for (const platform of ['other']) {
    test(`a forward Delete in the empty paragraph between two lists joins the lists, and Backspace at the start of its text joins this onto the last item too (${platform})`, async (t) => {
      const page = await load(t, platform, 'test-deck.html', 2);
      await caretIn(page, SAME);
      await press(page, 'Enter');
      await press(page, 'Enter');
      await wait(page);
      const empty = await render(page);
      assert.ok(empty.includes(`${SAME}</li>\n  </ul>\n  <p></p>\n  <ul>`));
      await press(page, 'Delete');
      await wait(page);
      assert.equal(await render(page), page.source);
      assert.equal(await undoLabel(page), 'Undo Join Paragraphs');
      await roundTrip(page, empty);
      await caretIn(page, SAME);
      await press(page, 'Enter');
      await press(page, 'Enter');
      await type(page, 'Between');
      await page.waitFor(`window.BeesonEditor.state('edit.undo').label === 'Undo Typing'`);
      const between = await render(page);
      assert.ok(between.includes(`${SAME}</li>\n  </ul>\n  <p>Between</p>\n  <ul>`));
      await caretInParagraph(page, 'Between');
      await press(page, 'Backspace');
      await wait(page);
      assert.equal(await render(page), page.source.replace(`${SAME}</li>`, `${SAME}Between</li>`));
      assert.equal(await undoLabel(page), 'Undo Join Paragraphs');
      await typedAt(page, await render(page), `${SAME}|Between</li>`, 'q');
      await undo(page);
      await roundTrip(page, between);
    });
  }

});
