import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { open, sessionUrl, talk } from './helpers/client.mjs';
import { center, click, drag, frames, press } from './helpers/editor.mjs';

const FRESH = `for (const k of ['beeson-nav', 'beeson-files', 'beeson-files-w', 'beeson-inspector', 'beeson-inspector-w']) localStorage.removeItem(k);`;
const LEFT = '.beeson-edit-bottom .dock.left';
const RIGHT = '.beeson-edit-bottom .dock.right';
const TREE = '.beeson-file-tree .row';
const FIXED = `JSON.stringify([...document.querySelectorAll('.beeson-edit-titlebar, .beeson-edit-titlebar button, .beeson-edit-titlebar .file, .beeson-edit-bottom, .beeson-edit-bottom button, .beeson-edit-bottom .count')].map((e) => { const r = e.getBoundingClientRect(); return [e.className, r.x, r.y, r.width, r.height].join(' '); }))`;
const LAYOUT = `(() => {
  const box = (q) => { const r = document.querySelector(q)?.getBoundingClientRect(); return r?.width ? [r.left, r.top, r.right, r.bottom].map(Math.round) : null; };
  return { tree: box('.beeson-edit-files'), canvas: box('.beeson-edit-canvas'), nav: box('.beeson-edit-nav'), inspector: box('.beeson-edit-inspector'), slide: box('.reveal:not(.beeson-peek)'), status: box('.beeson-edit-bottom'), window: [innerWidth, innerHeight] };
})()`;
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

async function load(t, size = { width: 1440, height: 900 }, clear = true) {
  const page = await open(browser, sessionUrl(server.edit), { ...size, name: `Ann ${++visits}`, script: clear ? FRESH : '' });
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

test('the panes, the slide, and the navigator fill the window without an overlap, with each pane open and closed', { timeout: 120_000 }, async (t) => {
  for (const size of [{ width: 1440, height: 900 }, { width: 1000, height: 700 }]) {
    const page = await load(t, size);
    for (const [left, right] of [[true, true], [true, false], [false, true], [false, false]]) {
      if ((await expanded(page, LEFT)) !== left) await click(page, LEFT);
      if ((await expanded(page, RIGHT)) !== right) await click(page, RIGHT);
      await frames(page);
      const b = await page.evaluate(LAYOUT);
      const what = JSON.stringify(b);
      assert.equal(!!b.tree, left, what);
      assert.equal(!!b.inspector, right, what);
      assert.equal(b.canvas[0], b.tree?.[2] ?? 0, what);
      assert.equal(b.canvas[2], b.inspector?.[0] ?? size.width, what);
      assert.deepEqual([b.nav[0], b.nav[1], b.nav[2], b.nav[3]], [b.canvas[0], b.canvas[3], b.canvas[2], b.status[1]], what);
      assert.ok(b.slide[0] >= b.canvas[0] && b.slide[1] >= b.canvas[1] && b.slide[2] <= b.canvas[2] && b.slide[3] <= b.canvas[3], what);
    }
    assert.deepEqual(page.errors, []);
  }
});

test('each pane is widened by a drag of its edge within its limits, is closed 36 px below its minimum, and opens again at its width', { timeout: 120_000 }, async (t) => {
  const page = await load(t);
  for (const [icon, pane, side, way, { min, start, max }] of [
    [LEFT, '.beeson-edit-files', '.beeson-edit-edge.left', 1, { min: 164, start: 220, max: 480 }],
    [RIGHT, '.beeson-edit-inspector', '.beeson-edit-edge.right', -1, { min: 264, start: 300, max: 560 }],
  ]) {
    if (!(await expanded(page, icon))) await click(page, icon);
    await frames(page);
    assert.equal(await width(page, pane), start);
    const pull = async (by) => {
      await drag(page, await center(page, side), { dx: way * by });
      await frames(page);
    };
    await pull(60);
    assert.equal(await width(page, pane), start + 60);
    await pull(900);
    assert.equal(await width(page, pane), max);
    await pull(min - max - 30);
    assert.equal(await width(page, pane), min, 'a drag of 30 px past the minimum closes the pane');
    await pull(40);
    await pull(-40 - 40);
    assert.equal(await expanded(page, icon), false, 'a drag of 40 px past the minimum does not close the pane');
    await click(page, icon);
    await frames(page);
    assert.equal(await width(page, pane), min + 40, 'the pane does not open at the width it had before the drag');
    await click(page, side, { count: 2 });
    await frames(page);
    assert.equal(await width(page, pane), start, 'a double-click does not give the first width');
    await page.evaluate(`document.querySelector('${side}').focus()`);
    const [wider, narrower] = way > 0 ? ['ArrowRight', 'ArrowLeft'] : ['ArrowLeft', 'ArrowRight'];
    await press(page, wider);
    const one = (await width(page, pane)) - start;
    assert.ok(one > 0, `${wider} does not widen the pane`);
    await press(page, narrower);
    assert.equal(await width(page, pane), start);
    for (const [key, want] of [['End', max], ['Home', min]]) {
      await press(page, key);
      assert.equal(await width(page, pane), want, key);
      assert.equal(await page.evaluate(`document.querySelector('${side}').getAttribute('aria-valuenow')`), String(want));
    }
    await press(page, 'Enter');
    await frames(page);
    assert.equal(await expanded(page, icon), false, 'Enter on the edge does not close the pane');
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

test('a click on an object leaves the closed inspector closed and Steps open', { timeout: 120_000 }, async (t) => {
  const page = await load(t);
  const object = '.reveal section.present h2, .reveal section.present h1';
  await exec(page, 'view.steps');
  await frames(page);
  await click(page, object);
  await frames(page);
  assert.equal(await page.evaluate(PANE), 'Steps');
  await click(page, RIGHT);
  await press(page, 'Escape');
  await press(page, 'Escape');
  await click(page, object);
  await frames(page);
  assert.equal(await expanded(page, RIGHT), false, 'a click on an object opens the inspector');
  assert.deepEqual(page.errors, []);
});

test('the File Tree and the widths of the panes are kept on the device', { timeout: 120_000 }, async (t) => {
  const page = await load(t);
  assert.equal(await expanded(page, LEFT), false, 'the File Tree is open at the first visit');
  await click(page, LEFT);
  await page.waitFor(`!!document.querySelector('${TREE}')`, 10_000);
  await drag(page, await center(page, '.beeson-edit-edge.left'), { dx: 70 });
  await frames(page);
  await page.close();
  const again = await load(t, undefined, false);
  await again.waitFor(`!!document.querySelector('${TREE}')`, 10_000);
  assert.equal(await expanded(again, LEFT), true);
  assert.equal(await width(again, '.beeson-edit-files'), 290);
  await click(again, LEFT);
  await again.close();
  const closed = await load(t, undefined, false);
  assert.equal(await expanded(closed, LEFT), false);
  assert.deepEqual(closed.errors, []);
});

test('the title row has the menu at its left end, the title, the inserts in the middle, and Present at its right end, in one row at every width', { timeout: 120_000 }, async (t) => {
  for (const [w, mobile] of [[1440, false], [1000, false], [760, false], [390, true]]) {
    const page = await load(t, { width: w, height: 844, mobile });
    const row = await page.evaluate(`[...document.querySelectorAll('.beeson-edit-titlebar button')].filter((b) => b.getClientRects().length && getComputedStyle(b).visibility === 'visible').map((b) => { const r = b.getBoundingClientRect(); return { name: b.dataset.command ?? b.getAttribute('aria-label') ?? b.textContent, left: r.left, right: r.right, middle: r.top + r.height / 2 }; }).sort((a, b) => a.left - b.left)`);
    const names = row.map((b) => b.name);
    assert.equal(names[0], await page.evaluate(`document.querySelector('.beeson-edit-menubar button').getAttribute('aria-label')`), `${w}: ${names}`);
    assert.equal(names.at(-1), 'file.present', `${w}: ${names}`);
    assert.ok(row.every((b) => Math.abs(b.middle - row[0].middle) <= 1), `${w}: the title bar has more than one row`);
    assert.ok(row.every((b, i) => b.left >= 0 && b.right <= w && (!i || b.left >= row[i - 1].right - 1)), `${w}: ${JSON.stringify(row)}`);
    assert.equal(await page.evaluate('document.documentElement.scrollWidth <= innerWidth'), true, `${w}: the page scrolls sideways`);
    assert.deepEqual(page.errors, []);
  }
});
