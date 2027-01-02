import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { deckSettled, launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { click, frames, press, render, saveAndReopen, type } from './helpers/editor.mjs';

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

const typeset = (page) => page.evaluate('window.MathJax.startup.promise.then(() => true)');


async function settle(page) {
  await frames(page);
  await typeset(page);
  await frames(page);
}

const DECK = 'test-deck.html';

async function openDeck(t, platform) {
  const page = await browser.newPage({ width: 1600, height: 1000 });
  t.after(() => page.close());
  await page.goto(`${server.origin}/${DECK}?edit&still&edit-platform=${platform}`);
  await page.waitFor(deckSettled);
  await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
  page.source = readFileSync(DECK, 'utf8');
  assert.deepEqual((await page.evaluate(`window.BeesonEditor.open(${JSON.stringify(page.source)})`)).problems, []);
  const at = await page.evaluate(`[...document.querySelectorAll('.reveal .slides > section')].findIndex((s) => s.querySelector('.sec h2')?.textContent === 'Chapter one')`);
  assert.ok(at > 0, 'the section slide Chapter one is not found');
  await page.evaluate(`Reveal.slide(${at})`);
  await settle(page);
  return page;
}

const outlines = (page) => page.evaluate(`[...document.querySelectorAll('.reveal .outline')].map((l) => l.localName + ': ' + [...l.children].map((li) => li.textContent + (li.classList.contains('now') ? '*' : '')).join(' | '))`);

for (const platform of ['other']) {
  test(`a click on an item of a selected outline list renames its section, and every outline list follows (${platform})`, async (t) => {
    const page = await openDeck(t, platform);
    await click(page, 'section.present .outline li:nth-child(2)');
    await click(page, 'section.present .outline li:nth-child(2)');
    await page.waitFor(`document.activeElement?.matches('input.beeson-outline-field')`);
    assert.equal(await page.evaluate('document.activeElement.value'), 'Chapter two');
    await page.evaluate('document.activeElement.select()');
    await type(page, 'Chapter 2 & more');
    await press(page, 'Enter');
    await settle(page);
    const renamed = await render(page);
    assert.equal(renamed, page.source.replace('<h2>Chapter two</h2>', '<h2>Chapter 2 &amp; more</h2>'));
    assert.deepEqual(await outlines(page), ['ul: Chapter one* | Chapter 2 & more', 'ul: Chapter one | Chapter 2 & more*']);
    assert.equal(await page.evaluate(`document.querySelector('input.beeson-outline-field')`), null);

    await click(page, 'section.present .outline li:nth-child(1)');
    await page.waitFor(`document.activeElement?.matches('input.beeson-outline-field')`);
    await type(page, 'ignored');
    await press(page, 'Escape');
    await settle(page);
    assert.equal(await render(page), renamed);

    await page.evaluate('window.BeesonEditor.undo()');
    await settle(page);
    assert.equal(await render(page), page.source);
    assert.deepEqual(await outlines(page), ['ul: Chapter one* | Chapter two', 'ul: Chapter one | Chapter two*']);
    assert.deepEqual(page.errors, []);
  });

}

const APPENDIX = 'test/pages/appendix-sections.html';

async function openAppendix(t, platform) {
  const page = await browser.newPage({ width: 1600, height: 1000 });
  t.after(() => page.close());
  await page.goto(`${server.origin}/${APPENDIX}?edit&still&edit-platform=${platform}`);
  await page.waitFor(deckSettled);
  await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
  page.source = readFileSync(APPENDIX, 'utf8');
  assert.deepEqual((await page.evaluate(`window.BeesonEditor.open(${JSON.stringify(page.source)})`)).problems, []);
  return page;
}

const letters = (page) => page.evaluate(`[...document.querySelectorAll('.reveal .slides > section.section h2')].map((h) => h.textContent + ' ' + (h.dataset.appendixLetter ?? '-'))`);
const showSlide = async (page, heading) => {
  const at = await page.evaluate(`[...document.querySelectorAll('.reveal .slides > section')].findIndex((s) => s.querySelector('h2')?.textContent === ${JSON.stringify(heading)})`);
  assert.ok(at > 0, `the slide ${heading} is not found`);
  await page.evaluate(`Reveal.slide(${at})`);
  await frames(page);
};
const thumbLetter = (heading) => `[...document.querySelectorAll('.beeson-edit-nav .row')].some((r) => [...r.querySelectorAll('*')].concat(r).some((el) => [...(el.shadowRoot?.querySelectorAll('section.section h2') ?? [])].some((h) => h.textContent === ${JSON.stringify(heading)} && h.dataset.appendixLetter === 'B')))`;
const PASTED = '<!--beeson--><section class="section"><div class="sec"><h2>Pasted part</h2></div></section>';

for (const platform of ['other']) {
  test(`the section slides of the appendix are lettered in the editor, the letters follow a paste, Hide Slide, and a move, and the label is neither selected nor saved (${platform})`, async (t) => {
    const page = await openAppendix(t, platform);
    assert.deepEqual(await letters(page), ['Chapter one -', 'Convergence proofs A', 'Hidden part -', 'Numerical data B']);
    await showSlide(page, 'Convergence proofs');
    assert.notEqual(await page.evaluate(`getComputedStyle(document.querySelector('section.present h2'), '::before').content`), 'none');

    await click(page, 'section.present .sec h2');
    await click(page, 'section.present .sec h2');
    await press(page, 'Mod+A', { command: 'selectAll' });
    assert.equal(await page.evaluate('getSelection().toString()'), 'Convergence proofs');
    await press(page, 'Escape');
    await press(page, 'Escape');

    await page.evaluate(`window.BeesonEditor.exec('slide.paste', ${JSON.stringify(PASTED)})`);
    await frames(page);
    assert.deepEqual(await letters(page), ['Chapter one -', 'Convergence proofs A', 'Pasted part B', 'Hidden part -', 'Numerical data C']);
    await page.waitFor(thumbLetter('Pasted part'));
    const pasted = await render(page);
    assert.ok(pasted.includes('<h2>Pasted part</h2>'), 'the section slide is not pasted');
    assert.ok(!pasted.includes('data-appendix-letter'), 'the letter is written into the file');
    await page.evaluate('window.BeesonEditor.undo()');
    await frames(page);
    assert.equal(await render(page), page.source);
    assert.deepEqual(await letters(page), ['Chapter one -', 'Convergence proofs A', 'Hidden part -', 'Numerical data B']);

    await showSlide(page, 'Hidden part');
    await page.evaluate(`window.BeesonEditor.exec('slide.hide')`);
    await frames(page);
    assert.deepEqual(await letters(page), ['Chapter one -', 'Convergence proofs A', 'Hidden part B', 'Numerical data C']);
    await page.evaluate('window.BeesonEditor.undo()');
    await frames(page);

    await showSlide(page, 'Convergence proofs');
    await page.evaluate(`window.BeesonEditor.exec('slide.moveUp')`);
    await page.evaluate(`window.BeesonEditor.exec('slide.moveUp')`);
    await frames(page);
    assert.deepEqual(await letters(page), ['Chapter one -', 'Convergence proofs -', 'Hidden part -', 'Numerical data A']);
    assert.equal(await page.evaluate(`getComputedStyle(document.querySelector('section.present h2'), '::before').content`), 'none');
    const { text } = await saveAndReopen(page);
    assert.ok(!text.includes('data-appendix-letter'), 'the letter is written into the file');
    assert.deepEqual(await letters(page), ['Chapter one -', 'Convergence proofs -', 'Hidden part -', 'Numerical data A']);
    assert.deepEqual(page.errors, []);
  });
}
