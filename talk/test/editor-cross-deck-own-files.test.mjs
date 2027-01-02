import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { B, DIR, FIRST_B, QUERY, copySlide, errors, openDeck, pasteSlides, pasted, status } from './helpers/cross-deck.mjs';

const C = `${DIR}/c/index.html`;
const OWN = 'A slide of deck C drawn by its own files';
const PLAIN = 'A slide of deck C in the theme alone';

let browser;
let server;
before(async () => {
  browser = await launch({ offline: false });
  server = await serve('.');
});
after(async () => {
  await browser?.close();
  server?.close();
});

test('a slide styled by a stylesheet of its deck names the files of that deck that the other deck does not load', async (t) => {
  const c = await openDeck(browser, `${server.origin}/${C}?${QUERY}`, C);
  t.after(() => c.close());
  const own = await copySlide(c, OWN);
  const plain = await copySlide(c, PLAIN);
  const b = await openDeck(browser, `${server.origin}/${B}?${QUERY}`, B);
  t.after(() => b.close());

  await pasteSlides(b, FIRST_B, plain);
  await pasted(b);
  assert.doesNotMatch((await status(b)).message ?? '', /styled by/);

  await pasteSlides(b, FIRST_B, own);
  await pasted(b);
  const { message } = await status(b);
  assert.ok(message?.includes('The class orbit-frame of what you pasted is styled by talk.css of the deck that you copied from, which this deck does not load, nor its script talk.js.'), message);
  assert.deepEqual(errors(b), []);
});

test('a slide pasted into a deck that loads the same files names none of them', async (t) => {
  const c = await openDeck(browser, `${server.origin}/${C}?${QUERY}`, C);
  t.after(() => c.close());
  const own = (await copySlide(c, OWN)).replace(/"deck":"[^"]*"/, `"deck":"${server.origin}/${DIR}/c/other.html"`);
  await pasteSlides(c, PLAIN, own);
  await pasted(c);
  assert.doesNotMatch((await status(c)).message ?? '', /styled by/);
});
