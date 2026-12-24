import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { clean, TALK } from './helpers/client.mjs';
import { managed } from './helpers/managed.mjs';
import { until } from './helpers/session.mjs';

const PNG = readFileSync('brand/favicon-32x32.png');
const SCRIPT = 'Beeson.trajectories({ families: [{ points: [[0, 0], [1, 1], [2, 0]] }] });';
const HEAD = '<script src="theme/mathjax-config.js"></script>\n<script src="theme/vendor/mathjax/tex-svg.js"></script>\n</head>';
const slide = (title, body) => `<section>\n  <h2>${title}</h2>\n  ${body}\n</section>\n\n`;
const DECK = TALK.replace('</head>', HEAD)
  .replace('<p>First slide</p>', '<img src="figures/one.png" alt="One">')
  .replace('</section>\n\n</div>', `</section>\n\n${slide('Three', '<img src="figures/three.png" alt="Three">\n  <p>A square \\(x^2\\)</p>')}${slide('Four', '<div class="backdrop" data-trajectories="src/backdrops/large.js"></div>')}</div>`);
const FILES = { 'figures/one.png': PNG, 'figures/three.png': PNG, 'src/backdrops/large.js': SCRIPT };
const LATER = ['figures/three.png', 'src/backdrops/large.js'];
const shown = (name) => `[...Reveal.getCurrentSlide().querySelectorAll('img')].some((i) => i.src.includes('${name}') && i.complete && i.naturalWidth)`;

for (const [name, size] of [
  ['a phone', { width: 390, height: 844, mobile: true }],
  ['a desktop', { width: 1280, height: 800 }],
]) {
  test(`the slide of a show link is shown on ${name} before the files of the other slides are requested`, { timeout: 120_000 }, async (t) => {
    let release;
    const released = new Promise((done) => (release = done));
    t.after(() => release());
    const site = await managed(t, DECK, { files: FILES, before: (path) => (path === 'figures/one.png' ? released : null) });
    const browser = await launch({ offline: false });
    t.after(() => browser.close());
    const page = await browser.newPage(size);
    void page.goto(site.show);
    await page.waitFor('window.Reveal?.isReady?.()', 30_000);
    await until(() => site.asked.includes('figures/one.png'), 'the figure of the first slide to be requested');
    assert.deepEqual(site.asked.filter((path) => LATER.includes(path)), []);
    release();
    await page.waitFor(shown('one'), 30_000);
    await until(() => LATER.every((path) => site.asked.includes(path)), 'the files of the other slides to be requested');
    await page.evaluate('(Reveal.slide(2), true)');
    await page.waitFor(`${shown('three')} && !!Reveal.getCurrentSlide().querySelector('mjx-container')`, 30_000);
    assert.equal(await page.evaluate(`document.querySelectorAll('[data-defer-src]').length`), 0);
    clean(page);

    const straight = await browser.newPage(size);
    await straight.goto(`${site.show}#/2`);
    await straight.waitFor(`${shown('three')} && !!Reveal.getCurrentSlide().querySelector('mjx-container')`, 30_000);
    clean(straight);
  });
}

test('a later visit of a show link asks for no file of the theme again', { timeout: 120_000 }, async (t) => {
  const site = await managed(t, DECK, { files: FILES });
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const visit = async () => {
    const page = await browser.newPage({ width: 390, height: 844, mobile: true });
    await page.goto(site.show);
    await page.waitFor(`${shown('one')} && !document.querySelector('[data-defer-src]') && !!window.MathJax?.startup?.document`, 30_000);
    clean(page);
    await page.close();
    return site.asked.splice(0).filter((path) => /^(@[^/]+\/)?theme\/.*\.(js|css)$/.test(path));
  };
  assert.ok((await visit()).length > 5);
  assert.deepEqual(await visit(), []);
});

test('code behind a show link is highlighted, and its speaker view is there', { timeout: 120_000 }, async (t) => {
  const plugins = '<script src="theme/vendor/reveal/notes.js"></script>\n<script src="theme/vendor/reveal/highlight.js"></script>\n<script src="theme/beeson.js"></script>';
  const deck = TALK.replace('<script src="theme/beeson.js"></script>', plugins).replace('<p>Second slide</p>', '<pre><code class="language-js">const a = 1;</code></pre>');
  const site = await managed(t, deck);
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const page = await browser.newPage({ width: 1280, height: 800 });
  await page.goto(site.show);
  await page.waitFor(`!!document.querySelector('pre code .hljs-keyword')`, 15_000);
  assert.equal(await page.evaluate(`Reveal.hasPlugin('notes')`), true);
  clean(page);
});

const EARLY = TALK.replace('</head>', HEAD).replace(
  '</section>\n\n</div>',
  `</section>\n\n${slide('Three', `<p>The square \\(\\displaystyle\\sum_{k=1}^{n} \\frac{x_k^2}{2}\\) of a number</p>
  <img src="figures/loose.png" alt="A loose figure" style="width: 400px">
  <p>Words below it</p>
  <div class="figure-box"><img src="figures/three.png" alt="Three"></div>
  <div class="backdrop" data-trajectories="src/backdrops/large.js"></div>`)}</div>`,
);
const RECORD = `(() => {
  const seen = window.__seen = new Map();
  const parts = () => [...Reveal.getCurrentSlide().children, ...document.querySelectorAll('.reveal .slide-number, .reveal .progress, .beeson-live-pill, .theme-switch')];
  const look = () => {
    for (const el of parts()) {
      if (!el.checkVisibility({ visibilityProperty: true }) || (el.localName === 'img' && !el.complete)) continue;
      const { x, y, width, height } = el.getBoundingClientRect();
      const name = [el.localName, el.className?.toString().replace(/ (hovered|active)/g, ''), [...el.parentElement.children].indexOf(el)].join(' ');
      if (!seen.has(name)) seen.set(name, new Set());
      seen.get(name).add([x, y, width, height].map((v) => v.toFixed(1)).join(' '));
    }
    requestAnimationFrame(look);
  };
  Reveal.setState({ indexh: 2, indexv: 0, paused: false, overview: false });
  look();
  return true;
})()`;

for (const [name, size] of [
  ['a phone', { width: 390, height: 844, mobile: true }],
  ['a desktop', { width: 1280, height: 800 }],
]) {
  test(`a viewer on ${name} who is sent to a slide that is not loaded yet gets all of it, and nothing on the page moves`, { timeout: 120_000 }, async (t) => {
    const gates = Object.fromEntries(['tex-svg.js', 'loose.png', 'three.png', 'large.js'].map((file) => [file, Promise.withResolvers()]));
    t.after(() => Object.values(gates).forEach((gate) => gate.resolve()));
    const files = { 'figures/loose.png': PNG, 'figures/three.png': PNG, 'src/backdrops/large.js': SCRIPT };
    const site = await managed(t, EARLY, { files, before: (path) => gates[path.split('/').at(-1)]?.promise });
    const browser = await launch({ offline: false });
    t.after(() => browser.close());
    const page = await browser.newPage(size);
    void page.goto(site.show);
    await page.waitFor(`window.Reveal?.isReady?.() && !!document.querySelector('.beeson-live-pill')`, 30_000);
    await until(() => site.asked.some((path) => path.endsWith('tex-svg.js')), 'the rest of the talk to be requested');
    await page.evaluate(RECORD);
    await until(() => Object.keys(files).every((path) => site.asked.includes(path)), 'the files of the slide to be requested while MathJax is loaded', 10_000);
    const frames = () => page.evaluate('new Promise((done) => setTimeout(() => done(true), 300))');
    for (const file of ['three.png', 'tex-svg.js', 'large.js', 'loose.png']) {
      await frames();
      gates[file].resolve();
    }
    await page.waitFor(`!!Reveal.getCurrentSlide().querySelector('mjx-container') && ${shown('three')} && ${shown('loose')}`, 30_000);
    await page.waitFor(`Beeson.backdrops.some((b) => Reveal.getCurrentSlide().contains(b.el))`, 30_000);
    await page.waitFor(`Reveal.getCurrentSlide().querySelector('h2').checkVisibility({ visibilityProperty: true })`, 10_000);
    await page.waitFor(`!document.querySelector('[data-defer-src]')`, 30_000);
    await frames();
    const seen = await page.evaluate('[...window.__seen].map(([name, places]) => [name, [...places]])');
    assert.ok(seen.length >= 6, JSON.stringify(seen));
    assert.deepEqual(seen.filter(([, places]) => places.length > 1), []);
    clean(page);
  });
}
