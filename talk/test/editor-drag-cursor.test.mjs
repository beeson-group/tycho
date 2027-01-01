import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { deckSettled, launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { center, click, drag, frames } from './helpers/editor.mjs';
import { styledIn } from './helpers/trace.mjs';

const FIGURE = '.reveal section.present figure.figure-box img.for-dark';
const ROW = '.beeson-edit-side .rows .step:not(.plain)';
const EDGE = '.beeson-edit-nav-edge';
const DIVIDER = '.beeson-edit-resize';

let browser;
let server;
before(async () => {
  browser = await launch({ offline: false });
  server = await serve('.');
});
after(async () => {
  await browser?.close();
  server?.close();
});

async function open(t, selector) {
  const page = await browser.newPage({ width: 1600, height: 1000 });
  t.after(() => page.close());
  await page.send('Storage.clearDataForOrigin', { origin: server.origin, storageTypes: 'local_storage' });
  await page.goto(`${server.origin}/test-deck.html?edit&still&edit-platform=other`);
  await page.waitFor(deckSettled);
  await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
  page.source = readFileSync('test-deck.html', 'utf8');
  const status = await page.evaluate(`window.BeesonEditor.open(${JSON.stringify(page.source)})`);
  assert.deepEqual(status.problems, []);
  await page.evaluate(`(document.head.append(Object.assign(document.createElement('style'), { textContent: '.beeson-edit-nav .row .pic { content-visibility: hidden !important; }' })), true)`);
  await page.evaluate(`Reveal.slide(Reveal.getIndices(document.querySelector(${JSON.stringify(selector)}).closest('section')).h)`);
  await frames(page);
  return page;
}

const mouse = (page, type, x, y, extra = {}) => page.send('Input.dispatchMouseEvent', { type, x, y, ...extra });
const held = { button: 'left', buttons: 1 };
const cursorAt = (page, { x, y }) => page.evaluate(`getComputedStyle(document.elementFromPoint(${x}, ${y})).cursor`);

const DRAGS = [
  { name: 'a figure', at: FIGURE, cursor: 'move', ready: (page) => click(page, FIGURE) },
  { name: 'a grip of a figure', at: '.beeson-grip[data-handle="se"]', cursor: 'nwse-resize', ready: (page) => click(page, FIGURE) },
  { name: 'the edge of the navigator', at: EDGE, cursor: 'ew-resize', moves: true },
  { name: 'the divider of the notes', at: DIVIDER, cursor: 'row-resize', moves: true, ready: (page) => page.evaluate(`window.BeesonEditor.exec('view.notes')`) },
  { name: 'a row of Steps', at: ROW, cursor: 'grabbing', on: '.reveal .slides section [data-keep]', ready: (page) => page.evaluate(`window.BeesonEditor.exec('view.steps')`) },
];

for (const { name, at, cursor, moves = false, on = '.reveal .slides figure.figure-box', ready } of DRAGS) {
  test(`the cursor of a drag of ${name} is shown over the whole window, and the other elements keep their style`, async (t) => {
    const page = await open(t, on);
    await ready?.(page);
    await frames(page);
    const { x, y } = await center(page, at);
    await mouse(page, 'mouseMoved', x, y);
    await frames(page);
    const all = await page.evaluate(`[...document.querySelectorAll('body *')].filter((el) => el.checkVisibility()).length`);
    const started = await styledIn(page, async () => {
      await mouse(page, 'mousePressed', x, y, { ...held, clickCount: 1 });
      await mouse(page, 'mouseMoved', x - 8, y - 8, held);
      await frames(page);
    });
    for (const place of [{ x: 800, y: 20 }, { x: 800, y: 500 }, { x: 60, y: 400 }, { x: 1590, y: 500 }]) assert.equal(await cursorAt(page, place), cursor, `the cursor at ${place.x}, ${place.y}`);
    const ended = await styledIn(page, async () => {
      await mouse(page, 'mouseReleased', x - 8, y - 8, { button: 'left', clickCount: 1 });
      await frames(page);
    });
    if (!moves) assert.ok(started < all, `${started} elements got a new style at the start, and ${all} are displayed`);
    assert.ok(ended < all, `${ended} elements got a new style at the end, and ${all} are displayed`);
    assert.notEqual(await cursorAt(page, { x: 800, y: 20 }), cursor);
    assert.deepEqual(page.errors, []);
  });
}

test('a drag with the copy key shows the cursor of a copy, and a drag without it the cursor of a move', async (t) => {
  const page = await open(t, '.reveal .slides figure.figure-box');
  await click(page, FIGURE);
  const at = await center(page, FIGURE);
  await drag(page, at, { dx: -40, dy: 20, modifiers: 'Ctrl', hold: true });
  assert.equal(await cursorAt(page, { x: at.x - 40, y: at.y + 20 }), 'copy');
  await mouse(page, 'mouseMoved', at.x - 50, at.y + 20, held);
  await frames(page);
  assert.equal(await cursorAt(page, { x: at.x - 50, y: at.y + 20 }), 'move');
  await mouse(page, 'mouseReleased', at.x - 50, at.y + 20, { button: 'left', clickCount: 1 });
  assert.deepEqual(page.errors, []);
});

test('a double click on the edge of the navigator gives its first width again', async (t) => {
  const page = await open(t, '.reveal .slides figure.figure-box');
  const width = () => page.evaluate(`document.querySelector('.beeson-edit-nav').getBoundingClientRect().width`);
  const first = await width();
  await drag(page, EDGE, { dx: 60 });
  await frames(page);
  assert.equal(await width(), first + 60);
  await click(page, EDGE, { count: 2 });
  await frames(page);
  assert.equal(await width(), first);
  assert.deepEqual(page.errors, []);
});

test('the wheel scrolls a zoomed slide during a drag, with the pointer over the slide and not over the toolbar', async (t) => {
  const page = await open(t, '.reveal .slides figure.figure-box');
  await page.evaluate('window.BeesonEditorShell.stage.setZoom(2)');
  await frames(page);
  await click(page, FIGURE);
  const top = () => page.evaluate('window.BeesonEditorShell.stage.el.scrollTop');
  const wheel = async ({ x, y }, deltaY) => {
    const before = await top();
    await mouse(page, 'mouseWheel', x, y, { deltaX: 0, deltaY, buttons: 1 });
    await frames(page);
    return (await top()) - before;
  };
  await drag(page, { x: 800, y: 500 }, { dx: 20, dy: 20, hold: true });
  assert.equal(await cursorAt(page, { x: 820, y: 520 }), 'move');
  assert.equal(await wheel({ x: 800, y: 20 }, -30), 0);
  assert.equal(await wheel({ x: 820, y: 520 }, -30), -30);
  await mouse(page, 'mouseReleased', 820, 520, { button: 'left', clickCount: 1 });
  assert.deepEqual(page.errors, []);
});
