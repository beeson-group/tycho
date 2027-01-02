import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { deckSettled, deckUrl, launch } from '../scripts/chrome.mjs';
import { click,  } from './helpers/editor.mjs';

const PAGE = 'test/pages/slideshow-click.html';
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const QUIET = 900;
const BLANK = { x: 700, y: 950 };

let browser;
before(async () => {
  browser = await launch();
});
after(async () => {
  await browser?.close();
});

async function open(t, deck = PAGE, query = '') {
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.goto(deckUrl(deck, query));
  await page.waitFor(deckSettled);
  await page.evaluate(`window.addEventListener('click', (ev) => { if (ev.target.closest('a')) ev.preventDefault(); })`);
  return page;
}

const state = (page) => page.evaluate(`({
  slide: Reveal.getIndices().h,
  shown: [...Reveal.getCurrentSlide().querySelectorAll('.fragment.visible')].map((f) => f.textContent).filter(Boolean),
})`);

async function settled(page) {
  let now = await state(page);
  for (;;) {
    await sleep(QUIET);
    const next = await state(page);
    if (JSON.stringify(next) === JSON.stringify(now)) return now;
    now = next;
  }
}

test('a click on a slide plays its next step, and shows the next slide after its last step', async (t) => {
  const page = await open(t);
  await click(page, BLANK);
  assert.deepEqual(await state(page), { slide: 0, shown: ['One'] });
  await click(page, 'h2');
  assert.deepEqual(await state(page), { slide: 0, shown: ['One', 'Two'] });
  await click(page, BLANK);
  assert.equal(await page.evaluate(`Reveal.getCurrentSlide().hasAttribute('data-complete')`), true);
  await click(page, BLANK);
  assert.deepEqual(await settled(page), { slide: 1, shown: [] });
  assert.deepEqual(page.errors, []);
});

test('a click on a link, a plot, a surface, a tycho viewer, a QR code, or the chrome does not move the deck', async (t) => {
  const page = await open(t);
  for (const at of ['#link', '.plot', '.plot button', '.surface', 'tycho-viewer', '.qr', '.foot', '.slide-number']) {
    await click(page, at);
    assert.deepEqual(await state(page), { slide: 0, shown: [] }, `a click on ${at} moves the deck`);
  }
  assert.deepEqual(page.errors, []);
});

