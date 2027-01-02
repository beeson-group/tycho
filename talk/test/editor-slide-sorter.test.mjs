import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { deckSettled, launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { byteExact, click, clickText, drag, frames, press, render, saveAndReopen,  } from './helpers/editor.mjs';

describe('the close and keys of Slide Sorter', () => {
  const DECK = 'test-deck.html';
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
  const exec = (page, id, arg) => page.evaluate(`window.BeesonEditor.exec(${js(id)}${arg ? `, ${js(arg)}` : ''})`);
  const sleep = (ms) => new Promise((d) => setTimeout(d, ms));

  async function load(t, platform, { n = 0 } = {}) {
    const page = await browser.newPage({ width: 1600, height: 1000 });
    t.after(() => page.close().catch(() => {}));
    await page.send('Page.bringToFront');
    const url = `${server.origin}/${DECK}?edit&still&edit-platform=${platform}`;
    await page.send('Storage.clearDataForOrigin', { origin: server.origin, storageTypes: 'local_storage' });
    await page.goto(url);
    await page.waitFor(deckSettled);
    await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
    page.source = readFileSync(DECK, 'utf8');
    const status = await page.evaluate(`window.BeesonEditor.open(${js(page.source)})`);
    assert.deepEqual(status.problems, []);
    await page.evaluate(`Reveal.slide(${n})`);
    await frames(page);
    return page;
  }

  const itemAt = (page, label) =>
    page.evaluate(`(() => {
    const item = [...document.querySelectorAll('.beeson-edit-menu .item')].find((i) => i.querySelector('.label')?.textContent === ${js(label)});
    if (!item) return null;
    const r = item.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);

  async function choose(page, bar, label) {
    const i = await page.evaluate(`[...document.querySelectorAll('.beeson-edit-menubar [role=menuitem]')].findIndex((b) => b.textContent === ${js(bar)})`);
    assert.ok(i >= 0, `the menu bar does not have ${bar}`);
    await click(page, `.beeson-edit-menubar [role=menuitem]:nth-child(${i + 1})`);
    const at = await itemAt(page, label);
    assert.ok(at, `the ${bar} menu does not have ${label}`);
    await clickText(page, at);
  }

  async function readMenu(page, bar) {
    const i = await page.evaluate(`[...document.querySelectorAll('.beeson-edit-menubar [role=menuitem]')].findIndex((b) => b.textContent === ${js(bar)})`);
    await click(page, `.beeson-edit-menubar [role=menuitem]:nth-child(${i + 1})`);
    const items = await page.evaluate(`[...document.querySelectorAll('.beeson-edit-menu .item')].map((i) => ({ label: i.querySelector('.label')?.textContent, keys: i.querySelector('.keys')?.textContent ?? '', enabled: i.getAttribute('aria-disabled') !== 'true' }))`);
    await page.evaluate('window.BeesonEditorShell.closeMenus(); true');
    return items;
  }

  const SPY = `(() => {
  window.__keys = [];
  window.__opened = [];
  window.addEventListener('keydown', (ev) => { if (ev.key === 'p' || ev.key === 'P') window.__keys.push(ev.defaultPrevented); }, true);
  window.open = (url) => { window.__opened.push(String(url)); return null; };
  return true;
})()`;

  for (const platform of PLATFORMS) {
    test(`Mod+P and File > Print… open the print view of the deck (${platform})`, async (t) => {
      const page = await load(t, platform, { n: 4 });
      await page.evaluate(SPY);
      const file = await readMenu(page, 'File');
      assert.deepEqual(file.at(-1), { label: 'Print…', keys: platform === 'mac' ? '⌘P' : 'Ctrl+P', enabled: true });
      await clickText(page, { x: 700, y: 200 });
      await press(page, 'Mod+P');
      await sleep(300);
      assert.deepEqual(await page.evaluate('window.__keys'), [true], 'the key is left to the browser');
      const opened = await page.evaluate('window.__opened');
      assert.equal(opened.length, 1);
      assert.match(opened[0], /[?&]print-pdf/);
      assert.doesNotMatch(opened[0], /[?&]edit(&|$)/);
      await choose(page, 'File', 'Print…');
      await sleep(300);
      assert.equal((await page.evaluate('window.__opened')).length, 2);
      await exec(page, 'slide.hide');
      await press(page, 'Mod+P');
      await page.waitFor(`[...document.querySelectorAll('dialog[open] button')].some((b) => b.textContent === 'Save and print')`);
      const buttons = await page.evaluate(`[...document.querySelectorAll('dialog[open] button')].map((b) => b.textContent)`);
      assert.deepEqual(buttons.slice(-3), ['Save and print', 'Print the saved file', 'Cancel']);
      await press(page, 'Escape');
      await sleep(200);
      assert.equal((await page.evaluate('window.__opened')).length, 2);
      assert.deepEqual(page.errors, []);
    });
  }

});

describe('Slide Sorter sections and the Add Slide popover', () => {
  const DECK = 'test-deck.html';
  const LAYOUTS = 'test/pages/editor-layouts.html';
  const SORTER = '.beeson-edit-sorter';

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
  const exec = (page, id, arg) => page.evaluate(`window.BeesonEditor.exec(${js(id)}${arg === undefined ? '' : `, ${js(arg)}`})`);
  const state = (page, id) => page.evaluate(`window.BeesonEditor.state(${js(id)})`);
  const undo = (page) => page.evaluate('window.BeesonEditor.undo()');
  const redo = (page) => page.evaluate('window.BeesonEditor.redo()');
  const rect = (page, selector) => page.evaluate(`(() => { const e = [...document.querySelectorAll(${js(selector)})].find((e) => e.getBoundingClientRect().width); if (!e) return null; const r = e.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height, x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);

  async function load(t, platform, { deck = LAYOUTS, n = 0 } = {}) {
    const page = await browser.newPage({ width: 1600, height: 1000 });
    t.after(() => page.close().catch(() => {}));
    await page.goto(`${server.origin}/${deck}?edit&still&edit-platform=${platform}`);
    await page.waitFor(deckSettled);
    await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
    page.source = readFileSync(deck, 'utf8');
    const s = await page.evaluate(`window.BeesonEditor.open(${js(page.source)})`);
    assert.deepEqual(s.problems, []);
    if (!(await state(page, 'shell.format')).checked) await exec(page, 'shell.format');
    await page.evaluate(`Reveal.slide(${n})`);
    await frames(page);
    return page;
  }

  let saves = 0;
  async function roundTrip(page, edited) {
    assert.equal(await render(page), edited);
    await undo(page);
    await byteExact(page);
    await redo(page);
    assert.equal(await render(page), edited);
    const { text } = await saveAndReopen(page, `r7-7-${++saves}.html`);
    assert.equal(text, edited);
    page.source = text;
  }

  function reordered(source, order) {
    const units = [...source.matchAll(/\s*(?:<!--[\s\S]*?-->\s*)*<section[\s\S]*?<\/section>/g)];
    const start = units[0].index;
    const end = units.at(-1).index + units.at(-1)[0].length;
    return source.slice(0, start) + order.map((i) => units[i][0]).join('') + source.slice(end);
  }

  const heads = (page) => page.evaluate(`[...document.querySelectorAll('${SORTER} .head')].map((h) => h.querySelector('.name').textContent + ' ' + h.querySelector('.n').textContent)`);
  const headOf = (name) => `[...document.querySelectorAll('${SORTER} .head')].find((h) => h.querySelector('.name').textContent === ${js(name)})`;
  const nameAt = (page, name) => page.evaluate(`(() => { const r = ${headOf(name)}.querySelector('.name').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, top: r.top }; })()`);
  const picked = (page) => page.evaluate(`[...document.querySelectorAll('${SORTER} .tile[aria-selected="true"]')].map((t) => Number(t.querySelector('.no').textContent))`);
  const undoLabel = (page) => page.evaluate(`window.BeesonEditor.state('edit.undo').label`);

  for (const platform of ['other']) {
    if (platform === 'other') test(`a drag of a section head in the light table moves the section slide with its slides as one entry (${platform})`, async (t) => {
      const page = await load(t, platform, { deck: DECK, n: 4 });
      await exec(page, 'view.lightTable');
      await frames(page);
      assert.deepEqual(await heads(page), ['Opening 1 slide', 'Chapter one 5 slides', 'Chapter two 7 slides']);
      await click(page, await nameAt(page, 'Chapter one'));
      await frames(page);
      assert.deepEqual(await picked(page), [2, 3, 4, 5, 6]);
      assert.equal(await page.evaluate(`${headOf('Chapter one')}.classList.contains('picked')`), true);
      const from = await nameAt(page, 'Chapter two');
      const to = await nameAt(page, 'Chapter one');
      await drag(page, from, { dy: to.y - from.y - 6, hold: true });
      const line = await rect(page, `${SORTER} .drop.across`);
      assert.ok(line && line.width > 600 && line.top < to.top, `the drop line is at ${js(line)}`);
      await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: from.x, y: to.y - 6, button: 'left', clickCount: 1 });
      await page.waitFor(`document.querySelectorAll('.reveal .slides > section')[1].querySelector('h2')?.textContent === 'Chapter two'`);
      await frames(page);
      assert.deepEqual(await heads(page), ['Opening 1 slide', 'Chapter two 7 slides', 'Appendix 5 slides']);
      assert.deepEqual(await picked(page), [2, 3, 4, 5, 6, 7, 8]);
      assert.equal(await undoLabel(page), 'Undo Move Section');
      await roundTrip(page, reordered(page.source, [0, 6, 7, 8, 9, 10, 11, 12, 1, 2, 3, 4, 5]));
      await frames(page);
      const before = await undoLabel(page);
      const again = await nameAt(page, 'Chapter two');
      await drag(page, again, { dy: 8 });
      await frames(page);
      await byteExact(page);
      assert.equal(await undoLabel(page), before);
      assert.deepEqual(page.errors, []);
    });

  }
});

