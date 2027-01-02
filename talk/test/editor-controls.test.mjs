import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { click, editorPage, frames, places, press, render, showPane, state, type, undo, VALUE } from './helpers/editor.mjs';

const PANEL = '#beeson-edit-panel-format';
const DECK = 'test/pages/editor-locks.html';
const LONG = 'A value that is much longer than the column is wide, on one line';
const PANES = [
  [null, ['Layout', 'Transition', 'Backdrop', 'Text Column']],
  ['.reveal .theorem', ['Kind', 'Step of the color']],
  ['.reveal pre', ['Language']],
  ['.reveal div.math', ['Step of the color']],
  ['.reveal .qr', []],
  ['.reveal .shape.loose', ['Shape', 'Fill', 'Outline', 'Corners', 'Paragraph Style']],
  ['.reveal svg.line', ['Line', 'Arrowheads', 'Weight']],
  ['.reveal .figure-box.pdf', ['Shown in']],
  ['.reveal .figure-box.clip', ['Shown in']],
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

const pointOf = (page, selector) => page.evaluate(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.left + Math.min(r.width / 2, 200), y: r.top + r.height / 2 }; })()`);

async function select(page, selector) {
  await page.evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    const { h, v } = Reveal.getIndices(el.closest('section'));
    Reveal.slide(h, v);
  })()`);
  await frames(page);
  await click(page, await pointOf(page, selector));
  await frames(page);
}

async function compareRows(page, about, names) {
  const found = await page.evaluate(`[...document.querySelectorAll('${PANEL} .ed-drop > .ed-open')].map((b) => b.getAttribute('aria-label'))`);
  assert.deepEqual(found, names, `the dropdowns for ${about}`);
  const before = await places(page, VALUE);
  assert.ok(before.length > 20, `only ${before.length} parts are compared for ${about}`);
  for (const text of ['', 'None', LONG]) {
    await page.evaluate(`(() => {
      for (const el of document.querySelectorAll('${PANEL} .ed-drop .value')) el.textContent = ${JSON.stringify(text)};
      for (const el of document.querySelectorAll('${PANEL} .ed-num input')) el.value = ${JSON.stringify(text && '-1234.56')};
      for (const el of document.querySelectorAll('${PANEL} .ed-check input')) el.checked = ${text === 'None'};
    })()`);
    assert.deepEqual(await places(page, VALUE), before, `a part is moved by "${text}" for ${about}`);
    const out = await page.evaluate(`[...document.querySelectorAll('${PANEL} :is(.ed-line, .ed-btn)')].filter((el) => {
      const right = (e) => e.getBoundingClientRect().right;
      return el.scrollWidth > el.clientWidth || el.getClientRects().length > 1 || right(el) > right(el.closest('.ed-rows, .ed-arrange')) - 8;
    }).map((el) => el.textContent)`);
    assert.deepEqual(out, [], `a value is displayed outside its row for ${about}`);
  }
}

for (const [name, font] of [['the font of the system', null], ['a wider font', 'Verdana, "DejaVu Sans", sans-serif']]) test(`a value of a dropdown, a number, or a switch of any length does not move another part of the Format column in ${name}`, async (t) => {
  const setFont = (page) => page.evaluate(`document.documentElement.style.setProperty('--ed-font', ${JSON.stringify(font)})`);
  const page = await open(t);
  await setFont(page);
  for (const [selector, names] of PANES) {
    if (selector) {
      await select(page, selector);
      await showPane(page, 'arrange');
    }
    await compareRows(page, selector, names);
  }
  assert.deepEqual(page.errors, []);
  const deck = await open(t, undefined, 'test-deck.html');
  await setFont(deck);
  await deck.evaluate(`window.BeesonEditor.exec('backdrop.select').then(() => true)`);
  await frames(deck);
  await compareRows(deck, 'the backdrop', ['Backdrop', 'Start', 'System', 'Plane', 'Colormap', 'Family', 'Frame', 'Branch']);
  assert.deepEqual(deck.errors, []);
});

const WIDE = { width: 1440, height: 1200 };
const PHONE = { width: 390, height: 844, mobile: true };
const LOCK = `${PANEL} [data-command="arrange.toggleLock"]`;
const KINDS = ['.said', '.listed li', 'table.tabled', '.theorem', 'pre', '.pdf', '.captioned', '.tikz', '.lone', '.clip', '.qr', '.shape.loose', 'svg.line', '.surface', '.plotted'];
const SPOT = /(?: -?[\d.]+){4}$/;
const spots = async (page) => (await places(page, 'svg')).map((part) => part.match(SPOT)[0]);
const pressed = (page) => page.evaluate(`document.querySelector('${LOCK}')?.getAttribute('aria-pressed')`);
const fields = (page) => page.evaluate(`[...document.querySelectorAll('${PANEL} .ed-places .ed-line')].map((el) => { const r = el.getBoundingClientRect(); return [el.querySelector('.label').textContent, r.left, r.width, r.height].join(' '); })`);
const shown = (page) => page.evaluate(`[...document.querySelectorAll('${PANEL} .ed-places .ed-line')].filter((el) => el.checkVisibility({ visibilityProperty: true })).map((el) => [el.querySelector('.label').textContent, el.querySelector('input').value])`);

for (const [name, size] of [['a desktop', WIDE], ['a phone', PHONE]]) test(`Lock does not move a part of the Format column for any kind of object on ${name}`, async (t) => {
  const page = await open(t, size);
  for (const kind of KINDS) {
    await select(page, `.reveal .slides ${kind}`);
    await showPane(page, 'arrange');
    const before = await spots(page);
    assert.equal(await pressed(page), 'false', `${kind} is not an object that can be locked`);
    const at = await page.evaluate(`(() => { const r = document.querySelector('${LOCK}').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await click(page, at);
    await frames(page);
    assert.equal(await pressed(page), 'true', `${kind} is not locked`);
    assert.deepEqual(await spots(page), before, `a part is moved by the lock of ${kind}`);
    await click(page, at);
    await frames(page);
    assert.equal(await pressed(page), 'false', `${kind} is not unlocked at the same place`);
    assert.deepEqual(await spots(page), before, `a part is moved by the unlock of ${kind}`);
    assert.equal(await render(page), page.source);
  }
  assert.deepEqual(page.errors, []);
});

async function add(page, selector, n) {
  await click(page, await pointOf(page, selector), { modifiers: 'Shift' });
  await frames(page);
  assert.equal(await page.evaluate('window.BeesonEditor.selection().length'), n, `${selector} is not added to the selection`);
}

const SHAPES = ['.shape-a', '.shape-b', '.shape-c'];

for (const [name, size] of [['a desktop', WIDE], ['a phone', PHONE]]) test(`a field without one value for all selected objects is empty, and a typed number is set for all of them on ${name}`, async (t) => {
  const page = await open(t, size);
  const boxes = () => page.evaluate(`${JSON.stringify(SHAPES)}.map((s) => {
    const el = document.querySelector('.reveal ' + s), [x, y] = getComputedStyle(el).translate.split(' ').map(parseFloat);
    return { Width: el.offsetWidth, X: x, Height: el.offsetHeight, Y: y };
  })`);
  await select(page, `.reveal ${SHAPES[0]}`);
  await showPane(page, 'arrange');
  assert.deepEqual(await shown(page), [['Width', '250'], ['X', '200'], ['Height', '120'], ['Y', '150']]);
  const one = await fields(page);
  for (const [i, selector] of SHAPES.entries()) if (i) await add(page, `.reveal ${selector}`, i + 1);
  assert.deepEqual(await shown(page), [['Width', ''], ['X', ''], ['Height', ''], ['Y', '']]);
  assert.deepEqual(await fields(page), one, 'a field is moved or removed');
  await page.evaluate(`document.querySelector('${PANEL} .ed-places').scrollIntoView({ block: 'end' })`);
  const before = await places(page);
  const expected = await boxes();
  for (const [i, [label, value]] of [['Width', 280], ['X', 400], ['Height', 130], ['Y', 300]].entries()) {
    await click(page, `#beeson-edit-num-${label.toLowerCase()}`);
    await page.evaluate('document.activeElement.select()');
    await type(page, String(value));
    await press(page, 'Enter');
    await frames(page);
    for (const box of expected) box[label] = value;
    assert.deepEqual(await boxes(), expected, `${label} is not set for the three shapes`);
    assert.deepEqual((await shown(page))[i], [label, String(value)]);
    assert.deepEqual(await places(page), before, `a part is moved by ${label}`);
    assert.deepEqual(await fields(page), one, `a field is moved by ${label}`);
  }
  await page.evaluate('document.activeElement.blur()');
  for (let i = 0; i < 4; i++) await undo(page);
  await frames(page);
  assert.equal(await render(page), page.source);
  assert.deepEqual(await shown(page), [['Width', ''], ['X', ''], ['Height', ''], ['Y', '']]);
  assert.deepEqual(await places(page), before, 'a part is moved by the undo');
  assert.deepEqual(page.errors, []);
});

