import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { deckSettled, launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { byteExact, saveAndReopen, typeKeys } from './helpers/editor.mjs';

const LAYOUTS = 'test/pages/editor-layouts.html';
const PARAGRAPH = '<p>A paragraph with <strong>bold</strong>, <em>italic</em>, <code>code</code>, and \\(x^2\\) inline.</p>';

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

for (const platform of ['other']) {
  test(`a number raised with ^ keeps the space typed after it out of the sup, and the typing goes on at the caret on ${platform}`, async () => {
    const page = await browser.newPage();
    await page.goto(`${server.origin}/${LAYOUTS}?edit&still&edit-platform=${platform}`);
    await page.waitFor(deckSettled);
    await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
    page.source = readFileSync(LAYOUTS, 'utf8');
    const status = await page.evaluate(`window.BeesonEditor.open(${JSON.stringify(page.source)})`);
    assert.deepEqual(status.problems, []);
    await page.evaluate('Reveal.slide(2)');
    const placed = await page.evaluate(`(() => {
      const p = [...document.querySelectorAll('.reveal section.present > p')].find((e) => e.textContent.startsWith('A paragraph with'));
      if (!p) return false;
      p.closest('[contenteditable="true"]').focus();
      const r = document.createRange();
      r.setStart(p.firstChild, 'A paragraph'.length);
      r.collapse(true);
      getSelection().removeAllRanges();
      getSelection().addRange(r);
      return true;
    })()`);
    assert.ok(placed, 'the paragraph of the slide is not found');
    await typeKeys(page, '^2');
    await page.waitFor(`window.BeesonEditor.render().includes('A paragraph<sup>2</sup> with')`);
    for (const key of [' ', 'a', 'n', 'd']) {
      const before = await page.evaluate('window.BeesonEditor.render().length');
      await typeKeys(page, key);
      await page.waitFor(`window.BeesonEditor.render().length > ${before}`);
    }
    const edits = [[PARAGRAPH, PARAGRAPH.replace('A paragraph with', 'A paragraph<sup>2</sup> and with')]];
    await byteExact(page, edits);
    const gaps = await page.evaluate(`(() => {
      const sup = document.querySelector('.reveal section.present > p sup');
      const text = sup.nextSibling;
      const box = (a, b) => { const r = document.createRange(); r.setStart(text, a); r.setEnd(text, b); return r.getBoundingClientRect(); };
      return { data: text.data.slice(0, 9), after: box(0, 1).width, between: box(4, 5).width };
    })()`);
    assert.equal(gaps.data, ' and with', 'the space after the sup is not a plain space');
    assert.ok(Math.abs(gaps.after - gaps.between) < 0.5, `the space after the number is ${gaps.after} px wide, and the space after "and" ${gaps.between} px`);
    await page.evaluate('Promise.resolve(window.BeesonEditor.undo()).then(() => true)');
    await page.evaluate('Promise.resolve(window.BeesonEditor.redo()).then(() => true)');
    await byteExact(page, edits);
    const { text } = await saveAndReopen(page, `superscript-${platform}.html`);
    page.source = text;
    await byteExact(page);
    assert.deepEqual(page.errors, []);
    await page.close();
  });
}
