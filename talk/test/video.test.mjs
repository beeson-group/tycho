import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { deckSettled, deckUrl, launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';

const DECK = 'test/pages/video-play.html';

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

let held = null;
let server;
let browser;

before(async () => {
  server = await serve('.', { delay: (path) => (held && path.endsWith('clip-b.mp4') ? held.promise : 0) });
  browser = await launch({ offline: false });
});

after(async () => {
  await browser?.close();
  server?.close();
});

async function newPage(t) {
  const page = await browser.newPage();
  t.after(() => page.close());
  return page;
}

const recordEvents = `(() => {
  window.videoEvents = [];
  const start = performance.now();
  for (const video of document.querySelectorAll('video')) {
    for (const type of ['play', 'playing', 'pause', 'waiting', 'stalled', 'suspend', 'canplay', 'loadeddata', 'emptied', 'error']) {
      video.addEventListener(type, () => videoEvents.push(video.id + ' ' + type + ' ' + Math.round(performance.now() - start)));
    }
  }
})()`;

async function open(t, hash) {
  const page = await newPage(t);
  await page.goto(deckUrl(DECK, '', hash));
  await page.waitFor(deckSettled);
  await page.evaluate(recordEvents);
  return page;
}


const stateOf = (id) => `(() => {
  const video = document.getElementById('${id}'), style = getComputedStyle(video);
  return {
    playing: !video.paused,
    time: video.currentTime,
    opacity: style.opacity,
    visibility: style.visibility,
    covered: video.hasAttribute('data-covered'),
  };
})()`;

async function until(page, id, expected) {
  const matches = `(() => { const state = ${stateOf(id)}; return Object.entries(${JSON.stringify(expected)}).every(([key, value]) => state[key] === value); })()`;
  await page.waitFor(matches).catch(() => {});
  const state = await page.evaluate(stateOf(id));
  const seen = Object.fromEntries(Object.keys(expected).map((key) => [key, state[key]]));
  const details = () => page.evaluate(`(() => {
    const video = document.getElementById('${id}');
    return JSON.stringify({
      readyState: video.readyState, networkState: video.networkState, preload: video.preload, error: video.error?.code ?? null,
      page: document.visibilityState, indices: Reveal.getIndices(),
      events: (window.videoEvents ?? []).filter((event) => event.startsWith('${id} ')).slice(-12),
    });
  })()`);
  if (JSON.stringify(seen) !== JSON.stringify(expected)) assert.deepEqual(seen, expected, `${id}: ${await details()}`);
  return state;
}

test('a video of the style play shows its poster until its step, and it is played from its step on without being dimmed', { timeout: 120000 }, async (t) => {
  const page = await open(t, '/0');
  const poster = { playing: false, time: 0, opacity: '1', visibility: 'visible', covered: false };
  await until(page, 'play', poster);
  await page.evaluate('Reveal.next()');
  await until(page, 'play', { playing: false, time: 0 });
  await page.evaluate('Reveal.next()');
  await until(page, 'play', { playing: true });
  await page.waitFor(`play.currentTime > 0.2`);
  const before = await page.evaluate('play.currentTime');
  await page.evaluate('Reveal.next()');
  assert.ok(await page.evaluate('play.currentTime') >= before, 'it is not restarted at a later step');
  await sleep(600);
  await until(page, 'play', { playing: true, opacity: '1' });
  await page.evaluate('Reveal.prev()');
  await page.evaluate('Reveal.prev()');
  await until(page, 'play', poster);
  assert.deepEqual(page.errors, []);
});

test('a video shown in the place of another covers it, and the one under it is paused until the step is undone', { timeout: 120000 }, async (t) => {
  const page = await open(t, '/2');
  const boxes = await page.evaluate(`[first, second].map((video) => JSON.stringify(video.getBoundingClientRect()))`);
  assert.equal(boxes[0], boxes[1], 'the clips are stacked in one place');
  await page.evaluate('Reveal.next()');
  await until(page, 'first', { playing: true });
  await until(page, 'second', { playing: false, visibility: 'hidden' });
  await page.evaluate('Reveal.next()');
  await until(page, 'second', { playing: true, visibility: 'visible', covered: false });
  await until(page, 'first', { playing: false, time: 0, visibility: 'hidden', covered: true });
  const undone = Date.now();
  await page.evaluate('Reveal.prev()');
  await until(page, 'second', { playing: false, time: 0, opacity: '0', visibility: 'hidden' });
  const again = await until(page, 'first', { playing: true, visibility: 'visible', covered: false });
  const since = (Date.now() - undone) / 1000;
  assert.ok(again.time <= since + 0.5, `the first clip is at ${again.time} s, ${since} s after the step`);
  await page.evaluate('Reveal.prev()');
  await until(page, 'first', { playing: false, time: 0, opacity: '1', visibility: 'visible', covered: false });
  assert.deepEqual(page.errors, []);
});

