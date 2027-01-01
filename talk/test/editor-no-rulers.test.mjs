import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { deckSettled, launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { byteExact, click, clickText, frames, press, saveAndReopen, type, undo } from './helpers/editor.mjs';

const DECK = 'test/pages/editor-r32-3.html';
const PLATFORMS = ['mac', 'other'];
const MENUS = ['File', 'Edit', 'Insert', 'Slide', 'Format', 'Arrange', 'View', 'Help'];
const REMOVED = ['Rulers', 'Guides', 'Clear All Guides on Slide', 'Copy Guides', 'Paste Guides', 'Grid and Guides', 'Gridlines', 'Snap to Grid', 'Grid Settings…'];
const KEYS = { mac: ['Mod+R', 'Ctrl+Mod+R', "Mod+'"], other: ['Alt+Shift+R', "Mod+'"] };
const STORE_SETTINGS = `(() => {
  localStorage.setItem('beeson-edit-rulers', '1');
  localStorage.setItem('beeson-edit-grid', '1');
  localStorage.setItem('beeson-edit-grid-snap', '1');
  localStorage.setItem('beeson-edit-grid-spacing', '60');
  localStorage.setItem('beeson-edit-guides-copied', '{"x":[480],"y":[270]}');
  return localStorage.length;
})()`;
const WINDOWS = { '1440 px': { width: 1440, height: 900 }, '390 px': { width: 390, height: 844 } };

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

async function load(t, { platform = 'other', size = WINDOWS['1440 px'], stored = false } = {}) {
  const page = await browser.newPage(size);
  t.after(() => page.close().catch(() => {}));
  await page.goto(`${server.origin}/theme/beeson.css`);
  await page.evaluate('localStorage.clear()');
  if (stored) assert.equal(await page.evaluate(STORE_SETTINGS), 5);
  await page.goto(`${server.origin}/${DECK}?edit&still&edit-platform=${platform}`);
  await page.waitFor(deckSettled);
  await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
  page.source = readFileSync(DECK, 'utf8');
  const status = await page.evaluate(`window.BeesonEditor.open(${JSON.stringify(page.source)})`);
  assert.deepEqual(status.problems, []);
  await frames(page);
  return page;
}

const PLACES = `Object.fromEntries(['.reveal .slides', '.beeson-edit-canvas', '.beeson-edit-top', '.beeson-edit-bottom'].map((selector) => {
  const r = document.querySelector(selector).getBoundingClientRect();
  return [selector, [r.left, r.top, r.width, r.height].map((v) => Math.round(v * 100) / 100)];
}))`;
const places = (page) => page.evaluate(PLACES);

const leaves = (page) => page.evaluate(`(() => {
  const walk = (items) => items.flatMap((i) => i.command ? [i.label ?? window.BeesonEditor.state(i.command).label] : i.items ? walk(typeof i.items === 'function' ? i.items() : i.items) : i.label ? [i.label] : []);
  return ${JSON.stringify(MENUS)}.flatMap((bar) => walk(window.BeesonEditorShell.menuItems(bar)));
})()`);
const shownLabels = (page) => page.evaluate(`[...document.querySelectorAll('.beeson-edit-menu .item .label')].map((l) => l.textContent)`);

for (const platform of PLATFORMS) {
  test(`a slide with data-guides keeps the attribute when another element is edited and the deck is saved, on ${platform}`, async (t) => {
    const page = await load(t, { platform });
    assert.match(page.source, /<section data-guides="x480 y270" data-auto-animate>/);
    await clickText(page, '.reveal section.present > p:not(.fragment)');
    await press(page, 'End');
    await type(page, ' More.');
    await frames(page);
    const { text } = await saveAndReopen(page, `no-rulers-${platform}.html`);
    assert.equal(text, page.source.replace('A paragraph of the text column.', 'A paragraph of the text column. More.'));
    assert.deepEqual(page.errors, []);
  });

  test(`no menu names the rulers, the guides, or the grid, and their keys are left to the browser, on ${platform}`, async (t) => {
    const page = await load(t, { platform });
    const named = (labels) => labels.filter((label) => REMOVED.includes(label));
    const bar = await leaves(page);
    assert.ok(bar.includes('Slide Sorter') && bar.includes('Zoom In'), 'the menus of the menu bar are not read');
    assert.deepEqual(named(bar), [], 'in the menu bar');

    await click(page, '.beeson-edit-split:has(> [data-command="toolbar.view"]) .more');
    await frames(page);
    const view = await shownLabels(page);
    assert.ok(view.includes('Slide Sorter'), 'the View menu of the toolbar is not open');
    assert.deepEqual(named(view), [], 'in the View menu of the toolbar');

    for (const kind of ['canvas', 'element', 'text', 'slide', 'navigator']) {
      await page.evaluate('window.BeesonEditorShell.closeMenus()');
      assert.equal(await page.evaluate(`window.BeesonEditorShell.context(${JSON.stringify(kind)}, 400, 300)`), true, `the menu of ${kind} is not open`);
      const labels = await shownLabels(page);
      assert.ok(labels.length > 0, `the menu of ${kind} is empty`);
      assert.deepEqual(named(labels), [], `in the right-click menu of ${kind}`);
    }
    await page.evaluate('window.BeesonEditorShell.closeMenus()');

    const was = await places(page);
    const parts = () => page.evaluate(`document.querySelectorAll('body *').length`);
    const count = await parts();
    await page.evaluate(`(() => { window.taken = []; addEventListener('keydown', (ev) => setTimeout(() => window.taken.push([ev.key, ev.defaultPrevented]))); return true; })()`);
    for (const key of KEYS[platform]) {
      await press(page, key);
      await frames(page);
      assert.deepEqual(await places(page), was, `${key} moves a part of the page`);
      assert.equal(await parts(), count, `${key} displays a new part`);
    }
    await page.waitFor(`window.taken.length === ${KEYS[platform].length}`);
    assert.deepEqual((await page.evaluate('window.taken')).filter(([, prevented]) => prevented), [], 'the editor takes a key of a removed command');
    await byteExact(page);
    assert.deepEqual(page.errors, []);
  });
}

for (const [name, size] of Object.entries(WINDOWS)) {
  test(`the slide and the bars stay in place over a slide change and a zoom to fit, at ${name}`, async (t) => {
    const page = await load(t, { size });
    const was = await places(page);
    const viewport = await page.evaluate('window.BeesonEditorShell.stage.viewport.toJSON()');
    const [left, top, width, height] = was['.beeson-edit-canvas'];
    assert.deepEqual([viewport.left, viewport.top, viewport.width, viewport.height], [left, top, width, height], 'the canvas has a margin');
    const [x, , w] = was['.reveal .slides'];
    assert.ok(Math.abs(x + w / 2 - (left + width / 2)) <= 1, 'the slide is not centered in the canvas');
    for (const n of [1, 0]) {
      await page.evaluate(`Reveal.slide(${n})`);
      await frames(page);
      assert.deepEqual(await places(page), was, `after the change to slide ${n + 1}`);
    }
    await page.evaluate(`window.BeesonEditor.exec('zoom.in')`);
    await frames(page);
    assert.notDeepEqual((await places(page))['.reveal .slides'], was['.reveal .slides'], 'Zoom In does not zoom');
    await page.evaluate(`window.BeesonEditor.exec('zoom.fit')`);
    await frames(page);
    assert.deepEqual(await places(page), was, 'after a zoom to fit');
    assert.deepEqual(page.errors, []);
  });

  test(`the stored settings of the rulers and the grid are ignored, at ${name}`, async (t) => {
    const was = await places(await load(t, { size }));
    const page = await load(t, { size, stored: true });
    assert.deepEqual(await places(page), was, 'a stored setting moves the slide');
    await clickText(page, '.reveal section.present > p:not(.fragment)');
    await press(page, 'End');
    await type(page, ' More.');
    await undo(page);
    await byteExact(page);
    assert.deepEqual(page.errors, []);
  });
}
