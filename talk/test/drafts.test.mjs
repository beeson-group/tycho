import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { deckSettled, deckUrl, launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { textProblems, themeClasses } from '../src/editor/model/scope.ts';
import { byteExact, clickText, frames, press, saveAndReopen, type } from './helpers/editor.mjs';

const DECK = 'test/pages/drafts.html';
const SOURCE = readFileSync(DECK, 'utf8');
const THEME = new Set(themeClasses(readFileSync('theme/beeson.css', 'utf8')));
const DRAFT_SLIDE = '    <section data-draft>\n      <h2>A   draft\n        slide</h2>\n      <p id="drafted">Words to change.</p>\n    </section>\n';
const HIDDEN_DRAFT = '    <section data-visibility="hidden" data-draft>\n      <h2>A hidden draft</h2>\n    </section>\n';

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

const js = (v) => JSON.stringify(v);

async function open(t) {
  const page = await browser.newPage({ width: 1440, height: 900 });
  t.after(() => page.close());
  await page.goto(`${server.origin}/${DECK}?edit&still&theme=dark&edit-platform=mac`);
  await page.waitFor(deckSettled);
  await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
  page.source = SOURCE;
  await page.evaluate('localStorage.clear()');
  assert.deepEqual((await page.evaluate(`window.BeesonEditor.open(${js(SOURCE)})`)).problems, []);
  await frames(page);
  return page;
}

test('a draft slide keeps its markup when another element is edited and the deck is saved, and still shows in the show', async (t) => {
  const page = await open(t);
  const at = await page.evaluate(`(() => { const r = document.querySelector('#finished').getBoundingClientRect(); return { x: r.left + 40, y: r.top + r.height / 2 }; })()`);
  await clickText(page, at);
  await press(page, 'End');
  await type(page, ' Edited');
  await page.waitFor(`window.BeesonEditor.render().includes('Its words. Edited')`);
  await byteExact(page, [['Its words.', 'Its words. Edited']]);
  const { text } = await saveAndReopen(page, 'kept-draft.html');
  assert.equal(text, SOURCE.replace('Its words.', 'Its words. Edited'));
  assert.ok(text.includes(DRAFT_SLIDE));
  assert.ok(text.includes(HIDDEN_DRAFT));
  assert.deepEqual(textProblems(text, THEME), textProblems(SOURCE, THEME));
  assert.deepEqual(page.errors, []);

  const shown = await browser.newPage();
  t.after(() => shown.close());
  await shown.goto(deckUrl(DECK, 'still'));
  await shown.waitFor(deckSettled);
  assert.equal(await shown.evaluate('Reveal.getTotalSlides()'), 3);
  await shown.evaluate('Reveal.slide(1)');
  assert.equal(await shown.evaluate(`Reveal.getCurrentSlide().hasAttribute('data-draft')`), true);
  assert.deepEqual(shown.errors, []);
});
