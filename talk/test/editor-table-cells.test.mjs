import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { deckSettled, launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { byteExact, click, press, render, saveAndReopen,  } from './helpers/editor.mjs';

describe('Cut, Copy, and Delete on a range', () => {
  const PLATFORMS = ['mac', 'other'];
  const DECK = 'test/pages/editor-tables.html';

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
  const frames = (page) => page.evaluate('new Promise((d) => requestAnimationFrame(() => requestAnimationFrame(() => d(true))))');
  const exec = (page, id, arg) => page.evaluate(`window.BeesonEditor.exec(${js(id)}${arg === undefined ? '' : `, ${js(arg)}`})`);
  const undoLabel = (page) => page.evaluate(`window.BeesonEditor.state('edit.undo').label`);
  const tables = (page) => page.evaluate(`Reveal.getCurrentSlide().querySelectorAll('table').length`);
  let saves = 0;

  async function load(t, platform) {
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
    await page.evaluate('Reveal.slide(1)');
    await frames(page);
    return page;
  }

  async function cell(page, text) {
    return page.evaluate(`(() => {
    const c = [...Reveal.getCurrentSlide().querySelectorAll('td, th')].find((c) => c.textContent.includes(${js(text)}));
    const r = c.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  }

  async function range(page, from, to) {
    await click(page, await cell(page, from));
    await frames(page);
    await click(page, await cell(page, to), { modifiers: 'Shift' });
    await frames(page);
  }

  const inRange = (page) => page.evaluate(`(() => {
  const o = document.querySelector('.beeson-table-bars .cell.range');
  return !!o && !o.hidden && document.activeElement?.localName !== 'td';
})()`);

  async function fire(page, type, data = {}) {
    return page.evaluate(`(() => {
    const dt = new DataTransfer();
    for (const [k, v] of Object.entries(${js(data)})) dt.setData(k, v);
    const ev = new ClipboardEvent(${js(type)}, { clipboardData: dt, bubbles: true, cancelable: true });
    (document.activeElement || document.body).dispatchEvent(ev);
    return { prevented: ev.defaultPrevented, plain: dt.getData('text/plain'), html: dt.getData('text/html') };
  })()`);
  }

  const CLEARED = [
    ['<tr><td>Moon</td><td>\\(0.01215\\)</td><td>Earth and Moon</td></tr>', '<tr><td></td><td></td><td>Earth and Moon</td></tr>'],
    ['<tr><td>Europa</td><td>2.53e-5</td><td>Jupiter</td></tr>', '<tr><td></td><td></td><td>Jupiter</td></tr>'],
  ];

  const FILLED = [
    ['<tr><td>Moon</td><td>\\(0.01215\\)</td><td>Earth and Moon</td></tr>', '<tr><td>a</td><td>b</td><td>Earth and Moon</td></tr>'],
    ['<tr><td>Europa</td><td>2.53e-5</td><td>Jupiter</td></tr>', '<tr><td>c</td><td>d</td><td>Jupiter</td></tr>'],
  ];

  async function roundTrip(page, edits) {
    const edited = await render(page);
    await byteExact(page, edits);
    await page.evaluate('window.BeesonEditor.undo()');
    await byteExact(page);
    await page.evaluate('window.BeesonEditor.redo()');
    assert.equal(await render(page), edited);
    const { text } = await saveAndReopen(page, `r12-7-${++saves}.html`);
    assert.equal(text, edited);
    assert.deepEqual(page.errors, []);
  }

  for (const platform of PLATFORMS) {
    if (platform === 'other') test(`Edit > Delete on a range of cells clears the cells and keeps the table (${platform})`, async (t) => {
      const page = await load(t, platform);
      await range(page, 'Moon', '2.53e-5');
      assert.equal(await inRange(page), true);
      await exec(page, 'element.delete');
      await frames(page);
      assert.equal(await tables(page), 1, 'Delete removed the table');
      assert.equal(await undoLabel(page), 'Undo Delete');
      assert.equal(await inRange(page), true, 'the range is not selected after Delete');
      await roundTrip(page, CLEARED);
    });

    if (platform === 'other') test(`Cut on a range of cells copies and clears the cells (${platform})`, async (t) => {
      const page = await load(t, platform);
      await range(page, 'Moon', '2.53e-5');
      const out = await fire(page, 'cut');
      await frames(page);
      assert.equal(out.prevented, true);
      assert.equal(await tables(page), 1, 'Cut removed the table');
      assert.equal(out.plain, 'Moon\t\\(0.01215\\)\nEuropa\t2.53e-5');
      assert.equal(await undoLabel(page), 'Undo Cut');
      await roundTrip(page, CLEARED);
    });

    if (platform === 'other') test(`Copy of a range of cells gives the cells as tab-separated text and a table (${platform})`, async (t) => {
      const page = await load(t, platform);
      await range(page, 'Moon', 'Jupiter');
      const out = await fire(page, 'copy');
      assert.equal(out.prevented, true);
      assert.equal(out.plain, 'Moon\t\\(0.01215\\)\tEarth and Moon\nEuropa\t2.53e-5\tJupiter');
      assert.ok(!out.html.includes('<!--beeson-->'), 'the copy holds the table as an element of the editor');
      assert.ok(!out.html.includes('Titan') && !out.html.includes('Body'), 'the copy holds cells outside the range');
      assert.match(out.html, /<table[^>]*>[\s\S]*<td>Moon<\/td>[\s\S]*<td>Jupiter<\/td>[\s\S]*<\/table>/);
      assert.equal(await inRange(page), true);
      await byteExact(page);
    });

    if (platform === 'other') test(`a paste of tab-separated text onto a range of cells fills them from its first cell (${platform})`, async (t) => {
      const page = await load(t, platform);
      await range(page, 'Moon', '2.53e-5');
      const out = await fire(page, 'paste', { 'text/plain': 'a\tb\nc\td' });
      await frames(page);
      assert.equal(out.prevented, true);
      assert.equal(await tables(page), 1, 'the paste added a table');
      assert.equal(await undoLabel(page), 'Undo Paste');
      assert.equal(await inRange(page), true, 'the pasted cells are not selected');
      await roundTrip(page, FILLED);
    });

  }
});

describe('formulas kept in cut and pasted cells', () => {
  const DECK = 'test/pages/editor-tables.html';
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
  const settle = (page) => page.evaluate('new Promise((d) => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(() => d(true)))))');
  const undo = (page) => page.evaluate('Promise.resolve(window.BeesonEditor.undo()).then(() => true)');
  const redo = (page) => page.evaluate('Promise.resolve(window.BeesonEditor.redo()).then(() => true)');
  const plainTable = (s) => s.match(/<h2>A plain table[\s\S]*?<\/table>/)[0];

  async function load(t, platform) {
    const page = await browser.newPage({ width: 1600, height: 1000 });
    t.after(() => page.close().catch(() => {}));
    await page.goto(`${server.origin}/theme/beeson.css`);
    await page.evaluate('localStorage.clear()');
    await page.goto(`${server.origin}/${DECK}?edit&still&edit-platform=${platform}`);
    await page.waitFor(deckSettled);
    await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
    page.source = readFileSync(DECK, 'utf8');
    const s = await page.evaluate(`window.BeesonEditor.open(${js(page.source)})`);
    assert.deepEqual(s.problems, []);
    await page.evaluate('Reveal.slide(1)');
    await settle(page);
    await page.evaluate(`(() => { window.__w = []; const o = DataTransfer.prototype.setData; DataTransfer.prototype.setData = function (t, v) { window.__w.push([t, v]); return o.call(this, t, v); }; })()`);
    page.platform = platform;
    return page;
  }

  const at = (page, r, c) => page.evaluate(`(() => { const t = Reveal.getCurrentSlide().querySelector('table'); const b = t.rows[${r}].cells[${c}].getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);

  async function range(page, a, b) {
    await click(page, await at(page, ...a));
    await settle(page);
    await click(page, await at(page, ...b), { modifiers: 'Shift' });
    await settle(page);
    assert.ok(await page.evaluate(`(() => { const o = document.querySelector('.beeson-table-bars .cell.range'); return !!o && !o.hidden; })()`), 'the range is not selected');
  }

  async function clip(page, command) {
    const [key, code, kc] = command === 'cut' ? ['x', 'KeyX', 88] : ['c', 'KeyC', 67];
    const modifiers = page.platform === 'mac' ? 4 : 2;
    await page.evaluate('window.__w = []');
    await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code, windowsVirtualKeyCode: kc, modifiers, commands: [command] });
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: kc, modifiers });
    await settle(page);
    const w = await page.evaluate('window.__w');
    return { plain: w.find((x) => x[0] === 'text/plain')?.[1] ?? '', html: w.find((x) => x[0] === 'text/html')?.[1] ?? '' };
  }

  async function paste(page, plain, html) {
    const done = await page.evaluate(`(() => { const dt = new DataTransfer(); dt.setData('text/plain', ${js(plain)}); if (${js(html)}) dt.setData('text/html', ${js(html)}); const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }); (document.activeElement || document.body).dispatchEvent(ev); return ev.defaultPrevented; })()`);
    assert.ok(done, 'the paste is not taken by the editor');
    await settle(page);
  }

  for (const platform of PLATFORMS) {
    test(`a cut of a range with a formula pasted back leaves the table as in the file (${platform})`, async (t) => {
      const page = await load(t, platform);
      await range(page, [1, 0], [2, 1]);
      const { plain, html } = await clip(page, 'cut');
      assert.equal(plain, 'Moon\t\\(0.01215\\)\nEuropa\t2.53e-5');
      assert.match(html, /^<table data-beeson[^>]*>/);
      assert.ok(html.includes('<td>\\(0.01215\\)</td>'), html);
      const cut = await render(page);
      assert.ok(plainTable(cut).includes('<tr><td></td><td></td><td>Earth and Moon</td></tr>'));
      await range(page, [1, 0], [2, 1]);
      await paste(page, plain, html);
      assert.equal(await render(page), page.source);
      assert.equal(await page.evaluate(`Reveal.getCurrentSlide().querySelector('table').rows[1].cells[1].querySelectorAll('mjx-container').length`), 1);
      await undo(page);
      assert.equal(await render(page), cut);
      await redo(page);
      assert.equal(await render(page), page.source);
      await saveAndReopen(page);
      assert.deepEqual(page.errors, []);
    });

    test(`a copy of a bold row pasted onto another row keeps the bold (${platform})`, async (t) => {
      const page = await load(t, platform);
      const europa = await at(page, 2, 0);
      await click(page, europa);
      await settle(page);
      await click(page, europa, { count: 2 });
      await settle(page);
      await press(page, 'Mod+B');
      await settle(page);
      await press(page, 'Escape');
      await settle(page);
      const bold = await render(page);
      assert.ok(bold.includes('<tr><td><strong>Europa</strong></td><td>2.53e-5</td><td>Jupiter</td></tr>'));
      await range(page, [2, 0], [2, 2]);
      const { plain, html } = await clip(page, 'copy');
      assert.equal(plain, 'Europa\t2.53e-5\tJupiter');
      assert.ok(html.includes('<td><strong>Europa</strong></td>'), html);
      await range(page, [3, 0], [3, 2]);
      await paste(page, plain, html);
      const pasted = bold.replace('<tr><td>Titan</td><td>2.37e-4</td><td>Saturn</td></tr>', '<tr><td><strong>Europa</strong></td><td>2.53e-5</td><td>Jupiter</td></tr>');
      assert.notEqual(pasted, bold);
      assert.equal(await render(page), pasted);
      await undo(page);
      assert.equal(await render(page), bold);
      await redo(page);
      assert.equal(await render(page), pasted);
      const { text } = await saveAndReopen(page);
      assert.equal(text, pasted);
      assert.deepEqual(page.errors, []);
    });

    if (platform === 'other') test(`a pasted table of the editor keeps only the inline elements of the theme (${platform})`, async (t) => {
      const page = await load(t, platform);
      await range(page, [3, 0], [3, 1]);
      const html = '<table data-beeson="cells"><tr><td><span class="tone-accent" style="color: red">Io</span><script>alert(1)</script></td><td><a href="https://example.com"><em>4.7e-5</em></a></td></tr></table>';
      await paste(page, 'Io\t4.7e-5', html);
      const row = '<tr><td><span class="tone-accent">Io</span></td><td><em>4.7e-5</em></td><td>Saturn</td></tr>';
      assert.equal(await render(page), page.source.replace('<tr><td>Titan</td><td>2.37e-4</td><td>Saturn</td></tr>', row));
      await undo(page);
      assert.equal(await render(page), page.source);
    });

    if (platform === 'other') test(`a pasted table of another app is plain text, with a formula typeset again (${platform})`, async (t) => {
      const page = await load(t, platform);
      await range(page, [3, 0], [3, 1]);
      await paste(page, 'Io\t\\(4.7\\)', '<table><tr><td><strong>Io</strong></td><td>\\(4.7\\)</td></tr></table>');
      const row = '<tr><td>Io</td><td>\\(4.7\\)</td><td>Saturn</td></tr>';
      const pasted = page.source.replace('<tr><td>Titan</td><td>2.37e-4</td><td>Saturn</td></tr>', row);
      assert.equal(await render(page), pasted);
      assert.equal(await page.evaluate(`Reveal.getCurrentSlide().querySelector('table').rows[3].cells[1].querySelectorAll('mjx-container').length`), 1);
      await undo(page);
      assert.equal(await render(page), page.source);
      await redo(page);
      assert.equal(await render(page), pasted);
      await saveAndReopen(page);
    });
  }


});

describe('pasted ranges, Move Row, and undo of adds', () => {
  const PLATFORMS = ['mac', 'other'];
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
  const enabled = (page, id) => page.evaluate(`window.BeesonEditor.state(${js(id)}).enabled`);
  const rect = (page, expr) => page.evaluate(`(() => { const el = ${expr}; if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  let saves = 0;

  async function load(t, platform, deck, n, page = null) {
    if (!page) {
      page = await browser.newPage({ width: 1600, height: 1000 });
      const p = page;
      t.after(() => p.close().catch(() => {}));
    }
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
    const { text } = await saveAndReopen(page, `r19-3-${++saves}.html`);
    assert.equal(text, edited);
    assert.deepEqual(page.errors, []);
    return edited;
  }


  const TABLE = `document.querySelector('.reveal section.present table')`;
  const rowsOf = (page) => page.evaluate(`[...${TABLE}.rows].map((tr) => [...tr.cells].map((c) => c.textContent.trim()).join(' '))`);


  const rowBar = (i) => `.beeson-table-bars .bar.rows > [data-index="${i}"]`;
  const cellPoint = (page, text) => rect(page, `[...document.querySelectorAll('.reveal section.present :is(td, th)')].find((c) => c.textContent.trim() === ${js(text)})`);
  async function selectRow(page, text, i) {
    await click(page, await cellPoint(page, text));
    await wait(page);
    await click(page, await rect(page, `document.querySelector(${js(rowBar(i))})`));
    await wait(page);
  }
  const SOURCE = ['Family Period Jacobi', 'Halo 14.8 3.05', '6.6 3.04', 'Lyapunov 2.69 3.10'];
  const MOVED = ['Family Period Jacobi', 'Lyapunov 2.69 3.10', 'Halo 14.8 3.05', '6.6 3.04'];

  for (const platform of PLATFORMS) {
    if (platform === 'other') test(`Move Row Up and Down of a row next to a merged block move it past the whole block, as a drag does (${platform})`, async (t) => {
      const page = await load(t, platform, BARS, 3);
      assert.deepEqual(await rowsOf(page), SOURCE);
      await selectRow(page, 'Lyapunov', 3);
      assert.equal(await enabled(page, 'table.moveRowUp'), true, 'Move Row Up of the row under the block is dimmed');
      assert.equal(await enabled(page, 'table.moveRowDown'), false, 'Move Row Down of the last row is live');
      await page.evaluate(`window.BeesonEditor.exec('table.moveRowUp')`);
      await wait(page);
      assert.deepEqual(await rowsOf(page), MOVED);
      assert.equal(await undoLabel(page), 'Undo Move Row Up');
      const moved = await roundTrip(page, page.source);
      await selectRow(page, 'Lyapunov', 1);
      assert.equal(await enabled(page, 'table.moveRowUp'), false, 'Move Row Up of the row under the header row is live');
      assert.equal(await enabled(page, 'table.moveRowDown'), true, 'Move Row Down of the row above the block is dimmed');
      await page.evaluate(`window.BeesonEditor.exec('table.moveRowDown')`);
      await wait(page);
      assert.deepEqual(await rowsOf(page), SOURCE);
      assert.equal(await render(page), page.source);
      await undo(page);
      assert.equal(await render(page), moved);
      assert.deepEqual(page.errors, []);
    });

  }

});
