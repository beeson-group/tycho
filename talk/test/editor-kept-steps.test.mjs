import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { deckSettled, launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { byteExact, click, clickText, frames, press, render, saveAndReopen, type } from './helpers/editor.mjs';
import { js, pickStep, ROW, rowMenu, stepRows } from './helpers/steps.mjs';

const DECK = 'test/pages/editor-kept-steps.html';
const SOURCE = readFileSync(DECK, 'utf8');
const ONLY = '<p class="fragment current-visible" data-fragment-index="1">Only words</p>';
const DIM = '<p class="fragment semi-fade-out" data-fragment-index="2">Dim words</p>';
const TIMED = '<p class="fragment" data-fragment-index="3" data-autoslide="300">Timed words</p>';
const QUIET = 900;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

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

async function open(t, slide = 0) {
  const page = await browser.newPage({ width: 1600, height: 1000 });
  t.after(() => page.close());
  await page.goto(`${server.origin}/${DECK}?edit&still&edit-platform=other`);
  await page.waitFor(deckSettled);
  await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
  page.source = SOURCE;
  await page.evaluate('localStorage.clear()');
  assert.deepEqual((await page.evaluate(`window.BeesonEditor.open(${js(SOURCE)})`)).problems, []);
  await page.evaluate(`window.BeesonEditor.exec('view.steps')`);
  await page.evaluate(`Reveal.slide(${slide})`);
  await frames(page);
  return page;
}

const P = (text) => `[...document.querySelectorAll('.reveal section.present p')].find((p) => p.textContent === ${js(text)})`;
const at = (page, text) => page.evaluate(`(() => { const r = ${P(text)}.getBoundingClientRect(); return { x: r.left + 40, y: r.top + r.height / 2 }; })()`);
const exec = async (page, id, arg = {}) => {
  await page.evaluate(`Promise.resolve(window.BeesonEditor.exec(${js(id)}, ${js(arg)})).then(() => true)`);
  await frames(page);
};
const names = async (page) => (await stepRows(page)).filter((r) => r.step !== '0').map((r) => r.text);

async function play(t, text, slide) {
  const file = `.kept-steps-${process.pid}.html`;
  writeFileSync(file, text.replaceAll('../../theme/', 'theme/'));
  t.after(() => rmSync(file, { force: true }));
  const page = await browser.newPage({ width: 1280, height: 720 });
  t.after(() => page.close());
  await page.goto(`${server.origin}/${file}?still`);
  await page.waitFor(deckSettled);
  await page.evaluate(`Reveal.slide(${slide})`);
  const state = () => page.evaluate(`({ slide: Reveal.getIndices().h, shown: [...Reveal.getCurrentSlide().querySelectorAll('.fragment.visible')].map((f) => f.textContent) })`);
  return {
    page,
    async next() {
      await press(page, 'ArrowRight');
      let now = await state();
      for (;;) {
        await sleep(QUIET);
        const later = await state();
        if (js(later) === js(now)) return now;
        now = later;
      }
    },
  };
}

test('the steps Only at Its Step and Dim and a delay keep their markup when another element is edited and the deck is saved', async (t) => {
  const page = await open(t);
  await clickText(page, await at(page, 'Plain words'));
  await press(page, 'End');
  await type(page, ' edited');
  await page.waitFor(`window.BeesonEditor.render().includes('Plain words edited')`);
  await byteExact(page, [['Plain words', 'Plain words edited']]);
  assert.equal((await saveAndReopen(page)).text, SOURCE.replace('Plain words', 'Plain words edited'));
  assert.deepEqual(page.errors, []);
});

test('an element with the effect Only at Its Step or Dim or with a delay is selected, moved, and deleted as any other', async (t) => {
  for (const [name, markup] of [['Only words', ONLY], ['Dim words', DIM], ['Timed words', TIMED]]) {
    const page = await open(t);
    await click(page, `.beeson-edit-side .row[title=${js(name)}]`);
    await page.waitFor(`window.BeesonEditor.selection()[0] === ${P(name)}`);
    await exec(page, 'arrange.nudge.right.far');
    const moved = await render(page);
    assert.equal(moved.replace(/ style="[^"]*"/, ''), SOURCE, `${name} moved`);
    assert.match(moved.match(new RegExp(`<p[^>]*>(?=${name})`))[0], /style="translate: 10px/);
    await exec(page, 'edit.undo');
    assert.equal(await render(page), SOURCE);
    await exec(page, 'element.delete');
    assert.equal(await render(page), SOURCE.replace(`  ${markup}\n`, ''), `${name} deleted`);
    assert.deepEqual(page.errors, []);
  }
});

test('the Steps column displays the names Only at Its Step and Dim, and neither is offered for a step', async (t) => {
  const page = await open(t);
  const name = (text) => page.evaluate(`${ROW(text)}.querySelector('.more').title`);
  assert.deepEqual([await name('Only words'), await name('Dim words'), await name('Timed words')], ['Only at Its Step', 'Dim', 'Fade In']);
  for (const text of ['Only words', 'Dim words']) {
    assert.deepEqual(await rowMenu(page, text), ['Fade In', 'Fade Out', 'Step', 'Show Last']);
    await press(page, 'Escape');
  }
  assert.equal(await render(page), SOURCE);
  await pickStep(page, 'Only words', 'Fade Out');
  await pickStep(page, 'Dim words', 'Fade In');
  await byteExact(page, [[ONLY, ONLY.replace('current-visible', 'fade-out')], [DIM, DIM.replace(' semi-fade-out', '')]]);
  for (const id of ['steps.start', 'steps.delay']) await assert.rejects(exec(page, id), new RegExp(`there is no command ${id}`));
  assert.deepEqual(page.errors, []);
});

test('a list with the effect Only at Its Step keeps it when its delivery is changed', async (t) => {
  const page = await open(t, 3);
  await pickStep(page, 'One item', 'List Item by Item');
  await byteExact(page, [
    ['<ul class="fragment current-visible" data-fragment-index="1">', '<ul>'],
    ['<li>One item', '<li class="fragment current-visible" data-fragment-index="1">One item'],
    ['<li>Two item', '<li class="fragment current-visible" data-fragment-index="2">Two item'],
  ]);
  assert.deepEqual(page.errors, []);
});

const FIRST = '<p class="fragment" data-fragment-index="1" data-autoslide="300">First words';
const SECOND = '<p class="fragment" data-fragment-index="2">Second words';
const EARLY = '<p class="fragment" data-fragment-index="1">Early words';
const MIDDLE = '<p class="fragment" data-fragment-index="2">Middle words';
const LATE = '<p class="fragment" data-fragment-index="3" data-autoslide="300">Late words';

test('a delay is removed when a change of the steps makes its step the last one, and the show stays on the slide', async (t) => {
  const changes = [
    ['Second words', ['Step', 'With the Slide'], 1, [[FIRST, '<p class="fragment" data-fragment-index="1">First words'], [SECOND, '<p>Second words']]],
    ['Second words', ['Step', 'Step 1'], 1, [[FIRST, '<p class="fragment" data-fragment-index="1">First words'], [SECOND, '<p class="fragment" data-fragment-index="1">Second words']]],
    ['First words', ['Step', 'New Step'], 2, [[FIRST, '<p class="fragment" data-fragment-index="2">First words'], [SECOND, '<p class="fragment" data-fragment-index="1">Second words']]],
    ['First words', ['Show Last'], 2, [[FIRST, '<p class="fragment" data-final>First words'], [SECOND, '<p class="fragment" data-fragment-index="1">Second words']]],
    ['First words', ['Step', 'With the Slide'], 1, [[FIRST, '<p>First words'], [SECOND, '<p class="fragment" data-fragment-index="1">Second words']]],
  ];
  for (const [row, labels, steps, edits] of changes) {
    const name = labels.at(-1);
    const page = await open(t, 1);
    await pickStep(page, row, ...labels);
    await byteExact(page, edits);
    const text = await render(page);
    await press(page, 'Mod+Z');
    assert.equal(await render(page), SOURCE, `${name} undone`);
    const show = await play(t, text, 1);
    for (let k = 1; k <= steps; k++) assert.equal((await show.next()).slide, 1, `${name}: the show left the slide after step ${k}`);
    assert.deepEqual([...page.errors, ...show.page.errors], []);
  }
});

test('a delay stays on its element when another step is put after it, and starts this step', async (t) => {
  const page = await open(t, 2);
  await pickStep(page, 'Early words', 'Step', 'New Step');
  await byteExact(page, [[EARLY, EARLY.replace('"1"', '"3"')], [MIDDLE, MIDDLE.replace('"2"', '"1"')], [LATE, LATE.replace('"3"', '"2"')]]);
  const show = await play(t, await render(page), 2);
  assert.deepEqual(await show.next(), { slide: 2, shown: ['Middle words'] });
  assert.deepEqual(await show.next(), { slide: 2, shown: ['Early words', 'Middle words', 'Late words'] });
  assert.deepEqual([...page.errors, ...show.page.errors], []);
});

test('a delay on the last step of a slide is kept when the steps before it are changed, and the show moves on as before', async (t) => {
  const page = await open(t, 2);
  await pickStep(page, 'Early words', 'Step', 'Step 2');
  await pickStep(page, 'Late words', 'Fade Out');
  await byteExact(page, [[MIDDLE, MIDDLE.replace('"2"', '"1"')], [LATE, LATE.replace('fragment"', 'fragment fade-out"').replace('"3"', '"2"')]]);
  const show = await play(t, await render(page), 2);
  assert.deepEqual(await show.next(), { slide: 2, shown: ['Early words', 'Middle words'] });
  assert.equal((await show.next()).slide, 3);
  assert.deepEqual([...page.errors, ...show.page.errors], []);
});
