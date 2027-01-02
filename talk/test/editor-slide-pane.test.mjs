import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { choose, click, editorPage, frames, LAYOUT, panes, places, press, render, state, type, undo, VALUE } from './helpers/editor.mjs';

const DECK = 'test/pages/editor-layouts.html';
const PANEL = '#beeson-edit-panel-format';
const SIZES = [['a desktop', { width: 1440, height: 1200 }], ['a phone', { width: 390, height: 844, mobile: true }]];
const [TITLE, SECTION, BACKED, BARE, TABLE] = [0, 1, 2, 3, 5];
const TRANSITIONS = ['None', 'Fade', 'Magic Move', 'Push ←', 'Push ↑'];
const ROWS = ['Layout', 'Transition', 'Backdrop', 'Hidden'];

let browser;
before(async () => {
  browser = await launch();
});
after(() => browser?.close());

const row = (name) => `${PANEL} .ed-drop [aria-label="${name}"]`;
const value = (page, name) => page.evaluate(`document.querySelector('${row(name)}').textContent`);
const marks = async (page, name) => {
  await click(page, row(name));
  const items = await page.evaluate(`[...document.querySelectorAll('.beeson-edit-menu .item')].map((i) => [i.querySelector('.label').textContent, i.getAttribute('aria-checked')])`);
  await press(page, 'Escape');
  return items;
};
const spots = async (page) => (await places(page, VALUE)).map((part) => part.replace(' off ', ' '));
const lines = (page) => page.evaluate(`[...document.querySelectorAll('${PANEL} .ed-rows > .ed-line')].filter((el) => el.checkVisibility())
  .map((el) => { const r = el.getBoundingClientRect(); return [el.querySelector('.label').textContent, r.left, r.top, r.width, r.height].join(' '); })`);
const labels = (page) => page.evaluate(`[...document.querySelectorAll('${PANEL} .ed-rows .label')].filter((el) => el.checkVisibility({ visibilityProperty: true })).map((el) => el.textContent)`);

async function open(t, size) {
  const page = await editorPage(browser, { deck: DECK, query: 'edit&still&edit-platform=mac', page: size });
  t.after(() => page.close());
  if (!(await state(page, 'shell.format')).checked) await page.evaluate(`window.BeesonEditor.exec('shell.format').then(() => true)`);
  await frames(page);
  return page;
}

async function slideTo(page, n) {
  await page.evaluate(`Reveal.slide(${n})`);
  await frames(page);
}

async function pickSlides(page, first, last) {
  for (const [n, modifiers] of [[first, ''], [last, 'Shift']]) {
    const at = await page.evaluate(`(() => { const row = document.querySelectorAll('.beeson-edit-nav .row')[${n}]; row.scrollIntoView({ block: 'nearest' }); const r = row.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await click(page, at, { modifiers });
    await frames(page);
  }
}

async function layOut(page, layout) {
  await click(page, row('Layout'));
  await page.waitFor(`!!document.querySelector('.beeson-edit-layouts')`);
  await click(page, `.beeson-edit-layouts .tile[data-layout="${layout}"]`);
  await page.waitFor(`!document.querySelector('.beeson-edit-layouts')`);
  await page.evaluate('new Promise((d) => setTimeout(d, 200))');
  await frames(page);
}

async function selectTable(page) {
  await slideTo(page, TABLE);
  await click(page, '.reveal section.present table td');
  await frames(page);
  assert.deepEqual(await panes(page), ['table', 'arrange']);
}

for (const [where, size] of SIZES) {
  test(`a slide and a table have one list of rows without titles and notes on ${where}`, async (t) => {
    const page = await open(t, size);
    const plain = async () => {
      assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('${PANEL} :is(h5, .ed-note, .ed-btn)')].map((el) => el.textContent)`), []);
      const low = await page.evaluate(`Math.min(...[...document.querySelectorAll('${PANEL} .ed-rows > .ed-line')].filter((el) => el.checkVisibility()).map((el) => el.getBoundingClientRect().height))`);
      assert.ok(low >= (size.mobile ? 44 : 34), `a row is ${low} px high`);
    };
    for (const [n, layout, names] of [[TITLE, 'Title', ROWS], [SECTION, 'Section', ROWS], [BARE, 'Content', [...ROWS, 'Text Column']]]) {
      await slideTo(page, n);
      assert.deepEqual(await panes(page), ['slide']);
      assert.deepEqual(await labels(page), names);
      assert.equal(await page.evaluate(LAYOUT), layout);
      await plain();
    }
    await selectTable(page);
    assert.deepEqual(await labels(page), ['Rows', 'Columns', 'Header Row']);
    await plain();
    assert.deepEqual(page.errors, []);
  });

  test(`the layout, the transition, the backdrop, and the switch of a slide leave the other rows in place on ${where}`, async (t) => {
    const page = await open(t, size);
    await slideTo(page, BARE);
    const before = await spots(page);
    const rows = await lines(page);
    assert.equal(rows.length, 5);
    for (const [name, options] of [['Transition', TRANSITIONS.toReversed()], ['Text Column', ['Narrow', 'Wide', 'Normal']]]) for (const label of options) {
      await choose(page, name, label);
      assert.equal(await value(page, name), label);
      if (name === 'Transition') assert.deepEqual(await marks(page, name), TRANSITIONS.map((one) => [one, String(one === label)]));
      assert.deepEqual(await spots(page), before, `a part is moved by ${label}`);
    }
    for (const on of [true, false]) {
      await click(page, `${PANEL} [data-command="slide.hide"]`);
      await frames(page);
      assert.equal(await page.evaluate(`document.querySelector('${PANEL} [data-command="slide.hide"]').checked`), on);
      assert.deepEqual(await spots(page), before, 'a part is moved by Hidden');
    }
    for (const layout of ['split', 'figure', 'title']) {
      await layOut(page, layout);
      assert.deepEqual(await lines(page), rows.slice(0, 4), `a row is moved by the layout ${layout}`);
      await undo(page);
      await frames(page);
      assert.deepEqual(await spots(page), before, `a part is moved by the undo of the layout ${layout}`);
    }
    assert.equal(await value(page, 'Backdrop'), 'None');
    await click(page, row('Backdrop'));
    await page.waitFor(`!!document.querySelector('.beeson-backdrop-gallery [data-tile="tubes"]')`);
    await click(page, '.beeson-backdrop-gallery [data-tile="tubes"]');
    await page.waitFor(`document.querySelector('${PANEL} [data-pane]')?.dataset.pane === 'backdrop'`);
    await press(page, 'Escape');
    await frames(page);
    assert.equal(await value(page, 'Backdrop'), 'Cislunar Manifolds');
    assert.deepEqual(await spots(page), before, 'a part is moved by the backdrop');
    await click(page, row('Backdrop'));
    await frames(page);
    assert.deepEqual(await panes(page), ['backdrop']);
    await undo(page);
    await frames(page);
    assert.equal(await value(page, 'Backdrop'), 'None');
    assert.deepEqual(await spots(page), before, 'a part is moved by the undo of the backdrop');
    assert.deepEqual(page.errors.filter((e) => !e.startsWith('Failed to load resource')), []);
  });

  test(`the numbers and the switch of a table, and Lock, leave the other parts in place on ${where}`, async (t) => {
    const page = await open(t, size);
    await selectTable(page);
    const before = await spots(page);
    for (const [name, text] of [['Rows', '12'], ['Columns', '10'], ['Columns', '2']]) {
      await page.evaluate(`(() => { const f = document.querySelector('${PANEL} input[name="${name}"]'); f.focus(); f.select(); })()`);
      await type(page, text);
      await press(page, 'Enter');
      await frames(page);
      assert.equal(await page.evaluate(`document.querySelector('${PANEL} input[name="${name}"]').value`), text);
      assert.deepEqual(await spots(page), before, `a part is moved by ${text} for ${name}`);
    }
    const { checked } = await state(page, 'table.header');
    for (const on of [!checked, checked]) {
      await click(page, `${PANEL} [data-command="table.header"]`);
      await frames(page);
      assert.equal((await state(page, 'table.header')).checked, on);
      assert.deepEqual(await spots(page), before, 'a part is moved by Header Row');
    }
    await page.evaluate(`window.BeesonEditor.exec('arrange.lock').then(() => true)`);
    await frames(page);
    assert.equal(await page.evaluate(`[...document.querySelectorAll('${PANEL} [data-pane="table"] input')].every((el) => el.disabled)`), true);
    assert.deepEqual(await spots(page), before, 'a part is moved by Lock');
    assert.deepEqual(page.errors, []);
  });
}

test('several slides with other layouts and transitions have the value Mixed, and the place of the backdrop stays empty', async (t) => {
  const page = await open(t, SIZES[0][1]);
  await slideTo(page, BACKED);
  await choose(page, 'Transition', 'Push ↑');
  const one = await lines(page);
  await pickSlides(page, SECTION, BARE);
  assert.deepEqual(await labels(page), ['Layout', 'Transition', 'Hidden']);
  assert.deepEqual(await lines(page), one.slice(0, 4), 'a row is moved by the selection of several slides');
  assert.deepEqual([await page.evaluate(LAYOUT), await value(page, 'Transition')], ['Mixed', 'Mixed']);
  await choose(page, 'Transition', 'Fade');
  assert.equal(await value(page, 'Transition'), 'Fade');
  await undo(page);
  await frames(page);
  assert.equal(await value(page, 'Transition'), 'Mixed');
  await layOut(page, 'wide');
  assert.equal(await page.evaluate(LAYOUT), 'Content, Wide');
  assert.deepEqual(await lines(page), one, 'a row is moved by the layout of several slides');
  for (let i = 0; i < 2; i++) await undo(page);
  assert.equal(await render(page), page.source);
  assert.deepEqual(page.errors, []);
});

test('the last slide does not have a transition to choose', async (t) => {
  const page = await open(t, SIZES[0][1]);
  await slideTo(page, await page.evaluate(`document.querySelectorAll('.reveal .slides > section').length - 1`));
  assert.equal(await value(page, 'Transition'), 'None');
  assert.equal(await page.evaluate(`document.querySelector('${row('Transition')}').disabled`), true);
  assert.deepEqual(page.errors, []);
});
