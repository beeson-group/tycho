import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { click, editorPage, frames, panes, places, press, render, state, undo, VALUE } from './helpers/editor.mjs';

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
const NO_POSTER = 'The video does not have a poster for the PDF.';

let browser;
before(async () => {
  browser = await launch();
});
after(() => browser?.close());

const row = (name) => `${PANEL} .ed-drop [aria-label="${name}"]`;
const value = (page) => page.evaluate(`document.querySelector('${row('Shown in')}').textContent`);
const labels = (page) => page.evaluate(`[...document.querySelectorAll('${PANEL} .ed-rows .label')].filter((el) => el.checkVisibility()).map((el) => el.textContent)`);
const spots = async (page) => (await places(page, WARNED)).map((part) => part.replace(' off ', ' '));
const live = (page, label) => page.evaluate(`[...document.querySelectorAll('${PANEL} .ed-rows .label')].find((el) => el.textContent === '${label}').checkVisibility({ visibilityProperty: true })`);
const switches = (page) => page.evaluate(`[...document.querySelectorAll('${PANEL} .ed-rows .ed-check input')].filter((el) => !el.disabled && el.checkVisibility({ visibilityProperty: true })).map((el) => el.dataset.command)`);
const warnings = (page) => page.evaluate(`[...document.querySelectorAll('${PANEL} .ed-rows .ed-warn')].filter((el) => el.checkVisibility({ visibilityProperty: true })).map((el) => el.title)`);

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

async function pick(page, label) {
  await click(page, row('Shown in'));
  await page.evaluate(`[...document.querySelectorAll('.beeson-edit-menu .item')].find((i) => i.querySelector('.label').textContent === '${label}').click()`);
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

test('Shown in has one value for each mode, and Invert keeps its place while it is not displayed', async (t) => {
  const page = await open(t, SIZES[0][1]);
  await select(page, IN_PLATE);
  const before = await spots(page);
  assert.equal(await value(page), 'Both');
  for (const [label, mode, inverted] of [['Light', 'light', false], ['Both', null, true], ['Dark', 'dark', true], ['Both', null, true]]) {
    await pick(page, label);
    assert.equal(await value(page), label);
    assert.equal(await page.evaluate(`document.querySelector('.reveal .left-image').className`), ['left-image', ...(mode ? [`for-${mode}`] : [])].join(' '));
    assert.equal(await live(page, 'Invert'), inverted, `Invert of an image shown in ${label}`);
    assert.deepEqual(await spots(page), before, `a part is moved by ${label}`);
  }
  for (let i = 0; i < 4; i++) await undo(page);
  assert.equal(await render(page), page.source);
  assert.deepEqual(page.errors, []);
});

test('a video without a poster has the icon of a warning in the row of its frame, and the other parts are at the places of a video with a poster', async (t) => {
  const source = readFileSync(DECK, 'utf8');
  const poster = ' poster="../../videos/clip-dark.png"';
  assert.ok(source.includes(poster));
  const seen = [];
  const bare = { text: source.replace(poster, ''), client: `document.addEventListener('DOMContentLoaded', () => document.querySelector('.clip video').removeAttribute('poster'))` };
  for (const more of [{}, bare]) {
    const page = await open(t, SIZES[0][1], more);
    await select(page, '.clip');
    await page.waitFor(`!document.querySelector('${PANEL} [name="poster-frame"]').disabled`);
    seen.push([await warnings(page), await spots(page)]);
    assert.deepEqual(page.errors, []);
  }
  assert.deepEqual(seen.map(([w]) => w), [[], [NO_POSTER]]);
  assert.deepEqual(seen[1][1], seen[0][1]);
});

test('the slider and the play button of a video do not move another part', async (t) => {
  const page = await open(t, SIZES[0][1]);
  await select(page, '.clip');
  const slider = `document.querySelector('${PANEL} [name="poster-frame"]')`;
  await page.waitFor(`!${slider}.disabled`);
  const before = await spots(page);
  await page.evaluate(`window.addEventListener('change', (ev) => ev.stopPropagation(), true); ${slider}.focus()`);
  for (const [keys, end] of [['End', true], ['Home', false]]) {
    await press(page, keys);
    await frames(page);
    assert.equal(await page.evaluate(`${slider}.value === ${slider}.max`), end);
    assert.match(await page.evaluate(`document.querySelector('${PANEL} .ed-frame output').textContent`), /^\d:\d\d\.\d$/);
    assert.deepEqual(await spots(page), before, `a part is moved by ${keys}`);
  }
  await page.evaluate(`document.querySelector('.reveal .clip video').play = () => Promise.resolve()`);
  await click(page, `${PANEL} .ed-play`);
  await frames(page);
  assert.deepEqual(await spots(page), before, 'a part is moved by Play');
  await page.evaluate(`document.activeElement.blur()`);
  await click(page, `${PANEL} .ed-frame > .label`);
  assert.equal(await page.evaluate(`document.querySelector('${PANEL} .ed-play').getAttribute('aria-label')`), 'Play', 'a click on the label plays the video');
  assert.deepEqual(page.errors, []);
});
