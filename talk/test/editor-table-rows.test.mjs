import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { deckSettled, launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { byteExact, click, drag, frames, LIVE_THUMBS, press, render, saveAndReopen, showPane, state, type } from './helpers/editor.mjs';

describe('rows of a new table', () => {
  const DECK = 'test-deck.html';
  const SIZES = { mac: { width: 1600, height: 1000 }, other: { width: 1920, height: 1080 } };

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
  const undo = (page) => page.evaluate('window.BeesonEditor.undo()');
  const redo = (page) => page.evaluate('window.BeesonEditor.redo()');
  const undoLabel = (page) => page.evaluate(`window.BeesonEditor.state('edit.undo').label`);
  const rect = (page, selector) => page.evaluate(`(() => { const e = [...document.querySelectorAll(${js(selector)})].find((e) => e.getBoundingClientRect().width); if (!e) return null; const r = e.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height, x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);

  async function load(t, platform, { deck = DECK, n = 0 } = {}) {
    const page = await browser.newPage(SIZES[platform]);
    t.after(() => page.close().catch(() => {}));
    await page.send('Page.setInterceptFileChooserDialog', { enabled: true });
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: LIVE_THUMBS });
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
  async function roundTrip(page, edited = null) {
    const text = await render(page);
    if (edited !== null) assert.equal(text, edited);
    assert.notEqual(text, page.source, 'the edit did not change the text');
    await undo(page);
    await byteExact(page);
    await redo(page);
    assert.equal(await render(page), text);
    const saved = await saveAndReopen(page, `r7-8-${++saves}.html`);
    assert.equal(saved.text, text);
    assert.deepEqual(page.errors, []);
    page.source = saved.text;
    return text;
  }

  const EMPTY = 'test/pages/editor-empty-figure-box.html';
  const PLACEHOLDER = '.reveal section.present .beeson-placeholder';
  const shownPlaceholders = (page) => page.evaluate(`[...document.querySelectorAll('.reveal section.present .beeson-placeholder')].filter((p) => p.getBoundingClientRect().width > 0).length`);
  const buttonOf = (page, label) => rect(page, `${PLACEHOLDER} button[aria-label="${label}"]`);

  for (const platform of ['other']) {
    test(`an empty zone or plate displays a placeholder of the editor only, which a save does not write (${platform})`, async (t) => {
      const page = await load(t, platform, { deck: EMPTY, n: 0 });
      for (const n of [0, 1, 2]) {
        await page.evaluate(`Reveal.slide(${n})`);
        await frames(page);
        assert.equal(await shownPlaceholders(page), 1, `slide ${n} does not show one placeholder`);
        const labels = await page.evaluate(`[...document.querySelectorAll('${PLACEHOLDER} button')].map((b) => b.getAttribute('aria-label'))`);
        assert.deepEqual(labels, ['Insert Image', 'Insert Video', 'Insert Table', 'Insert QR Code']);
        const slot = await rect(page, '.reveal section.present :is(.figure-box, .plate)');
        const box = await rect(page, PLACEHOLDER);
        assert.ok(box.left >= slot.left - 0.5 && box.right <= slot.right + 0.5 && box.top >= slot.top - 0.5 && box.bottom <= slot.bottom + 0.5, `the placeholder at ${js(box)} is not inside its slot at ${js(slot)}`);
        const icon = await buttonOf(page, 'Insert Table');
        assert.ok(icon.x > slot.left + slot.width / 4 && icon.x < slot.right - slot.width / 4, 'the icons are not at the center of the slot');
        assert.equal(await page.evaluate(`document.querySelector('${PLACEHOLDER}').textContent`), '');
      }
      const thumb = await page.evaluate(`(() => {
      const hosts = [...document.querySelectorAll('.beeson-edit-nav *')].filter((h) => h.shadowRoot?.querySelector('.beeson-thumb'));
      return hosts.map((h) => [...h.shadowRoot.querySelectorAll('.beeson-placeholder')].filter((p) => p.getBoundingClientRect().width > 0).length);
    })()`);
      assert.ok(thumb.length >= 3, `the navigator draws ${thumb.length} thumbnails`);
      assert.deepEqual([...new Set(thumb)], [0]);
      assert.equal(await render(page), page.source);
      const { text } = await saveAndReopen(page, `r7-8-${++saves}.html`);
      assert.equal(text, page.source, 'the save of a deck with empty zones changed the file');
      assert.equal(await page.evaluate(`window.BeesonEditor.status().dirty`), false);
      assert.deepEqual(page.errors, []);
    });

    test(`the Table icon of a placeholder inserts a table of the size chosen into its zone (${platform})`, async (t) => {
      const page = await load(t, platform, { deck: EMPTY, n: 1 });
      await click(page, await buttonOf(page, 'Insert Table'));
      await page.waitFor(`!!document.querySelector('dialog.beeson-table-picker[open]')`);
      await click(page, await rect(page, '.beeson-table-picker .grid > :nth-child(12)'));
      await page.waitFor(`!!document.querySelector('.reveal section.present .figure-box > table')`);
      await frames(page);
      assert.deepEqual(await page.evaluate(`[...document.querySelector('.reveal section.present .figure-box > table').rows].map((r) => r.cells.length)`), [2, 2]);
      assert.equal(await shownPlaceholders(page), 0);
      assert.equal(await page.evaluate('document.activeElement.localName'), 'th');
      assert.equal(await undoLabel(page), 'Undo Insert Table');
      const edited = await roundTrip(page);
      assert.match(edited, /<div class="figure-box">\s*<table>\s*<tbody>\s*<tr><th style="width: \d+px"><\/th><th style="width: \d+px"><\/th><\/tr>\s*<tr><td><\/td><td><\/td><\/tr>\s*<\/tbody>\s*<\/table>\s*<\/div>/);
    });

    test(`the Image icon of a placeholder inserts the file chosen into its plate (${platform})`, async (t) => {
      const page = await load(t, platform, { deck: EMPTY, n: 2 });
      await click(page, await buttonOf(page, 'Insert Image'));
      await page.waitFor(`!!document.querySelector('input.beeson-media-input')`);
      const { result } = await page.send('Runtime.evaluate', { expression: `document.querySelector('input.beeson-media-input')` });
      await page.send('DOM.setFileInputFiles', { files: [resolve('figures/figure-light.png')], objectId: result.objectId });
      await page.waitFor(`!!document.querySelector('.reveal section.present .plate > img')`);
      await frames(page);
      assert.equal(await shownPlaceholders(page), 0);
      assert.equal(await undoLabel(page), 'Undo Insert Image');
      assert.equal((await state(page, 'insert.image')).label, 'Image…');
      const edited = await render(page);
      assert.equal(edited, page.source.replace('<div class="plate"></div>', '<div class="plate">\n    <img src="figures/figure-light.png">\n  </div>'));
      await undo(page);
      await frames(page);
      await byteExact(page);
      assert.equal(await shownPlaceholders(page), 1);
      await redo(page);
      assert.equal(await render(page), edited);
      assert.deepEqual((await page.evaluate(`window.BeesonEditor.open(${js(edited)})`)).problems, []);
      assert.deepEqual(page.errors, []);
    });

    test(`the Video icon of a placeholder inserts the file chosen into its zone, as the entry Insert Video (${platform})`, async (t) => {
      const page = await load(t, platform, { deck: EMPTY, n: 0 });
      await click(page, await buttonOf(page, 'Insert Video'));
      await page.waitFor(`!!document.querySelector('input.beeson-media-input')`);
      const { result } = await page.send('Runtime.evaluate', { expression: `document.querySelector('input.beeson-media-input')` });
      await page.send('DOM.setFileInputFiles', { files: [resolve('videos/clip-dark.mp4')], objectId: result.objectId });
      await page.waitFor(`!!document.querySelector('.reveal section.present .figure-box > video')`);
      await frames(page);
      assert.equal(await shownPlaceholders(page), 0);
      assert.equal(await undoLabel(page), 'Undo Insert Video');
      assert.equal((await state(page, 'insert.video')).label, 'Video…');
      const edited = await render(page);
      assert.match(edited, /<div class="figure-box">\s*<video [^>]*src="videos\/clip-dark\.mp4"[^>]*><\/video>\s*<\/div>/);
      await undo(page);
      await frames(page);
      await byteExact(page);
      assert.equal(await shownPlaceholders(page), 1);
      await redo(page);
      assert.equal(await render(page), edited);
      assert.equal(await page.evaluate(`window.BeesonEditor.state('edit.redo').enabled`), false);
      assert.deepEqual((await page.evaluate(`window.BeesonEditor.open(${js(edited)})`)).problems, []);
      assert.deepEqual(page.errors, []);
    });
  }


});

describe('Start at, and rows moved by their bars', () => {
  const DECK = 'test/pages/editor-r13-3.html';
  const PLATFORMS = ['mac', 'other'];
  const LISTS = 0;
  const PLAIN = 1;
  const HEADER = 2;
  const MERGED = 3;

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
  const undoLabel = (page) => page.evaluate(`window.BeesonEditor.state('edit.undo').label`);
  const exec = (page, id, arg) => page.evaluate(`window.BeesonEditor.exec(${js(id)}${arg === undefined ? '' : `, ${js(arg)}`})`);
  let saves = 0;

  async function load(t, platform, n) {
    const page = await browser.newPage({ width: 1600, height: 1000 });
    t.after(() => page.close().catch(() => {}));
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
    const { text } = await saveAndReopen(page, `r13-3-${++saves}.html`);
    assert.equal(text, edited);
    assert.deepEqual(page.errors, []);
    page.source = text;
    return edited;
  }

  async function drawnNumbers(page, selector) {
    await page.send('Accessibility.enable', {});
    const { root } = await page.send('DOM.getDocument', { depth: 0 });
    const { nodeIds } = await page.send('DOM.querySelectorAll', { nodeId: root.nodeId, selector });
    const { nodes } = await page.send('Accessibility.getFullAXTree', {});
    const byId = new Map(nodes.map((n) => [n.nodeId, n]));
    const out = [];
    for (const nodeId of nodeIds) {
      const { node } = await page.send('DOM.describeNode', { nodeId });
      const li = nodes.find((n) => n.backendDOMNodeId === node.backendNodeId);
      const texts = [];
      const walk = (n) => {
        if (n.role?.value === 'StaticText') texts.push(n.name?.value ?? '');
        for (const id of n.childIds ?? []) if (byId.has(id)) walk(byId.get(id));
      };
      if (li) walk(li);
      out.push(texts[0]);
    }
    return out;
  }

  async function numbersAre(page, selector, expected) {
    let now = [];
    for (const end = Date.now() + 3000; Date.now() < end; await new Promise((d) => setTimeout(d, 100))) {
      now = (await drawnNumbers(page, selector)).slice(0, expected.length);
      if (JSON.stringify(now) === JSON.stringify(expected)) return;
    }
    assert.deepEqual(now, expected);
  }

  const find = (selector, needle = '') => `[...document.querySelectorAll(${js(selector)})].find((el) => el.getBoundingClientRect().width && el.textContent.includes(${js(needle)}))`;
  const ITEM = '.reveal section.present ol > li';

  const pointOf = (page, selector, needle) => page.evaluate(`(() => {
  const el = ${find(selector, needle)};
  const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let n = w.nextNode(); n; n = w.nextNode()) {
    const i = n.data.indexOf(${js(needle)});
    if (i < 0) continue;
    const r = document.createRange();
    r.setStart(n, i);
    r.setEnd(n, i + ${js(needle)}.length);
    const b = r.getBoundingClientRect();
    return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
  }
})()`);

  const START = '.beeson-edit-inspector input[name="Start at"]';

  for (const platform of ['other']) {
    test(`the field Start at of the Text pane writes start on a numbered list, and a 1 takes it off (${platform})`, async (t) => {
      const page = await load(t, platform, LISTS);
      await click(page, await pointOf(page, ITEM, 'Bravo'));
      await showPane(page, 'text');
      assert.equal(await page.evaluate(`document.querySelector(${js(START)})?.value`), '1', 'the Text pane does not have a field Start at that shows 1');
      await click(page, START, { count: 3 });
      await type(page, '4');
      await press(page, 'Enter');
      await frames(page);
      const four = await render(page);
      assert.equal(four, page.source.replace('<ol>', '<ol start="4">'));
      assert.equal(await undoLabel(page), 'Undo Start At');
      await numbersAre(page, '.reveal section.present ol > li', ['4', '5', '6', '7', '8']);
      await roundTrip(page);
      await click(page, await pointOf(page, ITEM, 'Charlie'));
      await showPane(page, 'text');
      assert.equal(await page.evaluate(`document.querySelector(${js(START)}).value`), '4');
      await click(page, START, { count: 3 });
      await type(page, '1');
      await press(page, 'Enter');
      await frames(page);
      assert.equal(await render(page), readFileSync(DECK, 'utf8'));
      await roundTrip(page);
    });

  }

  const rowsOf = (page) => page.evaluate(`[...document.querySelector('.reveal section.present table').rows].map((tr) => [...tr.cells].map((c) => c.textContent.trim()).join(' '))`);
  const onSegments = (page) => page.evaluate(`[...document.querySelectorAll('.beeson-table-bars .bar > .on')].map((d) => d.textContent)`);
  const segment = (bar, i) => `.beeson-table-bars .bar.${bar} > [data-index="${i}"]`;
  const middle = async (page, selector) => page.evaluate(`(() => { const r = document.querySelector(${js(selector)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height }; })()`);
  const lineShown = (page) => page.evaluate(`(() => { const l = document.querySelector('.beeson-table-bars .drop'); return !!l && !l.hidden && l.getBoundingClientRect().width > 0; })()`);
  const cellPoint = (page, text) => pointOf(page, '.reveal section.present td, .reveal section.present th', text);

  async function selectLine(page, text, bar, i, shift = false) {
    if (!shift) await click(page, await cellPoint(page, text));
    await frames(page);
    await click(page, await middle(page, segment(bar, i)), { modifiers: shift ? 'Shift' : '' });
    await frames(page);
  }

  async function dragSegment(page, bar, i, d, hold = false) {
    const m = await middle(page, segment(bar, i));
    const step = bar === 'rows' ? { dy: d * m.h } : { dx: d * m.w };
    await drag(page, m, { ...step, steps: 12, hold });
    await frames(page);
  }

  for (const platform of PLATFORMS) {
    if (platform === 'other') test(`a drag of a selected row bar moves the row down by one and by two, with a line at the gap (${platform})`, async (t) => {
      const page = await load(t, platform, PLAIN);
      await selectLine(page, 'A2', 'rows', 1);
      assert.deepEqual(await onSegments(page), ['A', 'B', 'C', '2']);
      await dragSegment(page, 'rows', 1, 1, true);
      assert.equal(await lineShown(page), true, 'the gap where the row lands is not marked by a line');
      const m = await middle(page, segment('rows', 1));
      await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: m.x, y: m.y + m.h, button: 'left', clickCount: 1 });
      await page.waitFor(`window.BeesonEditor.state('edit.undo').label === 'Undo Move Row'`);
      await frames(page);
      assert.deepEqual(await rowsOf(page), ['A1 B1 C1', 'A3 B3 C3', 'A2 B2 C2', 'A4 B4 C4']);
      assert.equal(await lineShown(page), false);
      assert.deepEqual(await onSegments(page), ['A', 'B', 'C', '3'], 'the moved row does not stay selected');
      await roundTrip(page);
      await selectLine(page, 'A1', 'rows', 0);
      await dragSegment(page, 'rows', 0, 2);
      assert.deepEqual(await rowsOf(page), ['A3 B3 C3', 'A2 B2 C2', 'A1 B1 C1', 'A4 B4 C4']);
      const moved = await render(page);
      assert.match(moved, /<tr><td style="width: 300px">A3<\/td><td style="width: 200px">B3<\/td><td>C3<\/td><\/tr>/);
      assert.match(moved, /<tr><td>A1<\/td><td>B1<\/td><td>C1<\/td><\/tr>/);
      assert.deepEqual(await onSegments(page), ['A', 'B', 'C', '3']);
      await roundTrip(page);
    });

    if (platform === 'other') test(`a drag of a selected column bar moves the column left with its width (${platform})`, async (t) => {
      const page = await load(t, platform, PLAIN);
      await selectLine(page, 'B2', 'cols', 1);
      assert.deepEqual(await onSegments(page), ['B', '1', '2', '3', '4']);
      await dragSegment(page, 'cols', 1, -1);
      assert.deepEqual(await rowsOf(page), ['B1 A1 C1', 'B2 A2 C2', 'B3 A3 C3', 'B4 A4 C4']);
      assert.equal(await undoLabel(page), 'Undo Move Column');
      assert.match(await render(page), /<tr><td style="width: 200px">B1<\/td><td style="width: 300px">A1<\/td><td>C1<\/td><\/tr>/);
      assert.deepEqual(await onSegments(page), ['A', '1', '2', '3', '4'], 'the moved column does not stay selected');
      await roundTrip(page);
    });

    if (platform === 'other') test(`a header row and the body rows are not mixed, and a merged cell blocks a move across it (${platform})`, async (t) => {
      const page = await load(t, platform, HEADER);
      await selectLine(page, 'Moon', 'rows', 1);
      assert.equal((await state(page, 'table.moveRowUp')).enabled, false, 'the first body row moves into the header');
      await dragSegment(page, 'rows', 1, -1, true);
      assert.equal(await lineShown(page), false, 'a line is shown in the header');
      await press(page, 'Escape');
      await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 0, y: 0, button: 'left', clickCount: 1 });
      assert.equal(await render(page), page.source);
      await exec(page, 'table.moveRowDown');
      await frames(page);
      assert.deepEqual(await rowsOf(page), ['Body Mass ratio System', 'Europa 2.53e-5 Jupiter', 'Moon 0.01215 Earth and Moon', 'Titan 2.37e-4 Saturn']);
      await roundTrip(page);

      await page.evaluate(`Reveal.slide(${MERGED})`);
      await frames(page);
      await selectLine(page, 'Lyapunov', 'rows', 3);
      assert.equal((await state(page, 'table.moveRowUp')).enabled, true, 'Move Row Up of the row under a merged block is dimmed');
      await dragSegment(page, 'rows', 3, -1, true);
      assert.equal(await lineShown(page), false, 'a line is shown inside a merged cell');
      await press(page, 'Escape');
      await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 0, y: 0, button: 'left', clickCount: 1 });
      await click(page, await cellPoint(page, '14.8'));
      assert.equal((await state(page, 'table.moveColumnLeft')).enabled, false, 'a column moves across a merged cell');
      assert.equal((await state(page, 'table.moveColumnRight')).enabled, true);
      assert.equal(await render(page), page.source);
    });
  }
});

describe('the drop line, and body cells pasted', () => {
  const BARS = 'test/pages/editor-r13-3.html';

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
  const wait = (page) => page.evaluate('new Promise((d) => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(() => d(true)))))');
  const undo = (page) => page.evaluate('Promise.resolve(window.BeesonEditor.undo()).then(() => true)');
  const redo = (page) => page.evaluate('Promise.resolve(window.BeesonEditor.redo()).then(() => true)');
  const undoLabel = (page) => page.evaluate(`window.BeesonEditor.state('edit.undo').label`);
  let saves = 0;

  async function load(t, platform, deck, n, theme = '') {
    const page = await browser.newPage({ width: 1600, height: 1000 });
    t.after(() => page.close().catch(() => {}));
    const url = `${server.origin}/${deck}?edit&still${theme ? `&theme=${theme}` : ''}&edit-platform=${platform}`;
    await page.send('Storage.clearDataForOrigin', { origin: server.origin, storageTypes: 'local_storage' });
    await page.goto(url);
    await page.waitFor(deckSettled);
    await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
    page.source = readFileSync(deck, 'utf8');
    page.platform = platform;
    const s = await page.evaluate(`window.BeesonEditor.open(${js(page.source)})`);
    assert.deepEqual(s.problems, []);
    await page.evaluate(`Reveal.slide(${n})`);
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
    const { text } = await saveAndReopen(page, `r17-4-${++saves}.html`);
    assert.equal(text, edited);
    assert.deepEqual(page.errors, []);
    return edited;
  }

  const TABLE = `document.querySelector('.reveal section.present table')`;
  const rowsOf = (page) => page.evaluate(`[...${TABLE}.rows].map((tr) => [...tr.cells].map((c) => c.textContent.trim()).join(' '))`);
  const segment = (bar, i) => `.beeson-table-bars .bar.${bar} > [data-index="${i}"]`;
  const middle = (page, selector) => page.evaluate(`(() => { const r = document.querySelector(${js(selector)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height }; })()`);
  const LIFT = `document.querySelector('.beeson-table-bars .lift')`;
  const liftText = (page) => page.evaluate(`[...${LIFT}.children].map((d) => d.textContent.trim()).join(' ')`);
  const DROP = `document.querySelector('.beeson-table-bars .drop')`;
  const shown = (page, expr) => page.evaluate(`(() => { const el = ${expr}; if (!el || el.hidden) return null; const r = el.getBoundingClientRect(); return r.width ? { x: r.left, y: r.top, w: r.width, h: r.height } : null; })()`);
  const pointer = (page, type, x, y) => page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
  const cellPoint = (page, text) => page.evaluate(`(() => {
  const td = [...document.querySelectorAll('.reveal section.present :is(td, th)')].find((c) => c.textContent.trim() === ${js(text)});
  const r = td.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
})()`);

  async function pressRow(page, cell, i, k) {
    await click(page, await cellPoint(page, cell));
    await wait(page);
    await click(page, await middle(page, segment('rows', i)));
    await wait(page);
    const m = await middle(page, segment('rows', i));
    await pointer(page, 'mouseMoved', m.x, m.y);
    await pointer(page, 'mousePressed', m.x, m.y);
    for (let j = 1; j <= 10; j++) await pointer(page, 'mouseMoved', m.x, m.y + (k * m.h * j) / 10);
    await wait(page);
    return { x: m.x, y: m.y + k * m.h, h: m.h };
  }


  for (const platform of ['other']) {
    test(`a row moved past a merged block and a merged block moved whole are moved, and a refused move is not lifted (${platform})`, async (t) => {
      const page = await load(t, platform, BARS, 3);
      const rows = await rowsOf(page);
      assert.deepEqual(rows, ['Family Period Jacobi', 'Halo 14.8 3.05', '6.6 3.04', 'Lyapunov 2.69 3.10']);
      let p = await pressRow(page, 'Lyapunov', 3, -2);
      assert.ok(await shown(page, LIFT), 'the row is not lifted');
      assert.ok(await shown(page, DROP), 'the drop line is not drawn at the gap above the merged block');
      await pointer(page, 'mouseReleased', p.x, p.y);
      await wait(page);
      assert.deepEqual(await rowsOf(page), ['Family Period Jacobi', 'Lyapunov 2.69 3.10', 'Halo 14.8 3.05', '6.6 3.04']);
      assert.equal(await undoLabel(page), 'Undo Move Row');
      const moved = await render(page);
      await undo(page);
      await wait(page);
      assert.equal(await render(page), page.source);
      p = await pressRow(page, '14.8', 1, 2);
      assert.equal(await liftText(page), 'Halo 14.8 3.05 6.6 3.04');
      assert.ok(await shown(page, DROP), 'the drop line is not drawn after the last row');
      await pointer(page, 'mouseReleased', p.x, p.y);
      await wait(page);
      assert.deepEqual(await rowsOf(page), ['Family Period Jacobi', 'Lyapunov 2.69 3.10', 'Halo 14.8 3.05', '6.6 3.04']);
      assert.equal(await render(page), moved);
      await undo(page);
      await wait(page);
      assert.equal(await render(page), page.source);
      p = await pressRow(page, 'Lyapunov', 3, -1);
      assert.equal(await shown(page, DROP), null, 'a drop line is drawn inside the merged block');
      await pointer(page, 'mouseReleased', p.x, p.y);
      await wait(page);
      assert.equal(await render(page), page.source);
      p = await pressRow(page, 'Family', 0, 2);
      assert.equal(await shown(page, LIFT), null, 'the header row is lifted although it cannot be moved');
      assert.equal(await shown(page, DROP), null);
      await pointer(page, 'mouseReleased', p.x, p.y);
      await wait(page);
      assert.equal(await render(page), page.source);
      await redo(page);
      await roundTrip(page, page.source);
    });
  }
});
