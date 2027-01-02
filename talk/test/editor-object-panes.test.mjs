import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { click, editorPage, frames, panes, places, press, render, state, type, undo, VALUE, withoutHover } from './helpers/editor.mjs';

const DECK = 'test/pages/editor-locks.html';
const PANEL = '#beeson-edit-panel-format';
const SIZES = [['a desktop', { width: 1440, height: 1200 }], ['a phone', { width: 390, height: 844, mobile: true }]];
const ROWS = {
  pre: ['code', ['Language', 'Small', 'Line Steps', 'Line Numbers']],
  '.qr': ['qr', ['Text']],
  '.surface': ['surface', ['Azimuth', 'Elevation', 'Zoom', 'Turn', 'Z Scale']],
  'div.math': ['formula', []],
};
const QR = `${PANEL} textarea[name="qr"]`;
const STEPS = `${PANEL} input[name="line-steps"]`;
const NUMBERS = `${PANEL} [data-command="code.numbers"]`;
const COLORS = `${PANEL} [aria-label="Color of the symbol"] button`;
const STEP = `${PANEL} [aria-label="Step of the color"]`;
const APPLY = `${PANEL} button.ed-btn[data-command="math.color"]`;
const TEX = `${PANEL} .ed-tex :is(textarea:not([hidden]), .cm-content)`;

let browser;
before(async () => {
  browser = await launch();
});
after(() => browser?.close());

const spots = async (page, changed = `${VALUE}, .ed-warn`) => (await places(page, changed)).map((part) => part.replace(' off ', ' '));
const visible = (page, selector) => page.evaluate(`!!document.querySelector('${selector}')?.checkVisibility({ visibilityProperty: true })`);
const labels = (page) => page.evaluate(`[...document.querySelectorAll('${PANEL} .ed-rows :is(.label, h5)')].filter((el) => el.checkVisibility()).map((el) => el.textContent)`);

async function open(t, size, deck = DECK) {
  const page = await editorPage(browser, { deck, query: 'edit&still&edit-platform=mac', page: size });
  t.after(() => page.close());
  if (!(await state(page, 'shell.format')).checked) await page.evaluate(`window.BeesonEditor.exec('shell.format').then(() => true)`);
  await frames(page);
  return page;
}

async function select(page, selector) {
  await page.evaluate(`Reveal.slide(Reveal.getIndices(document.querySelector('.reveal ${selector}').closest('section')).h)`);
  await frames(page);
  await click(page, `.reveal ${selector}`);
  await frames(page);
  if (await page.evaluate(`!window.BeesonEditor.selection().length || !!document.querySelector('.beeson-math:not([hidden])')`)) await press(page, 'Escape');
  await page.waitFor('window.BeesonEditor.selection().length === 1');
  await frames(page);
}

async function retype(page, selector, text) {
  await page.evaluate(`(() => { const f = document.querySelector('${selector}'); f.scrollIntoView({ block: 'nearest' }); f.focus(); f.select(); })()`);
  if (text) await type(page, text);
  else await press(page, 'Backspace');
  await frames(page);
}

for (const [where, size] of SIZES) {
  test(`code, a QR code, a surface, and a formula have one list of rows without titles on ${where}`, async (t) => {
    const page = await open(t, size);
    for (const [selector, [pane, names]] of Object.entries(ROWS)) {
      await select(page, selector);
      assert.deepEqual(await panes(page), [pane, 'arrange']);
      assert.deepEqual(await labels(page), names);
      const low = await page.evaluate(`Math.min(...[...document.querySelectorAll('${PANEL} .ed-rows :is(.ed-line, .ed-swatches, .ed-field > input)')].map((el) => el.getBoundingClientRect().height))`);
      assert.ok(low >= (size.mobile ? 44 : 34) || pane === 'qr', `a row of ${selector} is ${low} px high`);
      assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('${PANEL} .ed-note')].filter((el) => el.checkVisibility()).map((el) => el.textContent)`), []);
    }
    assert.deepEqual(page.errors, []);
  });

  test(`the switches, the language, and the line steps of code leave the other parts in place on ${where}`, async (t) => {
    const page = await open(t, size);
    await select(page, 'pre');
    const before = await spots(page);
    for (const id of ['code.small', 'code.numbers']) {
      for (const on of [true, false]) {
        await click(page, `${PANEL} [data-command="${id}"]`);
        await frames(page);
        assert.equal((await state(page, id)).checked, on, id);
        assert.deepEqual(await spots(page), before, `a part is moved by ${id}`);
      }
    }
    for (const [text, shown] of [['1', false], ['', true]]) {
      await retype(page, STEPS, text);
      await press(page, 'Enter');
      await frames(page);
      assert.equal(await visible(page, NUMBERS), shown, `Line Numbers with the line steps "${text}"`);
      assert.deepEqual(await spots(page), before, `a part is moved by the line steps "${text}"`);
    }
    assert.deepEqual(page.errors, []);
  });

  test(`a QR code without text or with too many bytes has the icon of a warning beside its label, and nothing moves on ${where}`, async (t) => {
    const page = await open(t, size);
    await select(page, '.qr');
    const before = await spots(page);
    const warned = () => page.evaluate(`[...document.querySelectorAll('${PANEL} .ed-field .ed-warn')].filter((el) => el.checkVisibility({ visibilityProperty: true })).map((el) => el.title)`);
    assert.deepEqual(await warned(), []);
    for (const [text, told] of [['', ['The text cannot be empty.']], ['a'.repeat(2331), []], ['é'.repeat(1166), ['2332 of 2331 bytes']]]) {
      await retype(page, QR, text);
      assert.deepEqual(await warned(), told);
      assert.deepEqual(await spots(page), before, `a part is moved by the text ${text.slice(0, 3)}`);
    }
    const inside = await page.evaluate(`(() => {
      const r = (el) => el.getBoundingClientRect();
      const icon = r(document.querySelector('${PANEL} .ed-field .ed-warn')), field = r(document.querySelector('${QR}'));
      return [icon.right <= field.right, icon.height];
    })()`);
    assert.deepEqual(inside, [true, (await withoutHover(page)) ? 40 : 24]);
    await press(page, 'Escape');
    await frames(page);
    assert.deepEqual(await warned(), []);
    assert.equal(await render(page), page.source);
    assert.deepEqual(page.errors, []);
  });

  test(`each number of a surface is in a row of its own, and a number of another length does not move a part on ${where}`, async (t) => {
    const page = await open(t, size);
    await select(page, '.surface');
    const tops = await page.evaluate(`[...document.querySelectorAll('${PANEL} [data-pane="surface"] .ed-num')].map((el) => el.getBoundingClientRect().top)`);
    assert.equal(new Set(tops).size, 5);
    const before = await spots(page);
    for (const [name, text, value] of [['Azimuth', '-170', '-170'], ['Elevation', '8', '8'], ['Zoom', '1.25', '1.25'], ['Turn', '3600', '3600'], ['Z Scale', '0.05', '0.05']]) {
      await retype(page, `${PANEL} input[name="${name}"]`, text);
      await press(page, 'Enter');
      await frames(page);
      assert.equal(await page.evaluate(`document.querySelector('${PANEL} input[name="${name}"]').value`), value);
      assert.deepEqual(await spots(page), before, `a part is moved by ${name}`);
    }
    for (let i = 0; i < 5; i++) await undo(page);
    assert.equal(await render(page), page.source);
    assert.deepEqual(page.errors, []);
  });

  test(`a color, a step, and a wrong TeX leave the parts of a formula in place, and its first colored symbol has a place on ${where}`, async (t) => {
    const page = await open(t, { ...size, height: 1500 }, 'test-deck.html');
    await select(page, 'div.math.fragment[data-keep]');
    await page.waitFor(`!!document.querySelector('${PANEL} .ed-tex .preview mjx-container') && !!document.querySelector('${PANEL} .ed-tex .cm-editor')`);
    await frames(page);
    const changed = `${VALUE}, .ed-result, .ed-colored, .cm-editor`;
    const before = await spots(page, changed);
    const pressed = () => page.evaluate(`[...document.querySelectorAll('${COLORS}')].map((b) => [b.title, b.getAttribute('aria-pressed')].join(' '))`);
    assert.deepEqual(await pressed(), ['Orange true', 'Violet false', 'Blue false', 'Red false']);
    await click(page, `${COLORS}[title="Blue"]`);
    assert.deepEqual(await pressed(), ['Orange false', 'Violet false', 'Blue true', 'Red false']);
    assert.deepEqual(await spots(page, changed), before, 'a part is moved by a color');
    await click(page, STEP);
    await page.evaluate(`[...document.querySelectorAll('.beeson-edit-menu .item')].at(-1).click()`);
    await frames(page);
    assert.deepEqual(await spots(page, changed), before, 'a part is moved by a step');
    assert.equal(await page.evaluate(`document.querySelector('${APPLY}').disabled`), true);
    await click(page, TEX);
    await press(page, 'End');
    await press(page, 'Backspace');
    await type(page, '{');
    await page.waitFor(`!!document.querySelector('${PANEL} .ed-tex .error[role="alert"]')?.textContent`);
    await frames(page);
    assert.deepEqual(await spots(page, changed), before, 'a part is moved by a wrong TeX');
    assert.deepEqual(page.errors, []);
  });
}

test('the place of the first colored symbol of a formula is kept while the formula does not have one', async (t) => {
  const page = await open(t, SIZES[0][1]);
  await select(page, 'div.math');
  const list = await page.evaluate(`(({ height }) => height)(document.querySelector('${PANEL} [aria-label="Colored symbols"]').getBoundingClientRect())`);
  assert.equal(list, (await withoutHover(page)) ? 44 : 26);
  assert.deepEqual(page.errors, []);
});
