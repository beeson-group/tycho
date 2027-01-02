import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deckSettled, deckUrl, launch } from '../scripts/chrome.mjs';

async function openDeck(t, { deck = 'test-deck.html', mobile = false } = {}) {
  const browser = await launch();
  t.after(() => browser.close());
  const page = mobile ? await browser.newPage({ width: 844, height: 390, mobile: true, scale: 3 }) : await browser.newPage();
  await page.goto(deckUrl(deck));
  await page.waitFor(deckSettled);
  const wheel = (deltaX, deltaY, modifiers = 0) => page.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 400, y: 300, deltaX, deltaY, modifiers });
  const touch = (type, points) => page.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
  const pinch = async (x, y, from, to) => {
    const at = (d) => [[x - d / 2, y], [x + d / 2, y]];
    await touch('touchStart', at(from));
    for (let i = 1; i <= 8; i++) await touch('touchMove', at(from + ((to - from) * i) / 8));
    await touch('touchEnd', []);
  };
  return { page, wheel, touch, pinch };
}

async function slideOf(page, heading) {
  const h = await page.evaluate(`Reveal.getHorizontalSlides().findIndex((s) => s.querySelector('h1, h2')?.textContent.trim() === ${JSON.stringify(heading)})`);
  assert.ok(h >= 0, `the slide "${heading}" is in the deck`);
  return h;
}

async function overview(page) {
  const h = await slideOf(page, 'Figures are first class citizens, too');
  assert.ok(h >= 2 && h <= (await page.evaluate(`Reveal.getHorizontalSlides().length`)) - 2, `the slide ${h} is in the middle of the deck`);
  await page.evaluate(`Reveal.slide(${h})`);
  await page.evaluate(`Reveal.toggleOverview(true)`);
  await page.waitFor(`Reveal.isOverview()`);
  return h;
}

const step = `(() => {
  const h = Reveal.getIndices().h;
  const slides = Reveal.getHorizontalSlides();
  return slides[h + 1].getBoundingClientRect().left - slides[h].getBoundingClientRect().left;
})()`;

const sender = `let time = performance.now();
  const send = (deltaX, deltaY = 0) => {
    const ev = new WheelEvent('wheel', { deltaX, deltaY, cancelable: true, bubbles: true });
    Object.defineProperty(ev, 'timeStamp', { value: (time += 16) });
    document.elementFromPoint(400, 300).dispatchEvent(ev);
    return ev;
  };`;

const swipe = (page, wheels) => page.evaluate(`(() => {
  ${sender}
  return ${JSON.stringify(wheels)}.map(([deltaX, deltaY]) => ({ prevented: send(deltaX, deltaY).defaultPrevented, h: Reveal.getIndices().h }));
})()`);

test('in the overview, a sideways wheel moves the row by the length of the swipe', { timeout: 60000 }, async (t) => {
  const { page, wheel } = await openDeck(t);
  const h = await overview(page);
  const width = await page.evaluate(step);
  assert.ok(width > 50, `the slides of the row are ${width} px apart`);

  await page.evaluate(`window.notch = 0; window.addEventListener('wheel', (ev) => { notch = ev.timeStamp; })`);
  await wheel(30, 0);
  await page.waitFor(`Reveal.getIndices().h === ${h + 1}`);
  await page.waitFor(`notch > 0 && performance.now() - notch > 300`);
  await swipe(page, Array.from({ length: 25 }, () => [-(2.5 * width) / 25, 1]));
  assert.equal(await page.evaluate(`Reveal.getIndices().h`), h - 2);
  assert.ok(await page.evaluate(`Reveal.isOverview()`));
});

test('on a touch screen at the full view, a pinch closed opens the overview', { timeout: 60000 }, async (t) => {
  const { page, pinch } = await openDeck(t, { mobile: true });
  const h = await slideOf(page, 'Figures are first class citizens, too');
  await page.evaluate(`Reveal.slide(${h})`);
  assert.equal(await page.evaluate(`visualViewport.scale`), 1);
  await pinch(420, 200, 400, 80);
  await page.waitFor(`Reveal.isOverview()`);
  assert.equal(await page.evaluate(`Reveal.getIndices().h`), h);
});

const gesture = (type, scale) => `(() => {
  const ev = new Event('${type}', { bubbles: true, cancelable: true });
  ev.scale = ${scale};
  document.body.dispatchEvent(ev);
  return ev.defaultPrevented;
})()`;

test('in Safari on a touch screen, a pinch closed is taken from Safari and opens the overview', { timeout: 60000 }, async (t) => {
  const { page, touch } = await openDeck(t, { mobile: true });
  await touch('touchStart', [[300, 200]]);
  assert.equal(await page.evaluate(gesture('gesturestart', 1)), false);
  await touch('touchStart', [[300, 200], [500, 200]]);
  assert.equal(await page.evaluate(gesture('gesturechange', 0.9)), true);
  assert.equal(await page.evaluate(`Reveal.isOverview()`), false);
  assert.equal(await page.evaluate(gesture('gesturechange', 0.5)), true);
  assert.ok(await page.evaluate(`Reveal.isOverview()`));
  await page.evaluate(gesture('gestureend', 0.5));
  await touch('touchEnd', [[300, 200]]);
  await touch('touchEnd', []);
});

