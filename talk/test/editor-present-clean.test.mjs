import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { launch as launchDriver } from '../scripts/webdriver.mjs';
import { COVER_LIMIT } from '../src/cover-limit.ts';
import { TALK } from './helpers/client.mjs';
import { press } from './helpers/editor.mjs';
import { managed } from './helpers/managed.mjs';
import { decodePng } from './helpers/png.mjs';
import { until } from './helpers/session.mjs';

const PNG = readFileSync('brand/favicon-192x192.png');
const svg = (fill) => `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><rect width="200" height="100" fill="${fill}"/></svg>`;
const FIGURE = { hash: 'a', width: 200, height: 100, scale: 1, parts: [], inputs: [], dark: svg('#7fb2ff'), light: svg('#1d4f9c') };
const FILES = {
  'figures/three.png': PNG,
  'figures/logo.png': PNG,
  'figures/poster.png': PNG,
  'figures/behind.png': PNG,
  'src/backdrops/large.js': 'Beeson.trajectories({ families: [{ points: [[0, 0], [1, 1], [2, 0]] }] });',
  'tikz/one.js': `(window.beesonFigures ??= {}).one = ${JSON.stringify(FIGURE)};`,
};
const slide = (title, body = '', attrs = '') => `<section${attrs}>\n  <h2>${title}</h2>\n  ${body}\n</section>\n\n`;
const START = slide('Three', `<p>A square \\(x^2 + y^2\\)</p>
  <img src="figures/three.png" alt="Three" style="width: 200px">
  <div class="tikz" data-figure="one"></div>
  <video poster="figures/poster.png" muted style="width: 200px; height: 200px"></video>
  <p style="width: 200px; height: 100px; background: url(figures/behind.png)">Behind</p>
  <div class="backdrop" data-trajectories="src/backdrops/large.js"></div>`);
const HEAD = '<script src="theme/mathjax-config.js"></script>\n<script src="theme/vendor/mathjax/tex-svg.js"></script>\n</head>';
const deckOf = (start, after = slide('Four')) => TALK.replace('</head>', HEAD).replace('<body>', '<body data-logo="figures/logo.png">').replace('</section>\n\n</div>', `</section>\n\n${start}${after}</div>`);
const DECK = deckOf(START);

const PARTS = {
  'the style sheets': /beeson\.css$/,
  'the scripts of the deck': /beeson\.js$/,
  'the fonts': /\.woff2$/,
  'the formulas': /tex-svg\.js$/,
  'an image': /three\.png$/,
  'a TikZ figure': /one\.js$/,
  'the poster of a video': /poster\.png$/,
  'an image behind words': /behind\.png$/,
  'the logo': /logo\.png$/,
  'a backdrop': /large\.js$/,
};
const PLAIN = { dark: [5, 5, 5], light: [250, 248, 243] };
const SHOW = `document.querySelector('.beeson-edit-show iframe')?.contentWindow`;
const PRESENT = `void window.BeesonEditor.exec('file.present')`;
const FINISHED = `!!document.querySelector('.beeson-edit-show iframe.finished') && !${SHOW}.document.body.getAnimations().length`;
const COVERED = `!document.querySelector('.beeson-edit-show iframe.finished')`;
const GONE = `!document.querySelector('.beeson-edit-show')`;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

const geckodriver = !!process.env.GECKOWEBDRIVER || !spawnSync('geckodriver', ['--version']).error;
const SKIP = {
  chrome: false,
  firefox: !geckodriver && 'geckodriver is not installed',
  safari: !process.env.SAFARI && 'Safari opens a window, hence it is tested only with SAFARI=1',
};

async function site(t, deck = DECK) {
  let held = null;
  let gate = Promise.withResolvers();
  t.after(() => gate.resolve());
  const site = await managed(t, deck, { files: FILES, cached: false, before: (path) => (held?.test(path) ? gate.promise : null) });
  return {
    ...site,
    hold(part) {
      held = part;
      gate = Promise.withResolvers();
      site.asked.length = 0;
      return () => gate.resolve();
    },
    askedFor: (part, wait = 20_000) => until(() => site.asked.some((path) => part.test(path)), `${part} to be requested`, wait),
  };
}

async function editor(browser, url, theme = 'dark', size = { width: 960, height: 600 }) {
  const page = await browser.newPage(size);
  await page.send?.('Network.enable');
  await page.send?.('Network.setCacheDisabled', { cacheDisabled: true });
  await page.goto(`${url}&theme=${theme}`);
  await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)', 60_000);
  await page.waitFor(`!!document.querySelector('.reveal .slides mjx-container')`, 30_000);
  await page.evaluate('(Reveal.slide(2), true)');
  return page;
}

function film(page) {
  const frames = [];
  let on = true;
  const running = (async () => {
    if (!page.next) {
      while (on) frames.push(await page.screenshot());
      return;
    }
    let heard = page.next('Page.screencastFrame', 2000);
    await page.send('Page.startScreencast', { format: 'png', everyNthFrame: 1 });
    while (on) {
      const frame = await heard.catch(() => null);
      heard = page.next('Page.screencastFrame', 2000);
      if (!frame) continue;
      frames.push(Buffer.from(frame.data, 'base64'));
      await page.send('Page.screencastFrameAck', { sessionId: frame.sessionId });
    }
    heard.catch(() => {});
    await page.send('Page.stopScreencast');
  })();
  return {
    frames,
    stop() {
      on = false;
      return running;
    },
  };
}

const WINDOW_EDGE = 64;

function strangest(png, [r, g, b], edge = 0) {
  const { width, height, channels, px } = decodePng(png);
  const atEdge = (x, y) => Math.min(x, width - 1 - x, y, height - 1 - y) < edge;
  let most = { by: 0 };
  for (let i = 0; i < px.length; i += channels) {
    const by = Math.max(Math.abs(px[i] - r), Math.abs(px[i + 1] - g), Math.abs(px[i + 2] - b));
    if (by <= most.by) continue;
    const [x, y] = [(i / channels) % width, Math.floor(i / channels / width)];
    if (!atEdge(x, y)) most = { by, x, y, color: [px[i], px[i + 1], px[i + 2]] };
  }
  return most;
}

for (const name of ['chrome', 'firefox', 'safari']) {
  for (const theme of ['dark', 'light']) {
    test(`only the ${theme} background is displayed in ${name} until the first slide is finished`, { skip: SKIP[name], timeout: 300_000 }, async (t) => {
      const talk = await site(t);
      const browser = name === 'chrome' ? await launch({ offline: false }) : await launchDriver(name);
      t.after(() => browser.close());
      const page = await editor(browser, talk.edit, theme);
      const wrong = [];
      for (const [what, part] of Object.entries(PARTS)) {
        const release = talk.hold(part);
        await page.evaluate(PRESENT);
        const first = await page.screenshot();
        const shown = film(page);
        const asked = await talk.askedFor(part, 3000).then(() => true, () => false);
        if (!asked && (name === 'chrome' || what === 'the style sheets')) wrong.push(`${what}: not requested`);
        await sleep(400);
        await until(() => shown.frames.length > 0, 'a frame of the show');
        const seen = [first, ...shown.frames];
        release();
        await page.waitFor(FINISHED, 8000).catch((e) => wrong.push(`${what}: ${e.message.split('\n')[0]}`));
        await shown.stop();
        for (const [i, frame] of asked ? seen.entries() : []) {
          const { by, ...at } = strangest(frame, PLAIN[theme], name === 'safari' ? WINDOW_EDGE : 0);
          if (by > 2) wrong.push(`${what}: frame ${i} of ${seen.length} displays ${JSON.stringify(at)}`);
        }
        const last = strangest(await page.screenshot(), PLAIN[theme]);
        if (last.by < 100) wrong.push(`${what}: the finished slide is not displayed`);
        await page.evaluate(`(${SHOW}.document.dispatchEvent(new (${SHOW}.KeyboardEvent)('keydown', { key: 'Escape', keyCode: 27, bubbles: true })), true)`);
        await page.waitFor(GONE);
      }
      assert.deepEqual(wrong, []);
    });
  }
}

const shot = async (page) => strangest(await page.screenshot(), PLAIN.dark).by;
const at = (page) => page.evaluate(`${SHOW}.Reveal.getIndices().h`);
const heading = (page) => page.evaluate(`Reveal.getCurrentSlide().querySelector('h2').textContent`);
async function chrome(t, options, deck) {
  const talk = await site(t, deck);
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  return { talk, browser, page: await editor(browser, talk.edit, 'dark', { width: 960, height: 600, ...options }) };
}

test('the finished slide fades in, and is displayed at once with reduced motion', { timeout: 120_000 }, async (t) => {
  const { talk, page } = await chrome(t, { motion: true });
  for (const [reduced, fades] of [['no-preference', [[400, ['0', '1']]]], ['reduce', []]]) {
    await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: reduced }] });
    talk.hold(null);
    await page.evaluate(`window.__fades = null, window.addEventListener('message', ({ data }) => {
      if (typeof data !== 'string' || !data.includes('"finished"')) return;
      window.__fades = ${SHOW}.document.body.getAnimations().map(({ effect }) => [effect.getTiming().duration, effect.getKeyframes().map((k) => k.opacity)]);
    }, true)`);
    await page.evaluate(PRESENT);
    await page.waitFor(FINISHED, 20_000);
    assert.deepEqual(await page.evaluate('window.__fades'), fades, reduced);
    await press(page, 'Escape');
    await page.waitFor(GONE);
  }
  assert.deepEqual(page.errors, []);
});

test('the slide is displayed after five seconds when a file is never answered, and Escape ends the show', { timeout: 120_000 }, async (t) => {
  const { talk, page } = await chrome(t);
  for (const part of ['an image', 'the formulas', 'the scripts of the deck']) {
    talk.hold(PARTS[part]);
    await page.evaluate('(Reveal.slide(2), true)');
    await page.evaluate(`window.__waited = new Promise((done) => {
      const start = performance.now();
      const observer = new MutationObserver(() => {
        if (!${COVERED}) done(performance.now() - start), observer.disconnect();
      });
      observer.observe(document.body, { subtree: true, childList: true, attributeFilter: ['class'] });
    }), true`);
    await page.evaluate(PRESENT);
    await page.waitFor(`!!${SHOW}`);
    await talk.askedFor(PARTS[part]);
    for (let seen = await shot(page); await page.evaluate(COVERED); seen = await shot(page)) assert.equal(seen, 0, part);
    assert.ok((await page.evaluate('window.__waited')) >= COVER_LIMIT, part);
    if (part !== 'the scripts of the deck') {
      await page.waitFor(`${SHOW}.Reveal.getCurrentSlide().querySelector('h2').checkVisibility({ opacityProperty: true, visibilityProperty: true }) && ${FINISHED}`, 2000);
      assert.ok((await shot(page)) > 100, part);
      await press(page, 'ArrowRight');
      await page.waitFor(`${SHOW}.Reveal.getIndices().h === 3`, 2000);
    }
    await press(page, 'Escape');
    await page.waitFor(GONE, 2000);
  }
});

test('Escape ends the show while it is loaded, and another key does not move it', { timeout: 120_000 }, async (t) => {
  const { talk, page } = await chrome(t);
  for (const part of ['the style sheets', 'the scripts of the deck', 'an image']) {
    talk.hold(PARTS[part]);
    await page.evaluate(PRESENT);
    await talk.askedFor(PARTS[part]);
    await press(page, 'Escape');
    await page.waitFor(GONE, 1000);
    assert.equal(await heading(page), 'Three');
  }
  const release = talk.hold(PARTS['an image']);
  await page.evaluate(PRESENT);
  await page.waitFor(`!!${SHOW}?.Reveal?.isReady?.()`);
  await press(page, 'ArrowRight');
  release();
  await page.waitFor(FINISHED);
  assert.equal(await at(page), 2);
  await press(page, 'ArrowRight');
  await page.waitFor(`${SHOW}.Reveal.getIndices().h === 3`, 2000);
  await press(page, 'Escape');
  await page.waitFor(GONE);
  assert.equal(await heading(page), 'Four');
  assert.deepEqual(page.errors, []);
});

test('a timed step begins once the slide is displayed', { timeout: 120_000 }, async (t) => {
  const { talk, page } = await chrome(t, {}, deckOf(slide('Three', '<p>\\(x\\)</p><img src="figures/three.png" alt="Three">', ' data-autoslide="600"')));
  const release = talk.hold(PARTS['an image']);
  await page.evaluate(PRESENT);
  await page.waitFor(`!!${SHOW}?.Reveal?.isReady?.()`);
  await sleep(1200);
  assert.equal(await at(page), 2);
  release();
  await page.waitFor(`!!document.querySelector('.beeson-edit-show iframe.finished')`);
  assert.equal(await at(page), 2);
  await page.waitFor(`${SHOW}.Reveal.getIndices().h === 3`, 3000);
});

const COVER = (win) => `[${win}.document.body.hasAttribute('data-unfinished'), ${win}.getComputedStyle(${win}.document.body).opacity]`;

test('the tab of the presenter view is covered until its slide is finished', { timeout: 120_000 }, async (t) => {
  const { talk, page } = await chrome(t);
  await page.evaluate(`(() => { const real = window.open; window.open = (...a) => (window.__tab = real.apply(window, a)); return true; })()`);
  const release = talk.hold(PARTS['an image']);
  await press(page, 'Alt+Enter');
  await page.waitFor(`!!window.__tab?.Reveal?.isReady?.()`, 20_000);
  await sleep(500);
  assert.deepEqual(await page.evaluate(COVER('window.__tab')), [true, '0']);
  release();
  await page.waitFor(`!window.__tab.document.body.hasAttribute('data-unfinished') && !window.__tab.document.body.getAnimations().length`);
  assert.deepEqual(await page.evaluate(COVER('window.__tab')), [false, '1']);
  await press(page, 'ArrowRight');
  await page.waitFor(`window.__tab.Reveal.getIndices().h === 3`, 5000);
  await press(page, 'Escape');
  await page.waitFor(`window.__tab.closed`);
  assert.deepEqual(page.errors, []);
});

test('a deck opened by itself and the slides of the speaker view are not covered', { timeout: 120_000 }, async (t) => {
  const { talk, browser } = await chrome(t);
  const page = await browser.newPage({ width: 960, height: 600 });
  const release = talk.hold(PARTS['a TikZ figure']);
  void page.goto(`${talk.show}#/2`);
  await page.waitFor('!!window.Reveal?.isReady?.()');
  assert.deepEqual(await page.evaluate(COVER('window')), [false, '1']);
  await page.waitFor(`Reveal.getCurrentSlide().querySelector('h2').checkVisibility({ visibilityProperty: true })`);
  assert.ok((await shot(page)) > 100);
  await page.evaluate(`(document.body.append(Object.assign(document.createElement('iframe'), { id: 'receiver', src: location.pathname + '?receiver&from-editor#/2' })), true)`);
  await page.waitFor(`!!document.getElementById('receiver').contentWindow.Reveal?.isReady?.()`);
  assert.deepEqual(await page.evaluate(COVER(`document.getElementById('receiver').contentWindow`)), [false, '1']);
  release();
});
