import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { click, contrast, editorPage, frames, GROUND, panes, places, press, render, showPane, state, type, undo, VALUE } from './helpers/editor.mjs';

const PANEL = '#beeson-edit-panel-format';
const DECK = 'test/pages/editor-locks.html';
const LONG = 'A value that is much longer than the column is wide, on one line';
const PANES = [
  [null, ['Transition']],
  ['.reveal .theorem', ['Kind', 'Step of the color']],
  ['.reveal pre', ['Language', 'Paragraph Style', 'Step of the color']],
  ['.reveal .shape.loose', ['Shape', 'Fill', 'Outline', 'Corners', 'Paragraph Style']],
  ['.reveal svg.line', ['Line', 'Arrowheads', 'Weight']],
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
  const before = await places(page, VALUE);
  assert.ok(before.length > 20, `only ${before.length} parts are compared for ${about}`);
  for (const text of ['', 'None', LONG]) {
    await page.evaluate(`(() => {
      for (const el of document.querySelectorAll('${PANEL} .ed-drop .value')) el.textContent = ${JSON.stringify(text)};
      for (const el of document.querySelectorAll('${PANEL} .ed-num input')) el.value = ${JSON.stringify(text && '-1234.56')};
      for (const el of document.querySelectorAll('${PANEL} .ed-check input')) el.checked = ${text === 'None'};
    })()`);
    assert.deepEqual(await places(page, VALUE), before, `a part is moved by "${text}" for ${about}`);
    const out = await page.evaluate(`[...document.querySelectorAll('${PANEL} :is(.ed-line, .ed-btn, .ed-seg button)')].filter((el) => {
      const right = (e) => e.getBoundingClientRect().right;
      return el.scrollWidth > el.clientWidth || el.getClientRects().length > 1 || right(el) > right(el.closest('.ed-sec, .ed-arrange')) - 8;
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
  await compareRows(deck, 'the backdrop', ['Backdrop', 'System', 'Plane', 'Family', 'Frame', 'Branch', 'Colormap', 'Start']);
  assert.deepEqual(deck.errors, []);
});

test('the pressed part of a segmented control is told apart from the others in both themes', async (t) => {
  const page = await open(t);
  await select(page, '.reveal figure.captioned img');
  for (const theme of ['light', 'dark']) {
    await page.evaluate(`document.documentElement.dataset.theme = '${theme}'`);
    await frames(page);
    const grounds = await page.evaluate(`[...document.querySelectorAll('${PANEL} .ed-seg button[aria-pressed="true"]')].map((b) => [b, b.parentElement].map(${GROUND}))`);
    assert.equal(grounds.length, 1, `the parts that are pressed in the ${theme} theme`);
    for (const [pressed, others] of grounds) assert.ok(contrast(pressed, others) > 1.25, `${pressed} on ${others} in the ${theme} theme`);
  }
  assert.deepEqual(page.errors, []);
});

test('each choice of a dropdown is displayed in its row, and the other parts stay in place', async (t) => {
  const page = await open(t);
  for (const [selector, name, labels] of [
    [null, 'Transition', ['None', 'Magic Move', 'Push ←', 'Push ↑', 'Fade']],
    ['.reveal .theorem', 'Kind', ['Lemma', 'Proposition', 'Theorem']],
    ['.reveal pre', 'Language', ['Automatic', 'Plain Text', 'Python']],
    ['.reveal .shape.loose', 'Fill', ['None', 'Translucent', 'Tint']],
  ]) {
    if (selector) await select(page, selector);
    const before = await places(page, VALUE);
    for (const label of labels) {
      await pick(page, name, label);
      assert.deepEqual(await places(page, VALUE), before, `a part is moved by ${label}`);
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
  const before = await places(page, `${VALUE}, .ed-warn`);
  assert.equal(await warning(page), null);
  const kind = (to) => page.evaluate(`window.BeesonEditor.exec('theorem.kind', { el: document.querySelector('.reveal .theorem'), value: '${to}' }).then(() => true)`);
  await kind('conjecture');
  await frames(page);
  assert.equal(await value(page, 'Kind'), 'conjecture');
  assert.equal(await warning(page), sentence);
  assert.deepEqual(await places(page, `${VALUE}, .ed-warn`), before, 'a part is moved by the icon');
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
  assert.deepEqual(await places(page, `${VALUE}, .ed-warn`), before);
  const low = await page.evaluate(`Math.min(...[...document.querySelectorAll('${PANEL} .ed-line')].filter((el) => el.checkVisibility()).map((el) => el.getBoundingClientRect().height))`);
  assert.ok(low >= (size.mobile ? 44 : 34), `a row is ${low} px high`);
  assert.deepEqual(page.errors, []);
});

const WIDE = { width: 1440, height: 1200 };
const PHONE = { width: 390, height: 844, mobile: true };
const FOLD = `${PANEL} .ed-fold`;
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

test('Arrange is the last section, closed at first, and its rows are opened without another part being moved', async (t) => {
  const page = await open(t, WIDE);
  const above = () => page.evaluate(`[...document.querySelectorAll('${PANEL} [data-pane="text"] *, ${FOLD}')].filter((el) => !el.closest('svg')).map((el) => { const r = el.getBoundingClientRect(); return [el.className, r.left, r.top, r.width, r.height].join(' '); })`);
  const expanded = () => page.evaluate(`document.querySelector('${FOLD}').getAttribute('aria-expanded')`);
  const rows = () => page.evaluate(`document.getElementById(document.querySelector('${FOLD}').getAttribute('aria-controls')).children.length`);
  await select(page, '.reveal .said');
  assert.deepEqual(await panes(page), ['text', 'arrange']);
  assert.deepEqual([await expanded(), await rows()], ['false', 0]);
  const before = await above();
  await click(page, FOLD);
  await frames(page);
  assert.deepEqual([await expanded(), await rows()], ['true', 3]);
  assert.deepEqual(await above(), before);
  await select(page, '.reveal .shape.loose');
  assert.deepEqual(await panes(page), ['shape', 'text', 'arrange']);
  assert.deepEqual([await expanded(), await rows()], ['true', 3], 'the rows are closed for the next object');
  await select(page, '.reveal .said');
  await page.evaluate(`document.querySelector('${FOLD}').focus()`);
  await press(page, 'Enter');
  await frames(page);
  assert.deepEqual([await expanded(), await rows()], ['false', 0]);
  assert.deepEqual(await above(), before);
  assert.equal(await render(page), page.source);
  assert.deepEqual(page.errors, []);
});

for (const [name, size] of [['a desktop', { width: 1440, height: 700 }], ['a phone', PHONE]]) test(`the rows of Arrange are scrolled into view when they are opened on ${name}`, async (t) => {
  const page = await open(t, size);
  await select(page, '.reveal .shape.loose');
  await page.evaluate(`document.querySelector('${FOLD}').scrollIntoView({ block: 'end' })`);
  await click(page, FOLD);
  await frames(page);
  const seen = await page.evaluate(`[...document.querySelectorAll('${PANEL} .ed-arrange button, ${PANEL} .ed-arrange input')].map((el) => { const r = el.getBoundingClientRect(); return [document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest('button, input') === el, r.width, r.height]; })`);
  assert.equal(seen.length, 16);
  assert.ok(seen.every(([on]) => on), 'a control of Arrange is outside the column or under another part');
  if (size.mobile) assert.ok(seen.every(([, w, h]) => w >= 34 && h >= 28), JSON.stringify(seen));
  assert.deepEqual(page.errors, []);
});

async function add(page, selector, n) {
  await click(page, await pointOf(page, selector), { modifiers: 'Shift' });
  await frames(page);
  assert.equal(await page.evaluate('window.BeesonEditor.selection().length'), n, `${selector} is not added to the selection`);
}

test('Distribute is displayed for more than two objects, and the fields of several objects keep their places', async (t) => {
  const page = await open(t, WIDE);
  const distribute = () => page.evaluate(`[...document.querySelectorAll('${PANEL} [aria-label="Distribute"] button')].map((b) => b.title)`);
  await select(page, '.reveal .said');
  await showPane(page, 'arrange');
  const one = await fields(page);
  assert.deepEqual(await distribute(), []);
  await page.evaluate(`window.BeesonEditor.exec('selection.clear').then(() => true)`);
  await add(page, '.reveal .said', 1);
  await add(page, '.reveal .listed li', 2);
  assert.deepEqual(await fields(page), one, 'a field is moved or removed');
  assert.deepEqual(await distribute(), []);
  await add(page, '.reveal .tabled td', 3);
  assert.deepEqual(await fields(page), one, 'a field is moved or removed');
  assert.deepEqual(await distribute(), ['Distribute Horizontally', 'Distribute Vertically', 'Distribute Evenly']);
  assert.equal(await render(page), page.source);
  assert.deepEqual(page.errors, []);
});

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

test('the arrow keys do not change a number field that is empty', async (t) => {
  const page = await open(t, WIDE);
  await select(page, `.reveal ${SHAPES[0]}`);
  await showPane(page, 'arrange');
  for (const [i, selector] of SHAPES.entries()) if (i) await add(page, `.reveal ${selector}`, i + 1);
  const before = await places(page);
  for (const label of ['width', 'x', 'height', 'y']) {
    await click(page, `#beeson-edit-num-${label}`);
    for (const keys of ['ArrowUp', 'ArrowDown', 'Shift+ArrowUp']) {
      await press(page, keys);
      await frames(page);
      assert.equal(await page.evaluate('document.activeElement.value'), '', `${keys} in ${label}`);
    }
  }
  assert.equal(await render(page), page.source);
  assert.equal((await state(page, 'edit.undo')).enabled, false);
  assert.deepEqual(await places(page), before);
  await page.evaluate('document.activeElement.select()');
  await type(page, '300');
  await press(page, 'ArrowUp');
  await frames(page);
  assert.equal(await page.evaluate('document.activeElement.value'), '301', 'a typed number is not changed by the arrow keys');
  assert.deepEqual(page.errors, []);
});

test('Arrange opened on a locked object does not have a control that can be used except Lock', async (t) => {
  const page = await open(t, WIDE);
  await select(page, '.reveal .figure-box.captioned');
  await page.evaluate(`window.BeesonEditor.exec('arrange.lock').then(() => true)`);
  await click(page, FOLD);
  await frames(page);
  const live = await page.evaluate(`[...document.querySelectorAll('${PANEL} :is(button, input, select, textarea)')].filter((el) => !el.disabled).map((el) => el.title || el.textContent || el.name)`);
  assert.deepEqual(live, ['Arrange', 'Lock (⌘L)']);
  assert.deepEqual(page.errors, []);
});
