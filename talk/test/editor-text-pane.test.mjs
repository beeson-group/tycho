import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { click, editorPage, frames, places, press, render, showPane, state, type, undo, VALUE } from './helpers/editor.mjs';

const DECK = 'test/pages/editor-locks.html';
const LINE = 'section > p:nth-of-type(4)';
const TEXT = '#beeson-edit-panel-format [data-pane="text"]';
const STEP = `${TEXT} [aria-label="Step of the color"]`;
const COLORS = `${TEXT} [aria-label="Color at a Step"]`;
const START = `${TEXT} input[name="Start at"]`;
const SIZES = [['a desktop', { width: 1440, height: 1200 }], ['a phone', { width: 390, height: 844, mobile: true }]];
const STYLE = ['Paragraph Style'];
const FONT = ['Bold', 'Italic', 'Underline', 'Code', 'Add Link…'];
const TONES = ['Text', 'Subtle', 'Muted', 'Accent', 'Violet', 'Blue', 'Red'];
const ALIGNMENT = ['Align Left', 'Center'];
const LIST = ['Bullets', 'Numbers'];
const INDENT = ['Decrease Indent Level', 'Increase Indent Level'];

let browser;
before(async () => {
  browser = await launch();
});
after(() => browser?.close());

const js = JSON.stringify;
const exec = (page, id, arg) => page.evaluate(`window.BeesonEditor.exec(${js(id)}, ${js(arg) ?? 'undefined'}).then(() => true)`);

async function open(t, size) {
  const page = await editorPage(browser, { deck: DECK, query: 'edit&still&edit-platform=mac', page: size });
  t.after(() => page.close());
  return page;
}

async function mark(page, selector, from, to = from) {
  await page.evaluate(`(() => {
    const el = document.querySelector('.reveal ${selector}');
    Reveal.slide(Reveal.getIndices(el.closest('section')).h);
    (el.closest('[contenteditable="true"]') ?? el).focus({ preventScroll: true });
    const n = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode();
    getSelection().setBaseAndExtent(n, ${from}, n, ${to});
  })()`);
  await frames(page);
  await showPane(page, 'text');
}

const controls = (page, rows = `${TEXT} .ed-sec > :not(.ed-step)`) => page.evaluate(`[...document.querySelectorAll('${rows}')].flatMap((el) => [...el.querySelectorAll('button, input')]).filter((el) => el.checkVisibility({ visibilityProperty: true })).map((el) => {
  const r = el.getBoundingClientRect();
  return { name: el.getAttribute('aria-label') || el.title || el.name, at: [r.left, r.top, r.height, el.hasAttribute('aria-haspopup') ? 0 : r.width].join(' ') };
})`);
const spots = async (page, changed = VALUE) => (await places(page, changed)).map((part) => part.replace(' off ', ' '));
const names = async (page) => (await controls(page)).map((c) => c.name);
const live = (page, selector) => page.evaluate(`!!document.querySelector('${selector}')?.checkVisibility({ visibilityProperty: true })`);
const text = (page, selector) => page.evaluate(`document.querySelector('${selector}').textContent`);

async function choose(page, selector, label) {
  await click(page, selector);
  const item = `[...document.querySelectorAll('.beeson-edit-menu .item')].find((i) => i.querySelector('.label').textContent.startsWith(${js(label)}))`;
  assert.ok(await page.evaluate(`!!${item}`), `the menu does not have ${label}`);
  await page.evaluate(`${item}.click()`);
  await frames(page);
}

for (const [where, size] of SIZES) {
  test(`the row Step is displayed only while words are selected, and its colors only after a step is chosen, and the rows above stay in place on ${where}`, async (t) => {
    const page = await open(t, size);
    await mark(page, LINE, 2);
    const caret = await spots(page, VALUE);
    const rows = await controls(page);
    assert.deepEqual(rows.map((c) => c.name), [...STYLE, ...FONT, ...TONES, ...ALIGNMENT, ...LIST]);
    assert.equal(await live(page, STEP), false, 'Step is displayed for a caret');
    await mark(page, LINE, 2, 7);
    assert.equal(await live(page, STEP), true, 'Step is not displayed for selected words');
    assert.equal(await live(page, COLORS), false);
    assert.deepEqual(await spots(page, VALUE), caret, 'a part is moved by the selection of words');
    await choose(page, STEP, 'New Step');
    assert.equal(await live(page, COLORS), true);
    assert.deepEqual(await controls(page), rows, 'a part is moved by the choice of a step');
    const colors = await spots(page, `${VALUE}, .ed-colored li`);
    await click(page, `${COLORS} [aria-label="Violet"]`);
    await frames(page);
    assert.equal(await page.evaluate(`document.querySelectorAll('${TEXT} .ed-colored li').length`), 1);
    assert.match(await text(page, STEP), /^Step \d/);
    assert.deepEqual(await spots(page, `${VALUE}, .ed-colored li`), colors, 'a part is moved by the color');
    await mark(page, LINE, 1);
    assert.equal(await live(page, STEP), false);
    assert.equal(await live(page, COLORS), false);
    assert.deepEqual(await spots(page, `${VALUE}, .ed-colored li`), colors, 'a part is moved when no words are selected any more');
    await undo(page);
    assert.equal(await render(page), page.source);
    assert.deepEqual(page.errors, []);
  });

  test(`a second press on Bullets or Numbers gives a paragraph, Start at is displayed only for numbers, and the other controls stay in place on ${where}`, async (t) => {
    const page = await open(t, size);
    await mark(page, LINE, 2);
    const all = await spots(page, VALUE);
    const rows = await controls(page);
    for (const [label, more] of [['Bullets', INDENT], ['Numbers', [...INDENT, 'Start at']]]) {
      await click(page, `${TEXT} [aria-label="${label}"]`);
      await frames(page);
      const list = await controls(page);
      assert.deepEqual(list.slice(0, rows.length), rows, `a control is moved by ${label}`);
      assert.deepEqual(list.slice(rows.length).map((c) => c.name), more, label);
      assert.equal(await page.evaluate(`document.querySelector('${TEXT} [aria-label="${label}"]').getAttribute('aria-pressed')`), 'true');
      await click(page, `${TEXT} [aria-label="${label}"]`);
      await frames(page);
      assert.deepEqual(await spots(page, VALUE), all, `a part is not at its place again after a second press on ${label}`);
      assert.match(await render(page), /<p>A first line<\/p>/);
    }
    assert.deepEqual(page.errors, []);
  });

  test(`a paragraph style and a link do not move a part of the Text pane on ${where}`, async (t) => {
    const page = await open(t, size);
    await mark(page, LINE, 2);
    const rows = (await controls(page)).filter((c) => !LIST.includes(c.name));
    for (const style of ['Subheading', 'Small', 'Caption', 'Footnote', 'Body']) {
      await choose(page, `${TEXT} [aria-label="Paragraph Style"]`, style);
      assert.equal(await text(page, `${TEXT} [aria-label="Paragraph Style"]`), style);
      assert.deepEqual((await controls(page)).filter((c) => !LIST.includes(c.name)), rows, `a control is moved by ${style}`);
    }
    await mark(page, LINE, 2, 7);
    const all = await spots(page, VALUE);
    await click(page, `${TEXT} [data-command="text.link"]`);
    await page.waitFor(`document.querySelector('dialog.beeson-edit-link[open]') !== null`);
    await type(page, 'example.com');
    await press(page, 'Enter');
    await frames(page);
    assert.ok((await render(page)).includes('<p>A <a href="https://example.com">first</a> line</p>'));
    await mark(page, `${LINE} a`, 2);
    assert.deepEqual((await names(page)).filter((name) => name.includes('Link')), ['Edit Link…']);
    assert.deepEqual(await spots(page, VALUE), all, 'a part is moved by the link');
    assert.deepEqual(page.errors, []);
  });

  test(`Lock does not move a part of the Text pane of a numbered list, and leaves none of its controls on, on ${where}`, async (t) => {
    const page = await open(t, size);
    await mark(page, '.listed li', 2);
    await click(page, `${TEXT} [aria-label="Numbers"]`);
    await press(page, 'Escape');
    await frames(page);
    assert.equal(await live(page, START), true, 'Start at is not displayed for the list selected as an object');
    const at = async () => (await controls(page)).map((c) => c.at);
    const before = await at();
    await exec(page, 'arrange.lock');
    await frames(page);
    assert.deepEqual(await at(), before, 'a control is moved by Lock');
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('${TEXT} :is(button, input)')].filter((el) => el.checkVisibility({ visibilityProperty: true }) && !el.disabled).map((el) => el.title)`), []);
    assert.deepEqual(page.errors, []);
  });

  test(`the kind and the name of a theorem do not move a part of the Text pane, and the name is high enough for a finger, on ${where}`, async (t) => {
    const page = await open(t, size);
    await mark(page, '.theorem', 1);
    const all = await spots(page, VALUE);
    const name = `${TEXT} input[name="theorem-name"]`;
    await choose(page, `${TEXT} [aria-label="Kind"]`, 'Definition');
    assert.equal(await text(page, `${TEXT} [aria-label="Kind"]`), 'Definition');
    assert.deepEqual(await spots(page, VALUE), all, 'a part is moved by the kind');
    await click(page, name);
    await type(page, 'Closed orbits');
    await press(page, 'Enter');
    await frames(page);
    assert.match(await render(page), /data-kind="definition" data-name="Closed orbits"/);
    assert.deepEqual(await spots(page, VALUE), all, 'a part is moved by the name');
    assert.equal(await page.evaluate(`document.querySelector('${name}').getBoundingClientRect().height`), size.mobile ? 44 : 36);
    assert.deepEqual(page.errors, []);
  });
}

test('only the controls that an object has are displayed: a heading, a cell, a theorem, and the words of a shape', async (t) => {
  const page = await open(t, SIZES[0][1]);
  for (const [selector, style, more] of [
    ['h2', [], []],
    ['.tabled td', [], []],
    ['.theorem', ['Kind'], ['Name']],
    ['.shape.loose p', STYLE, LIST],
    ['.listed li', STYLE, [...LIST, ...INDENT]],
  ]) {
    await mark(page, selector, 1);
    assert.deepEqual(await names(page), [...style, ...FONT, ...TONES, ...ALIGNMENT, ...more], selector);
  }
  assert.equal(await render(page), page.source);
  assert.deepEqual(page.errors, []);
});

test('Color at a Step… of the menu selects the words of a caret and of an object, and opens the menu of Step', async (t) => {
  const page = await open(t, SIZES[0][1]);
  for (const [object, words] of [[false, 'first'], [true, 'A first line']]) {
    await mark(page, LINE, 4);
    if (object) {
      await press(page, 'Escape');
      await frames(page);
      assert.equal(await page.evaluate('window.BeesonEditor.selection().length'), 1);
    }
    await exec(page, 'text.color');
    await frames(page);
    assert.equal(await page.evaluate('getSelection().toString()'), words);
    assert.equal(await live(page, STEP), true);
    assert.equal(await page.evaluate(`document.querySelector('${STEP}').getAttribute('aria-expanded')`), 'true');
    await press(page, 'Escape');
  }
  assert.equal((await state(page, 'edit.undo')).enabled, false);
  assert.equal(await render(page), page.source);
  assert.deepEqual(page.errors, []);
});
