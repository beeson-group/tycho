import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { deckSettled, launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { center, click, drag, frames } from './helpers/editor.mjs';
import { styledIn } from './helpers/trace.mjs';

const FIGURE = '.reveal section.present figure.figure-box img.for-dark';
const EDGE = '.beeson-edit-edge.right';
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

async function open(t) {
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
  await page.evaluate(`Reveal.slide(Reveal.getIndices(document.querySelector('.reveal .slides figure.figure-box').closest('section')).h)`);
  await frames(page);
  return page;
}

const mouse = (page, type, x, y, extra = {}) => page.send('Input.dispatchMouseEvent', { type, x, y, ...extra });
const held = { button: 'left', buttons: 1 };
const cursorAt = (page, { x, y }) => page.evaluate(`getComputedStyle(document.elementFromPoint(${x}, ${y})).cursor`);

const DRAGS = [
  { name: 'a figure', at: FIGURE, cursor: 'move', ready: (page) => click(page, FIGURE) },
  { name: 'a grip of a figure', at: '.beeson-grip[data-handle="se"]', cursor: 'nwse-resize', ready: (page) => click(page, FIGURE) },
  { name: 'the edge of the inspector', at: EDGE, cursor: 'ew-resize', moves: true },
  { name: 'the divider of the notes', at: DIVIDER, cursor: 'row-resize', moves: true, ready: (page) => page.evaluate(`window.BeesonEditor.exec('view.notes')`) },
];

for (const { name, at, cursor, moves = false, ready } of DRAGS) {
  test(`the cursor of a drag of ${name} is shown over the whole window, and the other elements keep their style`, async (t) => {
    const page = await open(t);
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
  const page = await open(t);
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

test('a double click on the edge of the inspector gives its first width again', async (t) => {
  const page = await open(t);
  const width = () => page.evaluate(`document.querySelector('.beeson-edit-inspector').getBoundingClientRect().width`);
  const first = await width();
  await drag(page, EDGE, { dx: -60 });
  await frames(page);
  assert.equal(await width(), first + 60);
  await click(page, EDGE, { count: 2 });
  await frames(page);
  assert.equal(await width(), first);
  assert.deepEqual(page.errors, []);
});

test('the wheel scrolls a zoomed slide during a drag, with the pointer over the slide and not over the toolbar', async (t) => {
  const page = await open(t);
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

for (const [name, at, command] of [['the edge of the inspector', EDGE], ['the divider of the notes', DIVIDER, 'view.notes']]) {
  test(`a touch that the browser cancels ends the drag of ${name}`, async (t) => {
    const page = await open(t);
    if (command) await page.evaluate(`window.BeesonEditor.exec('${command}')`);
    await frames(page);
    const { x, y } = await center(page, at);
    const touch = async (type, ...points) => {
      await page.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([dx, dy]) => ({ x: x + dx, y: y + dy, radiusX: 4, radiusY: 4, force: 1, id: 1 })) });
      await frames(page);
    };
    const runs = () => page.evaluate(`document.documentElement.matches('.beeson-resizing, .beeson-resizing-rows')`);
    await touch('touchStart', [0, 0]);
    await touch('touchMove', [2, -2]);
    await touch('touchMove', [4, -4]);
    assert.equal(await runs(), true);
    await touch('touchCancel');
    assert.equal(await runs(), false);
    assert.deepEqual(page.errors, []);
  });
}

const OPENED = [
  ['the crop of a figure', FIGURE, `document.querySelector('.beeson-mask-window')?.checkVisibility()`],
  ['the text of a shape', '.reveal section.present .shape', `document.activeElement.closest('.shape')`, async (page) => {
    await page.evaluate(`window.BeesonEditor.exec('insert.shape.rounded')`);
    await drag(page, { x: 900, y: 700 }, { dx: 200, dy: 100 });
    await frames(page);
  }],
];
for (const [name, at, opened, ready] of OPENED) {
  test(`a double click whose second press moves by a few pixels opens ${name}`, async (t) => {
    const page = await open(t);
    await ready?.(page);
    const { x, y } = await center(page, at);
    await click(page, { x, y });
    assert.equal(await page.evaluate(`!!(${opened})`), false);
    await mouse(page, 'mousePressed', x, y, { ...held, clickCount: 2 });
    for (const d of [2, 4, 6]) await mouse(page, 'mouseMoved', x + d, y, held);
    assert.equal(await page.evaluate(`document.documentElement.matches('.beeson-dragging')`), true, 'the second press is a drag');
    await mouse(page, 'mouseReleased', x + 6, y, { button: 'left', clickCount: 2 });
    await page.waitFor(`!!(${opened})`);
    assert.deepEqual(page.errors, []);
  });
}
