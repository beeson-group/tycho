import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { deckSettled, deckUrl, launch } from '../scripts/chrome.mjs';
import { press } from './helpers/editor.mjs';

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const QUIET = 900;

let browser;
before(async () => {
  browser = await launch();
});
after(async () => {
  await browser?.close();
});

async function open(t) {
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.goto(deckUrl('test/pages/timed-steps.html'));
  await page.waitFor(deckSettled);
  return page;
}

const STATE = `({
  slide: Reveal.getIndices().h,
  shown: [...Reveal.getCurrentSlide().querySelectorAll('.fragment.visible')].map((f) => f.textContent).filter(Boolean),
})`;
const state = (page) => page.evaluate(STATE);

const onVirtualTime = new WeakSet();

async function wait(page, ms) {
  if (!onVirtualTime.has(page)) return sleep(ms);
  const expired = page.next('Emulation.virtualTimeBudgetExpired');
  await page.send('Emulation.setVirtualTimePolicy', { policy: 'advance', budget: ms });
  await expired;
}

async function inDelay(t, keys, at) {
  const page = await open(t);
  await page.evaluate(`window.addEventListener('keydown', () => (window.keys ??= []).push(${STATE}), true)`);
  await page.send('Emulation.setVirtualTimePolicy', { policy: 'pause' });
  onVirtualTime.add(page);
  await keys(page);
  assert.deepEqual((await page.evaluate('window.keys')).at(-1), at);
  return page;
}

async function settled(page) {
  let now = await state(page);
  for (;;) {
    await wait(page, QUIET);
    const next = await state(page);
    if (JSON.stringify(next) === JSON.stringify(now)) return now;
    now = next;
  }
}

const ALL = ['Click', 'Timed one', 'Timed two'];

test('a click plays the timed steps after it, and Back goes to the step of the click without playing them again', async (t) => {
  const page = await open(t);
  await press(page, 'ArrowRight');
  assert.deepEqual(await settled(page), { slide: 1, shown: [] });
  await press(page, 'ArrowRight');
  assert.deepEqual(await settled(page), { slide: 1, shown: ALL });
  await press(page, 'ArrowLeft');
  assert.deepEqual(await settled(page), { slide: 1, shown: ['Click'] });
  await press(page, 'ArrowLeft');
  assert.deepEqual(await settled(page), { slide: 1, shown: [] });
  await press(page, 'ArrowRight');
  assert.deepEqual(await settled(page), { slide: 1, shown: ALL });
  await press(page, 'ArrowRight');
  assert.deepEqual(await settled(page), { slide: 1, shown: [...ALL, 'Click again'] });
  await press(page, 'ArrowLeft');
  assert.deepEqual(await settled(page), { slide: 1, shown: ALL });
  assert.deepEqual(page.errors, []);
});

test('a delay on the last step moves on to the next slide, and Back from there stays on the last step', async (t) => {
  const page = await open(t);
  await page.evaluate('Reveal.slide(2)');
  await press(page, 'ArrowRight');
  assert.deepEqual(await settled(page), { slide: 3, shown: [] });
  await press(page, 'ArrowLeft');
  assert.deepEqual(await settled(page), { slide: 2, shown: ['Moves on'] });
  await press(page, 'ArrowLeft');
  assert.deepEqual(await settled(page), { slide: 2, shown: [] });
  assert.deepEqual(page.errors, []);
});

test('the key A pauses the delays, which stay paused through the steps of the keys, and A again plays them', async (t) => {
  const page = await inDelay(t, async (page) => {
    await press(page, 'ArrowRight');
    await press(page, 'ArrowRight');
    await press(page, 'A');
  }, { slide: 1, shown: ['Click'] });
  assert.deepEqual(await settled(page), { slide: 1, shown: ['Click'] });
  await press(page, 'ArrowRight');
  assert.deepEqual(await settled(page), { slide: 1, shown: ['Click', 'Timed one'] });
  await press(page, 'A');
  assert.deepEqual(await settled(page), { slide: 1, shown: ALL });
  assert.deepEqual(page.errors, []);
});

