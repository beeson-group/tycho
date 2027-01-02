import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { readFileSync } from 'node:fs';
import { deckSettled, launch } from '../scripts/chrome.mjs';
import { byteExact, clickText, editorPage, press, render, saveAndReopen, state, type } from './helpers/editor.mjs';
import { serve } from '../scripts/webdriver.mjs';

const LAYOUTS = 'test/pages/editor-layouts.html';
const PLATFORMS = ['mac', 'other'];
const HEADING = ['<h2>Text, a list, and a backdrop</h2>', '<h2>Text, a list, and a backdrop now</h2>'];

const keysPage = async (browser, platform) => {
  const page = await editorPage(browser, { deck: LAYOUTS, query: `edit&still&edit-platform=${platform}` });
  await page.evaluate(`(() => { window.__keys = []; window.addEventListener('keydown', (e) => window.__keys.push([e.key, e.defaultPrevented]), true); })()`);
  return page;
};

const slide = (page) => page.evaluate('Reveal.getIndices().h');
const prevented = (page) => page.evaluate('window.__keys.splice(0).map(([key, p]) => key + (p ? ":prevented" : ""))');
const blur = (page) => page.evaluate('document.activeElement.blur()');

for (const platform of PLATFORMS) {
  const redo = platform === 'mac' ? 'Mod+Shift+Z' : 'Mod+Y';
  const other = platform === 'mac' ? 'Mod+Y' : 'Mod+Shift+Z';
  const fallback = platform === 'mac' ? 'Ctrl+Z' : 'Meta+Z';

  test(`undo and redo are named after the typing and run by every key of ${platform}`, async (t) => {
    const browser = await launch();
    t.after(() => browser.close());
    const page = await keysPage(browser, platform);
    await page.evaluate('Reveal.slide(2)');
    await clickText(page, '.reveal section.present > h2');
    await press(page, 'End');
    await type(page, ' now');
    await byteExact(page, [HEADING]);
    assert.equal((await page.evaluate(`window.BeesonEditor.state('edit.undo')`)).label, 'Undo Typing');
    assert.equal((await page.evaluate(`window.BeesonEditor.state('edit.redo')`)).label, 'Redo');
    await press(page, 'Mod+Z');
    await page.waitFor('!window.BeesonEditor.status().undo');
    await byteExact(page);
    assert.deepEqual(await page.evaluate(`window.BeesonEditor.state('edit.redo')`), { id: 'edit.redo', label: 'Redo Typing', enabled: true, checked: null });
    await press(page, redo);
    await page.waitFor('!window.BeesonEditor.status().redo');
    await byteExact(page, [HEADING]);
    await press(page, fallback);
    await page.waitFor('!window.BeesonEditor.status().undo');
    await byteExact(page);
    await press(page, other);
    await page.waitFor('!window.BeesonEditor.status().redo');
    await byteExact(page, [HEADING]);
    assert.deepEqual(await prevented(page), ['End', 'z:prevented', redo.endsWith('Z') ? 'Z:prevented' : 'y:prevented', 'z:prevented', other.endsWith('Z') ? 'Z:prevented' : 'y:prevented']);
    assert.deepEqual(page.errors, []);
  });

  test(`in a text, Backspace and the clipboard keys are left to the browser, and Select All is a command, on ${platform}`, async (t) => {
    const browser = await launch();
    t.after(() => browser.close());
    const page = await keysPage(browser, platform);
    await page.evaluate('Reveal.slide(2)');
    await clickText(page, '.reveal section.present > h2');
    await press(page, 'End');
    for (const key of ['Backspace', 'Mod+A', 'Mod+C', 'Mod+X', 'Mod+V', 'D', 'G', 'PageDown', 'Home']) await press(page, key);
    assert.deepEqual(await prevented(page), ['End', 'Backspace', 'a:prevented', 'c', 'x', 'v', 'd', 'g', 'PageDown', 'Home']);
    assert.equal(await slide(page), 2);
    assert.equal(await page.evaluate('window.BeesonEditor.status().undo'), true);
    assert.deepEqual(page.errors, []);
  });

  if (platform === 'other') test(`F6 moves the focus through the regions of the window on ${platform}`, async (t) => {
    const browser = await launch();
    t.after(() => browser.close());
    const page = await keysPage(browser, platform);
    await page.evaluate(`(() => { for (const id of ['view.notes', 'view.steps']) if (!window.BeesonEditor.state(id).checked) window.BeesonEditor.exec(id); if (!window.BeesonEditor.state('view.navigator').checked) window.BeesonEditor.exec('view.navigator'); })()`);
    await blur(page);
    const where = () => page.evaluate(`(() => {
      const a = document.activeElement;
      if (a === document.body) return 'canvas';
      if (a.closest('aside.notes')) return 'notes';
      for (const [name, sel] of [['menubar', '.beeson-edit-menubar'], ['toolbar', '.beeson-edit-top'], ['navigator', '.beeson-edit-nav'], ['inspector', '.beeson-edit-inspector'], ['status', '.beeson-edit-bottom']]) if (a.closest(sel)) return name;
      return a.tagName;
    })()`);
    const seen = [];
    for (let i = 0; i < 7; i++) {
      await press(page, 'F6');
      seen.push(await where());
    }
    assert.deepEqual(seen, ['notes', 'inspector', 'status', 'menubar', 'toolbar', 'navigator', 'canvas']);
    const back = [];
    for (let i = 0; i < 7; i++) {
      await press(page, 'Shift+F6');
      back.push(await where());
    }
    assert.deepEqual(back, ['navigator', 'toolbar', 'menubar', 'status', 'inspector', 'notes', 'canvas']);
    await clickText(page, '.reveal section.present h1');
    await press(page, 'F6');
    assert.equal(await where(), 'notes');
    assert.deepEqual(page.errors, []);
  });

  test(`Save, Save As, Open, and Present are run by their keys on ${platform}`, async (t) => {
    const browser = await launch();
    t.after(() => browser.close());
    const page = await keysPage(browser, platform);
    await page.evaluate(`(() => {
      window.__written = [];
      window.BeesonEditor.attach({ name: 'deck.html', createWritable: async () => ({ write: async (text) => window.__written.push(text), close: async () => {} }) });
      window.showSaveFilePicker = async () => { window.__picker = 'save'; throw new DOMException('cancelled', 'AbortError'); };
      window.showOpenFilePicker = async () => { window.__picker = 'open'; throw new DOMException('cancelled', 'AbortError'); };
    })()`);
    await page.evaluate('Reveal.slide(2)');
    await clickText(page, '.reveal section.present > h2');
    await press(page, 'End');
    await type(page, ' now');
    await press(page, 'Mod+S');
    await page.waitFor('window.__written.length === 1 && !window.BeesonEditor.status().dirty');
    assert.ok((await page.evaluate('window.__written[0]')).includes(HEADING[1]));
    await press(page, 'Mod+Shift+S');
    await page.waitFor(`window.__picker === 'save'`);
    await blur(page);
    await press(page, 'Mod+O');
    await page.waitFor(`window.__picker === 'open'`);
    const SHOW = `document.querySelector('.beeson-edit-show iframe')`;
    await page.evaluate(`window.addEventListener('message', (e) => { try { if (JSON.parse(e.data).eventName === 'ready') window.__ready = true; } catch {} })`);
    const present = async (key, end) => {
      await page.evaluate('window.__ready = false');
      await press(page, key);
      await page.waitFor(`!!${SHOW}?.getAttribute('src')`);
      assert.ok((await page.evaluate(`${SHOW}.src`)).endsWith(end));
      await page.waitFor('window.__ready', 30000);
      await press(page, 'Escape');
      await page.waitFor(`!document.querySelector('.beeson-edit-show')`);
    };
    await present('Mod+Enter', `?still&edit-platform=${platform}&from-editor#/2`);
    await present('Mod+Shift+Enter', `?still&edit-platform=${platform}&from-editor`);
    assert.equal(await slide(page), 0);
    assert.deepEqual(page.errors, []);
  });
}

describe('command keys that act in a text', () => {
  const PLATFORMS = ['mac', 'other'];
  const DECK = 'test-deck.html';
  const FIGURES = 4;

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
  const undoLabel = (page) => state(page, 'edit.undo').then((s) => s.label);
  const undo = (page) => page.evaluate('Promise.resolve(window.BeesonEditor.undo()).then(() => true)');
  const slides = (page) => page.evaluate(`document.querySelectorAll('.reveal .slides > section').length`);

  async function load(t, platform, size = { width: 1600, height: 1000 }) {
    const page = await browser.newPage(size);
    t.after(() => page.close().catch(() => {}));
    const url = `${server.origin}/${DECK}?edit&still&theme=light&edit-platform=${platform}`;
    await page.send('Storage.clearDataForOrigin', { origin: server.origin, storageTypes: 'local_storage' });
    await page.goto(url);
    await page.waitFor(deckSettled);
    await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
    page.source = readFileSync(DECK, 'utf8');
    const s = await page.evaluate(`window.BeesonEditor.open(${js(page.source)})`);
    assert.deepEqual(s.problems, []);
    await page.evaluate(`Reveal.slide(${FIGURES})`);
    await wait(page);
    return page;
  }

  const watchKeys = (page) => page.evaluate(`(() => { window.__keys = {}; addEventListener('keydown', (ev) => { window.__keys[ev.key.toLowerCase()] = ev.defaultPrevented; }, true); return true; })()`);
  const prevented = (page, key) => page.evaluate(`window.__keys[${js(key)}] ?? null`);

  async function caret(page) {
    const at = await page.evaluate(`(() => {
    const el = Reveal.getCurrentSlide().querySelector(':scope > p');
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let node = w.nextNode(); node; node = w.nextNode()) {
      const i = node.textContent.indexOf('matplotlib');
      if (i < 0) continue;
      const r = document.createRange(); r.setStart(node, i + 4); r.setEnd(node, i + 5);
      const b = r.getBoundingClientRect(); return { x: b.left + 1, y: b.top + b.height / 2 };
    }
    return null;
  })()`);
    await clickText(page, at);
    await wait(page);
    assert.equal(await page.evaluate(`document.activeElement.matches('p') && document.activeElement.isContentEditable`), true, 'the click does not put the caret into the paragraph');
  }

  const KEYS = {
    mac: { hide: 'Mod+Shift+H' },
    other: { hide: 'Ctrl+Shift+H' },
  };

  for (const platform of PLATFORMS) {
    const K = KEYS[platform];

    test(`the keys of New Slide and Hide Slide act with the caret in a paragraph (${platform})`, async (t) => {
      const page = await load(t, platform);
      await watchKeys(page);
      const n = await slides(page);
      await caret(page);
      await press(page, 'Ctrl+M');
      await wait(page, 300);
      assert.equal(await slides(page), n + 1, 'Ctrl+M in a text does not make a new slide');
      assert.equal(await undoLabel(page), 'Undo New Slide');
      assert.equal(await prevented(page, 'm'), true);
      await undo(page);
      await wait(page);
      assert.equal(await render(page), page.source);
      await page.evaluate(`Reveal.slide(${FIGURES})`);
      await wait(page);
      await caret(page);
      await press(page, K.hide);
      await wait(page);
      assert.equal(await undoLabel(page), 'Undo Hide Slide', `${K.hide} in a text does not hide the slide`);
      assert.equal(await page.evaluate(`document.querySelectorAll('.reveal .slides > section')[${FIGURES}].getAttribute('data-visibility')`), 'hidden');
      const hidden = await render(page);
      await undo(page);
      await wait(page);
      assert.equal(await render(page), page.source);
      await page.evaluate('Promise.resolve(window.BeesonEditor.redo()).then(() => true)');
      assert.equal(await render(page), hidden);
      await undo(page);
      await page.evaluate(`Reveal.slide(${FIGURES})`);
      await wait(page);
      await caret(page);
      await press(page, 'Shift+2');
      await press(page, 'd');
      await press(page, 'Shift+0');
      await wait(page);
      assert.equal((await state(page, 'zoom.fit')).checked, true, 'Shift+2 or Shift+0 in a text zooms');
      assert.ok((await render(page)).includes('matp2d0lotlib'), 'Shift+2, D, and Shift+0 are not typed into the text');
      assert.equal(await undoLabel(page), 'Undo Typing');
      const { text } = await saveAndReopen(page, `r17-8-keys-${platform}.html`);
      assert.equal(text, await render(page));
      assert.deepEqual(page.errors, []);
    });

  }


});

