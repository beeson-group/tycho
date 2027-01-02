import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { center, click, clickText, editorPage, press } from './helpers/editor.mjs';

const DECK = 'test/pages/stacks.html';
const TWO = ['two-text', 'two-math'];

let browser;
before(async () => {
  browser = await launch();
});
after(() => browser?.close());

async function open(t, page) {
  const p = await editorPage(browser, { deck: DECK, page });
  t.after(() => p.close());
  return p;
}

const tabs = (page) => page.evaluate(`(() => { const box = document.querySelector('.beeson-step-tabs'); return !box || box.hidden ? null : [...box.querySelectorAll('button[aria-pressed]')].map((b) => (b.getAttribute('aria-pressed') === 'true' ? '*' : '') + b.textContent); })()`);
const tab = (n) => `document.querySelectorAll('.beeson-step-tabs button')[${n}]`;
async function showTab(page, n) {
  await click(page, await page.evaluate(`(() => { const r = ${tab(n)}.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`));
  await page.waitFor(`${tab(n)}?.getAttribute('aria-pressed') === 'true'`);
}
const boxes = (page, ids) => page.evaluate(`${JSON.stringify(ids)}.map((id) => { const r = document.getElementById(id).getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; })`);

test('an edit in one tab of a stack does not move the elements of another tab', { timeout: 120000 }, async (t) => {
  const page = await open(t);
  assert.deepEqual(await tabs(page), ['Up to step 1', '*From step 2']);
  const before = await boxes(page, TWO);
  await showTab(page, 0);
  await page.evaluate(`window.BeesonEditor.exec('insert.text')`);
  await page.waitFor(`!!document.querySelector('.r-stack > :first-child > p.beeson-pending')`);
  await press(page, 'Escape');
  await press(page, 'Escape');
  await clickText(page, '#one-text');
  await page.waitFor(`document.getElementById('one-text').contains(document.activeElement)`);
  await press(page, 'End');
  await press(page, 'Enter');
  await press(page, 'Enter');
  await page.waitFor(`document.querySelector('.r-stack > :first-child').querySelectorAll(':scope > p').length === 4`);
  await press(page, 'Escape');
  await showTab(page, 1);
  const now = await boxes(page, TWO);
  now.flat().forEach((v, i) => assert.ok(Math.abs(v - before.flat()[i]) <= 0.5, `${JSON.stringify(now)} against ${JSON.stringify(before)}`));
  assert.deepEqual(page.errors, []);
});

const rendered = (page) => page.evaluate('window.BeesonEditor.render()');
const run = (page, id) => page.evaluate(`window.BeesonEditor.exec(${JSON.stringify(id)})`);
const boxOf = (page, el) => page.evaluate(`(() => { const r = ${el}.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height }; })()`);
const ADD = `document.querySelector('.beeson-step-tabs button.add')`;
const menuItem = (label) => `[...document.querySelectorAll('[role=menuitem]')].find((b) => b.textContent.includes(${JSON.stringify(label)}) && b.getClientRects().length)`;

test('the + tab adds a copy of the tab shown just before the next tab, and undo gives back the tab shown before', { timeout: 120000 }, async (t) => {
  const page = await open(t);
  await showTab(page, 0);
  await click(page, await boxOf(page, ADD));
  await page.waitFor(`document.querySelector('.r-stack').children.length === 3`);
  assert.deepEqual(await tabs(page), ['Up to step 1', '*Step 2', 'From step 3']);
  const text = await rendered(page);
  assert.match(text, /<div class="fragment" data-fragment-index="2">\s*<p id="[^"]+" style="translate: 0px 20px">The first form\./);
  assert.match(text, /<div class="fragment" data-fragment-index="3">\s*<p id="two-text">/);
  assert.match(text, /<p id="shared" class="fragment" data-fragment-index="1">/);
  await run(page, 'edit.undo');
  await page.waitFor(`document.querySelector('.r-stack').children.length === 2`);
  assert.deepEqual(await tabs(page), ['*Up to step 1', 'From step 2']);
  assert.equal(await rendered(page), page.source);
  await run(page, 'edit.redo');
  await page.waitFor(`document.querySelector('.r-stack').children.length === 3`);
  assert.deepEqual(await tabs(page), ['Up to step 1', '*Step 2', 'From step 3']);
  assert.deepEqual(page.errors, []);
});

test('Delete Tab takes off a tab and renumbers the steps, and the last but one unwraps the stack in place', { timeout: 120000 }, async (t) => {
  const page = await open(t);
  await page.evaluate('Reveal.slide(1)');
  await page.waitFor(`document.querySelectorAll('.beeson-step-tabs button:not(.add)').length === 3`);
  await click(page, await boxOf(page, tab(1)), { button: 'right' });
  await page.waitFor(`!!${menuItem('Delete Tab')}`);
  await click(page, await boxOf(page, menuItem('Delete Tab')));
  await page.waitFor(`document.querySelectorAll('#three > *').length === 2`);
  assert.deepEqual(await tabs(page), ['Before step 1', '*From step 1']);
  assert.match(await rendered(page), /<p>The first\.<\/p>\s*<p class="fragment" data-fragment-index="1">The third\.<\/p>/);
  await showTab(page, 0);
  const first = await page.evaluate(`(() => { const r = document.querySelector('#three > :first-child').getBoundingClientRect(); return [r.left, r.top]; })()`);
  await page.evaluate(`${tab(1)}.focus()`);
  await press(page, 'Delete');
  await page.waitFor(`!document.getElementById('three')`);
  const text = await rendered(page);
  const slide = text.split('<h2>Three forms</h2>')[1].split('</section>')[0];
  assert.doesNotMatch(slide, /r-stack|The third/);
  assert.match(slide, /^\s*<p>The first\.<\/p>\s*$/);
  const now = await page.evaluate(`(() => { const p = [...document.querySelectorAll('.present p')].find((p) => p.textContent === 'The first.'); const r = p.getBoundingClientRect(); return [r.left, r.top]; })()`);
  now.forEach((v, i) => assert.ok(Math.abs(v - first[i]) <= 0.5, `${now} against ${first}`));
  await run(page, 'edit.undo');
  await page.waitFor(`document.querySelectorAll('#three > *').length === 2`);
  assert.deepEqual(page.errors, []);
});

const innerShown = (page) => page.evaluate(`[...document.querySelectorAll('#inner > *')].map((c) => [...c.querySelectorAll('.fragment')].filter((f) => !f.closest('.beeson-off')).length)`);

test('the + tab copies the steps inside the shown tab into the new tab, and Delete Tab takes them out of the plan', { timeout: 120000 }, async (t) => {
  const page = await open(t);
  await page.evaluate('Reveal.slide(3)');
  await page.waitFor(`document.querySelectorAll('.beeson-step-tabs button:not(.add)').length === 3`);
  await showTab(page, 0);
  await click(page, await boxOf(page, ADD));
  await page.waitFor(`document.querySelectorAll('#inner > *').length === 4`);
  assert.deepEqual(await tabs(page), ['Up to step 1', '*Steps 2\u20133', 'Steps 4\u20135', 'From step 6']);
  const text = await rendered(page);
  assert.match(text, /<div>\s*<p>The first form\.<\/p>\s*<p class="fragment" data-fragment-index="1">Its step\.<\/p>/);
  assert.match(text, /<div class="fragment" data-fragment-index="2">\s*<p>The first form\.<\/p>\s*<p class="fragment" data-fragment-index="3">Its step\.<\/p>/);
  assert.match(text, /<div class="fragment" data-fragment-index="4">\s*<p>The second form\.<\/p>\s*<p class="fragment" data-fragment-index="5">Its own step\.<\/p>/);
  assert.match(text, /<div class="fragment" data-fragment-index="6">\s*<p>The third form\./);
  const seen = [];
  for (let n = 0; n < 4; n++) {
    await showTab(page, n);
    seen.push(await innerShown(page));
  }
  assert.deepEqual(seen, [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 0]]);
  await page.evaluate(`${tab(2)}.focus()`);
  await press(page, 'Delete');
  await page.waitFor(`document.querySelectorAll('#inner > *').length === 3`);
  const after = (await rendered(page)).split('<h2>Inner steps</h2>')[1];
  assert.doesNotMatch(after, /The second form/);
  assert.match(after, /<div class="fragment" data-fragment-index="2">\s*<p>The first form\.<\/p>\s*<p class="fragment" data-fragment-index="3">Its step\.<\/p>/);
  assert.match(after, /<div class="fragment" data-fragment-index="4">\s*<p>The third form\./);
  assert.deepEqual(page.errors, []);
});

test('Insert > Stack wraps the selection in a stack in place, and Show on Every Tab takes it out again', { timeout: 120000 }, async (t) => {
  const page = await open(t);
  await page.evaluate('Reveal.slide(2)');
  await page.waitFor(`document.querySelector('.present h2')?.textContent === 'Plain'`);
  const place = () => page.evaluate(`(() => { const r = document.getElementById('plain-1').getBoundingClientRect(); return [r.left, r.top]; })()`);
  const before = await place();
  await click(page, await center(page, '#plain-1'));
  await page.waitFor(`window.BeesonEditor.selection()[0]?.id === 'plain-1'`);
  await run(page, 'insert.stack');
  await page.waitFor(`!!document.querySelector('.present .r-stack > div > #plain-1')`);
  assert.deepEqual(await tabs(page), ['*Up to step 1']);
  assert.ok(await page.evaluate(`!!${ADD}`));
  for (const [v, i] of (await place()).map((v, i) => [v, i])) assert.ok(Math.abs(v - before[i]) <= 0.5, `${v} against ${before[i]}`);
  assert.match(await rendered(page), /<div class="r-stack">\s*<div>\s*<p id="plain-1" class="fragment" data-fragment-index="1">/);
  assert.equal(await page.evaluate(`window.BeesonEditor.state('arrange.everyTab').checked`), false);
  await run(page, 'arrange.everyTab');
  await page.waitFor(`document.getElementById('plain-1').parentElement.localName === 'section'`);
  for (const [v, i] of (await place()).map((v, i) => [v, i])) assert.ok(Math.abs(v - before[i]) <= 0.5, `${v} against ${before[i]}`);
  assert.equal(await page.evaluate(`window.BeesonEditor.state('arrange.everyTab').checked`), true);
  assert.deepEqual(page.errors, []);
});


const NESTED = 5;
const seenIn = (root, id) => `(() => { const el = ${root}?.querySelector('#${id}'); return !!el && getComputedStyle(el).visibility === 'visible'; })()`;
const thumbOf = (pics, i) => `document.querySelectorAll('${pics}')[${i}]?.shadowRoot`;

test('a slide with stacks is shown complete, with the last tab of each stack, also nested, on the slide, its thumbnail, and its tile in Slide Sorter', { timeout: 120000 }, async (t) => {
  const page = await open(t);
  assert.deepEqual(await tabs(page), ['Up to step 1', '*From step 2']);
  await page.evaluate(`Reveal.slide(${NESTED})`);
  await page.waitFor(`document.querySelector('.present h2')?.textContent === 'Nested' && !document.querySelector('.beeson-step-tabs').hidden`);
  assert.deepEqual(await tabs(page), ['Before step 1', 'Step 1', '*From step 2']);
  for (const [id, shown] of [['outer-1', false], ['nested-1', false], ['nested-2', true], ['nested-after', true]]) assert.equal(await page.evaluate(seenIn('document.querySelector(".present")', id)), shown, id);
  await page.evaluate(`document.documentElement.classList.contains('beeson-nav') || window.BeesonEditor.exec('view.navigator')`);
  await page.waitFor(seenIn(thumbOf('.beeson-edit-nav .row .pic', NESTED), 'nested-2'));
  for (const [id, shown] of [['outer-1', false], ['nested-1', false], ['nested-after', true]]) assert.equal(await page.evaluate(seenIn(thumbOf('.beeson-edit-nav .row .pic', NESTED), id)), shown, id);
  await page.evaluate(`window.BeesonEditor.exec('view.lightTable')`);
  await page.waitFor(seenIn(thumbOf('.beeson-edit-sorter .tile .pic', NESTED), 'nested-2'));
  assert.equal(await page.evaluate(seenIn(thumbOf('.beeson-edit-sorter .tile .pic', NESTED), 'nested-1')), false);
  assert.deepEqual(page.errors, []);
});

