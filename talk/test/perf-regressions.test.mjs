import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { deckSettled, launch } from '../scripts/chrome.mjs';
import { loopFade } from '../src/plot.ts';
import { fitView } from '../src/trajectories.ts';
import { clickText, editorPage, press, type } from './helpers/editor.mjs';

const TALK = resolve(import.meta.dirname, '..');

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

function linkTalkAssets(dir) {
  symlinkSync(join(TALK, 'theme'), join(dir, 'theme'));
  symlinkSync(join(TALK, 'brand'), join(dir, 'brand'));
}

function makeTrajectories(count = 400, points = 1950) {
  let seed = 123456789;
  const next = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 0x100000000) * 2 - 1;
  return Array.from({ length: count }, (_, k) => {
    const pts = new Float64Array(points * 2);
    for (let i = 0; i < points; i++) {
      const a = (i / points) * Math.PI * 2;
      pts[2 * i] = Math.cos(a) * (0.5 + 0.4 * next()) + 0.1 * Math.sin(k);
      pts[2 * i + 1] = Math.sin(a) * (0.5 + 0.4 * next()) + 0.1 * Math.cos(k);
    }
    return { pts };
  });
}

function makeDeckHtml(slides) {
  return `<!doctype html>
<html lang="en" data-theme="dark">
<head>
<meta charset="utf-8">
<link rel="stylesheet" href="theme/vendor/reveal/reset.css">
<link rel="stylesheet" href="theme/vendor/reveal/reveal.css">
<link rel="stylesheet" href="theme/beeson.css">
</head>
<body>
<div class="reveal"><div class="slides">
${slides.join('\n')}
</div></div>
<script src="theme/mathjax-config.js"></script>
<script src="theme/vendor/mathjax/tex-svg.js"></script>
<script src="theme/vendor/reveal/reveal.js"></script>
<script src="theme/beeson.js"></script>
<script>Beeson.start({});</script>
</body>
</html>`;
}

function makePlotMarkup(id, duration, extraAttrs = '', extraTabs = []) {
  const n = 40;
  const vals = Array.from({ length: n }, (_, i) => i / (n - 1));
  const pts = vals.map((t) => [Math.cos(t * Math.PI * 2), Math.sin(t * Math.PI * 2)]);
  const spec = {
    duration,
    hold: 0.2,
    fade: 0.2,
    panels: [{ id: 'p', axes: false, x: { range: [-1.4, 1.4] }, y: { range: [-1.4, 1.4] }, equal: true, margin: [6, 6, 6, 6], curves: [{ circle: [0, 0, 1], width: 1.5 }] }],
    marks: [{ id: 'm', panel: 'p', kind: 'trace', size: 8, width: 2, fade: 1.5 }],
    tabs: [{ name: 'main', values: vals, data: { m: { points: pts, ghost: 0 } } }, ...extraTabs],
  };
  return `<script type="application/json" id="${id}">${JSON.stringify(spec)}</script><div class="plot bare" data-plot="${id}"${extraAttrs} style="width:160px;height:160px;display:inline-block;"></div>`;
}

test('fitView fits 779,600 segments within budget and caches repeats identically', () => {
  const trajectories = makeTrajectories(400, 1950);
  const box = { left: 0, top: 0, width: 1920, height: 1080 };
  const slide = { width: 1920, height: 1080 };
  const t0 = performance.now();
  const first = fitView(trajectories, box, slide);
  const firstMs = performance.now() - t0;
  const t1 = performance.now();
  const second = fitView(trajectories, box, slide);
  const secondMs = performance.now() - t1;
  assert.ok(first && Number.isFinite(first.cx) && Number.isFinite(first.cy) && first.half > 0);
  assert.deepEqual(second, first);
  assert.ok(secondMs < firstMs / 10, `cached fitView took ${secondMs.toFixed(3)} ms after ${firstMs.toFixed(2)} ms`);
  if (!process.env.CI) assert.ok(firstMs < 400, `first fitView took ${firstMs.toFixed(2)} ms`);
});

test('mountRest typesets a 60-slide MathJax deck incrementally and prioritizes jumped slides', { timeout: 120_000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'tycho-perf-math-'));
  linkTalkAssets(root);
  const slides = Array.from({ length: 60 }, (_, i) =>
    `<section><h2>Slide ${i + 1}</h2><p>Formula \\(x_{${i}}^2 + y_{${i}}^2 = ${i + 1}\\).</p></section>`,
  );
  writeFileSync(join(root, 'index.html'), makeDeckHtml(slides));
  const browser = await launch();
  t.after(async () => {
    await browser.close();
    rmSync(root, { recursive: true, force: true });
  });
  const page = await browser.newPage({ width: 1440, height: 900, scale: 2, motion: true });
  await page.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `window.__lt = []; new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__lt.push({ start: e.startTime, dur: e.duration }); }).observe({ type: 'longtask', buffered: true });`,
  });
  await page.goto(pathToFileURL(join(root, 'index.html')).href);
  await page.waitFor(`window.Reveal?.isReady?.() && !document.body.hasAttribute('data-unfinished')`, 30_000);
  const afterReady = await page.evaluate(`performance.now()`);
  await page.evaluate(`Reveal.slide(50)`);
  await page.waitFor(`document.querySelectorAll('.reveal .slides > section')[50].querySelectorAll('mjx-container').length > 0`, 10_000);
  await sleep(1200);
  const result = await page.evaluate(`({
    firstMath: document.querySelectorAll('.reveal .slides > section')[0].querySelectorAll('mjx-container').length,
    slide50Math: document.querySelectorAll('.reveal .slides > section')[50].querySelectorAll('mjx-container').length,
    laterLong: window.__lt.filter((e) => e.start > ${afterReady}).map((e) => e.dur),
  })`);
  assert.ok(result.firstMath > 0);
  assert.ok(result.slide50Math > 0);
  if (!process.env.CI) {
    const worst = result.laterLong.length ? Math.max(...result.laterLong) : 0;
    assert.ok(worst <= 80, `mountRest had a ${worst.toFixed(1)} ms long task after first slide`);
  }
  assert.deepEqual(page.errors, []);
});

for (const deferred of [false, true])
  test(`a slide that is opened before its formulas are typeset shows no TeX source, with MathJax loaded ${deferred ? 'later' : 'by the deck'}`, { timeout: 60_000 }, async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'tycho-perf-raw-'));
    linkTalkAssets(root);
    const formulas = (i) => Array.from({ length: 12 }, (_, k) => `<p>Formula \\(x_{${i}}^{${k}} + y_{${i}}^2 = ${i * k}\\).</p>`).join('');
    const html = makeDeckHtml(Array.from({ length: 60 }, (_, i) => `<section><h2>Slide ${i + 1}</h2>${formulas(i)}</section>`));
    const math = '<script src="theme/mathjax-config.js"></script>\n<script src="theme/vendor/mathjax/tex-svg.js"></script>';
    const later = `<script>window.__slidesDefer = { mathjaxConfig: 'theme/mathjax-config.js', mathjax: 'theme/vendor/mathjax/tex-svg.js', rest: [] };</script>`;
    writeFileSync(join(root, 'index.html'), deferred ? html.replace(math, later) : html);
    const browser = await launch();
    t.after(async () => {
      await browser.close();
      rmSync(root, { recursive: true, force: true });
    });
    const page = await browser.newPage({ width: 1280, height: 720, motion: true });
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `for (const type of ['beeson:math-ready', 'beeson:ready']) document.addEventListener(type, () => { window[type] = true; });` });
    await page.goto(pathToFileURL(join(root, 'index.html')).href);
    await page.waitFor(`window[${JSON.stringify(deferred ? 'beeson:ready' : 'beeson:math-ready')}] === true`, 30_000);
    const seen = await page.evaluate(`(async () => {
      const raw = (slide) => !slide.hasAttribute('data-loading') && slide.textContent.includes('\\\\(');
      const out = [];
      for (const at of [30, 45, 20]) {
        const slide = Reveal.getSlides()[at];
        const early = slide.textContent.includes('\\\\(');
        Reveal.slide(at);
        let shown = 0;
        for (let k = 0; k < 30; k++) {
          await new Promise((done) => requestAnimationFrame(done));
          if (raw(slide)) shown++;
        }
        out.push({ early, shown, typeset: slide.querySelectorAll('mjx-container').length });
      }
      return out;
    })()`);
    assert.ok(seen.some((s) => s.early), 'every slide was typeset before it was opened, hence nothing is tested');
    assert.deepEqual(seen.map(({ shown, typeset }) => ({ shown, typeset })), [30, 45, 20].map(() => ({ shown: 0, typeset: 12 })));
    assert.deepEqual(page.errors, []);
  });

test('multi-plot slide shares one rAF loop, pauses hidden-fragment plots, and pauses 1-frame tabs', { timeout: 120_000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'tycho-perf-plots-'));
  linkTalkAssets(root);
  const stillTab = { name: 'still', values: [0], data: { m: { points: [[1, 0]], ghost: 0 } } };
  const slide0 = `<section><h2>Intro</h2></section>`;
  const slide1 = `<section><h2>Plots</h2>
    ${makePlotMarkup('p1', 4.0, '', [stillTab])}
    ${makePlotMarkup('p2', 4.5)}
    ${makePlotMarkup('p3', 5.0)}
    ${makePlotMarkup('p4', 5.5)}
    <div class="fragment" data-fragment-index="1">${makePlotMarkup('p5', 5.2)}</div>
  </section>`;
  writeFileSync(join(root, 'index.html'), makeDeckHtml([slide0, slide1]));
  const browser = await launch();
  t.after(async () => {
    await browser.close();
    rmSync(root, { recursive: true, force: true });
  });
  const page = await browser.newPage({ width: 1440, height: 900, scale: 2, motion: true });
  await page.goto(pathToFileURL(join(root, 'index.html')).href);
  await page.waitFor(deckSettled, 30_000);
  const stats = await page.evaluate(`(async () => {
    Reveal.slide(1);
    await new Promise((r) => setTimeout(r, 200));
    const playingHidden = Beeson.plots.filter((p) => p.playing).length;
    const p5PlayingHidden = Beeson.plots[4].playing;
    let rafCalls = 0;
    let ticks = 0;
    let running = true;
    const orig = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (cb) => {
      rafCalls++;
      return orig(cb);
    };
    const countTicks = () => {
      if (!running) return;
      ticks++;
      orig(countTicks);
    };
    orig(countTicks);
    await new Promise((r) => setTimeout(r, 300));
    running = false;
    window.requestAnimationFrame = orig;
    Reveal.nextFragment();
    await new Promise((r) => setTimeout(r, 150));
    const playingShown = Beeson.plots.filter((p) => p.playing).length;
    Beeson.plots[0].setTab(1);
    const p1PlayingStillTab = Beeson.plots[0].playing;
    Beeson.plots[0].setTab(0);
    const p1PlayingResumed = Beeson.plots[0].playing;
    return { playingHidden, p5PlayingHidden, playingShown, p1PlayingStillTab, p1PlayingResumed, rafCalls, ticks };
  })()`);
  assert.equal(stats.playingHidden, 4);
  assert.equal(stats.p5PlayingHidden, false);
  assert.equal(stats.playingShown, 5);
  assert.equal(stats.p1PlayingStillTab, false);
  assert.equal(stats.p1PlayingResumed, true);
  assert.ok(stats.rafCalls <= stats.ticks + 4, `expected shared rAF loop, got ${stats.rafCalls} calls over ${stats.ticks} frames`);
  assert.deepEqual(page.errors, []);
});

test('plot-only deck builds MathJax SVG font cache without clipping axis titles and typesets speaker notes', { timeout: 120_000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'tycho-perf-cache-'));
  linkTalkAssets(root);
  const spec = {
    duration: 4,
    hold: 0.2,
    fade: 0.2,
    panels: [{ id: 'p', axes: true, x: { range: [-1, 1], ticks: [-1, 0, 1], title: 'x' }, y: { range: [-1, 1], ticks: [-1, 0, 1], title: 'y' }, equal: true, margin: [24, 24, 48, 48], curves: [{ circle: [0, 0, 0.8], width: 1.5 }] }],
    marks: [{ id: 'm', panel: 'p', kind: 'points', size: 8, width: 2 }],
    tabs: [
      { name: 'lin', label: 'Linear', values: [0, 1], data: { m: [[0, 0], [0.5, 0.5]] } },
      { name: 'still', label: 'Still', values: [0], data: { m: [[0, 0]] } },
    ],
  };
  const slide0 = `<section><h2>Plots</h2><script type="application/json" id="only-plot">${JSON.stringify(spec)}</script><div class="plot bare" data-plot="only-plot" style="width:480px;height:360px;"></div></section>`;
  const slide1 = `<section><h2>Notes only</h2><p>Plain text.</p><aside class="notes">Remember \\(\\alpha + \\beta = 1\\).</aside></section>`;
  writeFileSync(join(root, 'index.html'), makeDeckHtml([slide0, slide1]));
  const browser = await launch();
  t.after(async () => {
    await browser.close();
    rmSync(root, { recursive: true, force: true });
  });
  const page = await browser.newPage({ width: 1440, height: 900, scale: 2, motion: true });
  await page.goto(pathToFileURL(join(root, 'index.html')).href);
  await page.waitFor(deckSettled, 30_000);
  await sleep(600);
  const check = await page.evaluate(`(() => {
    const cache = document.getElementById('MJX-SVG-global-cache');
    const uses = [...document.querySelectorAll('.plot svg use')];
    const broken = uses.filter((u) => {
      const ref = u.getAttribute('href') || u.getAttribute('xlink:href') || '';
      return ref.startsWith('#') && !document.getElementById(ref.slice(1));
    }).length;
    const area = document.querySelector('.plot-area');
    const contain = area ? getComputedStyle(area).contain : '';
    const labels = [...document.querySelectorAll('.plot .plot-labels .plot-axis-title, .plot .plot-labels .plot-tick')];
    const areaRect = area ? area.getBoundingClientRect() : null;
    const overflowVisible = area ? getComputedStyle(area).overflow !== 'hidden' && getComputedStyle(area).overflow !== 'clip' : false;
    const notesMath = document.querySelectorAll('.reveal .slides > section')[1].querySelectorAll('aside.notes mjx-container').length;
    const tabTexts = [...document.querySelectorAll('.plot-tabs button')].map((b) => b.textContent.trim());
    return { hasCache: !!cache, useCount: uses.length, broken, contain, overflowVisible, labelCount: labels.length, areaBottom: areaRect?.bottom ?? 0, notesMath, tabTexts };
  })()`);
  assert.equal(check.hasCache, true);
  assert.ok(check.useCount > 0);
  assert.equal(check.broken, 0);
  assert.equal(check.contain.includes('paint'), false, `plot-area contain must not clip paint: ${check.contain}`);
  assert.equal(check.overflowVisible, true);
  assert.ok(check.notesMath > 0, 'speaker notes formula was not typeset');
  assert.deepEqual(page.errors, []);
});

test('title backdrop WebGL mid-trace glow matches Canvas2D without blob saturation', { timeout: 120_000 }, async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const sampleAt = async (disableGl) => {
    const page = await browser.newPage({ width: 1440, height: 900, scale: 2, motion: true });
    if (disableGl) {
      await page.send('Page.addScriptToEvaluateOnNewDocument', {
        source: `const orig = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = function(t, ...a) { return t === 'webgl' || t === 'webgl2' ? null : orig.call(this, t, ...a); };`,
      });
    }
    await page.goto(pathToFileURL(join(TALK, 'test-deck.html')).href);
    await page.waitFor(deckSettled, 30_000);
    const out = await page.evaluate(`(async () => {
      const b = Beeson.backdrops.find((o) => o.el.closest('section.title'));
      const now = performance.now();
      b.t0 = now - 5000;
      b.finished = false;
      b.idx = b.trajectories.map((s) => {
        const tau = (5 / b.duration) * b.Tmax;
        let j = 0;
        while (j < s.times.length - 1 && s.times[j + 1] <= tau) j++;
        return j;
      });
      b.redraw();
      b.flushFrame?.();
      const src = b.base;
      const c = document.createElement('canvas');
      c.width = 360;
      c.height = 225;
      const ctx = c.getContext('2d');
      ctx.drawImage(src, 0, 0, c.width, c.height);
      const data = ctx.getImageData(0, 0, c.width, c.height).data;
      let sum = 0;
      let bright = 0;
      for (let i = 3; i < data.length; i += 4) {
        sum += data[i];
        if (data[i] > 200) bright++;
      }
      return { alphaSum: sum, bright };
    })()`);
    await page.close();
    return out;
  };
  const gl = await sampleAt(false);
  const c2d = await sampleAt(true);
  const ratio = gl.bright / Math.max(1, c2d.bright);
  assert.ok(ratio >= 0.6 && ratio <= 1.4, `WebGL bright pixel ratio ${ratio.toFixed(2)} diverges from Canvas2D (${gl.bright} vs ${c2d.bright})`);
  const alphaRatio = gl.alphaSum / Math.max(1, c2d.alphaSum);
  assert.ok(alphaRatio >= 0.7 && alphaRatio <= 1.3, `WebGL alpha sum ratio ${alphaRatio.toFixed(2)} diverges from Canvas2D (${gl.alphaSum} vs ${c2d.alphaSum})`);
});

test('editor mode flip updates CSS-only thumbs in place without long tasks and settles own-canvas thumbs', { timeout: 120_000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'tycho-perf-editor-'));
  linkTalkAssets(root);
  const slides = Array.from({ length: 116 }, (_, i) =>
    `<section><h2>Slide ${i + 1}</h2><p>Plain slide content ${i + 1}.</p></section>`,
  );
  writeFileSync(join(root, 'index.html'), makeDeckHtml(slides));
  const browser = await launch();
  t.after(async () => {
    await browser.close();
    rmSync(root, { recursive: true, force: true });
  });
  const page = await browser.newPage({ width: 1440, height: 900, scale: 2, motion: true });
  await page.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `window.__lt = []; new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__lt.push(e.duration); }).observe({ type: 'longtask', buffered: true });`,
  });
  await page.goto(`${pathToFileURL(join(root, 'index.html')).href}?edit&theme=dark`);
  await page.waitFor(`window.BeesonEditor && window.BeesonEditor.ready.then(() => true)`, 30_000);
  await page.waitFor(`document.querySelectorAll('.beeson-edit-nav .row .pic').length === 116 && !document.querySelector('.beeson-edit-nav [data-due]')`, 30_000);
  const styled = await page.evaluate(`[...document.querySelectorAll('.beeson-edit-nav .row .pic')].map((pic) => getComputedStyle(pic.shadowRoot.querySelector('h2')).display !== 'none')`);
  assert.equal(styled[0], true, 'the thumbnail of the first slide is not shown');
  assert.ok(styled.filter(Boolean).length < 40, `${styled.filter(Boolean).length} of 116 thumbnails are styled`);
  const flip = await page.evaluate(`(async () => {
    const pic = document.querySelectorAll('.beeson-edit-nav .row .pic')[0];
    const thumbBefore = pic.shadowRoot.querySelector('.beeson-thumb');
    const drawnBefore = Number(pic.dataset.drawn ?? 0);
    window.__lt = [];
    window.BeesonEditor.exec('view.slideDark');
    await new Promise((r) => setTimeout(r, 1500));
    const thumbAfter = pic.shadowRoot.querySelector('.beeson-thumb');
    return {
      sameNode: thumbBefore === thumbAfter,
      theme: thumbAfter?.dataset.theme,
      drawnDelta: Number(pic.dataset.drawn ?? 0) - drawnBefore,
      dueLeft: document.querySelectorAll('.beeson-edit-nav [data-due]').length,
      tasks: [...window.__lt],
    };
  })()`);
  assert.equal(flip.sameNode, true);
  assert.equal(flip.theme, 'light');
  assert.ok(flip.drawnDelta >= 1);
  assert.equal(flip.dueLeft, 0);
  if (!process.env.CI) {
    const worst = flip.tasks.length ? Math.max(...flip.tasks) : 0;
    assert.ok(worst <= 80, `editor flip had a ${worst.toFixed(1)} ms long task`);
  }
  assert.deepEqual(page.errors, []);

  const own = await browser.newPage({ width: 1440, height: 900, scale: 2 });
  t.after(() => own.close().catch(() => {}));
  await own.goto(`${pathToFileURL(join(TALK, 'test/pages/editor-far-thumbs.html')).href}?edit`);
  await own.waitFor(`window.BeesonEditor && window.BeesonEditor.ready.then(() => true)`, 30_000);
  await own.evaluate(`(Reveal.slide(6), true)`);
  await sleep(1200);
  const delta = await own.evaluate(`(async () => {
    const pic = document.querySelectorAll('.beeson-edit-nav .row .pic')[6];
    const before = Number(pic?.dataset.drawn ?? 0);
    await new Promise((r) => setTimeout(r, 3500));
    return Number(pic?.dataset.drawn ?? 0) - before;
  })()`);
  assert.equal(delta, 0);
  assert.deepEqual(own.errors, []);
});

test('a backdrop has the size of the window after a resize on another slide', { timeout: 60_000 }, async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ width: 1440, height: 900 });
  await page.goto(`${pathToFileURL(join(TALK, 'test-deck.html')).href}?still`);
  await page.waitFor(deckSettled, 30_000);
  await page.evaluate(`(Reveal.slide(1), true)`);
  await page.send('Emulation.setDeviceMetricsOverride', { width: 960, height: 600, deviceScaleFactor: 1, mobile: false });
  await sleep(500);
  const sizes = await page.evaluate(`(async () => {
    Reveal.slide(0);
    await new Promise((done) => setTimeout(done, 300));
    const { el, base } = Beeson.backdrops.find((o) => Reveal.getCurrentSlide().contains(o.el));
    const box = el.getBoundingClientRect();
    return { box: [Math.round(box.width), Math.round(box.height)], canvas: [base.width, base.height], window: innerWidth };
  })()`);
  assert.equal(sizes.window, 960);
  assert.deepEqual(sizes.canvas, sizes.box);
  assert.deepEqual(page.errors, []);
});

test('stillBox draws an off-screen tycho-viewer once per thumbnail update', { timeout: 120_000 }, async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ width: 1440, height: 900, scale: 2 });
  await page.goto(`${pathToFileURL(join(TALK, 'test-deck-3d.html')).href}?edit&still&theme=dark`);
  await page.waitFor(`window.BeesonEditor && window.BeesonEditor.ready.then(() => true)`, 30_000);
  await page.waitFor(`document.querySelector('tycho-viewer')?.shadowRoot?.querySelector('canvas')`, 60_000);
  await sleep(500);
  const calls = await page.evaluate(`(async () => {
    const v = document.querySelector('tycho-viewer');
    let count = 0;
    const orig = v.draw.bind(v);
    v.draw = (...args) => { count++; return orig(...args); };
    v.seek(1e9);
    v.seek(v.time * 0.42);
    await new Promise((r) => setTimeout(r, 800));
    return count;
  })()`);
  assert.ok(calls >= 1 && calls <= 2, `expected off-screen viewer thumbnail to draw once, got ${calls}`);
  assert.deepEqual(page.errors, []);
});

test('uncounted slides typeset speaker notes in the background and update figure themes', { timeout: 120_000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'tycho-perf-uncounted-'));
  linkTalkAssets(root);
  const figData = {
    probe: {
      hash: 'h1',
      width: 80,
      height: 40,
      scale: 1,
      parts: [],
      inputs: [],
      dark: '<svg id="tikz-probe-dark-svg"><rect width="80" height="40" fill="#ffffff"/></svg>',
      light: '<svg id="tikz-probe-light-svg"><rect width="80" height="40" fill="#000000"/></svg>',
    },
  };
  const slide0 = `<section><h2>Intro</h2><p>First slide.</p></section>`;
  const slide1 = `<section data-visibility="uncounted"><h2>Hidden</h2><div class="tikz" data-figure="probe"></div><aside class="notes">Recall \\(\\mathcal{L}_{1}\\).</aside></section>`;
  const html = makeDeckHtml([slide0, slide1]).replace(
    '<script src="theme/beeson.js"></script>',
    `<script>window.beesonFigures = ${JSON.stringify(figData)};</script>\n<script src="theme/beeson.js"></script>`,
  );
  writeFileSync(join(root, 'index.html'), html);
  const browser = await launch();
  t.after(async () => {
    await browser.close();
    rmSync(root, { recursive: true, force: true });
  });
  const page = await browser.newPage({ width: 1440, height: 900, scale: 2, motion: true });
  await page.goto(pathToFileURL(join(root, 'index.html')).href);
  await page.waitFor(deckSettled, 30_000);
  await page.waitFor(`document.querySelectorAll('.reveal .slides > section')[1].querySelectorAll('aside.notes mjx-container').length > 0`, 10_000);
  await page.waitFor(`!!document.querySelectorAll('.reveal .slides > section')[1].querySelector('.tikz svg rect')`, 10_000);
  const darkFill = await page.evaluate(`document.querySelectorAll('.reveal .slides > section')[1].querySelector('.tikz svg rect').getAttribute('fill')`);
  assert.equal(darkFill, '#ffffff');
  await page.evaluate(`window.__redrawn = false; document.addEventListener('beeson:redrawn', () => { window.__redrawn = true; }, { once: true });`);
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'd', code: 'KeyD', windowsVirtualKeyCode: 68 });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'd', code: 'KeyD', windowsVirtualKeyCode: 68 });
  await page.waitFor(`window.__redrawn === true`, 10_000);
  const lightFill = await page.evaluate(`document.querySelectorAll('.reveal .slides > section')[1].querySelector('.tikz svg rect').getAttribute('fill')`);
  assert.equal(lightFill, '#000000');
  assert.deepEqual(page.errors, []);

  const deckPage = await browser.newPage({ width: 1440, height: 900, scale: 2, motion: true });
  t.after(() => deckPage.close().catch(() => {}));
  await deckPage.goto(pathToFileURL(join(TALK, 'test-deck.html')).href);
  await deckPage.waitFor(deckSettled, 30_000);
  await deckPage.waitFor(`document.querySelectorAll('.reveal .slides > section aside.notes')[6]?.querySelectorAll('mjx-container').length > 0`, 15_000);
  const noteCheck = await deckPage.evaluate(`(() => {
    const notes = [...document.querySelectorAll('.reveal .slides > section aside.notes')];
    return { index: Reveal.getIndices().h, note6Math: notes[6]?.querySelectorAll('mjx-container').length ?? 0 };
  })()`);
  assert.equal(noteCheck.index, 0);
  assert.ok(noteCheck.note6Math > 0, 'test-deck note 6 was not typeset in the background');
  assert.deepEqual(deckPage.errors, []);
});

const LOOKS = `const seen = (el) => { const c = getComputedStyle(el); return Number(c.opacity) * Number(/opacity\\(([\\d.e-]+)\\)/.exec(c.filter)?.[1] ?? 1); };`;

test('in the fade of a loop, the labels of a plot follow the fade at once, and a label that is not due or not shown yet stays hidden', { timeout: 120_000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'tycho-perf-fade-'));
  linkTalkAssets(root);
  const spec = {
    duration: 0.4,
    hold: 0,
    fade: 0.4,
    panels: [{ id: 'p', axes: false, x: { range: [0, 1] }, y: { range: [0, 1] }, equal: true, margin: [6, 6, 6, 6], curves: [{ points: [[0, 0], [1, 1]], width: 1.5 }] }],
    marks: [{ id: 'l', panel: 'p', kind: 'label' }, { id: 'later', panel: 'p', kind: 'label' }, { id: 'e', panel: 'p', kind: 'events' }],
    tabs: [{
      name: 'main',
      values: [0, 1],
      data: {
        l: { at: [[0.2, 0.2], [0.8, 0.8]], text: ['now', 'now'] },
        later: { at: [[0.4, 0.2], [0.6, 0.8]], text: ['step', 'step'] },
        e: [{ frame: 1, at: [0.5, 0.5], text: 'event' }],
      },
    }],
  };
  const slide0 = `<section><h2>Fade</h2><script type="application/json" id="fade-lbl">${JSON.stringify(spec)}</script><div class="plot bare" data-plot="fade-lbl" style="width:240px;height:240px;"></div><span class="fragment" data-plot-show="later"></span></section>`;
  writeFileSync(join(root, 'index.html'), makeDeckHtml([slide0]));
  const browser = await launch();
  t.after(async () => {
    await browser.close();
    rmSync(root, { recursive: true, force: true });
  });
  const page = await browser.newPage({ width: 1440, height: 900, scale: 2, motion: true });
  await page.goto(pathToFileURL(join(root, 'index.html')).href);
  await page.waitFor(deckSettled, 30_000);
  const at = (ms) => page.evaluate(`(async () => {
    ${LOOKS}
    const view = Beeson.plots[0];
    view.pause();
    view.u = 0;
    view.draw();
    await new Promise((r) => setTimeout(r, 500));
    view.t0 = 1000;
    view.pass = 0;
    view.tick(1000 + ${ms});
    await new Promise((r) => setTimeout(r, 40));
    const of = (text) => [...view.el.querySelectorAll('.plot-labels .plot-mark')].filter((l) => (l.querySelector('[aria-label]')?.getAttribute('aria-label') ?? l.textContent) === text).map((l) => Math.round(100 * seen(l)) / 100);
    return { now: of('now'), step: of('step'), event: of('event') };
  })()`);
  const { now, step } = await at(600);
  assert.deepEqual(now, [0, 0]);
  assert.deepEqual(step.filter(Boolean), []);
  const end = await at(760);
  assert.deepEqual(end.now, [0, Math.round(100 * (2 * loopFade(0.76, 0.4, 0, 0.4) - 1)) / 100]);
  assert.deepEqual(end.step.filter(Boolean), [], 'the label of a later step is shown');
  assert.equal(end.event.at(-1), 0, 'the label of an event is shown before its frame');
  assert.deepEqual(page.errors, []);
});

test('the knob of a plot stays at the end of the line behind it when the readout gets wider', { timeout: 60_000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'tycho-perf-knob-'));
  linkTalkAssets(root);
  const spec = {
    duration: 4,
    parameter: { label: 'A long name of the parameter', digits: 4 },
    panels: [{ id: 'p', x: { range: [0, 1] }, y: { range: [0, 1] } }],
    marks: [{ id: 'm', panel: 'p', kind: 'points' }],
    tabs: [{ name: 'a', values: [0.5, 50000, 0.5], data: { m: [[0, 0], [1, 1], [0, 0]] } }],
  };
  writeFileSync(join(root, 'index.html'), makeDeckHtml([`<section><h2>Knob</h2><script type="application/json" id="k">${JSON.stringify(spec)}</script><div class="plot" data-plot="k" style="width:700px;height:500px;"></div></section>`]));
  const browser = await launch();
  t.after(async () => {
    await browser.close();
    rmSync(root, { recursive: true, force: true });
  });
  const page = await browser.newPage({ width: 1440, height: 900, scale: 2 });
  await page.goto(pathToFileURL(join(root, 'index.html')).href);
  await page.waitFor(deckSettled, 30_000);
  const seen = await page.evaluate(`(async () => {
    const view = Beeson.plots[0];
    const box = (name) => view.el.querySelector(name).getBoundingClientRect();
    view.pause();
    const out = [];
    for (const u of [0, 1, 2]) {
      view.u = u;
      view.draw();
      const knob = box('.plot-knob'), fill = box('.plot-fill'), bar = box('.plot-scrub');
      out.push({ off: Math.abs(knob.left + knob.width / 2 - fill.right), share: fill.width / bar.width, bar: bar.width });
      await new Promise((r) => setTimeout(r, 100));
    }
    return out;
  })()`);
  assert.ok(seen[1].bar < seen[0].bar - 5, 'the readout does not get wider, so this test proves nothing');
  seen.forEach(({ off, share }, i) => {
    assert.ok(off < 0.5, `the knob is ${off.toFixed(1)} px from the end of its line`);
    assert.ok(Math.abs(share - i / 2) < 0.01, `the line covers ${share} of the bar`);
  });
  assert.deepEqual(page.errors, []);
});

test('fade-out and semi-fade-out plots play while visible and 1-frame tab play button toggles', { timeout: 120_000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'tycho-perf-frags-'));
  linkTalkAssets(root);
  const stillTab = { name: 'still', values: [0], data: { m: { points: [[1, 0]], ghost: 0 } } };
  const slide0 = `<section><h2>Intro</h2></section>`;
  const slide1 = `<section><h2>Fragments</h2>
    <div class="fragment fade-out" data-fragment-index="1">${makePlotMarkup('pf1', 4.0)}</div>
    <div class="fragment semi-fade-out" data-fragment-index="2">${makePlotMarkup('pf2', 4.0)}</div>
    ${makePlotMarkup('pf3', 4.0, '', [stillTab])}
  </section>`;
  writeFileSync(join(root, 'index.html'), makeDeckHtml([slide0, slide1]));
  const browser = await launch();
  t.after(async () => {
    await browser.close();
    rmSync(root, { recursive: true, force: true });
  });
  const page = await browser.newPage({ width: 1440, height: 900, scale: 2, motion: true });
  await page.goto(pathToFileURL(join(root, 'index.html')).href);
  await page.waitFor(deckSettled, 30_000);
  const out = await page.evaluate(`(async () => {
    Reveal.slide(1);
    await new Promise((r) => setTimeout(r, 200));
    const [p1, p2, p3] = Beeson.plots;
    const before = { p1: p1.playing, p2: p2.playing, p3: p3.playing };
    Reveal.nextFragment();
    await new Promise((r) => setTimeout(r, 150));
    const afterFadeOut = { p1: p1.playing, p2: p2.playing };
    Reveal.nextFragment();
    await new Promise((r) => setTimeout(r, 150));
    const afterSemiFadeOut = { p2: p2.playing };
    const tabs = [...p3.el.querySelectorAll('.plot-tabs button')];
    const playBtn = p3.el.querySelector('.plot-play');
    tabs[1].click();
    const onStill = { playing: p3.playing, label: playBtn.getAttribute('aria-label') };
    playBtn.click();
    const pausedOnStill = { playing: p3.playing, label: playBtn.getAttribute('aria-label') };
    tabs[0].click();
    const backPaused = { playing: p3.playing, label: playBtn.getAttribute('aria-label') };
    tabs[1].click();
    const stillAgain = { playing: p3.playing, label: playBtn.getAttribute('aria-label') };
    playBtn.click();
    const armedOnStill = { playing: p3.playing, label: playBtn.getAttribute('aria-label') };
    tabs[0].click();
    const backResumed = { playing: p3.playing, label: playBtn.getAttribute('aria-label') };
    return { before, afterFadeOut, afterSemiFadeOut, onStill, pausedOnStill, backPaused, stillAgain, armedOnStill, backResumed };
  })()`);
  assert.deepEqual(out.before, { p1: true, p2: true, p3: true });
  assert.deepEqual(out.afterFadeOut, { p1: false, p2: true });
  assert.deepEqual(out.afterSemiFadeOut, { p2: true });
  assert.deepEqual(out.onStill, { playing: false, label: 'Pause' });
  assert.deepEqual(out.pausedOnStill, { playing: false, label: 'Play' });
  assert.deepEqual(out.backPaused, { playing: false, label: 'Play' });
  assert.deepEqual(out.stillAgain, { playing: false, label: 'Play' });
  assert.deepEqual(out.armedOnStill, { playing: false, label: 'Pause' });
  assert.deepEqual(out.backResumed, { playing: true, label: 'Pause' });
  assert.deepEqual(page.errors, []);
});

test('a thumbnail shows an edit after which the mode is switched, with the Navigator open and hidden', { timeout: 60_000 }, async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await editorPage(browser, { deck: 'test/pages/table-steps.html' });
  const drawn = `document.querySelectorAll('.beeson-edit-nav .row .pic').length === 2 && !document.querySelector('.beeson-edit-nav [data-due]')`;
  await page.waitFor(drawn, 20_000);
  const thumb = `(() => { const root = document.querySelector('.beeson-edit-nav .row .pic').shadowRoot; return [root.querySelector('h2').textContent, root.querySelector('.beeson-thumb').dataset.theme]; })()`;
  const flip = async () => {
    const theme = await page.evaluate(`document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'`);
    await page.evaluate(`(BeesonEditor.exec('view.slideDark'), 1)`);
    await page.waitFor(`document.documentElement.dataset.theme === '${theme}'`, 10_000);
    return theme;
  };
  const settled = async (text, theme) => {
    await page.waitFor(`${drawn} && ${thumb}[1] === '${theme}'`, 20_000);
    await sleep(400);
    assert.deepEqual(await page.evaluate(thumb), [text, theme]);
  };
  await clickText(page, '.reveal .slides section.present h2');
  await press(page, 'End');
  await type(page, ' open');
  await settled('Rows shown one at a time open', await flip());
  await page.evaluate(`(BeesonEditor.exec('view.navigator'), 1)`);
  await page.waitFor(`!document.querySelector('.beeson-edit-nav .row .pic').checkVisibility()`);
  await type(page, ' hidden');
  await sleep(600);
  const theme = await flip();
  await sleep(1200);
  await page.evaluate(`(BeesonEditor.exec('view.navigator'), 1)`);
  await settled('Rows shown one at a time open hidden', theme);
  assert.deepEqual(page.errors, []);
});
