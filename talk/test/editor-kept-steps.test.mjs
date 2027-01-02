import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { deckSettled, launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { byteExact, click, clickText, frames, press, render, saveAndReopen, type } from './helpers/editor.mjs';
import { js, pickStep } from './helpers/steps.mjs';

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

const MIDDLE = '<p class="fragment" data-fragment-index="2">Middle words';
const LATE = '<p class="fragment" data-fragment-index="3" data-autoslide="300">Late words';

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
