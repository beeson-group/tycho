import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { deckSettled, deckUrl, launch, printView } from '../scripts/chrome.mjs';
import { managed } from './helpers/managed.mjs';
import { until as asked } from './helpers/session.mjs';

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

test('two viewers of one step are started together, side by side in a plate of the class row', { timeout: 120000 }, async (t) => {
  const page = await open(t, '/1');
  await until(page, 'left', { playing: false, time: 0 });
  await until(page, 'right', { playing: false, time: 0 });
  await page.evaluate('Reveal.next()');
  await page.waitFor('left.playing && right.playing && left.time > 0.2');
  const [left, right] = await page.evaluate('[left.time, right.time]');
  assert.ok(Math.abs(left - right) < 0.05, `the scenes are at ${left} s and ${right} s`);
  const [a, b] = await page.evaluate(`[left, right].map((viewer) => viewer.getBoundingClientRect().toJSON())`);
  assert.ok(a.right <= b.left && a.top === b.top && a.width === b.width && a.height === b.height && a.height > 300, JSON.stringify([a, b]));
  await page.evaluate('Reveal.prev()');
  await until(page, 'left', { playing: false, time: 0 });
  await until(page, 'right', { playing: false, time: 0 });
  assert.deepEqual(page.errors, []);
});

async function checkRestart(page, waitBeforeRead = '') {
  await page.waitFor('inside.time > 0.2');
  await page.evaluate('Reveal.slide(1)');
  await until(page, 'inside', { playing: false, time: 0 });
  await page.evaluate(`(() => {
    const play = inside.play.bind(inside);
    window.__restarts = [];
    inside.play = () => {
      const before = inside.time;
      play();
      window.__restarts.push({ before, playing: inside.playing, time: inside.time });
    };
    return true;
  })()`);
  await page.evaluate('Reveal.slide(2, 0, 0)');
  await until(page, 'inside', { playing: true });
  await page.waitFor('inside.time > 0.2');
  if (waitBeforeRead) await page.waitFor(waitBeforeRead);
  const restarts = await page.evaluate('window.__restarts');
  assert.equal(restarts.length, 1, 'it is played again once');
  assert.deepEqual(restarts[0], { before: 0, playing: true, time: 0 }, 'it is played again from its start');
}

test('a viewer in a fragment of the style play is not dimmed at a later step, and it is kept at its first frame when its slide is left', { timeout: 120000 }, async (t) => {
  const page = await open(t, '/2');
  assert.equal(await page.evaluate(`Reveal.getCurrentSlide().querySelector('[data-restore]')`), null);
  await until(page, 'inside', { playing: false, time: 0 });
  await page.evaluate('Reveal.next()');
  await until(page, 'inside', { playing: true });
  await page.evaluate('Reveal.next()');
  await until(page, 'inside', { playing: true });
  await page.waitFor(`getComputedStyle(inside.parentElement).opacity === '1'`).catch(() => {});
  assert.equal(await page.evaluate(`getComputedStyle(inside.parentElement).opacity`), '1');
  await checkRestart(page);
  assert.deepEqual(page.errors, []);
});

test('a viewer restarted in a fragment of the style play is checked from its start even when the host reads late', { timeout: 120000 }, async (t) => {
  const page = await open(t, '/2');
  await until(page, 'inside', { playing: false, time: 0 });
  await page.evaluate('Reveal.next()');
  await until(page, 'inside', { playing: true });
  await checkRestart(page, 'inside.time > 1.2');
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

const TAKE_OUT = `(() => {
  const read = (kind) => atob(auto.querySelector('[data-tycho="' + kind + '"]').textContent.trim());
  window.__files = [read('scene'), Uint8Array.from(read('data'), (c) => c.charCodeAt(0))];
  const late = auto.cloneNode(false);
  late.id = 'late';
  auto.replaceWith(late);
  return true;
})()`;
const LOAD_LATE = 'late.load(...window.__files).then(() => true)';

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

test('a viewer with data-autoplay on the slide at which the deck is opened is played', { timeout: 120000 }, async (t) => {
  const page = await openAutoplay(t, '/1');
  await page.waitFor('auto.playing && auto.time > 0.2');
  assert.deepEqual(page.errors, []);
});

test('a viewer with data-autoplay that appears at a step is played from its start at this step', { timeout: 120000 }, async (t) => {
  const page = await openAutoplay(t, '/3');
  await sleep(500);
  await until(page, 'faded', HELD);
  await page.evaluate('Reveal.next()');
  await page.waitFor('faded.playing && faded.time > 0.2');
  await page.evaluate('Reveal.prev()');
  await until(page, 'faded', HELD);
  assert.deepEqual(page.errors, []);
});

test('a viewer with data-autoplay whose scene is loaded more than 5 s after its slide is shown is played once it is loaded', { timeout: 120000 }, async (t) => {
  const page = await openAutoplay(t, '/0');
  await page.evaluate(TAKE_OUT);
  await page.evaluate('Reveal.slide(1)');
  await sleep(5500);
  assert.equal(await page.evaluate('late.state'), null);
  await page.evaluate(LOAD_LATE);
  await page.waitFor('late.playing && late.time > 0.2');
  assert.deepEqual(page.errors, []);
});

test('a viewer without data-autoplay and without a step is neither played nor rewound by the deck', { timeout: 120000 }, async (t) => {
  const page = await openAutoplay(t, '/2');
  await sleep(500);
  await until(page, 'plain', HELD);
  await page.evaluate('plain.seek(1)');
  const { time } = await page.evaluate(stateOf('plain'));
  assert.ok(time > 0.9, `the scene is at ${time} s`);
  await page.evaluate('Reveal.slide(0)');
  await page.evaluate('Reveal.slide(2)');
  await sleep(500);
  await until(page, 'plain', { playing: false, time });
  assert.deepEqual(page.errors, []);
});

test('a viewer with data-autoplay is not played in the overview, and is played once its slide is shown from it', { timeout: 120000 }, async (t) => {
  const page = await openAutoplay(t, '/0');
  await page.evaluate('Reveal.toggleOverview(true)');
  await page.evaluate('Reveal.slide(1)');
  await sleep(500);
  await until(page, 'auto', HELD);
  await page.evaluate('Reveal.toggleOverview(false)');
  await page.waitFor('auto.playing && auto.time > 0.2');
  assert.deepEqual(page.errors, []);
});

test('a viewer with data-autoplay is not played in the frames of the speaker view', { timeout: 120000 }, async (t) => {
  const page = await openAutoplay(t, '/1', 'receiver');
  await sleep(500);
  await until(page, 'auto', HELD);
  assert.deepEqual(page.errors, []);
});

test('a viewer of the style play is played at its step in the frames of the speaker view', { timeout: 120000 }, async (t) => {
  const page = await open(t, '/0', DECK, 'receiver');
  await page.evaluate('Reveal.next()');
  await page.evaluate('Reveal.next()');
  await page.waitFor('play.playing && play.time > 0.2');
  assert.deepEqual(page.errors, []);
});

test('a viewer with data-autoplay whose scene is loaded more than 60 s after its slide is shown is played once it is loaded', { timeout: 120000 }, async (t) => {
  const page = await openAutoplay(t, '/0');
  await page.evaluate(TAKE_OUT);
  await page.evaluate(`(() => {
    const wait = window.setTimeout;
    window.setTimeout = (run, ms, ...rest) => wait(run, ms / 10, ...rest);
    return true;
  })()`);
  await page.evaluate('Reveal.slide(1)');
  await sleep(6200);
  await page.evaluate(LOAD_LATE);
  await page.waitFor('late.playing && late.time > 0.2');
  assert.deepEqual(page.errors, []);
});

test('a viewer with data-autoplay whose scene is loaded in the overview is played only once its slide is shown from it', { timeout: 120000 }, async (t) => {
  const page = await openAutoplay(t, '/0');
  await page.evaluate(TAKE_OUT);
  await page.evaluate('Reveal.slide(1)');
  await sleep(200);
  await page.evaluate('Reveal.toggleOverview(true)');
  await page.evaluate(LOAD_LATE);
  await sleep(500);
  await until(page, 'late', HELD);
  await page.evaluate('Reveal.toggleOverview(false)');
  await page.waitFor('late.playing && late.time > 0.2');
  assert.deepEqual(page.errors, []);
});

test('a viewer with data-autoplay whose scene is loaded after its slide is left is not played', { timeout: 120000 }, async (t) => {
  const page = await openAutoplay(t, '/0');
  await page.evaluate(TAKE_OUT);
  await page.evaluate('Reveal.slide(1)');
  await sleep(5300);
  await page.evaluate('Reveal.slide(2)');
  await sleep(600);
  await page.evaluate(LOAD_LATE);
  await sleep(500);
  await until(page, 'late', HELD);
  assert.deepEqual(page.errors, []);
});

test('a slide that is left, shown, and left again within one fade is rewound only at the end of the last fade', { timeout: 120000 }, async (t) => {
  const page = await openAutoplay(t, '/1');
  await page.waitFor('auto.playing && auto.time > 0.2');
  const waited = await page.evaluate(`new Promise((done) => {
    const seek = auto.seek.bind(auto);
    const wait = (ms) => new Promise((next) => setTimeout(next, ms));
    (async () => {
      Reveal.slide(2);
      await wait(200);
      Reveal.slide(1);
      await wait(200);
      auto.seek = (time) => {
        done(performance.now() - left);
        seek(time);
      };
      const left = performance.now();
      Reveal.slide(2);
    })();
  })`);
  assert.ok(waited >= 400, `the scene is rewound ${waited} ms after its slide is left, during its fade of 400 ms`);
  assert.deepEqual(page.errors, []);
});

const SERVED = readFileSync(AUTOPLAY, 'utf8').replaceAll('../../theme/', 'theme/');
const PICTURE = readFileSync('brand/favicon-32x32.png');

const FRAME = `document.getElementById('present').contentWindow`;
async function present(t, deck, { slow = {}, files } = {}) {
  const talk = await managed(t, deck, { files, before: (path) => slow[path]?.() });
  const page = await visit(t, talk.show, '/0');
  await page.evaluate(`(document.body.append(Object.assign(document.createElement('iframe'), { id: 'present', style: 'position: fixed; inset: 0; width: 100%; height: 100%; z-index: 99', src: location.pathname + '?from-editor#/1' })), true)`);
  await page.waitFor(`${FRAME}.document.body?.hasAttribute('data-unfinished')`, 30000);
  return page;
}

async function visit(t, url, hash) {
  const own = await launch({ offline: false });
  t.after(() => own.close());
  const page = await own.newPage({ motion: true });
  await page.goto(`${url}#${hash}`);
  await page.waitFor('window.Reveal?.isReady?.()', 30000);
  return page;
}

test('a viewer with data-autoplay is at the start of its scene when the cover of Present is taken away', { timeout: 120000 }, async (t) => {
  let release;
  const released = new Promise((done) => (release = done));
  t.after(() => release());
  const deck = SERVED.replace('<tycho-viewer theme="dark" id="auto"', '<div class="figure-box"><img src="figures/slow.png" alt="A slow picture"></div>\n      $&');
  const page = await present(t, deck, { files: { 'figures/slow.png': PICTURE }, slow: { 'figures/slow.png': () => released } });
  await page.evaluate(`(() => {
    const body = ${FRAME}.document.body;
    new MutationObserver(() => { window.__uncovered ??= ${FRAME}.auto.time; }).observe(body, { attributes: true, attributeFilter: ['data-unfinished'] });
    return true;
  })()`);
  await page.waitFor(`${FRAME}.auto?.time > 0.4 || window.__uncovered !== undefined`, 30000);
  release();
  await page.waitFor('window.__uncovered !== undefined', 30000);
  const time = await page.evaluate('window.__uncovered');
  assert.ok(time < 0.2, `the scene is at ${time} s`);
  await page.waitFor(`${FRAME}.auto.playing && ${FRAME}.auto.time > 0.2`);
  assert.deepEqual(page.errors, []);
});

test('a viewer with data-autoplay is not rewound after the cover of Present is taken away while another scene of its slide is not loaded', { timeout: 120000 }, async (t) => {
  const deck = SERVED.replace('<tycho-viewer theme="dark" id="auto"', '<tycho-viewer theme="dark" id="slow" data-autoplay></tycho-viewer>\n      $&');
  const page = await present(t, deck, { slow: { 'theme/beeson.js': () => sleep(1000) } });
  await page.evaluate(`(() => {
    const frame = ${FRAME};
    window.__times = [];
    const look = () => {
      if (!frame.document.body.hasAttribute('data-unfinished')) window.__times.push(frame.auto.time);
      requestAnimationFrame(look);
    };
    look();
    return true;
  })()`);
  await page.waitFor('window.__times.length > 0', 30000);
  await sleep(3000);
  const times = await page.evaluate('window.__times');
  assert.ok(times.at(-1) > 1, `the scene is at ${times.at(-1)} s`);
  assert.deepEqual(times.filter((time, i) => time < times[i - 1]), []);
  assert.deepEqual(page.errors, []);
});

test('a kiosk viewer whose slide is changed in the live show before its step is kept at the start of its scene', { timeout: 120000 }, async (t) => {
  const talk = await managed(t, SERVED);
  const page = await visit(t, talk.show, '/3');
  await page.waitFor('window.faded?.state', 30000);
  await until(page, 'faded', HELD);
  await asked(() => talk.asked.includes('.session/live'), 'the live show to ask for changes');
  await page.evaluate('(window.__old = faded, true)');
  writeFileSync(talk.file, talk.read().replace('started with its step', 'started with its own step'));
  await page.waitFor(`!!document.querySelector('.beeson-live-pill.pending') || document.getElementById('faded') !== window.__old`, 30000);
  await page.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'u', bubbles: true }))`);
  await page.waitFor(`document.getElementById('faded') !== window.__old && faded.state`, 10000);
  await sleep(500);
  await until(page, 'faded', HELD);
  await page.evaluate('Reveal.next()');
  await page.waitFor('faded.playing && faded.time > 0.2');
  assert.deepEqual(page.errors, []);
});

test('a viewer with data-autoplay is played from its start once a change of its slide is applied in the live show', { timeout: 120000 }, async (t) => {
  const talk = await managed(t, SERVED);
  const page = await visit(t, talk.show, '/1');
  await page.waitFor('window.auto?.playing && auto.time > 0.2', 30000);
  await asked(() => talk.asked.includes('.session/live'), 'the live show to ask for changes');
  await page.evaluate('(window.__old = auto, true)');
  writeFileSync(talk.file, talk.read().replace('A later step.', 'Another step of the slide.'));
  await page.waitFor(`!!document.querySelector('.beeson-live-pill.pending') || document.getElementById('auto') !== window.__old`, 30000);
  await page.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'u', bubbles: true }))`);
  await page.waitFor(`document.getElementById('auto') !== window.__old && auto.playing && auto.time > 0.2`, 10000);
  assert.deepEqual(page.errors, []);
});
