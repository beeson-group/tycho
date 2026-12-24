import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { clean, open, TALK } from './helpers/client.mjs';
import { copySlide, pasteSlides, pasted } from './helpers/cross-deck.mjs';
import { managed } from './helpers/managed.mjs';
import { until } from './helpers/session.mjs';

const VIEWER = readFileSync('index.html', 'utf8').match(/<tycho-viewer[^]*?<\/tycho-viewer>/)[0];
const TYCHO = '<script src="theme/vendor/tycho/tycho.js"></script>\n</head>';
const DECK = TALK.replace('</head>', TYCHO).replace('  <p>Second slide</p>', () => `  ${VIEWER}`);
const EMPTY = TALK.replace('</head>', TYCHO);
const DISPLAYED = `[...document.querySelectorAll('tycho-viewer')].every((v) => v.state && v.shadowRoot.querySelector('canvas'))`;
const EMBEDDED = `document.querySelectorAll('script[data-tycho]').length`;

const named = (asked) => asked.filter((path) => path.startsWith('@file/'));

test('a scene of the web app is displayed from its files, a copy of it is whole in another talk, and a later visit sends no file', { timeout: 180_000 }, async (t) => {
  const [a, b] = [await managed(t, DECK), await managed(t, EMPTY)];
  const browser = await launch({ offline: false });
  t.after(() => browser.close());

  const pageA = await open(browser, a.edit);
  assert.equal(await pageA.evaluate(EMBEDDED), 0);
  await pageA.waitFor(DISPLAYED, 30_000);
  assert.equal(new Set(named(a.asked)).size, 2);
  const copy = await copySlide(pageA, 'Two');
  assert.ok(copy.includes(VIEWER), 'the copy has the whole scene');
  clean(pageA);

  const pageB = await open(browser, b.edit);
  await pasteSlides(pageB, 'One', copy);
  await pasted(pageB, 60_000);
  await until(() => readFileSync(b.file, 'utf8').includes(VIEWER), 'the whole scene in index.html of the other talk');
  await pageB.waitFor(`document.querySelector('tycho-viewer') && ${DISPLAYED}`, 30_000);
  await pageA.close();
  const asked = named(a.asked).length;
  const later = await open(browser, a.edit);
  await later.waitFor(DISPLAYED, 30_000);
  assert.equal(named(a.asked).length, asked, 'the files are kept by the browser');
  clean(later);
  assert.equal(readFileSync(a.file, 'utf8'), DECK);
});

test('a scene behind a show link is displayed on a phone from its files', { timeout: 120_000 }, async (t) => {
  const a = await managed(t, DECK);
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const page = await browser.newPage({ width: 390, height: 844, mobile: true });
  await page.goto(`${a.show}#/1`);
  await page.waitFor(`document.querySelector('tycho-viewer') && ${DISPLAYED}`, 30_000);
  assert.equal(await page.evaluate(EMBEDDED), 0);
  assert.equal(new Set(named(a.asked)).size, 2);
  clean(page);
});
