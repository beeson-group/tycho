import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { readFileSync } from 'node:fs';
import { deckSettled, launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { byteExact, click, frames, render, saveAndReopen, state } from './helpers/editor.mjs';

const PANEL = '#beeson-edit-panel-format';
const STEP = `${PANEL} [aria-label="Step of the color"]`;
const COLORS = `${PANEL} [aria-label="Color at a Step"]`;
const LEAD = 'LaTeX in equation boxes.';
const SPANNED = 'LaTeX in <span class="hl-equation-boxes">equation boxes</span>.';
const STEP2 = '<p class="fragment" data-fragment-index="2">';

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
const exec = (page, id, arg) => page.evaluate(`window.BeesonEditor.exec(${js(id)}${arg === undefined ? '' : `, ${js(arg)}`})`);

async function open(t, platform) {
  const page = await browser.newPage();
  t.after(() => page.close().catch(() => {}));
  const url = `${server.origin}/test-deck.html?edit&still&edit-platform=${platform}`;
  await page.goto(url);
  await page.evaluate('localStorage.clear()');
  await page.goto(url);
  await page.waitFor(deckSettled);
  await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
  page.source = readFileSync('test-deck.html', 'utf8');
  assert.deepEqual((await page.evaluate(`window.BeesonEditor.open(${js(page.source)})`)).problems, []);
  const n = await page.evaluate(`Reveal.getSlides().findIndex((s) => s.querySelector('h2')?.textContent === 'Equations are first class citizens')`);
  assert.ok(n >= 0, 'the slide of stepped math is not in the deck');
  await page.evaluate(`Reveal.slide(${n})`);
  await page.waitFor(`Reveal.getCurrentSlide().querySelector('h2')?.textContent === 'Equations are first class citizens'`);
  return page;
}

async function selectWords(page, words) {
  await page.evaluate(`(() => {
    document.activeElement?.blur();
    const p = [...Reveal.getCurrentSlide().querySelectorAll('p')].find((p) => p.textContent.includes(${js(words)}));
    const n = [...p.querySelectorAll('*'), p].flatMap((el) => [...el.childNodes]).find((n) => n.nodeType === 3 && n.data.includes(${js(words)}));
    p.closest('[contenteditable="true"]').focus();
    const at = n.data.indexOf(${js(words)});
    getSelection().setBaseAndExtent(n, at, n, at + ${js(words)}.length);
  })()`);
  await frames(page);
}

async function textPane(page) {
  if (!(await state(page, 'shell.format')).checked) await exec(page, 'shell.format');
  await page.waitFor(`!!document.querySelector('${STEP}')`);
}

async function choose(page, label) {
  const item = `[...document.querySelectorAll('.beeson-edit-menu [role^="menuitem"]')].find((i) => i.textContent.trim().startsWith(${js(label)}))`;
  await page.waitFor(`!!${item}`);
  const at = await page.evaluate(`(() => { const r = ${item}.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await click(page, at);
  await frames(page);
}

const colors = (page) => page.evaluate(`[...document.querySelectorAll('${COLORS} button')].filter((b) => b.checkVisibility() && !b.disabled).map((b) => b.title)`);
const listed = (page) => page.evaluate(`[...document.querySelectorAll('${PANEL} .ed-colored li')].map((l) => l.querySelector('.sym').textContent + ': ' + l.querySelector('.at').textContent)`);

let saves = 0;
async function roundTrip(page) {
  const edited = await render(page);
  assert.notEqual(edited, page.source, 'the edit did not change the text');
  await page.evaluate('window.BeesonEditor.undo()');
  await byteExact(page);
  await page.evaluate('window.BeesonEditor.redo()');
  assert.equal(await render(page), edited);
  const { text } = await saveAndReopen(page, `step-color-${++saves}.html`);
  assert.equal(text, edited);
  page.source = text;
}

for (const platform of ['other']) {
  test(`words colored violet at step 2 in the Text pane are a span of a class that the paragraph of step 2 highlights (${platform})`, async (t) => {
    const page = await open(t, platform);
    await selectWords(page, 'equation boxes');
    await textPane(page);
    assert.equal(await page.evaluate(`document.querySelector('${STEP}').textContent`), 'From the Start');
    await click(page, STEP);
    await choose(page, 'Step 2');
    assert.deepEqual(await colors(page), ['Orange', 'Violet', 'Blue', 'Red']);
    await click(page, `${COLORS} [aria-label="Violet"]`);
    await page.waitFor(`!!Reveal.getCurrentSlide().querySelector('span.hl-equation-boxes')`);
    await byteExact(page, [
      [LEAD, SPANNED],
      [STEP2, '<p class="fragment" data-fragment-index="2" data-highlight="hl-equation-boxes" data-tone="violet">'],
    ]);
    assert.equal((await state(page, 'edit.undo')).label, 'Undo Color Words at Step');
    await page.waitFor(`Reveal.getCurrentSlide().querySelector('span.hl-equation-boxes').classList.contains('hl-target')`);
    await selectWords(page, 'equation');
    await page.waitFor(`document.querySelectorAll('${PANEL} .ed-colored li').length === 1`);
    assert.deepEqual(await listed(page), ['equation boxes: Violet, Step 2']);
    await roundTrip(page);
    await selectWords(page, 'equation');
    await textPane(page);
    await click(page, STEP);
    await choose(page, 'Step 2');
    assert.deepEqual(await listed(page), ['equation boxes: Violet, Step 2']);
    await click(page, `${PANEL} .ed-colored button`);
    await page.waitFor(`!Reveal.getCurrentSlide().querySelector('span.hl-equation-boxes')`);
    await byteExact(page, [
      [SPANNED, LEAD],
      ['<p class="fragment" data-fragment-index="2" data-highlight="hl-equation-boxes" data-tone="violet">', STEP2],
    ]);
    assert.deepEqual(page.errors, []);
  });
}

