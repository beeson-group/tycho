import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { resolve } from 'node:path';
import { deckSettled, launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { clickText, drag, frames, press, render } from './helpers/editor.mjs';

describe('a text over a figure after Change Layout', () => {
  const DECK = 'test-deck.html';
  const STEPS = 2;
  const DARK_FILE = resolve('figures/figure-dark.png');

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
  const exec = (page, id, arg) => page.evaluate(`Promise.resolve(window.BeesonEditor.exec(${js(id)}${arg !== undefined ? `, ${js(arg)}` : ''})).then(() => true)`);
  const undo = (page) => page.evaluate('Promise.resolve(window.BeesonEditor.undo()).then(() => true)');
  const redo = (page) => page.evaluate('Promise.resolve(window.BeesonEditor.redo()).then(() => true)');


  async function load(t, platform, { deck = DECK, n = 0, size = { width: 1600, height: 1000 }, query = '' } = {}) {
    const page = await browser.newPage(size);
    t.after(() => page.close().catch(() => {}));
    await page.send('Storage.clearDataForOrigin', { origin: server.origin, storageTypes: 'local_storage' });
    await page.goto(`${server.origin}/${deck}?edit&still&edit-platform=${platform}${query}`);
    await page.waitFor(deckSettled);
    await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
    page.source = readFileSync(deck, 'utf8');
    const s = await page.evaluate(`window.BeesonEditor.open(${js(page.source)})`);
    assert.deepEqual(s.problems, []);
    await page.evaluate(`Reveal.slide(${n})`);
    await frames(page);
    return page;
  }

  async function choose(page, paths) {
    await page.waitFor(`!!document.querySelector('input.beeson-media-input')`);
    const { result } = await page.send('Runtime.evaluate', { expression: `document.querySelector('input.beeson-media-input')` });
    await page.send('DOM.setFileInputFiles', { files: paths, objectId: result.objectId });
  }

  const waitText = (page, text) => page.waitFor(`window.BeesonEditor.render().includes(${js(text)})`, 30000);

  async function saveInto(page, folder) {
    const saved = await page.evaluate(`(async () => {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle(${js(folder)}, { create: true });
    const deck = await dir.getFileHandle('deck.html', { create: true });
    window.showDirectoryPicker = async () => dir;
    window.BeesonEditor.attach(deck);
    await window.BeesonEditor.save();
    const files = [];
    try {
      for await (const [name] of (await dir.getDirectoryHandle('figures')).entries()) files.push(name);
    } catch {}
    return { text: await (await deck.getFile()).text(), files: files.sort() };
  })()`);
    const status = await page.evaluate(`window.BeesonEditor.open(${js(saved.text)})`);
    assert.deepEqual(status.problems, []);
    return saved;
  }

  for (const platform of ['other']) {
    if (platform === 'other') test(`a picture is given a caption by the Caption switch of the Image pane, and the caption is typed into (${platform})`, async (t) => {
      const page = await load(t, platform, { n: STEPS });
      const insert = page.evaluate(`window.BeesonEditor.exec('insert.image').then(() => true)`);
      await choose(page, [DARK_FILE]);
      await insert;
      await waitText(page, 'figures/figure-dark-2.png');
      await frames(page);
      const before = await render(page);
      const box = await page.evaluate(`(() => [...document.querySelectorAll('.beeson-edit-inspector label')].some((l) => l.textContent.trim() === 'Caption'))()`);
      assert.ok(box, 'the Image pane does not have a Caption switch');
      const state = await page.evaluate(`window.BeesonEditor.state('figure.caption')`);
      assert.deepEqual([state.enabled, state.checked], [true, false]);
      await exec(page, 'figure.caption');
      await frames(page);
      await page.send('Input.insertText', { text: 'A new caption' });
      await frames(page);
      const edited = await render(page);
      assert.match(edited, /<img src="figures\/figure-dark-2.png"[^>]*>\s*<figcaption class="caption">A new caption<\/figcaption>\s*<\/figure>/);
      assert.equal((await page.evaluate(`window.BeesonEditor.state('figure.caption')`)).checked, true);
      await undo(page);
      assert.equal(await render(page), before);
      await redo(page);
      assert.equal(await render(page), edited);
      const saved = await saveInto(page, `r12-4-caption-${platform}`);
      assert.equal(saved.text, edited);
      await page.evaluate(`Reveal.slide(${STEPS})`);
      await frames(page);
      await clickText(page, '.reveal section.present > figure img');
      await frames(page);
      await exec(page, 'figure.caption');
      assert.equal(await render(page), before);
      assert.deepEqual(page.errors, []);
    });

  }
});

describe('when and how an overlap is reported', () => {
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
  const exec = (page, id, arg) => page.evaluate(`Promise.resolve(window.BeesonEditor.exec(${js(id)}${arg !== undefined ? `, ${js(arg)}` : ''})).then(() => true)`);
  const status = (page) => page.evaluate('window.BeesonEditor.status()');
  const undo = (page) => page.evaluate('Promise.resolve(window.BeesonEditor.undo()).then(() => true)');
  const redo = (page) => page.evaluate('Promise.resolve(window.BeesonEditor.redo()).then(() => true)');
  const settle = async (page) => {
    await frames(page);
    await frames(page);
  };

  async function load(t, platform, n) {
    const page = await browser.newPage({ width: 1600, height: 1000 });
    t.after(() => page.close().catch(() => {}));
    await page.send('Storage.clearDataForOrigin', { origin: server.origin, storageTypes: 'local_storage' });
    await page.goto(`${server.origin}/${DECK}?edit&still&edit-platform=${platform}`);
    await page.waitFor(deckSettled);
    await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
    page.source = readFileSync(DECK, 'utf8');
    const s = await page.evaluate(`window.BeesonEditor.open(${js(page.source)})`);
    assert.deepEqual(s.problems, []);
    await page.evaluate(`Reveal.slide(${n})`);
    await frames(page);
    return page;
  }

  const covered = (page, selector) => page.evaluate(`(() => {
  const slide = document.querySelector('.reveal .slides > section.present');
  const figs = [...slide.querySelectorAll(${js(selector)})].filter((f) => f.getClientRects().length).map((f) => ({ f, r: f.getBoundingClientRect() }));
  const meets = (a, b) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1;
  const clip = (a, b) => ({ left: Math.max(a.left, b.left), top: Math.max(a.top, b.top), right: Math.min(a.right, b.right), bottom: Math.min(a.bottom, b.bottom) });
  const name = (el) => el.localName + ':' + el.textContent.trim().slice(0, 16);
  const texts = [...slide.querySelectorAll('[contenteditable="true"]')].filter((el) => !el.closest('aside.notes, .backdrop') && !figs.some(({ f }) => f.contains(el)));
  const under = texts.filter((el) => {
    const box = el.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(el);
    return [...range.getClientRects()].some((l) => l.width > 1 && figs.some(({ r }) => meets(clip(l, box), r)));
  });
  return { under: under.map(name), marked: [...slide.querySelectorAll('.beeson-overflow')].map(name) };
})()`);

  const onTop = (page, selector, text) => page.evaluate(`(() => {
  const slide = document.querySelector('.reveal .slides > section.present');
  const f = [...slide.querySelectorAll(${js(selector)})].find((e) => e.getClientRects().length);
  const el = [...slide.querySelectorAll('[contenteditable="true"]')].find((e) => e.localName + ':' + e.textContent.trim().slice(0, 16) === ${js(text)});
  const range = document.createRange();
  range.selectNodeContents(el);
  const a = f.getBoundingClientRect();
  const b = el.getBoundingClientRect();
  for (const l of range.getClientRects()) {
    const x0 = Math.max(l.left, a.left, b.left), x1 = Math.min(l.right, a.right, b.right), y0 = Math.max(l.top, a.top, b.top), y1 = Math.min(l.bottom, a.bottom, b.bottom);
    if (x1 < x0 + 2 || y1 < y0 + 2) continue;
    const hit = document.elementsFromPoint((x0 + x1) / 2, (y0 + y1) / 2).find((e) => f.contains(e) || e === f || el.contains(e));
    return hit ? (f.contains(hit) || hit === f ? 'figure' : 'text') : null;
  }
  return null;
})()`);

  const scaleOf = (page) => page.evaluate(`document.querySelector('.reveal section.present').getBoundingClientRect().width / 1920`);
  const handle = (page) => page.evaluate(`(() => { const r = [...document.querySelectorAll('.beeson-handle')].find((d) => !d.hidden && d.getClientRects().length).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  const lineStart = (page, selector) => page.evaluate(`(() => {
  const el = document.querySelector(${js(selector)});
  const range = document.createRange();
  range.selectNodeContents(el);
  const l = range.getClientRects()[0];
  return { x: l.left + 12, y: l.top + l.height / 2 };
})()`);

  for (const platform of ['other']) {
    test(`a new table over a text is reported by name, and a drag of the table by 30 px takes the report away (${platform})`, async (t) => {
      const page = await load(t, platform, FIGURES);
      await exec(page, 'insert.table', { rows: 3, columns: 3 });
      await settle(page);
      const c = await covered(page, ':scope > table');
      assert.ok(c.under.length > 0, 'the new table does not cover a text');
      const n = c.under.length;
      const s = await status(page);
      assert.ok(s.message.includes(`${n} element${n === 1 ? ' is' : 's are'} under a table`), `the status reads ${js(s.message)} for ${js(c.under)}`);
      assert.ok(!/over a figure/.test(s.message), s.message);
      assert.deepEqual(c.marked, c.under, 'the outlined texts are not those under the table');
      assert.equal(await onTop(page, ':scope > table', c.under[0]), 'figure', 'the table is not drawn over the text');
      await undo(page);
      await settle(page);
      assert.equal((await status(page)).overflow, 0, 'the report stays after an undo of the insert');
      await redo(page);
      await settle(page);
      assert.ok((await status(page)).message.includes('under a table'), 'the report is not back after a redo of the insert');
      const k = await scaleOf(page);
      await drag(page, await handle(page), { dx: 30 * k, dy: 0, steps: 8 });
      await settle(page);
      const moved = await covered(page, ':scope > table');
      assert.ok(moved.under.length > 0, 'the table moved by 30 px does not cover a text');
      assert.notEqual(await render(page), page.source);
      const m = await status(page);
      assert.equal(m.overflow, 0, `the table moved by the user is reported: ${js(m.message)}`);
      assert.ok(!/ (under|over) a /.test(m.message), m.message);
      assert.deepEqual(moved.marked, []);
      await undo(page);
      await undo(page);
      await settle(page);
      assert.equal(await render(page), page.source);
      const u = await status(page);
      assert.equal(u.overflow, 0, `after an undo of the drag and of the insert the status reads ${js(u.message)}`);
      assert.deepEqual((await covered(page, ':scope > figure img')).marked, []);
      assert.deepEqual(page.errors, []);
    });

    test(`a change of layout that leaves texts under a picture is reported, and a text or the picture moved leaves the report (${platform})`, async (t) => {
      const page = await load(t, platform, FIGURES);
      await exec(page, 'slide.layout.wide');
      await settle(page);
      const c = await covered(page, ':scope > figure img');
      assert.ok(c.under.length >= 2, `the layout Wide does not leave two texts under the picture: ${js(c.under)}`);
      assert.equal(await onTop(page, ':scope > figure img', c.under[0]), 'figure');
      const n = c.under.length;
      assert.ok((await status(page)).message.includes(`${n} elements are under a picture`), (await status(page)).message);
      assert.deepEqual(c.marked, c.under);
      await clickText(page, await lineStart(page, '.reveal section.present > p'));
      await press(page, 'Escape');
      await press(page, 'ArrowDown');
      await settle(page);
      const p = (await covered(page, ':scope > figure img'));
      const para = p.under.find((x) => x.startsWith('p:'));
      assert.ok(para, `the nudged paragraph is not under the picture: ${js(p.under)}`);
      assert.ok(!p.marked.includes(para), `the nudged paragraph is outlined: ${js(p.marked)}`);
      assert.deepEqual(p.marked, p.under.filter((x) => x !== para), 'the other texts left the report');
      const rest = p.under.length - 1;
      assert.ok((await status(page)).message.includes(`${rest} element${rest === 1 ? ' is' : 's are'} under a picture`), (await status(page)).message);
      await clickText(page, '.reveal section.present figure img');
      await press(page, 'ArrowLeft');
      await settle(page);
      const f = await covered(page, ':scope > figure img');
      assert.ok(f.under.length >= 2, `the nudged picture is not over the texts: ${js(f.under)}`);
      assert.deepEqual(f.marked, []);
      assert.ok(!/ (under|over) a /.test((await status(page)).message), (await status(page)).message);
      assert.deepEqual(page.errors, []);
    });

  }

});
