import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { deckSettled, deckUrl, launch, printView } from '../scripts/chrome.mjs';

const DECK = 'test/pages/viewer-play.html';
const AUTOPLAY = 'test/pages/viewer-autoplay.html';
const ALL = `[...document.querySelectorAll('tycho-viewer')]`;
const HELD = { playing: false, time: 0 };

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

let browser;

before(async () => {
  browser = await launch();
});

after(async () => {
  await browser?.close();
});

async function open(t, hash, deck = DECK, query = '') {
  const page = await browser.newPage({ motion: true });
  t.after(() => page.close());
  await page.goto(deckUrl(deck, query, hash));
  await page.waitFor(deckSettled);
  await page.waitFor(`[...Reveal.getCurrentSlide().querySelectorAll('tycho-viewer')].every((viewer) => viewer.state)`);
  return page;
}

const stateOf = (id) => `(() => {
  const viewer = document.getElementById('${id}');
  return { playing: viewer.playing, time: viewer.time, opacity: getComputedStyle(viewer).opacity };
})()`;

async function until(page, id, expected) {
  const matches = `(() => { const state = ${stateOf(id)}; return Object.entries(${JSON.stringify(expected)}).every(([key, value]) => state[key] === value); })()`;
  await page.waitFor(matches).catch(() => {});
  const state = await page.evaluate(stateOf(id));
  const seen = Object.fromEntries(Object.keys(expected).map((key) => [key, state[key]]));
  if (JSON.stringify(seen) !== JSON.stringify(expected)) {
    assert.deepEqual(seen, expected, `${id}: ${JSON.stringify({ ...state, indices: await page.evaluate('Reveal.getIndices()') })}`);
  }
  return state;
}

test('a kiosk viewer of the style play keeps the first frame of its scene until its step, and is played from its start at it', { timeout: 120000 }, async (t) => {
  const page = await open(t, '/0');
  const held = { playing: false, time: 0, opacity: '1' };
  await until(page, 'play', held);
  await sleep(500);
  await until(page, 'play', held);
  await page.evaluate('Reveal.next()');
  await until(page, 'play', held);
  await page.evaluate('Reveal.next()');
  await until(page, 'play', { playing: true });
  await page.waitFor('play.time > 0.2');
  const before = await page.evaluate('play.time');
  await page.evaluate('Reveal.next()');
  assert.ok(await page.evaluate('play.time') >= before, 'it is not restarted at a later step');
  await sleep(600);
  await until(page, 'play', { playing: true, opacity: '1' });
  await page.evaluate('Reveal.prev()');
  await page.evaluate('Reveal.prev()');
  await until(page, 'play', held);
  assert.deepEqual(page.errors, []);
});

test('the print view shows the still of each viewer of the style play on every step of its slide, in the box of its viewer', { timeout: 120000 }, async (t) => {
  const page = await browser.newPage();
  t.after(() => page.close());
  await printView(page, deckUrl(DECK, 'print-pdf&still'));
  const stills = await page.evaluate(`[...document.querySelectorAll('.pdf-page')].map((p) => [...p.querySelectorAll('img[alt="A still of a tycho scene"]')]
    .filter((image) => { for (let e = image.parentElement; e && e.localName !== 'section'; e = e.parentElement) {
      const style = getComputedStyle(e);
      if (style.opacity !== '1' || style.visibility === 'hidden') return false;
    } return true; })
    .map((image) => { const box = image.parentElement.getBoundingClientRect(), r = image.getBoundingClientRect();
      return r.width > 100 && r.height > 100 && r.left >= box.left - 1 && r.right <= box.right + 1 && r.top >= box.top - 1 && r.bottom <= box.bottom + 1 ? Math.round(r.left) : -1; }))`);
  assert.deepEqual(stills.map((page) => page.length), [1, 1, 1, 1, 1, 2, 2, 1, 1, 1]);
  assert.ok(stills.flat().every((left) => left >= 0), `a still lies outside the box of its viewer: ${JSON.stringify(stills)}`);
  const [left, right] = stills[5];
  assert.ok(left < right, 'the two stills of the plate are side by side');
});


async function openAutoplay(t, hash, query) {
  const page = await open(t, hash, AUTOPLAY, query);
  await page.waitFor(`${ALL}.every((viewer) => viewer.state)`);
  return page;
}

test('a viewer with data-autoplay is played from its start each time its slide is shown', { timeout: 120000 }, async (t) => {
  const page = await openAutoplay(t, '/0');
  await sleep(500);
  await until(page, 'auto', HELD);
  await page.evaluate('Reveal.next()');
  await until(page, 'auto', { playing: true });
  await page.waitFor('auto.time > 0.2');
  const before = await page.evaluate('auto.time');
  await page.evaluate('Reveal.next()');
  await until(page, 'auto', { playing: true });
  assert.ok(await page.evaluate('auto.time') >= before, 'it is restarted at a later step');
  assert.ok(await page.evaluate('(Reveal.slide(2), auto.time)') >= before, 'it is rewound while its slide fades out');
  await until(page, 'auto', HELD);
  await page.evaluate(`(() => {
    const play = auto.play.bind(auto);
    window.__starts = [];
    auto.play = () => {
      window.__starts.push(auto.time);
      play();
    };
    return true;
  })()`);
  await page.evaluate('Reveal.slide(1)');
  await page.waitFor('auto.playing && auto.time > 0.2');
  assert.deepEqual(await page.evaluate('window.__starts'), [0], 'it is played again once, from its start');
  assert.deepEqual(page.errors, []);
});


