import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { choose, click, editorPage, frames, panes, places, press, render, showPane, state, undo, VALUE, withoutHover } from './helpers/editor.mjs';

const DECK = 'test/pages/editor-locks.html';
const PANEL = '#beeson-edit-panel-format';
const SHAPE = '.shape.loose';
const LINE = 'svg.line';
const SIZES = [['a desktop', { width: 1440, height: 1200 }], ['a phone', { width: 390, height: 844, mobile: true }]];
const TONES = ['Text', 'Subtle', 'Muted', 'Accent', 'Violet', 'Blue', 'Red'];
const SHAPES = ['Rounded Rectangle', 'Rectangle', 'Ellipse', 'Triangle', 'Block Arrow', 'Double Block Arrow', 'Brace', 'Plus', 'Equals'];
const ROWS = {
  shape: { Shape: [SHAPES, 3], Fill: [['Tint', 'None', 'Background', 'Translucent']], Outline: [['None', '3 px', '6 px', '8 px'], 4], Corners: [['Small', 'Medium', 'Large'], 3] },
  line: { Line: [['Straight', 'Curved', 'Elbow'], 3], Arrowheads: [['No Arrowheads', 'Arrowhead at Start', 'Arrowhead at End', 'Arrowheads at Both Ends'], 4], Weight: [['2 px', '3 px', '6 px', '8 px']] },
};
const ITEMS = '.beeson-edit-menu .item';

let browser;
before(async () => {
  browser = await launch();
});
after(() => browser?.close());

const js = JSON.stringify;
const exec = (page, id, arg) => page.evaluate(`window.BeesonEditor.exec(${js(id)}, ${js(arg) ?? 'undefined'}).then(() => true)`);
const row = (name) => `${PANEL} .ed-drop [aria-label="${name}"]`;
const value = (page, name) => page.evaluate(`(() => { const b = document.querySelector('${row(name)}'); return b.querySelector('.value svg') ? b.title : b.textContent; })()`);
const live = (page, selector) => page.evaluate(`!!document.querySelector('${selector}')?.checkVisibility({ visibilityProperty: true })`);
const spots = async (page) => (await places(page, `${VALUE}, [data-pane="text"] .ed-icons`)).map((part) => part.replace(' off ', ' '));
const menu = (page) => page.evaluate(`[...document.querySelectorAll('${ITEMS}')].map((el) => ({ label: el.getAttribute('aria-label') ?? el.querySelector('.label').textContent, on: el.getAttribute('aria-checked') === 'true', hi: el.classList.contains('hi') }))`);
const classes = (page, selector) => page.evaluate(`[...document.querySelector('.reveal ${selector}').classList].filter((c) => !c.startsWith('beeson-')).sort().join(' ')`);

async function open(t, size) {
  const page = await editorPage(browser, { deck: DECK, query: 'edit&still&edit-platform=mac', page: size });
  t.after(() => page.close());
  if (!(await state(page, 'shell.format')).checked) await exec(page, 'shell.format');
  await frames(page);
  return page;
}

async function select(page, selector, modifiers = '') {
  await page.evaluate(`Reveal.slide(Reveal.getIndices(document.querySelector('.reveal ${selector}').closest('section')).h)`);
  await frames(page);
  const at = await page.evaluate(`(() => { const r = document.querySelector('.reveal ${selector}').getBoundingClientRect(); return { x: r.left + Math.min(r.width / 4, 200), y: r.top + r.height / (r.height > 20 ? 4 : 2) }; })()`);
  await click(page, at, { modifiers });
  await frames(page);
}

for (const [where, size] of SIZES) {
  for (const [kind, selector] of [['shape', SHAPE], ['line', LINE]]) test(`each choice of a ${kind} is displayed in its row, and the other parts stay in place on ${where}`, async (t) => {
    const page = await open(t, size);
    await select(page, selector);
    assert.equal((await panes(page))[0], kind);
    const before = await spots(page);
    assert.ok(before.length > 20, `only ${before.length} parts are compared`);
    for (const [name, [labels, columns]] of Object.entries(ROWS[kind])) {
      const first = await value(page, name);
      await click(page, row(name));
      assert.deepEqual((await menu(page)).map((item) => item.label), labels);
      assert.deepEqual((await menu(page)).filter((item) => item.on).map((item) => item.label), [first]);
      const boxes = await page.evaluate(`[...document.querySelectorAll('${ITEMS}')].map((el) => { const r = el.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom]; })`);
      const inside = boxes.every(([l, t, r, b]) => l >= 0 && t >= 0 && r <= size.width && b <= size.height);
      assert.ok(inside, `the menu of ${name} is outside the window: ${js(boxes)}`);
      assert.equal(new Set(boxes.map(([left]) => left)).size, columns ?? 1, `the columns of ${name}`);
      if (size.mobile && columns) assert.ok(boxes.every(([l, t, r, b]) => r - l >= 44 && b - t >= 44), js(boxes));
      await press(page, 'Escape');
      for (const label of [...labels.filter((l) => l !== first), first]) {
        await choose(page, name, label);
        assert.equal(await value(page, name), label);
        assert.deepEqual(await spots(page), before, `a part is moved by ${name}, ${label}`);
      }
    }
    for (const tone of [...TONES.slice(1), 'Text']) {
      await click(page, `${PANEL} [data-pane="${kind}"] .ed-swatches [aria-label="${tone}"]`);
      await frames(page);
      assert.match(await classes(page, selector), tone === 'Text' ? /^((?!tone-).)*$/ : new RegExp(`tone-${tone.toLowerCase()}`));
      assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('${PANEL} [data-pane="${kind}"] .ed-swatches [aria-pressed="true"]')].map((b) => b.title)`), [tone]);
      assert.deepEqual(await spots(page), before, `a part is moved by ${tone}`);
    }
    assert.deepEqual(page.errors, []);
  });

  test(`Lock leaves the values of a shape and a line displayed and none of their rows on, on ${where}`, async (t) => {
    const page = await open(t, size);
    for (const [kind, selector] of [['shape', SHAPE], ['line', LINE]]) {
      await select(page, selector);
      const before = await spots(page);
      const names = Object.keys(ROWS[kind]);
      const values = await Promise.all(names.map((name) => value(page, name)));
      await exec(page, 'arrange.lock');
      await frames(page);
      assert.deepEqual(await spots(page), before, `a part is moved by the lock of a ${kind}`);
      assert.deepEqual(await Promise.all(names.map((name) => value(page, name))), values);
      assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('${PANEL} [data-pane="${kind}"] :is(button, input)')].filter((el) => !el.disabled).map((el) => el.title)`), []);
      await exec(page, 'arrange.unlock');
      await frames(page);
      assert.deepEqual(await spots(page), before, `a part is moved by the unlock of a ${kind}`);
    }
    assert.deepEqual(page.errors, []);
  });
}

test('Corners is displayed only for a rounded rectangle, and its place is kept for the other shapes', async (t) => {
  const page = await open(t, SIZES[0][1]);
  await select(page, SHAPE);
  const before = await spots(page);
  for (const label of SHAPES.slice(1)) {
    await choose(page, 'Shape', label);
    assert.equal(await live(page, row('Corners')), false, label);
    assert.deepEqual(await spots(page), before, `a part is moved by ${label}`);
  }
  await choose(page, 'Shape', SHAPES[0]);
  assert.equal(await live(page, row('Corners')), true);
  assert.deepEqual(page.errors, []);
});

test('the pictures of a menu are reached with the four arrow keys, and the focus is given back to the row', async (t) => {
  const page = await open(t, SIZES[0][1]);
  await select(page, SHAPE);
  await page.evaluate(`document.querySelector('${row('Shape')}').focus()`);
  await press(page, 'Enter');
  const at = async () => (await menu(page)).find((item) => item.hi)?.label;
  assert.equal(await at(), SHAPES[0]);
  for (const [key, i] of [['ArrowRight', 1], ['ArrowDown', 4], ['ArrowDown', 7], ['ArrowDown', 7], ['ArrowLeft', 6], ['ArrowUp', 3], ['ArrowUp', 0], ['ArrowUp', 0], ['ArrowLeft', 0], ['ArrowDown', 3], ['ArrowLeft', 2]]) {
    await press(page, key);
    assert.equal(await at(), SHAPES[i], key);
  }
  await press(page, 'Enter');
  await frames(page);
  assert.equal(await value(page, 'Shape'), SHAPES[2]);
  assert.match(await classes(page, SHAPE), /ellipse/);
  assert.equal(await page.evaluate(`document.activeElement === document.querySelector('${row('Shape')}')`), true, 'the focus is not given back');
  assert.deepEqual(page.errors, []);
});

test('several shapes, and several lines, without one value are displayed as Mixed, and a choice is set for all of them', async (t) => {
  const page = await open(t, SIZES[0][1]);
  await select(page, '.shape-a');
  await select(page, '.shape-b', 'Shift');
  const before = await spots(page);
  for (const [name, [labels]] of Object.entries(ROWS.shape)) {
    await select(page, '.shape-a');
    await choose(page, name, labels[2]);
    await select(page, '.shape-b', 'Shift');
    assert.equal(await page.evaluate('window.BeesonEditor.selection().length'), 2);
    if (name === 'Shape') assert.equal(await live(page, row('Corners')), false, 'Corners is displayed for an ellipse');
    assert.equal(await value(page, name), 'Mixed', name);
    assert.deepEqual(await spots(page), before, `a part is moved by the two values of ${name}`);
    await choose(page, name, labels[0]);
    assert.equal(await value(page, name), labels[0]);
    assert.deepEqual(await spots(page), before, `a part is moved by ${labels[0]}`);
  }
  assert.equal(await classes(page, '.shape-a'), 'no-outline round-s rounded shape shape-a');
  assert.equal(await classes(page, '.shape-b'), 'no-outline round-s rounded shape shape-b');
  assert.deepEqual(page.errors, []);
});

test('the rows of its text are below the rows of a shape, without the colors and the step of selected words', async (t) => {
  const page = await open(t, SIZES[0][1]);
  await select(page, SHAPE);
  assert.deepEqual(await panes(page), ['shape', 'text', 'arrange']);
  assert.equal(await live(page, `${PANEL} [data-pane="text"] [aria-label="Paragraph Style"]`), true);
  assert.equal(await live(page, `${PANEL} [data-pane="text"] .ed-swatches`), false);
  assert.equal(await page.evaluate(`document.querySelectorAll('${PANEL} .ed-step').length`), 0);
  await press(page, 'Enter');
  await press(page, 'Mod+A');
  await frames(page);
  assert.deepEqual(await panes(page), ['text', 'arrange']);
  assert.equal(await live(page, `${PANEL} [data-pane="text"] .ed-swatches`), true);
  assert.equal(await live(page, `${PANEL} [aria-label="Step of the color"]`), true);
  assert.equal(await render(page), page.source);
  assert.deepEqual(page.errors, []);
});

test('Subtle is the color of the theme for a shape and a line in both themes, and it is undone in one step', async (t) => {
  const page = await open(t, SIZES[0][1]);
  for (const [selector, id] of [[SHAPE, 'shape.tone.subtle'], [LINE, 'line.tone.subtle']]) {
    await select(page, selector);
    await exec(page, id);
    await frames(page);
    for (const theme of ['light', 'dark']) {
      await page.evaluate(`document.documentElement.dataset.theme = '${theme}'`);
      const [own, subtle] = await page.evaluate(`(() => {
        const el = document.querySelector('.reveal ${selector}'), probe = document.createElement('i');
        probe.style.color = 'var(--subtle)';
        el.parentElement.append(probe);
        const colors = [el, probe].map((e) => getComputedStyle(e).color);
        probe.remove();
        return colors;
      })()`);
      assert.equal(own, subtle, `${id} in the ${theme} theme`);
    }
    await undo(page);
  }
  assert.equal(await render(page), page.source);
  assert.deepEqual(page.errors, []);
});

test('the rows of a shape and of a line are at the offsets of the design', async (t) => {
  for (const [, size] of SIZES) {
    const page = await open(t, size);
    const line = (await withoutHover(page)) ? 44 : 34;
    for (const [kind, selector, rows] of [['shape', SHAPE, ['Shape', null, 'Fill', 'Outline', 'Corners']], ['line', LINE, ['Line', 'Arrowheads', null, 'Weight', 'Dashed']]]) {
      await select(page, selector);
      await showPane(page, kind);
      const found = await page.evaluate(`[...document.querySelector('${PANEL} [data-pane="${kind}"] .ed-rows').children].map((el, i, all) => [el.querySelector('.label')?.textContent ?? null, el.getBoundingClientRect().top - all[0].getBoundingClientRect().top, el.getBoundingClientRect().height])`);
      let top = 0;
      assert.deepEqual(found, rows.map((name) => {
        const height = name ? line : 44, at = [name, top, height];
        top += height;
        return at;
      }));
    }
    assert.deepEqual(page.errors, []);
  }
});
