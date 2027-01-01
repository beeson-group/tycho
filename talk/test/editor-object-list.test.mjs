import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { deckSettled, launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { GLYPHS } from '../src/files/glyphs.ts';
import { byteExact, click, drag, editorPage, frames, press, render, saveAndReopen, state, undo } from './helpers/editor.mjs';

describe('the rows and selection of the Object List', () => {
  const PLATFORMS = ['mac', 'other'];
  const LAYOUTS = 'test/pages/editor-layouts.html';
  const SECTIONS = [...readFileSync(LAYOUTS, 'utf8').matchAll(/<section[\s\S]*?<\/section>/g)].map((m) => m[0]);
  const MATH = SECTIONS.findIndex((s) => s.includes('<h2>Math, an ordered list, and a zone</h2>'));
  const OBJECTS = '.beeson-edit-objects';
  const ROW = `${OBJECTS} .row`;
  const LIST_KEY = { mac: 'Mod+Shift+L', other: 'Alt+F10' };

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
  const exec = (page, id, arg) => page.evaluate(`window.BeesonEditor.exec(${js(id)}${arg !== undefined ? `, ${js(arg)}` : ''})`);
  const selected = (page) => page.evaluate(`window.BeesonEditor.selection().map((el) => el.tagName.toLowerCase())`);
  const active = (page) => page.evaluate(`document.activeElement.closest(${js(OBJECTS)}) ? 'list:' + document.activeElement.textContent : document.activeElement.tagName`);
  const rows = (page) =>
    page.evaluate(`[...document.querySelectorAll(${js(ROW)})].map((r) => r.querySelector('.name').textContent + (r.getAttribute('aria-selected') === 'true' ? ' *' : ''))`);
  const rowBox = (page, n) =>
    page.evaluate(`(() => { const r = document.querySelectorAll(${js(ROW)})[${n}].getBoundingClientRect(); return { x: r.left + 60, y: r.top + r.height / 2, top: r.top, bottom: r.bottom }; })()`);

  async function load(t, platform, n = MATH) {
    const page = await browser.newPage();
    t.after(() => page.close().catch(() => {}));
    const url = `${server.origin}/${LAYOUTS}?edit&still&edit-platform=${platform}`;
    await page.goto(`${server.origin}/theme/beeson.css`);
    await page.evaluate('localStorage.clear()');
    await page.goto(url);
    await page.waitFor(deckSettled);
    await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
    page.source = readFileSync(LAYOUTS, 'utf8');
    const status = await page.evaluate(`window.BeesonEditor.open(${js(page.source)})`);
    assert.deepEqual(status.problems, []);
    await page.evaluate(`Reveal.slide(${n})`);
    await frames(page);
    return page;
  }

  async function checkEdit(page, edited, base = page.source) {
    assert.notEqual(edited, base);
    await undo(page);
    assert.equal(await render(page), base);
    await redo(page);
    assert.equal(await render(page), edited);
    await saveAndReopen(page, `r10-2-${Math.random().toString(36).slice(2)}.html`);
    assert.deepEqual(page.errors, []);
  }

  async function openList(page, platform) {
    await press(page, LIST_KEY[platform]);
    await frames(page);
    assert.equal(await page.evaluate(`!document.querySelector(${js(OBJECTS)}).hidden`), true);
  }

  const FRONT_TO_BACK = [
    'Figure: A caption under a zone.',
    'Text: A first step A final step',
    'Text: where the Coriolis term is…',
    'Formula',
    'Text: The lead-in of a display',
    'Text: Math, an ordered list, and a zone',
  ];

  test('the Formula button and the row of a formula display the TeX icon of the File Tree, in the size and the color of the icons beside it', async (t) => {
    const page = await load(t, 'other');
    await openList(page, 'other');
    const icons = await page.evaluate(`(() => {
      const button = (label) => [...document.querySelectorAll('.beeson-edit-top .tb')].find((b) => b.textContent.trim() === label);
      const row = (kind) => document.querySelector(${js(ROW)} + '[data-kind="' + kind + '"] .kind');
      const read = (el) => {
        const svg = el.querySelector('svg');
        const box = svg.getBoundingClientRect();
        const lines = [...svg.querySelectorAll('path')].map((p) => getComputedStyle(p));
        const line = [...new Set(lines.map((s) => [s.stroke, s.fill, s.strokeLinecap, s.strokeLinejoin].join(' ')))];
        return { d: [...svg.querySelectorAll('path')].map((p) => p.getAttribute('d')), like: { width: box.width, height: box.height, top: box.top - el.getBoundingClientRect().top, line, hidden: svg.getAttribute('aria-hidden') } };
      };
      return { button: read(button('Formula')), besideButton: read(button('Text')), row: read(row('Formula')), besideRow: read(row('Text')) };
    })()`);
    assert.deepEqual(icons.button.d, GLYPHS.tex.d);
    assert.deepEqual(icons.row.d, GLYPHS.tex.d);
    assert.deepEqual(icons.button.like, icons.besideButton.like);
    assert.deepEqual(icons.row.like, icons.besideRow.like);
    assert.deepEqual(page.errors, []);
  });

  for (const platform of PLATFORMS) {
    test(`${platform}: View > Object List shows a row for each object from front to back, reached with F6`, async (t) => {
      const page = await load(t, platform);
      assert.equal((await state(page, 'view.objects')).checked, false);
      await openList(page, platform);
      assert.equal((await state(page, 'view.objects')).checked, true);
      assert.deepEqual(await rows(page), FRONT_TO_BACK);
      assert.match(await active(page), /^list:/);
      await press(page, 'Escape');
      assert.equal(await active(page), 'BODY');
      let reached = false;
      for (let i = 0; i < 12 && !reached; i++) {
        await press(page, 'F6');
        reached = (await active(page)).startsWith('list:');
      }
      assert.ok(reached, 'F6 does not reach the object list');
      await page.evaluate('Reveal.slide(0)');
      await frames(page);
      assert.ok((await rows(page)).length > 0);
      assert.notDeepEqual(await rows(page), FRONT_TO_BACK);
      await press(page, LIST_KEY[platform]);
      await frames(page);
      assert.equal(await page.evaluate(`document.querySelector(${js(OBJECTS)}).hidden`), true);
      await byteExact(page);
      assert.deepEqual(page.errors, []);
    });

    test(`${platform}: a click, Shift, the command modifier, and the arrow keys select rows, and the list shows the selection of the canvas`, async (t) => {
      const page = await load(t, platform);
      await openList(page, platform);
      await click(page, `${ROW}:nth-child(3)`);
      assert.deepEqual(await selected(page), ['p']);
      assert.equal((await rows(page))[2], 'Text: where the Coriolis term is… *');
      await click(page, `${ROW}:nth-child(1)`, { modifiers: 'Mod' });
      assert.deepEqual((await selected(page)).sort(), ['figure', 'p']);
      await click(page, `${ROW}:nth-child(1)`, { modifiers: 'Mod' });
      assert.deepEqual(await selected(page), ['p']);
      await press(page, 'ArrowDown');
      assert.deepEqual(await selected(page), ['ol']);
      await press(page, 'Shift+ArrowDown');
      assert.deepEqual((await selected(page)).sort(), ['ol', 'p']);
      await click(page, `${ROW}:nth-child(6)`, { modifiers: 'Shift' });
      assert.deepEqual((await selected(page)).sort(), ['h2', 'ol', 'p']);
      await press(page, 'Escape');
      await click(page, '.reveal .slides section.present figure.figure-box img');
      assert.deepEqual(await selected(page), ['figure']);
      assert.equal((await rows(page))[0], 'Figure: A caption under a zone. *');
      assert.equal((await rows(page)).filter((r) => r.endsWith('*')).length, 1);
      await byteExact(page);
      assert.deepEqual(page.errors, []);
    });

    if (platform === 'other') test(`${platform}: the padlock of a row locks and unlocks its object as one entry of the history`, async (t) => {
      const page = await load(t, platform);
      await openList(page, platform);
      await click(page, `${ROW}:nth-child(4) .lock`);
      const edited = await render(page);
      assert.match(edited, /<div class="math[^"]*"[^>]* data-locked>/);
      assert.equal(await page.evaluate(`document.querySelectorAll(${js(ROW)})[3].querySelector('.lock').getAttribute('aria-pressed')`), 'true');
      await checkEdit(page, edited);
      await click(page, `${ROW}:nth-child(4) .lock`);
      assert.equal(await render(page), page.source);
    });

    if (platform === 'other') test(`${platform}: a drag of a row moves its object by the layers of Bring Forward and Send Backward, and a row that cannot move is not dragged`, async (t) => {
      const page = await load(t, platform);
      await openList(page, platform);
      const list = await rowBox(page, 1);
      const last = await rowBox(page, 5);
      await drag(page, { x: list.x, y: list.y }, { dy: last.bottom - 2 - list.y, steps: 8 });
      assert.equal(await render(page), page.source.replace('<ol>', '<ol style="position: relative; z-index: -1">'));
      await undo(page);
      assert.equal(await render(page), page.source);
      const back = await rowBox(page, 5);
      await drag(page, { x: back.x, y: back.y }, { dy: back.bottom - 2 - back.y, steps: 8 });
      assert.equal(await render(page), page.source);
      assert.equal((await page.evaluate('window.BeesonEditor.status()')).undo, false);
      const heading = await rowBox(page, 5);
      const first = await rowBox(page, 0);
      await drag(page, { x: heading.x, y: heading.y }, { dy: first.top + 2 - heading.y, steps: 8 });
      const raised = await render(page);
      assert.equal(raised, page.source.replace('<h2>Math, an ordered list', '<h2 style="position: relative; z-index: 1">Math, an ordered list'));
      assert.equal((await rows(page))[0], 'Text: Math, an ordered list, and a zone *');
      await undo(page);
      assert.equal(await render(page), page.source);
      await click(page, `${ROW}:nth-child(5)`);
      await press(page, 'Escape');
      await press(page, 'ArrowRight');
      const nudged = await render(page);
      assert.deepEqual((await rows(page)).slice(0, 3), ['Figure: A caption under a zone.', 'Text: A first step A final step', 'Text: The lead-in of a display *']);
      const from = await rowBox(page, 0);
      const to = await rowBox(page, 2);
      await drag(page, { x: from.x, y: from.y }, { dy: to.bottom - 2 - from.y, steps: 8 });
      assert.deepEqual((await rows(page)).slice(0, 3), ['Text: A first step A final step', 'Text: The lead-in of a display', 'Figure: A caption under a zone. *']);
      const edited = await render(page);
      assert.ok(edited.indexOf('<figure class="figure-box') < edited.indexOf('The lead-in of a display'));
      await undo(page);
      assert.equal(await render(page), nudged);
      await redo(page);
      assert.equal(await render(page), edited);
      await saveAndReopen(page, `r10-2-drag-${platform}.html`);
      assert.deepEqual(page.errors, []);
    });

    if (platform === 'other') test(`${platform}: the search field filters the rows by name`, async (t) => {
      const page = await load(t, platform);
      await openList(page, platform);
      await click(page, `${OBJECTS} input`);
      await page.send('Input.insertText', { text: 'step' });
      await frames(page);
      assert.deepEqual(await rows(page), ['Text: A first step A final step']);
      await page.send('Input.insertText', { text: 'zzz' });
      await frames(page);
      assert.deepEqual(await rows(page), []);
      assert.equal(await page.evaluate(`document.querySelector('${OBJECTS} .empty').hidden`), false);
      await press(page, 'Escape');
      await frames(page);
      assert.deepEqual(await rows(page), FRONT_TO_BACK);
      await byteExact(page);
      assert.deepEqual(page.errors, []);
    });
  }

  const inspector = (page) =>
    page.evaluate(`({
    tabs: [...document.querySelectorAll('.beeson-edit-inspector .ed-tabs button')].map((t) => t.textContent + (t.getAttribute('aria-selected') === 'true' ? '*' : '')),
    style: document.querySelector('.beeson-edit-inspector .ed-popup')?.textContent ?? null,
    on: [...document.querySelectorAll('.beeson-edit-inspector [data-command^="text."][aria-pressed]')].filter((b) => b.getAttribute('aria-pressed') !== 'false').map((b) => b.dataset.command + '=' + b.getAttribute('aria-pressed')),
  })`);

  for (const platform of PLATFORMS) {
    async function mixedBlocks(t) {
      const page = await load(t, platform);
      await openList(page, platform);
      await click(page, `${ROW}:nth-child(5)`);
      await exec(page, 'text.tone.accent');
      await exec(page, 'text.bold');
      await click(page, `${ROW}:nth-child(6)`, { modifiers: 'Mod' });
      return page;
    }

    if (platform === 'other') test(`${platform}: the Text pane shows the values that several text blocks do not share as mixed, and Bold sets bold on each`, async (t) => {
      const page = await mixedBlocks(t);
      assert.deepEqual(await inspector(page), { tabs: ['Text*', 'Arrange'], style: 'Mixed', on: ['text.bold=mixed', 'text.tone.text=mixed', 'text.tone.accent=mixed', 'text.align.left=true'] });
      const base = await render(page);
      await click(page, '.beeson-edit-inspector button[data-command="text.bold"]');
      assert.equal((await inspector(page)).on[0], 'text.bold=true');
      const bold = await render(page);
      assert.match(bold, /<h2><strong>Math, an ordered list, and a zone<\/strong><\/h2>/);
      assert.match(bold, /<strong><span class="tone-accent">The lead-in of a display<\/span><\/strong>|<span class="tone-accent"><strong>The lead-in of a display<\/strong><\/span>/);
      await checkEdit(page, bold, base);
    });

    if (platform === 'other') test(`${platform}: a swatch of the Text pane colors several text blocks as one entry of the history`, async (t) => {
      const page = await mixedBlocks(t);
      const base = await render(page);
      await click(page, '.beeson-edit-inspector .ed-swatches button[data-command="text.tone.violet"]');
      assert.deepEqual((await inspector(page)).on, ['text.bold=mixed', 'text.tone.violet=true', 'text.align.left=true']);
      const violet = await render(page);
      assert.equal(violet.split('tone-violet').length, 3);
      assert.equal(violet.includes('tone-accent'), false);
      await checkEdit(page, violet, base);
    });

    if (platform === 'other') test(`${platform}: the paragraph style and the kind of list of several blocks that differ are mixed`, async (t) => {
      const page = await load(t, platform);
      await openList(page, platform);
      await click(page, `${ROW}:nth-child(5)`);
      await click(page, `${ROW}:nth-child(6)`, { modifiers: 'Mod' });
      assert.deepEqual(await inspector(page), { tabs: ['Text*', 'Arrange'], style: 'Mixed', on: ['text.tone.text=true', 'text.align.left=true'] });
      await click(page, `${ROW}:nth-child(6)`, { modifiers: 'Mod' });
      await click(page, `${ROW}:nth-child(2)`, { modifiers: 'Mod' });
      assert.deepEqual((await inspector(page)).on, ['text.tone.text=true', 'text.align.left=true', 'text.list.none=mixed', 'text.list.ol=mixed']);
      await click(page, `${ROW}:nth-child(4)`, { modifiers: 'Mod' });
      assert.deepEqual((await inspector(page)).tabs, []);
      await byteExact(page);
      assert.deepEqual(page.errors, []);
    });
  }

  for (const platform of ['other']) {
    test(`${platform}: a mark of equal gaps is a line with an arrowhead at each end, in the color of the guides`, async (t) => {
      const page = await load(t, platform);
      await openList(page, platform);
      await click(page, `${ROW}:nth-child(4)`);
      const handle = await page.evaluate(`(() => { const r = [...document.querySelectorAll('.beeson-handle')].find((d) => !d.hidden && d.getClientRects().length).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
      const middle = await page.evaluate(`(() => {
      const s = document.querySelector('.reveal .slides section.present');
      const [a, m, c] = [':scope > p', ':scope > div.math', ':scope > p.fragment'].map((q) => s.querySelector(q).getBoundingClientRect());
      return (a.bottom + c.top - m.height) / 2 - m.top;
    })()`);
      await drag(page, handle, { dy: 60, steps: 6 });
      const moved = await render(page);
      await drag(page, { x: handle.x, y: handle.y + 60 }, { dy: middle - 58, steps: 10, hold: true });
      const marks = await page.evaluate(`(() => {
      const probe = document.body.appendChild(document.createElement('span'));
      probe.style.color = 'var(--ed-guide)';
      const guide = getComputedStyle(probe).color;
      probe.remove();
      return [...document.querySelectorAll('.beeson-gap')].filter((d) => !d.hidden).map((d) => {
        const paths = d.querySelectorAll('svg path');
        return { axis: d.className, heads: (paths[1]?.getAttribute('d').match(/Z/g) ?? []).length, color: getComputedStyle(paths[0]).stroke === guide, fill: getComputedStyle(paths[1]).fill === guide };
      });
    })()`);
      assert.equal(marks.length, 2);
      for (const m of marks) assert.deepEqual(m, { axis: 'beeson-gap v', heads: 2, color: true, fill: true });
      await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: handle.x, y: handle.y + middle + 2, button: 'left', clickCount: 1 });
      await frames(page);
      assert.equal(await page.evaluate(`[...document.querySelectorAll('.beeson-gap')].filter((d) => !d.hidden).length`), 0);
      await checkEdit(page, await render(page), moved);
    });
  }
});

describe('Arrange keys and the drop line of rows', () => {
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
  const settle = async (page) => {
    await page.evaluate('new Promise((d) => setTimeout(() => d(true), 120))');
    await frames(page);
  };

  async function load(t, platform, { deck = DECK, n = 0 } = {}) {
    const page = await browser.newPage();
    t.after(() => page.close().catch(() => {}));
    await page.send('Page.bringToFront');
    const url = `${server.origin}/${deck}?edit&still&edit-platform=${platform}`;
    await page.send('Storage.clearDataForOrigin', { origin: server.origin, storageTypes: 'local_storage' });
    await page.goto(url);
    await page.waitFor(deckSettled);
    await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
    page.source = readFileSync(deck, 'utf8');
    const status = await page.evaluate(`window.BeesonEditor.open(${js(page.source)})`);
    assert.deepEqual(status.problems, []);
    await page.evaluate(`Reveal.slide(${n})`);
    await frames(page);
    return page;
  }

  const undoKey = (page) => press(page, 'Mod+Z');
  const redoKey = (page) => press(page, 'Mod+Shift+Z');

  const OBJECTS = '.beeson-edit-objects';
  const ROW = `${OBJECTS} .row`;
  const LIST_KEY = { mac: 'Mod+Shift+L', other: 'Alt+F10' };
  const rows = (page) =>
    page.evaluate(`[...document.querySelectorAll(${js(ROW)})].map((r) => r.querySelector('.name').textContent + (r.getAttribute('aria-selected') === 'true' ? ' *' : ''))`);
  const rowBox = (page, n) =>
    page.evaluate(`(() => { const r = document.querySelectorAll(${js(ROW)})[${n}].getBoundingClientRect(); return { x: r.left + 60, y: r.top + r.height / 2, top: r.top, bottom: r.bottom }; })()`);
  const KEYS = {
    mac: { lock: 'Mod+L', backward: 'Mod+Alt+Shift+B' },
    other: { lock: 'Mod+L', backward: 'Mod+ArrowDown' },
  };

  for (const platform of PLATFORMS) {
    test(`the keys of Lock and Send Backward act on the rows chosen in the Object List (${platform})`, async (t) => {
      const page = await load(t, platform, { n: 4 });
      await press(page, LIST_KEY[platform]);
      await frames(page);
      const start = await rows(page);
      assert.equal(start.length, 4);
      await click(page, await rowBox(page, 0));
      await click(page, await rowBox(page, 2), { modifiers: 'Mod' });
      await frames(page);
      assert.deepEqual((await rows(page)).filter((r) => r.endsWith('*')).length, 2);
      await press(page, KEYS[platform].lock);
      await settle(page);
      assert.equal((await state(page, 'edit.undo')).label, 'Undo Lock');
      assert.equal((await render(page)).match(/ data-locked/g)?.length, 2);
      assert.equal(await page.evaluate(`!!document.activeElement.closest('${ROW}')`), true, 'the focus left the Object List');
      const locked = await render(page);
      await undoKey(page);
      await settle(page);
      await byteExact(page);
      await redoKey(page);
      await settle(page);
      assert.equal(await render(page), locked);
      await undoKey(page);
      await settle(page);
      await click(page, await rowBox(page, 0));
      await press(page, KEYS[platform].lock);
      await settle(page);
      assert.equal((await state(page, 'edit.undo')).label, 'Undo Lock');
      assert.match(await render(page), /<figure class="figure-box"[^>]* data-locked/);
      await undoKey(page);
      await settle(page);
      await byteExact(page);
      await click(page, await rowBox(page, 0));
      await press(page, KEYS[platform].backward);
      await settle(page);
      assert.equal((await state(page, 'edit.undo')).label, 'Undo Send Backward');
      assert.deepEqual((await rows(page)).map((r) => r.replace(' *', '')), [start[1], start[0], start[2], start[3]]);
      await undoKey(page);
      await settle(page);
      await byteExact(page);
      assert.deepEqual(page.errors, []);
    });
  }

  const dropLine = (page) => page.evaluate(`(() => { const d = document.querySelector('${OBJECTS} .drop'); return d && !d.hidden ? d.getBoundingClientRect().top + 1 : null; })()`);

  for (const platform of PLATFORMS) {
    if (platform === 'other') test(`the drop line of a row drag in the Object List stops where the object can go (${platform})`, async (t) => {
      const page = await load(t, platform, { n: 4 });
      await press(page, LIST_KEY[platform]);
      await frames(page);
      const start = (await rows(page)).map((r) => r.replace(' *', ''));
      assert.match(start[0], /Figure/);
      const from = await rowBox(page, 0);
      const last = await rowBox(page, 3);
      await drag(page, { x: from.x, y: from.y }, { dy: last.bottom + 10 - from.y, steps: 8, hold: true });
      const line = await dropLine(page);
      assert.ok(line !== null && Math.abs(line - last.bottom) <= 2, `the drop line is at ${line}, not at the bottom of row 3 (${last.bottom})`);
      await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: from.x, y: last.bottom + 10, button: 'left', clickCount: 1 });
      await settle(page);
      assert.equal((await state(page, 'edit.undo')).label, 'Undo Reorder');
      const now = (await rows(page)).map((r) => r.replace(' *', ''));
      assert.deepEqual(now, [start[1], start[2], start[3], start[0]]);
      await undoKey(page);
      await settle(page);
      await byteExact(page);
      const h2 = await rowBox(page, 3);
      await drag(page, { x: h2.x, y: h2.y }, { dy: from.top + 2 - h2.y, steps: 8, hold: true });
      const top = await dropLine(page);
      assert.ok(top !== null && Math.abs(top - from.top) <= 2, `the drop line is at ${top}, not at the top of row 0 (${from.top})`);
      await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: h2.x, y: from.top + 2, button: 'left', clickCount: 1 });
      await settle(page);
      assert.equal((await state(page, 'edit.undo')).label, 'Undo Reorder');
      assert.deepEqual((await rows(page)).map((r) => r.replace(' *', '')), [start[3], start[0], start[1], start[2]]);
      await undoKey(page);
      await settle(page);
      await byteExact(page);
      assert.deepEqual(page.errors, []);
    });
  }
});

describe('rows of a pair follow the shown picture', () => {
  const PLATFORMS = ['mac', 'other'];
  const DECK = 'test/pages/editor-r35-2.html';

  let browser;
  before(async () => { browser = await launch(); });
  after(async () => { await browser?.close(); });

  let last = null;
  const exec = (page, id) => page.evaluate(`window.BeesonEditor.exec(${JSON.stringify(id)}).then(() => true)`);

  async function deckPage(platform, slide = 0) {
    await last?.close().catch(() => {});
    const page = await editorPage(browser, { deck: DECK, query: `edit&still&edit-platform=${platform}`, page: { width: 1600, height: 1000 }, clear: true });
    last = page;
    if (slide) await page.evaluate(`Reveal.slide(${slide})`);
    if (!(await page.evaluate(`window.BeesonEditor.state('view.objects').checked`))) await exec(page, 'view.objects');
    await frames(page);
    return page;
  }

  const SELECTION = `window.BeesonEditor.selection().map((e) => (e.localName === 'img' ? 'img.' + e.className.split(' ')[0] : e.textContent.trim()) + (!e.isConnected ? ' (detached)' : e.getClientRects().length ? '' : ' (hidden)'))`;
  const selection = async (page) => { await frames(page); return page.evaluate(SELECTION); };

  const objectRow = (page, name, part = null) => page.evaluate(`(() => {
  const r = [...document.querySelectorAll('.beeson-edit-objects .row')].find((r) => r.querySelector('.name').textContent === ${JSON.stringify(name)});
  if (!r) return null;
  const b = (${part ? `r.querySelector(${JSON.stringify(part)})` : 'r'}).getBoundingClientRect();
  return { x: b.left + b.width * ${part ? 0.5 : 0.6}, y: b.top + b.height / 2 };
})()`);

  const STEP_ROW = `[...document.querySelectorAll('.beeson-edit-side .rows .row')].find((r) => r.textContent.includes('A figure'))`;
  const stepRow = (page) => page.evaluate(`(() => {
  const r = ${STEP_ROW};
  if (!r) return null;
  const b = r.getBoundingClientRect();
  return { text: r.querySelector('.body').textContent, x: b.left + b.width * 0.6, y: b.top + b.height / 2 };
})()`);

  async function modPress(page, at) {
    const ctrlIsRightClick = process.platform === 'darwin' && (await page.evaluate(`new URLSearchParams(location.search).get('edit-platform')`)) === 'other';
    if (!ctrlIsRightClick) await click(page, at, { modifiers: 'Mod' });
    else {
      await page.evaluate(`(() => {
      const el = document.elementFromPoint(${at.x}, ${at.y});
      for (const type of ['pointerdown', 'pointerup']) el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, pointerId: 1, ctrlKey: true, clientX: ${at.x}, clientY: ${at.y} }));
      return true;
    })()`);
    }
    await frames(page);
  }

  const MARKED = `({
  shown: [...document.querySelectorAll('section.present img')].filter((i) => i.getClientRects().length).map((i) => 'img.' + i.className.split(' ')[0]),
  steps: [...document.querySelectorAll('.beeson-edit-side .rows .row.selected')].map((r) => r.querySelector('.body').textContent),
  objects: [...document.querySelectorAll('.beeson-edit-objects .row[aria-selected="true"]')].map((r) => r.textContent),
  fields: !document.querySelector('.beeson-edit-side .detail').classList.contains('off'),
  badge: [...document.querySelectorAll('.beeson-badge')].map((b) => b.owner?.localName === 'img' ? 'img.' + b.owner.className.split(' ')[0] : null).filter(Boolean),
})`;

  async function pairBound(page, twin, alt) {
    await frames(page);
    await click(page, await objectRow(page, 'Image'));
    assert.deepEqual(await selection(page), [twin], 'the row Image of the Object List selects the hidden twin');
    const row = await stepRow(page);
    assert.ok(row.text.startsWith(alt), `the Steps row reads ${row.text}`);
    const marked = await page.evaluate(MARKED);
    assert.deepEqual(marked.shown, [twin]);
    assert.deepEqual(marked.badge, [twin], 'the number of the step is not drawn at the shown picture');
    assert.deepEqual(marked.objects, ['Image']);
    assert.equal(marked.steps.length, 1, 'the row Image of the Object List does not mark the Steps row');
    await press(page, 'Escape');
    await frames(page);
    const at = await stepRow(page);
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y });
    await frames(page);
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('.beeson-hover')].map((e) => e.localName + '.' + [...e.classList].find((c) => /^for-/.test(c)))`), [twin], 'the hover on the Steps row marks the hidden twin');
    await click(page, at);
    assert.deepEqual(await selection(page), [twin], 'the Steps row selects the hidden twin');
    await press(page, 'Escape');
    await click(page, { x: 100, y: 950 });
    await click(page, 'section.present img');
    assert.deepEqual(await selection(page), [twin]);
    const on = await page.evaluate(MARKED);
    assert.equal(on.steps.length, 1, 'a click on the shown picture does not mark its Steps row');
    assert.ok(on.steps[0].startsWith(alt));
    assert.deepEqual(on.objects, ['Image']);
    assert.equal(on.fields, true, 'the fields Start, Delay, and Effect are hidden');
  }

  for (const platform of PLATFORMS) {
    for (const [slide, dark, light] of [[0, 'A figure', 'A figure'], [2, 'A figure, dark', 'A figure, light']]) {
      if (platform === 'other') test(`the rows of the Steps pane and of the Object List follow the twin shown after a flip of the mode, on slide ${slide + 1} (${platform})`, async () => {
        const page = await deckPage(platform, slide);
        await exec(page, 'view.steps');
        await frames(page);
        await pairBound(page, 'img.for-dark', dark);
        await press(page, 'Escape');
        await click(page, 'section.present img');
        await press(page, 'D');
        await frames(page);
        assert.equal(await page.evaluate('document.documentElement.dataset.theme'), 'light');
        await pairBound(page, 'img.for-light', light);
        await press(page, 'Escape');
        await exec(page, 'view.slideDark');
        await frames(page);
        assert.equal(await page.evaluate('document.documentElement.dataset.theme'), 'dark');
        await pairBound(page, 'img.for-dark', dark);
        assert.equal(await page.evaluate('window.BeesonEditor.render()'), page.source);
      });

      if (platform === 'other') test(`the rows of a picture selected on the slide stay marked across a flip of the mode, on slide ${slide + 1} (${platform})`, async () => {
        const page = await deckPage(platform, slide);
        await exec(page, 'view.steps');
        await frames(page);
        await click(page, { x: 100, y: 950 });
        await click(page, 'section.present img');
        for (const [flip, theme, twin, alt] of [['D', 'light', 'img.for-light', light], ['view.slideDark', 'dark', 'img.for-dark', dark]]) {
          if (flip === 'D') await press(page, 'D');
          else await exec(page, flip);
          await frames(page);
          assert.equal(await page.evaluate('document.documentElement.dataset.theme'), theme);
          assert.equal((await selection(page)).length, 1);
          const marked = await page.evaluate(MARKED);
          assert.deepEqual(marked.shown, [twin]);
          assert.equal(marked.steps.length, 1, `after ${flip}, the Steps row of the selected picture is not marked`);
          assert.ok(marked.steps[0].startsWith(alt));
          assert.deepEqual(marked.objects, ['Image'], `after ${flip}, the row Image of the Object List is not marked`);
          assert.equal(marked.fields, true, `after ${flip}, the fields Start, Delay, and Effect are hidden`);
          assert.equal(await page.evaluate(`document.querySelectorAll('.beeson-badge.on').length`), 1, `after ${flip}, the number of the step is not marked`);
        }
        assert.equal(await page.evaluate('window.BeesonEditor.render()'), page.source);
      });
    }

    for (const slide of [0, 1]) {
      test(`a Mod+click on the marked row of a picture selected across a flip takes it off the selection, on slide ${slide + 1} (${platform})`, async () => {
        const page = await deckPage(platform, slide);
        await exec(page, 'view.steps');
        await frames(page);
        for (const list of ['Object List', 'Steps pane']) {
          const row = () => (list === 'Object List' ? objectRow(page, 'Image') : stepRow(page));
          await click(page, { x: 100, y: 950 });
          await click(page, 'section.present img');
          assert.equal((await selection(page)).length, 1);
          await press(page, 'D');
          await frames(page);
          assert.ok((await selection(page))[0].endsWith('(hidden)'), 'the selection does not hold the hidden twin after D');
          await modPress(page, await row());
          assert.deepEqual(await selection(page), [], `a Mod+click on the marked row of the ${list} keeps the picture selected`);
          const marked = await page.evaluate(MARKED);
          assert.deepEqual([marked.steps.length, marked.objects.length], [0, 0], `rows stay marked after the Mod+click in the ${list}`);
          await modPress(page, await row());
          const now = await selection(page);
          assert.equal(now.length, 1, `a second Mod+click in the ${list} selects ${JSON.stringify(now)}`);
          assert.ok(!now[0].endsWith('(hidden)'), `a second Mod+click in the ${list} selects the hidden twin`);
          await press(page, 'D');
          await frames(page);
        }
        assert.equal(await page.evaluate('window.BeesonEditor.render()'), page.source);
      });
    }
  }
});
