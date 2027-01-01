import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { click, editorPage, frames, places, press, render, state } from './helpers/editor.mjs';

const PANEL = '#beeson-edit-panel-format';
const DECK = 'test/pages/editor-locks.html';
const LONG = 'A value that is much longer than the column is wide, on one line';
const PANES = [
  [null, ['Transition']],
  ['.reveal .theorem', ['Paragraph Style', 'Kind', 'Step of the color']],
  ['.reveal pre', ['Language']],
  ['.reveal .shape.loose', ['Shape']],
  ['.reveal .figure-box.pdf', []],
  ['.reveal .figure-box.clip', []],
  ['.reveal table.tabled', []],
  ['.reveal .surface', []],
];

let browser;
before(async () => {
  browser = await launch();
});
after(() => browser?.close());

async function open(t, size = { width: 1440, height: 900 }, deck = DECK) {
  const page = await editorPage(browser, { deck, query: 'edit&still&edit-platform=mac', page: size });
  t.after(() => page.close());
  if (!(await state(page, 'shell.format')).checked) await page.evaluate(`window.BeesonEditor.exec('shell.format')`);
  await frames(page);
  return page;
}

async function select(page, selector) {
  await page.evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    const { h, v } = Reveal.getIndices(el.closest('section'));
    Reveal.slide(h, v);
  })()`);
  await frames(page);
  const at = await page.evaluate(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.left + Math.min(r.width / 2, 200), y: r.top + r.height / 2 }; })()`);
  await click(page, at);
  await frames(page);
}

const row = (name) => `${PANEL} .ed-drop [aria-label="${name}"]`;
const value = (page, name) => page.evaluate(`document.querySelector('${row(name)}').textContent`);
const menus = (page) => page.evaluate(`document.querySelectorAll('.beeson-edit-menu').length`);
const warning = (page) => page.evaluate(`(() => { const b = document.querySelector('${PANEL} .ed-warn'); return getComputedStyle(b).visibility === 'visible' ? b.title : null; })()`);

async function pick(page, name, label) {
  await click(page, row(name));
  await page.evaluate(`[...document.querySelectorAll('.beeson-edit-menu .item')].find((i) => i.querySelector('.label').textContent === ${JSON.stringify(label)}).click()`);
  await frames(page);
  assert.equal(await value(page, name), label);
}

async function compareRows(page, about, names) {
  const found = await page.evaluate(`[...document.querySelectorAll('${PANEL} .ed-drop [aria-haspopup]')].map((b) => b.getAttribute('aria-label'))`);
  assert.deepEqual(found, names, `the dropdowns for ${about}`);
  const before = await places(page, '.ed-drop .value');
  assert.ok(before.length > 20, `only ${before.length} parts are compared for ${about}`);
  for (const text of ['', 'None', LONG]) {
    await page.evaluate(`(() => {
      for (const el of document.querySelectorAll('${PANEL} .ed-drop .value')) el.textContent = ${JSON.stringify(text)};
      for (const el of document.querySelectorAll('${PANEL} .ed-num input')) el.value = ${JSON.stringify(text && '-1234.56')};
      for (const el of document.querySelectorAll('${PANEL} .ed-check input')) el.checked = ${text === 'None'};
    })()`);
    assert.deepEqual(await places(page, '.ed-drop .value'), before, `a part is moved by "${text}" for ${about}`);
    const out = await page.evaluate(`[...document.querySelectorAll('${PANEL} :is(.ed-line, .ed-btn)')].filter((el) => {
      const right = (e) => e.getBoundingClientRect().right;
      return el.scrollWidth > el.clientWidth || el.getClientRects().length > 1 || right(el) > right(el.closest('.ed-sec')) - 8;
    }).map((el) => el.textContent)`);
    assert.deepEqual(out, [], `a value is displayed outside its row for ${about}`);
  }
}

for (const [name, font] of [['the font of the system', null], ['a wider font', 'Verdana, "DejaVu Sans", sans-serif']]) test(`a value of a dropdown, a number, or a switch of any length does not move another part of the Format column in ${name}`, async (t) => {
  const setFont = (page) => page.evaluate(`document.documentElement.style.setProperty('--ed-font', ${JSON.stringify(font)})`);
  const page = await open(t);
  await setFont(page);
  for (const [selector, names] of PANES) {
    if (selector) await select(page, selector);
    await compareRows(page, selector, names);
  }
  assert.deepEqual(page.errors, []);
  const deck = await open(t, undefined, 'test-deck.html');
  await setFont(deck);
  await deck.evaluate(`window.BeesonEditor.exec('backdrop.select').then(() => true)`);
  await frames(deck);
  await compareRows(deck, 'the backdrop', ['Backdrop', 'System', 'Plane', 'Family', 'Frame', 'Branch', 'Colormap', 'Start']);
  assert.deepEqual(deck.errors, []);
});

test('each choice of a dropdown is displayed in its row, and the other parts stay in place', async (t) => {
  const page = await open(t);
  for (const [selector, name, labels] of [
    [null, 'Transition', ['None', 'Magic Move', 'Push', 'Push Up', 'Fade']],
    ['.reveal .theorem', 'Kind', ['Lemma', 'Proposition', 'Theorem']],
    ['.reveal pre', 'Language', ['Automatic', 'Plain Text', 'Python']],
    ['.reveal .shape.loose', 'Shape', ['Ellipse', 'Double Block Arrow', 'Rounded Rectangle']],
  ]) {
    if (selector) await select(page, selector);
    const before = await places(page, '.ed-drop .value');
    for (const label of labels) {
      await pick(page, name, label);
      assert.deepEqual(await places(page, '.ed-drop .value'), before, `a part is moved by ${label}`);
    }
  }
  assert.deepEqual(page.errors, []);
});

test('the menu of a dropdown is opened by a press and by Enter, and closed by a second press and by Escape', async (t) => {
  const page = await open(t);
  await click(page, row('Transition'));
  assert.equal(await menus(page), 1);
  assert.equal(await page.evaluate(`document.querySelector('${row('Transition')}').getAttribute('aria-expanded')`), 'true');
  await click(page, row('Transition'));
  assert.equal(await menus(page), 0, 'a second press does not close the menu');
  const label = await page.evaluate(`(() => { const r = [...document.querySelectorAll('${PANEL} .ed-drop > .label')].find((l) => l.textContent === 'Transition').getBoundingClientRect(); return { x: r.left + 4, y: r.top + r.height / 2 }; })()`);
  await click(page, label);
  assert.equal(await menus(page), 1, 'a press on the label does not open the menu');
  const box = await page.evaluate(`(() => { const r = document.querySelector('.beeson-edit-menu').getBoundingClientRect(); return [r.left, r.right, innerWidth]; })()`);
  assert.ok(box[0] > 0 && box[1] <= box[2], `the menu is outside the window: ${box}`);
  await click(page, label);
  assert.equal(await menus(page), 0, 'a second press on the label does not close the menu');
  await page.evaluate(`document.querySelector('${row('Transition')}').focus()`);
  await press(page, 'Enter');
  assert.equal(await menus(page), 1, 'Enter does not open the menu');
  await press(page, 'Escape');
  assert.equal(await menus(page), 0);
  assert.equal(await page.evaluate(`document.activeElement === document.querySelector('${row('Transition')}')`), true, 'the focus is not given back');
  assert.equal(await render(page), page.source);
  assert.deepEqual(page.errors, []);
});

test('a switch is changed by a click on its row and by Space, and is read as a switch', async (t) => {
  const page = await open(t);
  const draft = `[...document.querySelectorAll('${PANEL} .ed-check')].find((l) => l.textContent === 'Draft')`;
  const before = await places(page);
  const read = () => page.evaluate(`(() => { const i = ${draft}.querySelector('input'); return [i.getAttribute('role'), i.checked]; })()`);
  assert.deepEqual(await read(), ['switch', false]);
  await click(page, await page.evaluate(`(() => { const r = ${draft}.getBoundingClientRect(); return { x: r.left + 12, y: r.top + 4 }; })()`));
  await frames(page);
  assert.deepEqual(await read(), ['switch', true]);
  assert.equal((await state(page, 'slide.draft')).checked, true);
  assert.deepEqual(await places(page), before, 'a part is moved by the switch');
  await page.evaluate(`${draft}.querySelector('input').focus()`);
  await press(page, 'Space');
  await frames(page);
  assert.deepEqual(await read(), ['switch', false]);
  assert.equal(await render(page), page.source);
  assert.deepEqual(page.errors, []);
});

for (const [name, size] of [['a desktop', { width: 1440, height: 900 }], ['a phone', { width: 390, height: 844, mobile: true }]]) test(`the icon of a warning is displayed without a part being moved, and its sentence is read by a tap and by Enter on ${name}`, async (t) => {
  const page = await open(t, size);
  const sentence = 'The kind conjecture is not defined in the preamble.';
  await select(page, '.reveal .theorem');
  const before = await places(page, '.ed-drop .value, .ed-warn');
  assert.equal(await warning(page), null);
  const kind = (to) => page.evaluate(`window.BeesonEditor.exec('theorem.kind', { el: document.querySelector('.reveal .theorem'), value: '${to}' }).then(() => true)`);
  await kind('conjecture');
  await frames(page);
  assert.equal(await value(page, 'Kind'), 'conjecture');
  assert.equal(await warning(page), sentence);
  assert.deepEqual(await places(page, '.ed-drop .value, .ed-warn'), before, 'a part is moved by the icon');
  const shown = () => page.evaluate(`[...document.querySelectorAll('.beeson-edit-menu')].map((m) => m.textContent)`);
  await click(page, `${PANEL} .ed-warn`);
  assert.deepEqual(await shown(), [sentence]);
  await press(page, 'Escape');
  assert.deepEqual(await shown(), []);
  await page.evaluate(`document.querySelector('${PANEL} .ed-warn').focus()`);
  await press(page, 'Enter');
  assert.deepEqual(await shown(), [sentence]);
  await press(page, 'Escape');
  await kind('theorem');
  await frames(page);
  assert.equal(await warning(page), null);
  assert.deepEqual(await places(page, '.ed-drop .value, .ed-warn'), before);
  const low = await page.evaluate(`Math.min(...[...document.querySelectorAll('${PANEL} .ed-line')].map((el) => el.getBoundingClientRect().height))`);
  assert.ok(low >= (size.mobile ? 44 : 34), `a row is ${low} px high`);
  assert.deepEqual(page.errors, []);
});
