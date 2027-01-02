import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { choose, click, editorPage, frames, panes, places, press, state, VALUE } from './helpers/editor.mjs';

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

}

