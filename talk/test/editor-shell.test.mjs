import assert from 'node:assert/strict';
import { test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { click, editorPage, press,  } from './helpers/editor.mjs';

const frames = (page) => page.evaluate('new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))');

const define = (page, command) => page.evaluate(`window.BeesonEditorShell.define(${command})`);
const boxOf = (page, selector) => page.evaluate(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }; })()`);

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
    assert.deepEqual(edit.slice(find, find + 4), ['Find…', 'Find Next', 'Find Previous', 'Replace…'], JSON.stringify(edit));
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
