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
