import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { open, sessionUrl, talk } from './helpers/client.mjs';
import { center, click, drag, frames } from './helpers/editor.mjs';

const FRESH = `for (const k of ['beeson-nav', 'beeson-files', 'beeson-files-w', 'beeson-inspector', 'beeson-inspector-w']) localStorage.removeItem(k);`;
const LEFT = '.beeson-edit-bottom .dock.left';
const RIGHT = '.beeson-edit-bottom .dock.right';
const FIXED = `JSON.stringify([...document.querySelectorAll('.beeson-edit-titlebar, .beeson-edit-titlebar button, .beeson-edit-titlebar .file, .beeson-edit-bottom, .beeson-edit-bottom button, .beeson-edit-bottom .count')].map((e) => { const r = e.getBoundingClientRect(); return [e.className, r.x, r.y, r.width, r.height].join(' '); }))`;

const PANE = `(document.querySelector('.beeson-edit-inspector [role="tab"][aria-selected="true"]') ? document.querySelector('.beeson-edit-inspector > h2').textContent : null)`;
const PARTS = `JSON.stringify([...document.querySelectorAll('.beeson-edit-inspector, .beeson-edit-inspector [role="tab"], .beeson-edit-inspector > h2, .beeson-edit-canvas')].map((e) => { const r = e.getBoundingClientRect(); return [e.id || e.localName, r.x, r.y, e.localName === 'h2' ? 0 : r.width, r.height].join(' '); }))`;
const expanded = (page, icon) => page.evaluate(`document.querySelector('${icon}').getAttribute('aria-expanded') === 'true'`);
const arrows = (page, icon) => page.evaluate(`document.querySelectorAll('${icon} svg path').length`);
const width = (page, pane) => page.evaluate(`Math.round(document.querySelector('${pane}').getBoundingClientRect().width)`);
const exec = (page, id) => page.evaluate(`window.BeesonEditor.exec('${id}').then(() => true)`);

let browser;
let server;
const undo = [];
let visits = 0;
before(async () => {
  browser = await launch({ offline: false });
  undo.push(() => browser.close());
  server = await talk({ after: (fn) => undo.push(fn) });
});
after(async () => {
  for (const step of undo.reverse()) await step();
});

async function load(t, size = { width: 1440, height: 900 }) {
  const page = await open(browser, sessionUrl(server.edit), { ...size, name: `Ann ${++visits}`, script: FRESH });
  t.after(() => page.close().catch(() => {}));
  await page.waitFor(`!document.querySelector('${LEFT}.waiting')`, 20_000);
  await frames(page);
  return page;
}

test('the icons at the two ends of the status bar open and close the panes, have an arrow only while a click closes the pane, and move no part of the title and status bars', { timeout: 120_000 }, async (t) => {
  const page = await load(t);
  const fixed = await page.evaluate(FIXED);
  const ends = await page.evaluate(`[...document.querySelectorAll('.beeson-edit-bottom > *')].filter((e) => e.getBoundingClientRect().width).map((e) => e.className).filter((c, i, all) => !i || i === all.length - 1)`);
  assert.deepEqual(ends, ['dock left', 'dock right']);
  for (const [icon, pane] of [[LEFT, '.beeson-edit-files'], [RIGHT, '.beeson-edit-inspector']]) {
    const was = await expanded(page, icon);
    const seen = {};
    for (const on of [!was, was]) {
      await click(page, icon);
      await frames(page);
      assert.equal(await expanded(page, icon), on, pane);
      assert.equal((await width(page, pane)) > 0, on, pane);
      assert.equal(await page.evaluate(FIXED), fixed, `${pane} moves a part of the title bar or of the status bar`);
      seen[on] = await arrows(page, icon);
    }
    assert.ok(seen.true > seen.false, `the icon of ${pane} has no arrow while the pane is open`);
  }
  assert.deepEqual(page.errors, []);
});

test('Format, Steps, Comments, and History are four tabs of one selector, with one width, and no part moves between them', { timeout: 120_000 }, async (t) => {
  const page = await load(t);
  if (!(await expanded(page, RIGHT))) await click(page, RIGHT);
  await drag(page, await center(page, '.beeson-edit-edge.right'), { dx: -50 });
  await frames(page);
  let before = null;
  for (const name of ['Format', 'Steps', 'Comments', 'History', 'Format', 'History', 'Steps', 'Comments']) {
    const tab = `#beeson-edit-tab-${name.toLowerCase()}`;
    await click(page, tab);
    await page.waitFor(`${PANE} === ${JSON.stringify(name)}`, 10_000);
    await frames(page);
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('.beeson-edit-inspector > .panel')].filter((p) => p.getClientRects().length).map((p) => p.id)`), [`beeson-edit-panel-${name.toLowerCase()}`]);
    assert.equal(await page.evaluate(`document.querySelector('${tab}').title`), name);
    assert.equal(await width(page, '.beeson-edit-inspector'), 350, name);
    before ??= await page.evaluate(PARTS);
    assert.equal(await page.evaluate(PARTS), before, name);
  }
  await click(page, RIGHT);
  await frames(page);
  assert.equal(await expanded(page, RIGHT), false);
  await click(page, RIGHT);
  await frames(page);
  assert.equal(await page.evaluate(PANE), 'Comments', 'the icon does not open the pane that it closed');
  assert.deepEqual(page.errors, []);
});

test('on a phone, the four tabs and the slide stay in place when another tab is opened', { timeout: 120_000 }, async (t) => {
  const page = await load(t, { width: 390, height: 844, mobile: true });
  await click(page, RIGHT);
  let before = null;
  for (const name of ['Format', 'History', 'Steps', 'Comments', 'History', 'Format']) {
    await click(page, `#beeson-edit-tab-${name.toLowerCase()}`);
    await page.waitFor(`${PANE} === ${JSON.stringify(name)}`, 10_000);
    await frames(page);
    before ??= await page.evaluate(PARTS);
    assert.equal(await page.evaluate(PARTS), before, name);
  }
  assert.deepEqual(page.errors, []);
});

test('on phones from 320 px, the buttons of the status bar are in view and stay in place when a comment arrives', { timeout: 120_000 }, async (t) => {
  for (const [width, height] of [[320, 568], [360, 640], [375, 667], [390, 844]]) {
    const page = await load(t, { width, height, mobile: true });
    const places = (news) => page.evaluate(`(() => {
      const unread = document.querySelector('.beeson-session-unread');
      unread.hidden = ${!news};
      return [...document.querySelectorAll('.beeson-edit-bottom button')].filter((b) => b.getClientRects().length).map((b) => { const r = b.getBoundingClientRect(); return [b.getAttribute('aria-label') || b.textContent, r.left, r.right, r.left >= 0 && r.right <= innerWidth && r.width >= 40]; });
    })()`);
    const before = await places(false);
    assert.deepEqual(before.filter(([, , , ok]) => !ok), [], `${width} px`);
    assert.deepEqual(await places(true), before, `${width} px`);
    await page.close();
  }
});
