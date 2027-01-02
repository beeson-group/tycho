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

const BLUE = 'rgb(79, 157, 245)';
const RED = 'rgb(255, 77, 77)';

const tones = (root) => `(() => {
  const root = ${root}, color = (el) => el && getComputedStyle(el).color;
  return ['first', 'second'].map((name) => [color(root.querySelector('mjx-container .' + name)), color(root.querySelector('span.' + name))]);
})()`;

const TONES = [
  [[TEXT, TEXT], [TEXT, TEXT]],
  [[TEXT, TEXT], [TEXT, TEXT]],
  [[BLUE, BLUE], [TEXT, TEXT]],
  [[BLUE, BLUE], [RED, RED]],
  [[TEXT, TEXT], [RED, RED]],
  [[RED, RED], [RED, RED]],
  [[RED, RED], [RED, RED]],
];

test('a class is colored in blue or red with data-tone, and its color is taken off with data-unhighlight', { timeout: 60000 }, async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(deckUrl('test/pages/tones.html'));
  await page.waitFor(deckSettled);

  const seen = [];
  for (let i = 0; i < TONES.length; i++) {
    if (i) await page.evaluate('Reveal.next()');
    await new Promise((done) => setTimeout(done, 600));
    seen.push(await page.evaluate(tones('Reveal.getCurrentSlide()')));
  }
  assert.deepEqual(seen, TONES);
  assert.deepEqual(page.errors, []);

  const print = await browser.newPage();
  await printView(print, deckUrl('test/pages/tones.html', 'print-pdf'));
  const pages = [];
  for (let i = 0; i < TONES.length; i++) pages.push(await print.evaluate(tones(`document.querySelectorAll('.pdf-page section')[${i}]`)));
  assert.deepEqual(pages, TONES);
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

test('a fragment of the class late is shown after its delay, also in a shown fragment', { timeout: 60000 }, async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ motion: true });
  await page.goto(deckUrl('test/pages/late.html'));
  await page.waitFor(deckSettled);

  const start = (late, steps) => page.evaluate(`new Promise((done) => {
    const el = document.querySelectorAll('.late')[${late}], t0 = performance.now();
    for (let i = 0; i < ${steps}; i++) Reveal.next();
    const frame = (now) => (Number(getComputedStyle(el).opacity) > 0 ? done(now - t0) : requestAnimationFrame(frame));
    requestAnimationFrame(frame);
  })`);
  const shown = (late) => `getComputedStyle(document.querySelectorAll('.late')[${late}]).opacity === '1'`;
  for (const [late, steps] of [[0, 1], [1, 2]]) {
    const ms = await start(late, steps);
    assert.ok(ms >= 950, `the late fragment ${late} is drawn ${ms} ms after its step`);
    await page.waitFor(shown(late), 10000);
  }
  assert.deepEqual(page.errors, []);
});

const drawn = (root) => `(() => {
  const slide = ${root};
  return [...slide.querySelectorAll('.fragment')].filter((f) => f.textContent.trim()).map((f) => {
    let o = 1;
    for (let el = f; el && el !== slide; el = el.parentElement) o *= Number(getComputedStyle(el).opacity);
    return o.toFixed(2);
  });
})()`;

const NESTED = [
  ['0.00', '0.00', '0.00', '0.00'],
  ['1.00', '0.00', '0.00', '0.00'],
  ['0.45', '1.00', '0.00', '0.00'],
  ['0.45', '1.00', '1.00', '0.00'],
  ['0.45', '0.45', '0.45', '1.00'],
  ['1.00', '1.00', '1.00', '1.00'],
];

test('a step nested in an earlier step is displayed at full opacity while it is the current step, in the show and in print', { timeout: 120000 }, async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(deckUrl('test/pages/nested-step.html'));
  await page.waitFor(deckSettled);
  const seen = [];
  for (let i = 0; i < NESTED.length; i++) {
    if (i) await page.evaluate('Reveal.next()');
    await new Promise((done) => setTimeout(done, 600));
    seen.push(await page.evaluate(drawn('Reveal.getCurrentSlide()')));
  }
  assert.deepEqual(seen, NESTED);
  assert.deepEqual(page.errors, []);

  const print = await browser.newPage();
  await printView(print, deckUrl('test/pages/nested-step.html', 'print-pdf'));
  const pages = [];
  for (let i = 0; i < NESTED.length; i++) pages.push(await print.evaluate(drawn(`document.querySelectorAll('.pdf-page section')[${i}]`)));
  assert.deepEqual(pages, NESTED);
  assert.deepEqual(print.errors, []);
});

const CLOSING_RULE = (section) => `(() => {
  const table = ${section}.querySelector('table');
  const rows = [...table.rows];
  const ruled = rows.findIndex((tr) => [...tr.cells].every((c) => getComputedStyle(c).backgroundImage.startsWith('linear-gradient')));
  return {
    shown: rows.filter((tr) => getComputedStyle(tr).visibility === 'visible').length,
    rule: getComputedStyle(table).borderBottomColor === 'rgba(0, 0, 0, 0)' ? ruled : 'table',
    tops: rows.map((tr) => Math.round(tr.getBoundingClientRect().top - table.getBoundingClientRect().top)),
  };
})()`;

test('the closing rule of a table whose rows are steps is displayed under the last row shown, in the show and in print', { timeout: 120000 }, async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const expected = [{ shown: 1, rule: 0 }, { shown: 2, rule: 1 }, { shown: 3, rule: 2 }, { shown: 4, rule: 'table' }];
  const page = await browser.newPage();
  await page.goto(deckUrl('test/pages/table-steps.html', 'still'));
  await page.waitFor(deckSettled);
  const seen = [];
  for (let i = 0; i < expected.length; i++) {
    if (i) await page.evaluate('Reveal.next()');
    await page.waitFor(`${CLOSING_RULE('Reveal.getCurrentSlide()')}.shown === ${i + 1}`);
    seen.push(await page.evaluate(CLOSING_RULE('Reveal.getCurrentSlide()')));
  }
  assert.deepEqual(seen.map(({ shown, rule }) => ({ shown, rule })), expected);
  for (const s of seen) assert.deepEqual(s.tops, seen[0].tops);
  assert.deepEqual(page.errors, []);

  const print = await browser.newPage();
  await printView(print, deckUrl('test/pages/table-steps.html', 'print-pdf'));
  const pages = [];
  for (let i = 0; i < expected.length; i++) pages.push(await print.evaluate(CLOSING_RULE(`document.querySelectorAll('.pdf-page section')[${i}]`)));
  assert.deepEqual(pages.map(({ shown, rule }) => ({ shown, rule })), expected);
  assert.deepEqual(print.errors, []);
});

test('in the editor, where all rows of a table are shown, its closing rule is under the last row', { timeout: 60000 }, async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ width: 1440, height: 900 });
  await page.goto(deckUrl('test/pages/table-steps.html', 'edit'));
  await page.waitFor(`window.BeesonEditor && window.BeesonEditor.ready.then(() => true)`, 30000);
  const { shown, rule } = await page.evaluate(CLOSING_RULE(`document.querySelector('.reveal .slides section.present')`));
  assert.deepEqual({ shown, rule }, { shown: 4, rule: 'table' });
  assert.deepEqual(page.errors, []);
});

const RULE_SPAN = (section) => `(() => {
  const table = ${section}.querySelector('table');
  const box = table.getBoundingClientRect();
  const shown = [...table.rows].filter((tr) => getComputedStyle(tr).visibility === 'visible');
  if (getComputedStyle(table).borderBottomColor !== 'rgba(0, 0, 0, 0)') return { shown: shown.length, left: 0, right: 0 };
  const line = Math.max(...shown.map((tr) => tr.getBoundingClientRect().bottom));
  const spans = [...table.querySelectorAll('th, td')]
    .filter((c) => getComputedStyle(c).backgroundImage.startsWith('linear-gradient') && Math.abs(c.getBoundingClientRect().bottom - line) < 1)
    .map((c) => c.getBoundingClientRect())
    .sort((a, b) => a.left - b.left);
  let reach = box.left;
  for (const r of spans) if (r.left <= reach + 1) reach = Math.max(reach, r.right);
  return { shown: shown.length, left: Math.round(spans[0] ? spans[0].left - box.left : Infinity), right: Math.round(box.right - reach) };
})()`;

test('the closing rule of a table whose rows are steps runs across the whole table under cells that span rows, in the show and in print', { timeout: 120000 }, async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const expected = [{ shown: 2, left: 0, right: 0 }, { shown: 4, left: 0, right: 0 }, { shown: 5, left: 0, right: 0 }];
  const page = await browser.newPage();
  await page.goto(deckUrl('test/pages/table-steps.html', 'still'));
  await page.waitFor(deckSettled);
  await page.evaluate('Reveal.slide(1, 0, -1)');
  const seen = [];
  for (let i = 0; i < expected.length; i++) {
    if (i) await page.evaluate('Reveal.next()');
    await page.waitFor(`${RULE_SPAN('Reveal.getCurrentSlide()')}.shown === ${expected[i].shown}`);
    seen.push(await page.evaluate(RULE_SPAN('Reveal.getCurrentSlide()')));
  }
  assert.deepEqual(seen, expected);
  await page.evaluate(`(() => { const s = document.createElement('style'); s.textContent = 'table { --closing-rule: transparent }'; document.head.append(s); Reveal.slide(1, 0, -1); })()`);
  await page.waitFor(`${RULE_SPAN('Reveal.getCurrentSlide()')}.shown === 2`);
  const off = await page.evaluate(`[...Reveal.getCurrentSlide().querySelectorAll('th, td')].map((c) => getComputedStyle(c).backgroundImage).filter((b) => b.startsWith('linear-gradient') && !b.includes('rgba(0, 0, 0, 0)')).length`);
  assert.equal(off, 0, 'a deck style of one declaration does not turn the closing rule off');
  assert.deepEqual(page.errors, []);

  const print = await browser.newPage();
  await printView(print, deckUrl('test/pages/table-steps.html', 'print-pdf'));
  const pages = [];
  for (let i = 0; i < expected.length; i++) pages.push(await print.evaluate(RULE_SPAN(`[...document.querySelectorAll('.pdf-page section')].filter((s) => s.querySelector('h2')?.textContent === 'Rows below a spanning header')[${i}]`)));
  assert.deepEqual(pages, expected);
  assert.deepEqual(print.errors, []);
});
