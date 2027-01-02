import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deckSettled, deckUrl, launch, printView } from '../scripts/chrome.mjs';
import { resolve } from '../src/steps.ts';

const step = (index, visible, more = {}) => ({ index, visible, keep: null, highlight: [], unhighlight: [], tone: 'accent', holds: [], ...more });

test('a fragment with an empty data-keep is kept through the next step of the slide', () => {
  const steps = [step(1, true, { keep: 'next' }), step(4, true), step(6, true)];
  assert.deepEqual(resolve(steps, 4).held, [true, false, false]);
  assert.deepEqual(resolve(steps, 6).held, [false, false, false]);
});

test('a fragment with a data-keep of a number is kept through that step', () => {
  const steps = [step(1, true, { keep: 3 }), step(2, true), step(3, true), step(4, true)];
  assert.deepEqual(resolve(steps, 3).held, [true, false, false, false]);
  assert.deepEqual(resolve(steps, 4).held, [false, false, false, false]);
});

test('the current fragment and a hidden fragment are not kept', () => {
  const steps = [step(1, true, { keep: 'next' }), step(2, false)];
  assert.deepEqual(resolve(steps, 1).held, [false, false]);
  assert.deepEqual(resolve([step(1, false, { keep: 'next' }), step(2, false)], -1).held, [false, false]);
});

test('a fragment is kept while the current step highlights a class in it', () => {
  const steps = [step(1, true, { holds: ['a'] }), step(2, true), step(3, true, { highlight: ['a'] }), step(4, true)];
  assert.deepEqual(resolve(steps, 2).held, [false, false, false, false]);
  assert.deepEqual(resolve(steps, 3).held, [true, false, false, false]);
  assert.deepEqual(resolve(steps, 4).held, [false, false, false, false]);
});

test('from the step of a fragment with data-focus on, every shown fragment is kept', () => {
  const steps = (current) => [1, 2, 3, 4].map((i) => step(i, i <= current, { focus: i === 3 }));
  assert.deepEqual(resolve(steps(2), 2).held, [false, false, false, false]);
  assert.deepEqual(resolve(steps(3), 3).held, [true, true, false, false]);
  assert.deepEqual(resolve(steps(4), 4).held, [true, true, true, false]);
});

test('a class is colored once its step is shown, in the tone of the last step that names it', () => {
  const steps = [step(1, true, { highlight: ['a'] }), step(2, true, { highlight: ['a', 'b'], tone: 'violet' }), step(3, false, { highlight: ['c'] })];
  assert.deepEqual([...resolve(steps, 2).lit], [['a', 'violet'], ['b', 'violet']]);
  assert.deepEqual([...resolve([step(1, true, { highlight: ['a'] }), step(2, false, { highlight: ['a'], tone: 'violet' })], 1).lit], [['a', 'accent']]);
  assert.deepEqual([...resolve([step(1, false, { highlight: ['a'] })], -1).lit], []);
});

test('a class named in data-unhighlight is not colored once its step is shown, until a later step names it again', () => {
  const steps = [step(1, true, { highlight: ['a', 'b'], tone: 'blue' }), step(2, false, { unhighlight: ['a'] }), step(3, false, { highlight: ['a'], tone: 'red' })];
  assert.deepEqual([...resolve(steps, 1).lit], [['a', 'blue'], ['b', 'blue']]);
  steps[1].visible = true;
  assert.deepEqual([...resolve(steps, 2).lit], [['b', 'blue']]);
  steps[2].visible = true;
  assert.deepEqual([...resolve(steps, 3).lit], [['b', 'blue'], ['a', 'red']]);
});

const view = (root) => `(() => {
  const root = ${root}, color = (el) => el && getComputedStyle(el).color;
  const [display, sentence] = root.querySelectorAll('.fragment');
  return {
    display: [getComputedStyle(display).opacity, display.hasAttribute('data-held')],
    sentence: getComputedStyle(sentence).opacity,
    first: [color(root.querySelector('mjx-container .first')), color(root.querySelector('span.first'))],
    second: color(root.querySelector('mjx-container .second')),
  };
})()`;

const TEXT = 'rgb(242, 242, 239)';
const ACCENT = 'rgb(255, 122, 61)';
const VIOLET = 'rgb(169, 112, 255)';

const EXPECTED = [
  { display: ['0', false], sentence: '0', first: [TEXT, TEXT], second: TEXT },
  { display: ['1', false], sentence: '0', first: [TEXT, TEXT], second: TEXT },
  { display: ['1', true], sentence: '1', first: [TEXT, TEXT], second: TEXT },
  { display: ['1', true], sentence: '0.45', first: [ACCENT, ACCENT], second: TEXT },
  { display: ['1', true], sentence: '0.45', first: [ACCENT, ACCENT], second: VIOLET },
  { display: ['0.45', false], sentence: '0.45', first: [ACCENT, ACCENT], second: VIOLET },
  { display: ['0.45', false], sentence: '0.45', first: [ACCENT, ACCENT], second: VIOLET },
  { display: ['1', false], sentence: '1', first: [ACCENT, ACCENT], second: VIOLET },
];

test('a display is kept and its symbols are colored step by step', { timeout: 60000 }, async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(deckUrl('test/pages/stepped-math.html'));
  await page.waitFor(deckSettled);

  const seen = [];
  for (let i = 0; i < EXPECTED.length; i++) {
    if (i) await page.evaluate('Reveal.next()');
    await new Promise((done) => setTimeout(done, 600));
    seen.push(await page.evaluate(view('Reveal.getCurrentSlide()')));
  }
  assert.deepEqual(seen, EXPECTED);
  assert.deepEqual(page.errors, []);
});

test('the print view shows the kept display and the colors of each step', { timeout: 60000 }, async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await printView(page, deckUrl('test/pages/stepped-math.html', 'print-pdf'));

  assert.equal(await page.evaluate(`document.querySelectorAll('.pdf-page').length`), EXPECTED.length);
  const seen = [];
  for (let i = 0; i < EXPECTED.length; i++) seen.push(await page.evaluate(view(`document.querySelectorAll('.pdf-page section')[${i}]`)));
  assert.deepEqual(seen, EXPECTED);
});


const opacities = `(() => {
  const slide = Reveal.getCurrentSlide();
  const shown = [...slide.querySelectorAll('.fragment')].filter((f) => f.textContent.trim());
  return [shown.map((f) => getComputedStyle(f).opacity), slide.hasAttribute('data-complete')];
})()`;

test('the last step of a slide is shown alone, and a step is added to restore the dimmed ones', { timeout: 60000 }, async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(deckUrl('test-deck.html', 'still'));
  await page.waitFor(deckSettled);

  const restored = await page.evaluate(`[...document.querySelectorAll('.slides > section')]
    .filter((section) => section.querySelector('.fragment[data-restore]'))
    .map((section) => section.querySelector('h1, h2').textContent)`);
  assert.deepEqual(restored, ['Show your steps one at a time', 'Equations are first class citizens', 'Figures are first class citizens, too', 'Explain concepts, visually', 'Color the terms and the points', 'Embedding TyCHO scenes', 'Embedding videos', 'Starting a video on a click']);

  await page.evaluate(`Reveal.slide(2)`);
  const seen = [];
  for (let i = 0; i < 5; i++) {
    if (i) await page.evaluate('Reveal.next()');
    await new Promise((done) => setTimeout(done, 600));
    seen.push(await page.evaluate(opacities));
  }
  assert.deepEqual(seen, [
    [['0', '0', '0'], false],
    [['1', '0', '0'], false],
    [['0.45', '1', '0'], false],
    [['0.45', '0.45', '1'], false],
    [['1', '1', '1'], true],
  ]);
  assert.deepEqual(await page.evaluate('Reveal.getIndices().h'), 2);
  assert.deepEqual(page.errors, []);
});

test('a fragment with data-final is shown last with every fragment restored, in place of the added step', { timeout: 60000 }, async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(deckUrl('test/pages/final.html'));
  await page.waitFor(deckSettled);

  assert.equal(await page.evaluate(`document.querySelectorAll('.fragment[data-restore]').length`), 0);
  const seen = [];
  for (let i = 0; i < 4; i++) {
    if (i) await page.evaluate('Reveal.next()');
    await new Promise((done) => setTimeout(done, 600));
    seen.push(await page.evaluate(opacities));
  }
  assert.deepEqual(seen, [
    [['0', '0', '0'], false],
    [['1', '0', '0'], false],
    [['0.45', '1', '0'], false],
    [['1', '1', '1'], true],
  ]);
  assert.equal(await page.evaluate('Reveal.isLastSlide() && !Reveal.availableFragments().next'), true);
  assert.deepEqual(page.errors, []);
});

