import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { readFileSync } from 'node:fs';
import { deckSettled, deckUrl, launch } from '../scripts/chrome.mjs';
import { click, clickText, contrast, editorPage, GROUND, INK, press, render, type } from './helpers/editor.mjs';
import { hide, unhide } from './helpers/apply.mjs';
import { serve } from '../scripts/webdriver.mjs';

const scheme = (page, value) => page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value }] });
const frames = (page) => page.evaluate('new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))');

test('the slide is set off from the pasteboard in both modes of the slide', async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await editorPage(browser);
  for (const mode of ['dark', 'light']) {
    await page.evaluate(`document.documentElement.dataset.theme = ${JSON.stringify(mode)}`);
    await frames(page);
    const look = await page.evaluate(`(() => {
      const probe = document.createElement('div');
      probe.style.background = 'var(--bg)';
      document.querySelector('.reveal').append(probe);
      const slide = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return { slide, pasteboard: getComputedStyle(document.body).backgroundColor, shadow: getComputedStyle(document.querySelector('.reveal')).boxShadow };
    })()`);
    assert.notEqual(look.pasteboard, look.slide, `${mode}: the pasteboard is the color of the slide`);
    assert.notEqual(look.shadow, 'none', `${mode}: the slide has no shadow`);
  }
  assert.deepEqual(page.errors, []);
});

test('Tab from the start of the page reaches the bars before the slide', async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await editorPage(browser);
  await page.evaluate(`{ const mark = document.createElement('span'); mark.id = 'start'; mark.tabIndex = -1; document.body.prepend(mark); mark.focus(); }`);
  await press(page, 'Tab');
  const first = await page.evaluate(`(() => { const a = document.activeElement; return { inSlide: !!a.closest('.reveal'), inBars: !!a.closest('.beeson-edit-header, .beeson-edit-top') }; })()`);
  assert.deepEqual(first, { inSlide: false, inBars: true });
  assert.deepEqual(page.errors, []);
});

const define = (page, command) => page.evaluate(`window.BeesonEditorShell.define(${command})`);
const boxOf = (page, selector) => page.evaluate(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }; })()`);

test('the regions have the sizes of the plan at 1440 by 900, and the slide is fitted with its pasteboard', async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await editorPage(browser, { page: { width: 1440, height: 900 } });
  await page.evaluate(`window.BeesonEditor.exec('view.notes'); window.BeesonEditor.exec('view.steps'); window.BeesonEditor.setPane(160)`);
  await frames(page);
  assert.equal((await boxOf(page, '.beeson-edit-titlebar')).h, 28);
  assert.equal((await boxOf(page, '.beeson-edit-top')).h, 52);
  assert.equal((await boxOf(page, '.beeson-edit-bottom')).h, 28);
  assert.equal((await boxOf(page, '.beeson-edit-nav')).w, 200);
  assert.equal((await boxOf(page, '.beeson-edit-inspector')).w, 288);
  const cell = await boxOf(page, '.beeson-edit-canvas');
  assert.deepEqual([cell.w, cell.h], [952, 631]);
  const stage = await page.evaluate(`(() => { const s = window.BeesonEditorShell.stage; const r = document.querySelector('.reveal .slides').getBoundingClientRect(); return { scale: s.scale, reveal: Reveal.getScale(), zoom: s.zoom, origin: s.origin, left: r.left, top: r.top, width: r.width, viewport: s.viewport.toJSON() }; })()`);
  assert.equal(stage.scale, 0.46);
  assert.equal(stage.reveal, 0.46);
  assert.equal(stage.zoom, null);
  assert.ok(Math.abs(stage.origin.x - stage.left) < 0.5 && Math.abs(stage.origin.y - stage.top) < 0.5, JSON.stringify(stage));
  assert.ok(stage.left - stage.viewport.left >= 32 && stage.viewport.right - stage.left - stage.width >= 32, JSON.stringify(stage));
  const notes = await boxOf(page, '.reveal section.present > aside.notes');
  const pane = await boxOf(page, '.beeson-edit-pane');
  assert.ok(Math.abs(notes.x - pane.x) <= 1 && Math.abs(notes.y - pane.y) <= 1 && Math.abs(notes.w - pane.w) <= 1, JSON.stringify({ notes, pane }));
  assert.deepEqual(page.errors, []);
});

test('the chrome follows the color scheme of the system, and D flips only the slide', async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await editorPage(browser);
  const colors = () => page.evaluate(`(() => ({ header: getComputedStyle(document.querySelector('.beeson-edit-header')).backgroundColor, nav: getComputedStyle(document.querySelector('.beeson-edit-nav')).backgroundColor, text: getComputedStyle(document.querySelector('.beeson-edit-top .tb')).color, slide: getComputedStyle(document.querySelector('.reveal')).backgroundColor, thumb: getComputedStyle(document.querySelector('.beeson-edit-nav .row .pic')).backgroundColor }))()`);
  await scheme(page, 'light');
  await page.evaluate(`document.activeElement.blur()`);
  const before = await colors();
  await press(page, 'D');
  await page.waitFor(`document.documentElement.dataset.theme === 'light'`);
  await frames(page);
  const after = await colors();
  assert.deepEqual({ ...after, slide: null, thumb: null }, { ...before, slide: null, thumb: null });
  assert.notEqual(after.slide, before.slide);
  assert.equal(before.thumb, before.slide);
  assert.equal(after.thumb, after.slide);
  await scheme(page, 'dark');
  const dark = await colors();
  assert.notEqual(dark.header, before.header);
  assert.notEqual(dark.text, before.text);
  assert.deepEqual(page.errors, []);
});

for (const platform of ['mac', 'other']) {
  test(`a menu of the menu bar is opened, walked, and run with the keys of the platform ${platform}`, async (t) => {
    const browser = await launch();
    t.after(() => browser.close());
    const page = await editorPage(browser, { query: `edit&still&edit-platform=${platform}` });
    await define(page, `{ id: 'test.box', label: 'Text Box', keys: { mac: ['Mod+Shift+K'], other: ['Mod+Shift+K'] }, menu: { bar: 'Insert', group: 'text', order: 1 }, run: () => { window.ran = (window.ran ?? 0) + 1; } }`);
    await define(page, `{ id: 'test.off', label: 'Formula', enabled: () => false, menu: { bar: 'Insert', group: 'text', order: 2 }, run: () => {} }`);
    await define(page, `{ id: 'test.table', label: 'Table…', menu: { bar: 'Insert', group: 'more', order: 3 }, run: () => { window.table = true; } }`);
    const items = () => page.evaluate(`[...document.querySelectorAll('.beeson-edit-menu .item')].map((i) => [i.querySelector('.label').textContent, i.querySelector('.keys').textContent, i.getAttribute('aria-disabled') === 'true', i.classList.contains('hi')])`);
    await click(page, await page.evaluate(`(() => { const r = [...document.querySelectorAll('.beeson-edit-menubar [role=menuitem]')].find((b) => b.textContent === 'Insert').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`));
    const keys = platform === 'mac' ? '⇧⌘K' : 'Ctrl+Shift+K';
    assert.deepEqual((await items()).slice(0, 3), [['Text Box', keys, false, false], ['Formula', '', true, false], ['Table…', '', false, false]]);
    assert.equal(await page.evaluate(`[...document.querySelectorAll('.beeson-edit-menu .item')].find((i) => i.textContent.startsWith('Table…')).previousElementSibling.getAttribute('role')`), 'separator');
    await press(page, 'ArrowDown');
    await press(page, 'ArrowDown');
    assert.deepEqual((await items()).slice(0, 3).map((i) => i[3]), [false, false, true]);
    await press(page, 'Enter');
    assert.equal(await page.evaluate('window.table'), true);
    assert.equal(await page.evaluate(`document.querySelectorAll('.beeson-edit-menu').length`), 0);
    await page.evaluate(`[...document.querySelectorAll('.beeson-edit-menubar [role=menuitem]')].find((b) => b.textContent === 'Insert').focus()`);
    await press(page, 'Enter');
    assert.deepEqual((await items()).slice(0, 3).map((i) => i[3]), [true, false, false]);
    assert.equal(await page.evaluate(`document.querySelector('.beeson-edit-menubar [aria-expanded=true]').textContent`), 'Insert');
    await press(page, 'Escape');
    assert.equal(await page.evaluate(`document.querySelectorAll('.beeson-edit-menu').length`), 0);
    assert.equal(await page.evaluate('document.activeElement.textContent'), 'Insert');
    await press(page, 'ArrowLeft');
    assert.equal(await page.evaluate('document.activeElement.textContent'), 'Edit');
    await press(page, 'ArrowDown');
    assert.deepEqual((await items()).slice(0, 2).map((i) => i[0]), ['Undo', 'Redo']);
    const edit = (await items()).map((i) => i[0]);
    const find = edit.indexOf('Find…');
    assert.deepEqual(edit.slice(find, find + 5), ['Find…', 'Find Next', 'Find Previous', 'Use Selection for Find', 'Replace…'], JSON.stringify(edit));
    await press(page, 'ArrowRight');
    assert.equal(await page.evaluate(`document.querySelector('.beeson-edit-menubar [aria-expanded=true]').textContent`), 'Insert');
    await press(page, 'Escape');
    const dimmed = await page.evaluate(`[...document.querySelectorAll('.beeson-edit-menubar [role=menuitem]')].map((b) => [b.getAttribute('aria-disabled'), String(window.BeesonEditorShell.menuItems(b.textContent).length === 0)])`);
    assert.ok(dimmed.every(([a, b]) => a === b), JSON.stringify(dimmed));
    assert.ok(dimmed.some(([a]) => a === 'false'));
    assert.deepEqual(page.errors, []);
  });
}

test('a right-click opens the context menu of a figure, of the slide, and of a slide row, and its command gets the place', async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await editorPage(browser);
  await define(page, `{ id: 'test.front', label: 'Test Element Item', context: ['element'], menu: { bar: 'Arrange', group: 'order', order: 1 }, run: (app, arg) => { window.got = { kind: arg.kind, tag: arg.target.localName, selected: app.selection.has(arg.target) }; } }`);
  await define(page, `{ id: 'test.paste', label: 'Test Canvas Item', context: ['canvas', 'navigator'], run: (app, arg) => { window.got = { kind: arg.kind }; } }`);
  await define(page, `{ id: 'test.dup', label: 'Test Slide Item', context: ['slide'], run: (app, arg) => { window.got = { kind: arg.kind, index: [...app.slides().children].indexOf(arg.target) }; } }`);
  const labels = () => page.evaluate(`[...document.querySelectorAll('.beeson-edit-menu.context .item .label')].map((l) => l.textContent)`);
  const run = (label) => page.evaluate(`[...document.querySelectorAll('.beeson-edit-menu.context .item')].find((i) => i.querySelector('.label').textContent === ${JSON.stringify(label)}).click()`);
  await page.evaluate(`Reveal.slide([...document.querySelectorAll('.reveal .slides > section')].findIndex((s) => s.querySelector('img.beeson-movable, .figure-box.beeson-movable, .qr.beeson-movable')))`);
  await frames(page);
  const figure = await page.evaluate(`(() => { const el = [...document.querySelectorAll('.reveal section.present :is(img, .figure-box, .qr).beeson-movable')].find((e) => e.getBoundingClientRect().width > 40); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await click(page, figure, { button: 'right' });
  assert.ok((await labels()).includes('Test Element Item'));
  assert.ok(!(await labels()).includes('Test Canvas Item'));
  await run('Test Element Item');
  const got = await page.evaluate('window.got');
  assert.equal(got.kind, 'element');
  assert.equal(got.selected, true);
  const cell = await boxOf(page, '.beeson-edit-canvas');
  await click(page, { x: cell.x + 8, y: cell.y + 8 }, { button: 'right' });
  assert.ok(!(await labels()).includes('Test Element Item'));
  await run('Test Canvas Item');
  assert.deepEqual(await page.evaluate('window.got'), { kind: 'canvas' });
  await page.evaluate(`document.querySelectorAll('.beeson-edit-nav .row')[2].scrollIntoView()`);
  await click(page, await page.evaluate(`(() => { const r = document.querySelectorAll('.beeson-edit-nav .row')[2].getBoundingClientRect(); return { x: r.left + 40, y: r.top + r.height / 2 }; })()`), { button: 'right' });
  await run('Test Slide Item');
  assert.deepEqual(await page.evaluate('window.got'), { kind: 'slide', index: 2 });
  await click(page, { x: cell.x + 8, y: cell.y + 8 }, { button: 'right' });
  await press(page, 'Escape');
  assert.equal(await page.evaluate(`document.querySelectorAll('.beeson-edit-menu').length`), 0);
  assert.deepEqual(page.errors, []);
});

test('a dialog keeps Tab inside, answers with the button pressed, and gives the focus back', async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await editorPage(browser);
  await page.evaluate(`[...document.querySelectorAll('.beeson-edit-top .tb')].find((b) => b.textContent === 'Present').focus()`);
  await page.evaluate(`window.answer = 'none'; window.BeesonEditorShell.ask({ title: 'Delete the slide?', text: 'It has notes.', buttons: [{ label: 'Delete', value: 'delete', primary: true }, { label: 'Cancel', value: 'cancel' }] }, 'cancel').then((v) => { window.answer = v; }); 0`);
  const focused = () => page.evaluate('document.activeElement.textContent');
  assert.equal(await focused(), 'Cancel');
  await press(page, 'Tab');
  assert.equal(await focused(), 'Delete');
  await press(page, 'Tab');
  assert.equal(await focused(), 'Cancel');
  await press(page, 'Shift+Tab');
  assert.equal(await focused(), 'Delete');
  await press(page, 'Escape');
  await page.waitFor(`window.answer !== 'none'`);
  assert.equal(await page.evaluate('window.answer'), null);
  assert.equal(await focused(), 'Present');
  await page.evaluate(`window.answer = 'none'; window.BeesonEditorShell.ask({ title: 'Delete the slide?', buttons: [{ label: 'Delete', value: 'delete' }, { label: 'Cancel', value: 'cancel' }] }).then((v) => { window.answer = v; }); 0`);
  assert.equal(await focused(), 'Delete');
  await press(page, 'Space');
  await page.waitFor(`window.answer !== 'none'`);
  assert.equal(await page.evaluate('window.answer'), 'delete');
  assert.equal(await page.evaluate(`document.querySelectorAll('dialog.beeson-edit-dialog[open]').length`), 0);
  assert.deepEqual(page.errors, []);
});

test('the labels of the toolbar are kept while they fit, and the late groups go into a menu while they do not', async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  for (const [width, labels, more] of [[1440, true, false], [1024, true, 'file'], [900, true, 'inserts'], [840, true, 'inserts']]) {
    const page = await editorPage(browser, { page: { width, height: 700 } });
    const bar = await page.evaluate(`(() => { const b = [...document.querySelectorAll('.beeson-edit-top .tb')]; return { texts: b.filter((e) => !e.classList.contains('more-groups')).map((e) => e.textContent), label: getComputedStyle(b[0].querySelector('.label')).display !== 'none', more: !!document.querySelector('.beeson-edit-top .more-groups') }; })()`);
    assert.equal(bar.label, labels, `${width}: labels`);
    assert.equal(bar.more, !!more, `${width}: the menu More`);
    const inserts = ['Table', 'Text', 'Formula', 'Shape', 'Media', 'QR Code'];
    assert.deepEqual(bar.texts.map((x) => x.replace(/^\d+%/, '%')), more ? ['View', '%Zoom', 'Undo', 'Redo', 'Delete', 'Add Slide', ...(more === 'file' ? inserts : []), 'Format', 'Steps'] : ['View', '%Zoom', 'Undo', 'Redo', 'Delete', 'Add Slide', ...inserts, 'Preview', 'Present', 'Save', 'Format', 'Steps']);
    const cell = await boxOf(page, '.beeson-edit-canvas');
    assert.ok(cell.w > 0 && cell.h > 0);
    assert.deepEqual(page.errors, []);
    await page.close();
  }
});

test('Zoom In scales the slide past Fit, the canvas scrolls, and Fit comes back', async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await editorPage(browser, { page: { width: 1440, height: 900 } });
  const state = () => page.evaluate(`(() => { const s = window.BeesonEditorShell.stage; const c = document.querySelector('.beeson-edit-canvas'); return { zoom: s.zoom, scale: Reveal.getScale(), percent: document.querySelector('.beeson-edit-top [data-command="toolbar.zoom"] .readout').textContent, scroll: c.scrollWidth > c.clientWidth }; })()`);
  const fit = await state();
  assert.equal(fit.zoom, null);
  await page.evaluate(`window.BeesonEditor.exec('zoom.in')`);
  const zoomed = await state();
  assert.ok(zoomed.zoom > fit.scale, JSON.stringify(zoomed));
  assert.equal(zoomed.scale, zoomed.zoom);
  assert.equal(zoomed.percent, `${Math.round(zoomed.zoom * 100)}%`);
  await page.evaluate(`window.BeesonEditorShell.stage.setZoom(2)`);
  assert.equal((await state()).scroll, true);
  const clip = await page.evaluate(`getComputedStyle(document.querySelector('.reveal')).clipPath`);
  assert.match(clip, /^inset\(/);
  const before = await page.evaluate(`window.BeesonEditorShell.stage.origin`);
  await page.evaluate(`document.querySelector('.beeson-edit-canvas').scrollBy(200, 100)`);
  await frames(page);
  const after = await page.evaluate(`window.BeesonEditorShell.stage.origin`);
  assert.ok(Math.abs(before.x - after.x - 200) < 1 && Math.abs(before.y - after.y - 100) < 1, JSON.stringify({ before, after }));
  await page.evaluate(`window.BeesonEditor.exec('zoom.fit')`);
  assert.deepEqual(await state(), fit);
  assert.deepEqual(page.errors, []);
});

test('a rule of a talk reads the scale of its slides in the editor, also after the zoom is changed', async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await editorPage(browser);
  const read = () => page.evaluate(`(() => {
    const names = ['--slide-scale', '--viewport-width', '--viewport-height'], on = getComputedStyle(document.querySelector('.reveal .slides section.present > *'));
    return { scale: Reveal.getScale(), read: names.map((name) => parseFloat(on.getPropertyValue(name))) };
  })()`);
  const fitted = await read();
  await page.evaluate(`window.BeesonEditorShell.stage.setZoom(2)`);
  await frames(page);
  const zoomed = await read();
  assert.equal(zoomed.scale, 2);
  for (const { scale, read: [own, width, height] } of [fitted, zoomed]) {
    assert.ok(Math.abs(own - scale) < 1e-6, `${own} is read at the scale ${scale}`);
    assert.ok(width > 0 && height > 0, `${width} by ${height}`);
  }
});

test('each part that reads a size of the layout that is not inherited has this size', async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await editorPage(browser);
  const missing = () => page.evaluate(`(() => {
    const own = new Set(), rules = [];
    const walk = (list) => {
      for (const rule of list) {
        if (rule instanceof CSSPropertyRule && !rule.inherits) own.add(rule.name);
        if (rule.selectorText) rules.push(rule);
        if (rule.cssRules) walk(rule.cssRules);
      }
    };
    for (const style of document.querySelectorAll('style')) walk(style.sheet.cssRules);
    const readers = rules.map((rule) => [rule.selectorText.replace(/::[a-z-]+/g, ''), [...own].filter((name) => rule.cssText.includes('var(' + name))]).filter(([, names]) => names.length);
    const empty = readers.flatMap(([at, names]) => [...document.querySelectorAll(at)].flatMap((part) => names.filter((name) => !getComputedStyle(part).getPropertyValue(name)).map((name) => part.className + ' ' + name)));
    return { own: own.size, readers: readers.length, empty: [...new Set(empty)] };
  })()`);
  await page.evaluate(`document.body.append(Object.assign(document.createElement('div'), { className: 'beeson-badges added-later' }))`);
  assert.deepEqual((await missing()).empty, [], 'with a part that is added later');
  for (const command of ['shell.format', 'view.notes', 'find.open', 'shell.format']) {
    await page.evaluate(`window.BeesonEditor.exec('${command}')`);
    await frames(page);
    const { own, readers, empty } = await missing();
    assert.ok(own > 0 && readers > 0, `${own} sizes, ${readers} rules`);
    assert.deepEqual(empty, [], `after ${command}`);
  }
});

test('a return to the tab of the editor keeps the focus in a dialog and in a field of the Format pane', { timeout: 120000 }, async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await editorPage(browser);
  const other = await browser.newPage({ width: 800, height: 600 });
  await page.send('Page.bringToFront');
  const away = async () => {
    await hide(page, other);
    await page.waitFor('document.hidden');
    await unhide(page);
    await page.waitFor('!document.hidden');
    await frames(page);
  };
  const focused = () => page.evaluate(`document.activeElement === document.body ? 'the body' : document.activeElement.getAttribute('name') ?? document.activeElement.textContent`);

  await page.evaluate(`window.BeesonEditorShell.ask({ title: 'Delete the slide?', buttons: [{ label: 'Delete', value: 'delete' }, { label: 'Cancel', value: 'cancel' }] }, 'cancel'); 0`);
  assert.equal(await focused(), 'Cancel');
  await away();
  assert.equal(await focused(), 'Cancel');
  await press(page, 'Tab');
  assert.equal(await focused(), 'Delete');
  await press(page, 'Escape');
  await page.waitFor(`!document.querySelector('dialog.beeson-edit-dialog[open]')`);

  const at = await page.evaluate(`[...document.querySelectorAll('.reveal .slides > section')].findIndex((s) => s.querySelector('h2')?.textContent === 'Code boxes, you guessed it...')`);
  await page.evaluate(`Reveal.slide(${at})`);
  await page.waitFor(`Reveal.getIndices().h === ${at}`);
  await frames(page);
  await clickText(page, '.reveal section.present > pre');
  await press(page, 'Escape');
  await page.waitFor('window.BeesonEditor.selection().length === 1');
  const FIELD = `[...document.querySelectorAll('.beeson-edit-inspector [name="line-steps"]')].find((el) => el.getClientRects().length && !el.disabled)`;
  await page.waitFor(`!!${FIELD}`);
  const { x, y, width, height } = await page.evaluate(`(${FIELD}).getBoundingClientRect().toJSON()`);
  await click(page, { x: x + width / 2, y: y + height / 2 });
  await page.waitFor(`document.activeElement === ${FIELD}`);
  await away();
  assert.equal(await focused(), 'line-steps');
  await press(page, 'Backspace');
  await frames(page);
  assert.equal(await page.evaluate(`document.querySelectorAll('.reveal section.present > pre').length`), 1, 'Backspace in the field deleted the selected object');
  assert.deepEqual(page.errors, []);
});

describe('the contrast of the rings around controls', () => {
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
  const frames = (page) => page.evaluate('new Promise((d) => requestAnimationFrame(() => requestAnimationFrame(() => d(true))))');

  async function load(t, { query, file = false, source = readFileSync('test-deck.html', 'utf8'), prepare = '' }) {
    const page = await browser.newPage({ width: 1600, height: 1000 });
    t.after(() => page.close().catch(() => {}));
    await page.goto(file ? deckUrl('test-deck.html', query) : `${server.origin}/test-deck.html?${query}`);
    await page.waitFor(deckSettled);
    await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
    if (prepare) await page.evaluate(prepare);
    page.source = source;
    const s = await page.evaluate(`window.BeesonEditor.open(${js(source)})`);
    assert.deepEqual(s.problems, []);
    await frames(page);
    return page;
  }

  const ON_BAR = `(() => {
  const a = document.activeElement;
  if (!a || a === document.body || !a.matches(':focus-visible')) return null;
  let bg = null;
  for (let e = a.parentElement; e && !bg; e = e.parentElement) { const c = getComputedStyle(e).backgroundColor; if (!c.startsWith('rgba') && c !== 'transparent') bg = c; }
  const cs = getComputedStyle(a);
  return { what: (a.getAttribute('aria-label') || a.title || a.textContent).trim().slice(0, 30), ring: cs.outlineColor, width: parseFloat(cs.outlineWidth), bg };
})()`;

  for (const platform of PLATFORMS) {
    for (const scheme of ['light', 'dark']) {
      if (platform === 'other') test(`the focus ring of the buttons of the bars has a contrast of 3:1 against its bar (${platform}, ${scheme})`, async (t) => {
        const page = await load(t, { query: `edit&still&theme=${scheme}&edit-platform=${platform}` });
        await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
        await page.evaluate('Reveal.slide(4)');
        await frames(page);
        const seen = [];
        for (let i = 0; i < 6; i++) {
          await press(page, 'F6');
          await frames(page);
          const at = await page.evaluate(ON_BAR);
          if (at && at.width > 0) seen.push(at);
        }
        assert.ok(seen.length >= 3, JSON.stringify(seen));
        for (const at of seen) assert.ok(contrast(at.ring, at.bg) >= 3, `${at.what}: ${at.ring} on ${at.bg} is ${contrast(at.ring, at.bg).toFixed(2)}:1`);
        assert.deepEqual(page.errors, []);
      });
    }
  }
});

describe('the contrast of muted labels and placeholders', () => {
  const PLATFORMS = ['mac', 'other'];
  const SCHEMES = ['light', 'dark'];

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
  const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
  const exec = (page, id) => page.evaluate(`Promise.resolve(window.BeesonEditor.exec(${js(id)})).then(() => true)`);

  async function load(t, platform, scheme, { width = 1600, height = 1000 } = {}) {
    const page = await browser.newPage({ width, height });
    t.after(() => page.close().catch(() => {}));
    await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
    await page.send('Storage.clearDataForOrigin', { origin: server.origin, storageTypes: 'local_storage' });
    await page.goto(`${server.origin}/test-deck.html?edit&still&theme=${scheme}&edit-platform=${platform}`);
    await page.waitFor(deckSettled);
    await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
    page.source = readFileSync('test-deck.html', 'utf8');
    const s = await page.evaluate(`window.BeesonEditor.open(${js(page.source)})`);
    assert.deepEqual(s.problems, []);
    await frames(page);
    return page;
  }

  const below = (rows, min) => rows.filter((r) => contrast(r.fg, r.bg) < min).map((r) => `${r.what}: ${r.fg} on ${r.bg} is ${contrast(r.fg, r.bg).toFixed(2)}:1`);

  const MUTED = `(() => {
  const probe = document.createElement('i');
  probe.style.color = 'var(--ed-muted)';
  document.querySelector('.beeson-edit-header').append(probe);
  const muted = getComputedStyle(probe).color;
  probe.remove();
  const ground = ${GROUND};
  const out = [];
  for (const el of document.querySelectorAll('.beeson-edit-header *, .beeson-edit-nav *, .beeson-edit-inspector *, .beeson-edit-bottom *, .beeson-edit-notes-zoom *')) {
    if (![...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue;
    if (!el.getClientRects().length || el.closest(':disabled, [aria-disabled="true"], [hidden]')) continue;
    const cs = getComputedStyle(el);
    if (cs.color !== muted || cs.visibility !== 'visible') continue;
    out.push({ what: el.textContent.trim().slice(0, 30), fg: ${INK}(el), bg: ground(el) });
  }
  return out;
})()`;

  for (const platform of ['other']) {
    for (const scheme of SCHEMES) {
      test(`every muted label of the chrome has a contrast of 4.5:1 on its ground (${platform}, ${scheme})`, async (t) => {
        const page = await load(t, platform, scheme);
        if (!(await page.evaluate(`document.documentElement.classList.contains('beeson-format')`))) await exec(page, 'shell.format');
        await exec(page, 'view.notes');
        await frames(page);
        const rows = await page.evaluate(MUTED);
        const texts = rows.map((r) => r.what);
        for (const want of ['1', 'Slide Layout', '100%']) assert.ok(texts.includes(want), `${want} is not among ${js(texts)}`);
        assert.ok(texts.some((x) => /unsaved|saved/i.test(x)), `the save state is not among ${js(texts)}`);
        assert.deepEqual(below(rows, 4.5), []);
        assert.deepEqual(page.errors, []);
      });
    }
  }

  const PLACEHOLDERS = `(() => {
  const ground = ${GROUND};
  return [...document.querySelectorAll('input[placeholder], textarea[placeholder]')]
    .filter((f) => f.placeholder && !f.value && f.getClientRects().length && !f.closest('.reveal .slides'))
    .map((f) => ({ what: f.placeholder, fg: getComputedStyle(f, '::placeholder').color, bg: ground(f) }));
})()`;

  for (const platform of ['other']) {
    for (const scheme of SCHEMES) {
      test(`the placeholders of Find and of the Object List have a contrast of 4.5:1 (${platform}, ${scheme})`, async (t) => {
        const page = await load(t, platform, scheme);
        const seen = [];
        await exec(page, 'find.open');
        await frames(page);
        seen.push(...(await page.evaluate(PLACEHOLDERS)));
        await exec(page, 'find.close');
        await exec(page, 'view.objects');
        await frames(page);
        seen.push(...(await page.evaluate(PLACEHOLDERS)));
        const names = seen.map((r) => r.what);
        assert.ok(names.includes('Find') && names.includes('Search'), js(names));
        assert.deepEqual(below(seen, 4.5), []);
        assert.equal(await render(page), page.source);
        assert.deepEqual(page.errors, []);
      });
    }
  }

  for (const platform of ['other']) {
    for (const scheme of SCHEMES) {
      test(`the prompts of empty notes have a contrast of 4.5:1 (${platform}, ${scheme})`, async (t) => {
        const page = await load(t, platform, scheme);
        const n = await page.evaluate(`Reveal.getSlides().findIndex((s) => !s.querySelector(':scope > aside.notes'))`);
        assert.ok(n >= 0);
        await page.evaluate(`Reveal.slide(${n})`);
        await exec(page, 'view.notes');
        await frames(page);
        const seen = [await page.evaluate(`(() => {
        const a = document.querySelector('.reveal .slides section.present > aside.notes');
        return { what: getComputedStyle(a, '::before').content, fg: getComputedStyle(a, '::before').color, bg: ${GROUND}(a) };
      })()`)];
        await page.evaluate(`(() => { window.open = () => null; return true; })()`);
        await exec(page, 'play.customizePresenter');
        await page.waitFor(`!!document.querySelector('dialog.beeson-edit-presenter[open] .notes .text.empty')`);
        seen.push(await page.evaluate(`(() => {
        const e = document.querySelector('dialog.beeson-edit-presenter .notes .text.empty');
        return { what: e.textContent, fg: getComputedStyle(e).color, bg: ${GROUND}(e) };
      })()`));
        assert.match(seen[0].what, /Click to add notes/);
        assert.deepEqual(below(seen, 4.5), []);
        assert.deepEqual(page.errors, []);
      });
    }
  }

  const RING = `(() => {
  const a = document.activeElement;
  if (!a || !a.closest('dialog.beeson-edit-presenter') || !a.matches(':focus-visible')) return null;
  const cs = getComputedStyle(a);
  return { what: (a.getAttribute('aria-label') || a.title || a.textContent).trim().slice(0, 30), fg: cs.outlineColor, width: parseFloat(cs.outlineWidth), bg: ${GROUND}(a.parentElement) };
})()`;

  for (const platform of PLATFORMS) {
    for (const scheme of SCHEMES) {
      if (platform === 'other') test(`the focus ring of the presenter display has a contrast of 3:1 on each of its grounds (${platform}, ${scheme})`, async (t) => {
        const page = await load(t, platform, scheme);
        await page.evaluate(`(() => { window.open = () => null; return true; })()`);
        await exec(page, 'play.customizePresenter');
        await page.waitFor(`!!document.querySelector('dialog.beeson-edit-presenter[open] .parts:not([hidden])')`);
        const seen = [];
        for (let i = 0; i < 16; i++) {
          await press(page, 'Tab');
          const at = await page.evaluate(RING);
          if (at && at.width > 0) seen.push(at);
        }
        assert.ok(seen.length >= 6, js(seen));
        assert.deepEqual(below(seen, 3), []);
        assert.deepEqual(page.errors, []);
      });
    }
  }

  async function resize(page, width, height) {
    await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await sleep(150);
    await frames(page);
  }

  const OUTSIDE = `[...document.querySelectorAll('.beeson-edit-top [data-at]')].filter((el) => { const r = el.getBoundingClientRect(); return r.left < -0.5 || r.right > innerWidth + 0.5 || !r.width; }).map((el) => el.dataset.command ?? el.className)`;

  for (const platform of ['other']) {
    test(`while Customize Toolbar is open, every toolbar item stays inside a window made narrow (${platform})`, async (t) => {
      const page = await load(t, platform, 'light', { width: 1600, height: 800 });
      await exec(page, 'view.customizeToolbar');
      await page.waitFor(`!document.querySelector('.beeson-edit-customize').hidden`);
      await frames(page);
      for (const width of [900, 760]) {
        await resize(page, width, 700);
        assert.deepEqual(await page.evaluate(OUTSIDE), [], `toolbar items lie past the window at ${width} px`);
      }
      await resize(page, 1600, 800);
      assert.ok(!(await page.evaluate(`document.querySelector('.beeson-edit-top').classList.contains('compact')`)), 'the labels are not drawn again at 1600 px');
      assert.deepEqual(await page.evaluate(OUTSIDE), []);
      await exec(page, 'view.customizeToolbar');
      assert.equal(await render(page), page.source);
      assert.deepEqual(page.errors, []);
    });
  }
});

const SCREENS = [{ width: 1440, height: 900 }, { width: 390, height: 844, mobile: true }, { width: 360, height: 800, mobile: true }];
const PART_NAME = `(e.localName === 'button' ? e.getAttribute('aria-label') || e.textContent : e.className)`;
const CUT_OFF = `[...document.querySelectorAll('.beeson-edit-bottom > *')].filter((e) => { const r = e.getBoundingClientRect(); return r.left < 0 || r.right > innerWidth || e.scrollWidth > e.clientWidth; }).map((e) => ${PART_NAME})`;
const STATUS_PLACES = `[...document.querySelectorAll('.beeson-edit-bottom > *')].map((e) => {
  const words = document.createRange();
  words.selectNodeContents(e);
  const r = e.getBoundingClientRect();
  return [${PART_NAME}, r.left, r.top, r.width, r.height, 'from', words.getBoundingClientRect().left].join(' ');
})`;
const STATUS_COUNT = `(() => { const e = document.querySelector('.beeson-edit-bottom .count'); return [e.textContent, e.getAttribute('aria-label'), e.title]; })()`;

for (const screen of SCREENS) {
  test(`the status bar has the count between its arrows, Notes, and the mode button at ${screen.width} px`, async (t) => {
    const browser = await launch();
    t.after(() => browser.close());
    const page = await editorPage(browser, { page: screen });
    const bar = await page.evaluate(`(() => {
      const parts = [...document.querySelectorAll('.beeson-edit-bottom > *')];
      return { names: parts.map((e) => ${PART_NAME}), cut: ${CUT_OFF}, end: innerWidth - parts.at(-1).getBoundingClientRect().right };
    })()`);
    assert.deepEqual(bar, { names: ['Previous slide', 'count', 'Next slide', 'gap', 'Notes', 'rule', 'Flip the mode of the slide'], cut: [], end: 8 });
    assert.deepEqual(page.errors, []);
  });

  test(`the parts of the status bar keep their places when the zoom, the panes, the mode, and the slide change and when the slide is hidden at ${screen.width} px`, async (t) => {
    const browser = await launch();
    t.after(() => browser.close());
    const page = await editorPage(browser, { page: screen, clear: true });
    const exec = (id) => page.evaluate(`window.BeesonEditor.exec(${JSON.stringify(id)})`);
    const count = () => page.evaluate(STATUS_COUNT);
    for (let n = 1; n < 9; n++) await exec('navigate.next');
    await frames(page);
    assert.deepEqual(await count(), ['Slide 9 of 13', null, '']);
    const places = await page.evaluate(STATUS_PLACES);
    const kept = async (change) => {
      await frames(page);
      assert.deepEqual(await page.evaluate(STATUS_PLACES), places, change);
      assert.deepEqual(await page.evaluate(CUT_OFF), [], change);
    };
    for (const id of ['zoom.in', 'zoom.out', 'zoom.actual', 'zoom.fit']) {
      await exec(id);
      await kept(id);
    }
    for (const zoom of [0.1, 4]) {
      await page.evaluate(`window.BeesonEditorShell.stage.setZoom(${zoom})`);
      await kept(`the zoom ${zoom}`);
    }
    await exec('zoom.fit');
    for (const id of ['view.notes', 'view.navigator', 'view.steps', 'shell.format']) {
      const { checked } = await page.evaluate(`window.BeesonEditor.state(${JSON.stringify(id)})`);
      for (const now of [!checked, checked]) {
        await exec(id);
        assert.equal((await page.evaluate(`window.BeesonEditor.state(${JSON.stringify(id)})`)).checked, now, id);
        await kept(`${id} ${now ? 'shown' : 'hidden'}`);
      }
    }
    await exec('view.slideDark');
    await kept('the mode');
    await exec('navigate.next');
    assert.deepEqual(await count(), ['Slide 10 of 13', null, '']);
    await kept('the slide 10');
    await exec('slide.hide');
    assert.deepEqual(await count(), ['Hidden slide', 'Hidden slide, after slide 9 of 12', '']);
    await kept('the hidden slide after slide 9');
    await exec('slide.hide');
    assert.deepEqual(await count(), ['Slide 10 of 13', null, '']);
    await kept('the slide 10 shown again');
    await exec('navigate.first');
    await exec('slide.hide');
    assert.deepEqual(await count(), ['Hidden slide', 'Hidden slide, before slide 1 of 12', '']);
    await kept('the hidden slide before slide 1');
    assert.deepEqual(page.errors, []);
  });

  test(`the parts of the status bar keep their places in decks of 9, 10, and 11 slides with a hidden slide, in Arial, at ${screen.width} px`, async (t) => {
    const browser = await launch();
    t.after(() => browser.close());
    const page = await editorPage(browser, { page: screen, clear: true });
    const exec = (id) => page.evaluate(`window.BeesonEditor.exec(${JSON.stringify(id)})`);
    const places = async () => {
      await frames(page);
      assert.deepEqual(await page.evaluate(CUT_OFF), []);
      return [(await page.evaluate(STATUS_COUNT))[0], await page.evaluate(STATUS_PLACES)];
    };
    const RIGHT_END = 4;
    const ends = [];
    await page.evaluate(`document.querySelector('.beeson-edit-bottom').style.fontFamily = 'Arial'`);
    for (let n = 0; n < 4; n++) await exec('slide.delete');
    for (const total of [9, 10, 11]) {
      if (total > 9) await exec('slide.duplicate');
      await exec('navigate.last');
      const [last, kept] = await places();
      assert.equal(last, `Slide ${total} of ${total}`);
      for (const [id, text] of [
        ['navigate.previous', `Slide ${total - 1} of ${total}`],
        ['navigate.first', `Slide 1 of ${total}`],
        ['slide.hide', 'Hidden slide'],
        ['navigate.next', `Slide 1 of ${total - 1}`],
        ['navigate.previous', 'Hidden slide'],
        ['slide.hide', `Slide 1 of ${total}`],
      ]) {
        await exec(id);
        assert.deepEqual(await places(), [text, kept]);
      }
      ends.push(kept.slice(RIGHT_END));
    }
    assert.deepEqual(ends, [ends[0], ends[0], ends[0]], 'the right end of the status bar moved when a slide was added');
    assert.deepEqual(page.errors, []);
  });
}

test('on a phone, the zoom, the Steps, and the Navigator are changed by taps without the status bar', async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await editorPage(browser, { page: { width: 390, height: 844, mobile: true }, clear: true });
  const tap = async (part, name) => {
    const at = await page.evaluate(`(() => {
      const el = [...document.querySelectorAll(${JSON.stringify(part)})].find((e) => (e.querySelector('.label') ?? e).textContent.trim() === ${JSON.stringify(name)});
      if (!el) return null;
      const word = document.createRange();
      word.selectNodeContents(el.querySelector('.label') ?? el);
      const r = word.getBoundingClientRect();
      const x = r.left + r.width / 2, y = r.top + r.height / 2;
      window.__stray = [];
      window.__tapped = el;
      return el.contains(document.elementFromPoint(x, y)) ? { x, y } : null;
    })()`);
    assert.ok(at, `${name} is not on the screen`);
    await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...at, radiusX: 4, radiusY: 4, force: 1, id: 1 }] });
    await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await new Promise((done) => setTimeout(done, 400));
    assert.deepEqual(await page.evaluate('window.__stray'), [], `the tap on ${name} clicks something else`);
  };
  await page.evaluate(`window.addEventListener('click', (ev) => window.__tapped.contains(ev.target) || window.__stray.push(ev.target.textContent.trim() || ev.target.className), true)`);
  const view = async (...path) => {
    await tap('.beeson-edit-menubar [role=menuitem]', 'View');
    for (const name of path) await tap('.beeson-edit-menu .item', name);
  };
  const tool = (name) => tap('.beeson-edit-top .tb', name);
  const zoom = () => page.evaluate('window.BeesonEditorShell.stage.zoom');
  const shown = (id) => page.evaluate(`window.BeesonEditor.state(${JSON.stringify(id)}).checked`);

  await tool('Zoom');
  await tap('.beeson-edit-menu .item', '100%');
  assert.equal(await zoom(), 1);
  await view('Zoom', 'Zoom In');
  assert.equal(await zoom(), 1.25);
  await view('Zoom', 'Zoom Out');
  assert.equal(await zoom(), 1);
  await tool('Zoom');
  await tap('.beeson-edit-menu .item', 'Fit Slide');
  assert.equal(await zoom(), null);

  for (const [id, toggle] of [
    ['view.steps', () => view('Steps')],
    ['view.steps', () => tool('Steps')],
    ['view.navigator', () => tool('View')],
    ['view.navigator', () => view('Navigator')],
  ]) {
    const before = await shown(id);
    await toggle();
    assert.equal(await shown(id), !before, id);
    await toggle();
    assert.equal(await shown(id), before, id);
  }
  assert.deepEqual(page.errors, []);
});
