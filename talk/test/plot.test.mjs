import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deckSettled, deckUrl, launch, printView } from '../scripts/chrome.mjs';
import { formatNumber, frameAt, framesAt, loopFrame, nearest, parsePlot, scaled, timeAt, valueAt } from '../src/plot.ts';

const minimal = () => ({
  panels: [{ id: 'p', x: { range: [0, 1] }, y: { range: [0, 1] } }],
  marks: [{ id: 'm', panel: 'p', kind: 'points' }],
  tabs: [{ name: 'a', values: [0, 1], data: { m: [[0, 0], [1, 1]] } }],
});

test('a plot is read with its defaults', () => {
  const plot = parsePlot(JSON.stringify(minimal()));
  assert.equal(plot.duration, 8);
  assert.equal(plot.hold, 1);
  assert.equal(plot.fade, 0.5);
  assert.equal(plot.layout, null);
  assert.deepEqual(plot.panels[0].x, { range: [0, 1], ticks: [], title: '', scale: 'linear', unit: 1 });
  assert.equal(plot.panels[0].axes, true);
  assert.equal(plot.panels[0].size, 1);
  assert.deepEqual(plot.panels[0].margin, [52, 20, 84, 76]);
  assert.equal(plot.panels[0].cell, null);
  assert.equal(plot.marks[0].tone, 'accent');
  assert.equal(plot.tabs[0].label, 'a');
  assert.equal(plot.tabs[0].active, null);
  assert.equal(plot.tabs[0].times, null);
  assert.deepEqual(plot.tabs[0].panels, {});
});

test('an axis is read with its scale and the text of its ticks, and a tab replaces the keys of a panel', () => {
  const spec = minimal();
  spec.panels[0].x = { range: [-100, 100], scale: 'asinh', unit: 2, ticks: [-10, { at: 0, text: '$0$' }] };
  spec.panels[0].size = 2;
  spec.panels[0].margin = [0, 1, 2, 3];
  spec.tabs[0].panels = { p: { y: { range: [0, 5] }, title: 'b' } };
  const plot = parsePlot(spec);
  assert.deepEqual(plot.panels[0].x.ticks, [{ at: -10, text: '−10' }, { at: 0, text: '$0$' }]);
  assert.equal(plot.panels[0].x.scale, 'asinh');
  assert.equal(scaled(plot.panels[0].x, 4), Math.asinh(2));
  assert.equal(scaled(plot.panels[0].y, 4), 4);
  assert.equal(plot.panels[0].size, 2);
  assert.deepEqual(plot.panels[0].margin, [0, 1, 2, 3]);
  assert.deepEqual(Object.keys(plot.tabs[0].panels.p), ['y', 'title']);
  assert.deepEqual(plot.tabs[0].panels.p.y.range, [0, 5]);
});

test('a fault in a plot is reported with its path', () => {
  const faults = [
    [(p) => delete p.panels, /^panels: a list is expected/],
    [(p) => (p.panels[0].x.range = [1, 0]), /^panels\[0\]\.x\.range: the second end must be larger/],
    [(p) => p.panels.push({ ...p.panels[0] }), /^panels: the ids of the panels must differ/],
    [(p) => (p.marks[0].panel = 'q'), /^marks\[0\]\.panel: the panel q is not declared/],
    [(p) => (p.marks[0].kind = 'bars'), /^marks\[0\]\.kind: one of points, trace, label, events is expected/],
    [(p) => (p.tabs[0].data.n = []), /^tabs\[0\]\.data\.n: the mark is not declared/],
    [(p) => (p.tabs[0].data.m = [[0, 0], [1, 1], [2, 2]]), /^tabs\[0\]\.data\.m: 3 frames are given, and the tab has 2 values/],
    [(p) => (p.tabs[0].data.m = [[0, 0, 1]]), /^tabs\[0\]\.data\.m\[0\]: pairs of x and y are expected/],
    [(p) => (p.tabs[0].active = [['m']]), /^tabs\[0\]\.active: 1 frames are given, and the tab has 2 values/],
    [(p) => (p.tabs[0].times = [0, 1, 2]), /^tabs\[0\]\.times: 3 times are given, and the tab has 2 values/],
    [(p) => (p.tabs[0].times = [0.5, 1]), /^tabs\[0\]\.times: times that increase from 0 are expected/],
    [(p) => (p.tabs[0].times = [0, 0]), /^tabs\[0\]\.times: times that increase from 0 are expected/],
    [(p) => { p.marks[0].kind = 'events'; p.tabs[0].data.m = [{ frame: 2, at: [0, 0] }]; }, /^tabs\[0\]\.data\.m\[0\]\.frame: a frame from 0 to 1 is expected/],
    [(p) => (p.panels[0].x.scale = 'log'), /^panels\[0\]\.x\.scale: linear or asinh is expected/],
    [(p) => (p.panels[0].x.unit = 0), /^panels\[0\]\.x\.unit: a positive number is expected/],
    [(p) => (p.panels[0].x.ticks = ['a']), /^panels\[0\]\.x\.ticks\[0\]: a number or a tick \{ at, text \} is expected/],
    [(p) => (p.panels[0].margin = [1, 2]), /^panels\[0\]\.margin: a margin \[top, right, bottom, left\] is expected/],
    [(p) => (p.panels[0].size = -1), /^panels\[0\]\.size: a positive number is expected/],
    [(p) => (p.tabs[0].panels = { q: {} }), /^tabs\[0\]\.panels\.q: the panel q is not declared/],
    [(p) => (p.tabs[0].panels = { p: { equal: true } }), /^tabs\[0\]\.panels\.p\.equal: one of x, y, title, regions, curves, labels is expected/],
    [(p) => (p.panels[0].regions = [{ points: [[0, 0]], iris: -1 }]), /^panels\[0\]\.regions\[0\]\.iris: a number of seconds, at least 0, is expected/],
    [(p) => (p.panels[0].curves = [{ points: [[0, 0]], delay: 'soon' }]), /^panels\[0\]\.curves\[0\]\.delay: /],
  ];
  for (const [change, message] of faults) {
    const plot = minimal();
    change(plot);
    assert.throws(() => parsePlot(plot), { message });
  }
});

test('a frame between two frames is interpolated, and frames of different lengths are not', () => {
  assert.equal(valueAt([0, 10, 30], 1.5), 20);
  assert.equal(valueAt([0, 10, 30], 5), 30);
  assert.deepEqual(framesAt([[0, 0], [2, 4]], 0.25), [0.5, 1]);
  assert.deepEqual(framesAt([[0, 0], [2, 4, 6, 8]], 0.25), [0, 0]);
  assert.deepEqual(framesAt([[0, 0], [2, 4, 6, 8]], 0.75), [2, 4, 6, 8]);
  assert.deepEqual(framesAt([[5, 6]], 3), [5, 6]);
  assert.equal(nearest(['a', 'b', 'c'], 1.4), 'b');
  assert.equal(nearest(['a', 'b', 'c'], -2), 'a');
});

test('the frames of a tab with times are shown at their times, and the loop runs over these times', () => {
  const times = [0, 0.5, 2];
  assert.equal(timeAt(0.5, 3, 99, times), 0.25);
  assert.equal(timeAt(1.5, 3, 99, times), 1.25);
  assert.equal(frameAt(1.25, 3, 99, times), 1.5);
  assert.equal(frameAt(5, 3, 99, times), 2);
  assert.equal(loopFrame(1.25, 3, 99, 1, times), 1.5);
  assert.equal(loopFrame(2.5, 3, 99, 1, times), 2);
  assert.equal(loopFrame(4.25, 3, 99, 1, times), 1.5);
  assert.equal(timeAt(1.5, 3, 4, null), 3);
  assert.equal(frameAt(3, 3, 4, null), 1.5);
});

test('a trace is read as a list of points, or with the last frame of its faint line', () => {
  const plot = (path) => ({
    panels: [{ id: 'p', x: { range: [0, 1] }, y: { range: [0, 1] } }],
    marks: [{ id: 'm', panel: 'p', kind: 'trace' }],
    tabs: [{ name: 'a', values: [0, 0.5, 1], data: { m: path } }],
  });
  const points = [[0, 0], [0.5, 1], [1, 0]];
  assert.deepEqual(parsePlot(plot(points)).tabs[0].data.m, { points, ghost: 2, tones: null });
  assert.deepEqual(parsePlot(plot({ points, ghost: 1 })).tabs[0].data.m, { points, ghost: 1, tones: null });
  assert.deepEqual(parsePlot(plot({ points, ghost: 0 })).tabs[0].data.m, { points, ghost: 0, tones: null });
  const tones = ['violet', 'accent', 'violet'];
  assert.deepEqual(parsePlot(plot({ points, tones })).tabs[0].data.m, { points, ghost: 2, tones });
  assert.throws(() => parsePlot(plot({ points, tones: tones.slice(1) })), { message: /^tabs\[0\]\.data\.m\.tones: 2 tones are given, and the trace has 3 points/ });
  assert.throws(() => parsePlot(plot({ points, tones: ['violet', 2, 'accent'] })), { message: /^tabs\[0\]\.data\.m\.tones\[1\]/ });
  assert.throws(() => parsePlot(plot({ points, ghost: 3 })), { message: /^tabs\[0\]\.data\.m\.ghost: a frame from 0 to 2 is expected/ });
  assert.throws(() => parsePlot(plot({ points, ghost: 0.5 })), { message: /^tabs\[0\]\.data\.m\.ghost: a frame from 0 to 2 is expected/ });
  assert.throws(() => parsePlot(plot({ points: points.slice(1) })), { message: /^tabs\[0\]\.data\.m: 2 frames are given, and the tab has 3 values/ });
});

test('a number is written with a minus sign, and without the sign of a zero', () => {
  assert.equal(formatNumber(-2), '−2');
  assert.equal(formatNumber(0.05), '0.05');
  assert.equal(formatNumber(0.1 + 0.2), '0.3');
  assert.equal(formatNumber(-0.25, 1), '−0.3');
  assert.equal(formatNumber(-0.001, 2), '0.00');
});

const state = `(() => {
  const textOf = (el) => el.querySelector('[aria-label]')?.getAttribute('aria-label') ?? el.textContent;
  const view = Beeson.plots.find((p) => p.el.dataset.plot === 'data');
  return {
    playing: view.playing,
    frame: view.frame,
    hidden: [...view.el.querySelectorAll('.plot-panel')].map((g) => g.classList.contains('plot-hidden')),
    tab: textOf(view.el.querySelector('[aria-selected="true"]')),
    ghosts: view.el.querySelectorAll('.plot-ghost').length,
    traces: view.el.querySelectorAll('.plot-trace').length,
  };
})()`;

test('a plot is played while its slide is shown, and its steps show a panel and switch its tab', { timeout: 60000 }, async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ motion: true });
  await page.goto(deckUrl('test/pages/plot-steps.html', '', '/1'));
  await page.waitFor(deckSettled);

  const first = await page.evaluate(state);
  assert.equal(first.playing, true);
  assert.deepEqual(first.hidden, [false, true]);
  assert.equal(first.tab, 'one');
  assert.equal(first.traces, 2);
  assert.equal(first.ghosts, 1);
  await page.waitFor(`${state}.frame > ${first.frame}`);

  await page.evaluate('Reveal.next()');
  assert.deepEqual((await page.evaluate(state)).hidden, [false, false]);
  await page.evaluate('Reveal.next()');
  assert.equal((await page.evaluate(state)).tab, 'two');

  await page.evaluate('Reveal.next()');
  assert.equal((await page.evaluate(state)).playing, false);
  const error = await page.evaluate(`document.querySelector('[data-plot="missing"] .plot-error').textContent`);
  assert.match(error, /the JSON script with the id "missing" is not found/);
  assert.deepEqual(page.errors.filter((e) => !e.includes('"missing"')), []);
});

test('a step with data-plot-once plays its tab once and keeps the last frame, with an iris on a region and a wipe on a curve', { timeout: 60000 }, async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ motion: true });
  await page.goto(deckUrl('test/pages/plot-once.html'));
  await page.waitFor(deckSettled);
  const probe = `(() => {
    const view = Beeson.plots[0], disk = view.el.querySelector('.plot-iris'), line = view.el.querySelector('[data-plot-id="line"]');
    return { playing: view.playing, frame: view.frame, dots: view.el.querySelectorAll('.plot-dot').length,
      clipped: !!disk?.parentElement.getAttribute('clip-path'), hidden: [disk, line].map((n) => n.classList.contains('plot-hidden')),
      delay: line.style.getPropertyValue('--plot-delay'), length: line.getAttribute('pathLength') };
  })()`;

  const before = await page.evaluate(probe);
  assert.equal(before.playing, false);
  assert.equal(before.dots, 0);
  assert.equal(before.clipped, true);
  assert.deepEqual(before.hidden, [true, true]);
  assert.equal(before.delay, '0.2s');
  assert.equal(before.length, '1');

  await page.evaluate('Reveal.next()');
  const run = await page.evaluate(probe);
  assert.equal(run.playing, true);
  assert.deepEqual(run.hidden, [false, false]);
  await page.waitFor(`!${probe}.playing`, 5000);
  assert.equal((await page.evaluate(probe)).frame, 2);

  await page.evaluate('Reveal.prev()');
  const back = await page.evaluate(probe);
  assert.equal(back.dots, 0);
  assert.deepEqual(back.hidden, [true, true]);
  assert.deepEqual(page.errors, []);
});

test('a plot is printed at its last frame, with the panels and the tab of each step', { timeout: 60000 }, async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await printView(page, deckUrl('test/pages/plot-steps.html', 'print-pdf'));

  const pages = await page.evaluate(`[...document.querySelectorAll('.pdf-page [data-plot="data"]')].map((el) => ({
    hidden: [...el.querySelectorAll('.plot-panel')].map((g) => g.classList.contains('plot-hidden')),
    tab: el.querySelector('[aria-selected="true"] [aria-label]').getAttribute('aria-label'),
    value: el.querySelector('.plot-value').textContent,
  }))`);
  assert.deepEqual(pages, [
    { hidden: [false, true], tab: 'one', value: '1.00' },
    { hidden: [false, false], tab: 'one', value: '1.00' },
    { hidden: [false, false], tab: 'two', value: '1.00' },
  ]);
  assert.equal(await page.evaluate('Beeson.plots.some((p) => p.playing)'), false);
});

const reveals = (id) => `(() => {
  const textOf = (el) => el.querySelector('[aria-label]')?.getAttribute('aria-label') ?? el.textContent;
  const view = Beeson.plots.find((p) => p.el.id === '${id}');
  const buttons = [...view.el.querySelectorAll('.plot-tabs button')];
  const panels = [...view.el.querySelectorAll('.plot-panel')];
  const label = (text) => [...view.el.querySelectorAll('.plot-label')].find((l) => textOf(l) === text);
  return {
    playing: view.playing,
    frame: view.frame,
    panels: panels.length,
    tabs: buttons.map((b) => [textOf(b), b.disabled, b.classList.contains('plot-hidden')]),
    tab: buttons.find((b) => b.getAttribute('aria-selected') === 'true')?.querySelector('[aria-label]')?.getAttribute('aria-label') ?? null,
    title: [...view.el.querySelectorAll('.plot-title')].map((t) => t.querySelector('[data-latex]')?.getAttribute('data-latex') ?? t.textContent),
    ticks: [...view.el.querySelectorAll('.plot-tick-mark')].map((t) => t.style.background),
    dimmed: ['a', 'b'].map((t) => label(t)?.classList.contains('plot-off') ?? null),
    dot: Number(view.el.querySelector('.plot-dot')?.getAttribute('cx')),
    at: ['−100', 'zero', '100'].map((t) => parseFloat(label(t)?.style.left)),
  };
})()`;

test('a plot waits for its cue, offers the tabs of its element and of the steps shown, and shows a tab with its own axis', { timeout: 60000 }, async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ motion: true });
  await page.goto(deckUrl('test/pages/plot-reveals.html'));
  await page.waitFor(deckSettled);

  const held = await page.evaluate(reveals('held'));
  assert.equal(held.playing, false);
  assert.equal(held.frame, 0);
  assert.equal(held.panels, 1);
  assert.deepEqual(held.tabs, []);
  const [lo, zero, hi] = held.at;
  assert.ok(Math.abs(zero - (lo + hi) / 2) < 1);
  assert.ok(Math.abs(held.dot - (zero + ((hi - zero) * Math.asinh(10)) / Math.asinh(100))) < 1);
  assert.deepEqual(held.dimmed, [false, true]);

  await page.evaluate('Reveal.next()');
  assert.equal((await page.evaluate(reveals('held'))).playing, true);
  await page.evaluate('Reveal.prev()');
  const back = await page.evaluate(reveals('held'));
  assert.equal(back.playing, false);
  assert.equal(back.frame, 0);

  await page.evaluate('Reveal.next(); Reveal.next()');
  const offered = await page.evaluate(reveals('offered'));
  assert.equal(offered.playing, true);
  assert.equal(offered.panels, 2);
  assert.deepEqual(offered.tabs, [['one', false, false], ['two', false, false], ['three', true, true]]);
  assert.deepEqual(offered.ticks, ['var(--violet)']);
  assert.equal((await page.evaluate(reveals('held'))).playing, false);

  await page.evaluate('Reveal.next()');
  assert.deepEqual((await page.evaluate(reveals('offered'))).tabs[2], ['three', false, false]);
  await page.evaluate('Reveal.next()');
  const third = await page.evaluate(reveals('offered'));
  assert.equal(third.tab, 'three');
  assert.ok(third.title.includes('y'));
  assert.ok(!third.title.includes('x'));
  assert.deepEqual(page.errors, []);
});

