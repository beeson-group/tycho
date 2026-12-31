import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { launch } from '../../scripts/chrome.mjs';
import { dropper, stays } from './helpers/drop.mjs';
import { openTalk, rig, signIn, slide } from './helpers/history.mjs';

let browser;
before(async () => (browser = await launch({ offline: false })));
after(() => browser.close());

const TIME = { timeout: 180_000 };
const DECK = `document.querySelector('iframe').contentWindow`;
const inDeck = (selector, k = 0) => `${DECK}.document.querySelectorAll('${selector}')[${k}]`;
const VERSION = '.beeson-session-compare:not([hidden]) iframe';
const SHOW = '.beeson-edit-show iframe';

const centerOf = (page, ...frames) => page.evaluate(`(() => {
  const rects = [document.querySelector('iframe'), ${frames.join(', ')}].map((el) => el.getBoundingClientRect());
  const { width, height } = rects.at(-1);
  return { x: rects.reduce((sum, r) => sum + r.left, width / 2), y: rects.reduce((sum, r) => sum + r.top, height / 2) };
})()`);

test('a file dropped on the slides of an open version or on the slide show does nothing', TIME, async (t) => {
  const talk = await rig(t);
  writeFileSync(talk.file, talk.read().replace(slide(1), slide(1, 'Another Title')));
  const drop = dropper(t);
  const { page, run, until } = await openTalk(browser, talk);
  await run(`document.querySelector('.beeson-session-clock').click()`);
  const point = `[...document.querySelectorAll('.beeson-session-history .point')].find((e) => e.textContent.includes('First outline'))`;
  await until(`!!${point}`);
  await run(`${point}.click()`);
  await until(`(() => { const all = [...document.querySelectorAll('${VERSION}')]; return all.length === 2 && all.every((f) => f.contentWindow.Reveal?.isReady?.()); })()`, 30_000);
  for (const [k, what] of ['the slide of the version', 'the current slide beside it'].entries()) {
    const frame = inDeck(VERSION, k);
    await stays(page, drop, await centerOf(page, frame), what, { shown: `${frame}.contentWindow` });
  }
  await run(`[...document.querySelectorAll('.beeson-session-compare .actions button')].find((b) => b.textContent === 'Close').click()`);
  await run(`void window.BeesonEditor.exec('file.present')`);
  await until(`!!document.querySelector('${SHOW}.finished')`, 30_000);
  await stays(page, drop, await centerOf(page, inDeck(SHOW)), 'the slide show', { shown: `${inDeck(SHOW)}.contentWindow` });
});

test('a file dropped on the deck while it is loaded does nothing', TIME, async (t) => {
  const talk = await rig(t, { connected: false });
  const drop = dropper(t);
  const page = await browser.newPage({ width: 1280, height: 800 });
  const [name, value] = (await signIn(talk.app.url, 'Pia')).split('=');
  await page.send('Network.setCookie', { name, value, url: talk.app.url });
  await page.send('Fetch.enable', { patterns: [{ urlPattern: '*/theme/vendor/reveal/reveal.js*' }] });
  const held = page.next('Fetch.requestPaused', 60_000);
  await page.goto(talk.url);
  await held;
  await page.waitFor(`document.querySelector('iframe')?.contentDocument?.querySelectorAll('.reveal .slides > section').length > 11`, 30_000);
  assert.equal(await page.evaluate(`${DECK}.document.readyState + typeof ${DECK}.Beeson`), 'loadingundefined');
  await stays(page, drop, await centerOf(page), 'the deck', { shown: DECK });
  await page.send('Fetch.disable');
  await page.waitFor(`!!${DECK}.document.querySelector('.beeson-edit-menubar')`, 60_000);
});
