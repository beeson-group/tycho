import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { click, editorPage, frames, panes, places, state, VALUE } from './helpers/editor.mjs';

const DECK = 'test/pages/editor-locks.html';
const PANEL = '#beeson-edit-panel-format';
const SIZES = [['a desktop', { width: 1440, height: 1200 }], ['a phone', { width: 390, height: 844, mobile: true }]];
const IN_PLATE = '.left-image';
const ROWS = {
  [IN_PLATE]: ['image', ['Caption', 'Shown in', 'Invert']],
  '.pdf': ['image', ['Caption', 'Dynamic Light/Dark Mode', 'Shown in', 'Invert', 'Page']],
  '.clip': ['video', ['Frame', 'Autoplay', 'Start on a click', 'Loop', 'Muted', 'Shown in']],
  '.lone': ['viewer', ['Start on a click']],
};
const WARNED = `${VALUE}, .ed-warn`;

let browser;
before(async () => {
  browser = await launch();
});
after(() => browser?.close());

const labels = (page) => page.evaluate(`[...document.querySelectorAll('${PANEL} .ed-rows .label')].filter((el) => el.checkVisibility()).map((el) => el.textContent)`);
const spots = async (page) => (await places(page, WARNED)).map((part) => part.replace(' off ', ' '));
const switches = (page) => page.evaluate(`[...document.querySelectorAll('${PANEL} .ed-rows .ed-check input')].filter((el) => !el.disabled && el.checkVisibility({ visibilityProperty: true })).map((el) => el.dataset.command)`);

async function open(t, size, more) {
  const page = await editorPage(browser, { deck: DECK, query: 'edit&still&edit-platform=mac', page: size, ...more });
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
  if (selector !== IN_PLATE) return;
  await new Promise((done) => setTimeout(done, 600));
  await click(page, `.reveal ${selector}`);
  await frames(page);
}

for (const [where, size] of SIZES) test(`each switch and each choice of an image, a PDF figure, a video, and a viewer leaves the other parts in place on ${where}`, async (t) => {
  const page = await open(t, size);
  for (const [selector, [pane, names]] of Object.entries(ROWS)) {
    await select(page, selector);
    assert.deepEqual(await panes(page), [pane, 'arrange']);
    assert.deepEqual(await labels(page), names);
    const low = await page.evaluate(`Math.min(...[...document.querySelectorAll('${PANEL} .ed-rows .ed-line')].filter((el) => el.checkVisibility()).map((el) => el.getBoundingClientRect().height))`);
    assert.ok(low >= (size.mobile ? 44 : 34), `a row of ${selector} is ${low} px high`);
    const before = await spots(page);
    for (const id of await switches(page)) {
      if (id === 'media.matchMode' || id === 'figure.caption') continue;
      const was = (await state(page, id)).checked;
      for (const on of [!was, was]) {
        await page.evaluate(`document.querySelector('${PANEL} [data-command="${id}"]').closest('label').scrollIntoView({ block: 'nearest' })`);
        await click(page, `${PANEL} [data-command="${id}"]`);
        await frames(page);
        assert.equal((await state(page, id)).checked, on, `${id} of ${selector}`);
        assert.deepEqual(await spots(page), before, `a part is moved by ${id} of ${selector}`);
      }
    }
  }
  assert.deepEqual(page.errors, []);
});

