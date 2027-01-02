import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deckSettled, deckUrl, launch, printView } from '../scripts/chrome.mjs';
import { systemOf } from '../src/poincare.ts';
import { ALPHAS, planeOf, shownTori, toriSpec } from '../src/tori.ts';


test('Beeson.remount, Beeson.preview, and Beeson.fitWindow display a backdrop for the editor', { timeout: 60000 }, async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(deckUrl('test-deck.html', 'still'));
  await page.waitFor(deckSettled);
  const out = await page.evaluate(`(async () => {
    const el = document.querySelector('.backdrop[data-backdrop="tubes"][data-cx="0.97"]');
    const { h, v } = Reveal.getIndices(el.closest('section'));
    Reveal.slide(h, v);
    const before = Beeson.backdrops.find((b) => b.el === el).trajectories.length;
    el.dataset.backdrop = 'wideRibbon';
    const o = Beeson.remount(el);
    await o.ready;
    const after = Beeson.backdrops.filter((b) => b.el === el);
    const div = document.createElement('div');
    div.style.cssText = 'position: fixed; left: 0; top: 0; width: 192px; height: 108px';
    div.dataset.backdrop = 'tubes';
    div.dataset.half = '0.5';
    div.dataset.cx = '0.97';
    document.body.append(div);
    const p = Beeson.preview(div);
    await p.ready;
    const count = Beeson.backdrops.length;
    const inked = (() => { const c = p.canvases[0], d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i]) n++; return n; })();
    const fitted = await Beeson.fitWindow(el);
    p.destroy();
    return { before, entries: after.length, same: after[0] === o, trajectories: o.trajectories.length, done: o.done, canvases: el.querySelectorAll(':scope > canvas').length, previewIn: Beeson.backdrops.includes(p), count, inked, fitted };
  })()`);
  assert.equal(out.entries, 1);
  assert.equal(out.same, true);
  assert.ok(out.trajectories > out.before, `${out.trajectories} trajectories of wideRibbon, ${out.before} of tubes`);
  assert.equal(out.done, true);
  assert.equal(out.canvases, 2);
  assert.equal(out.previewIn, false);
  assert.ok(out.inked > 100, `${out.inked} pixels of the preview are drawn`);
  assert.ok(out.fitted && out.fitted.half > 0 && Number.isFinite(out.fitted.cx), JSON.stringify(out.fitted));
});

const DOTS = 'test/pages/backdrops-dots.html';
const dotted = `(async () => {
  const out = [];
  for (const b of Beeson.backdrops) {
    const { h, v } = Reveal.getIndices(b.el.closest('section'));
    Reveal.slide(h, v);
    await b.ready;
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    b.complete();
    const inked = (c) => {
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      let n = 0, edge = 0, sum = 0, blue = 0;
      for (let y = 0; y < c.height; y++) {
        for (let x = 0; x < c.width; x++) {
          const i = 4 * (y * c.width + x);
          if (!d[i + 3]) continue;
          n++;
          sum += d[i] + d[i + 1] + d[i + 2];
          if (d[i + 2] >= d[i] && d[i + 2] >= d[i + 1]) blue++;
          if (x < 2 || y < 2 || x >= c.width - 2 || y >= c.height - 2) edge++;
        }
      }
      return { n, edge, tint: n ? Math.round(sum / n) : 0, blue: n ? blue / n : 0 };
    };
    const g = document.createElement('canvas').getContext('2d');
    const mark = () => {
      const tone = b.el.dataset.system?.startsWith('bicircular') ? '--data-5' : '--data-7';
      g.fillStyle = getComputedStyle(b.el).getPropertyValue(tone).trim();
      return [1, 3, 5].map((k) => parseInt(String(g.fillStyle).slice(k, k + 2), 16));
    };
    const center = (c) => {
      const sharp = c.width / b.el.offsetWidth, scale = b.el.offsetHeight / 2 / b.view.half;
      const { unit, center: rows, halos } = b.state.data;
      const read = ([px, py], dx, dy) => {
        const x = b.el.offsetWidth / 2 + (px * unit - b.view.cx) * scale, y = b.el.offsetHeight / 2 - (py * unit - b.view.cy) * scale;
        return [...c.getContext('2d').getImageData(Math.round((x + dx) * sharp), Math.round((y + dy) * sharp), 1, 1).data.slice(0, 3)];
      };
      const near = (rgb) => mark().every((v, i) => Math.abs(v - rgb[i]) < 40);
      const mid = rows[rows.length - 1], halo = halos[halos.length - 1];
      return { diagonal: near(read(mid, 2, 2)), side: near(read(mid, 3, 0)), halos: [0, 2].map((i) => near(read([halo[i], halo[i + 1]], 0, 0))) };
    };
    const c = b.canvases[0];
    const dark = inked(c);
    const mid = b.el.dataset.backdrop === 'poincare' && b.fittedToDrawing ? center(c) : null;
    document.documentElement.dataset.theme = 'light';
    b.redraw();
    const light = inked(c);
    const midLight = mid && center(c);
    document.documentElement.dataset.theme = 'dark';
    b.redraw();
    out.push({ name: b.el.closest('section').querySelector('h2').textContent, view: b.view, fitted: b.fittedToDrawing, extent: b.extent, span: b.span, period: b.period, done: b.done, canvases: b.el.querySelectorAll(':scope > canvas').length, dark, light, mid, midLight });
  }
  return out;
})()`;

test('the tori of data-tori, the system of data-system, and the plane of data-plane are read with their defaults', () => {
  const alphas = ALPHAS.map(Number);
  assert.deepEqual(ALPHAS, ['0.02', '0.04', '0.06', '0.08', '0.10', '0.12', '0.14', '0.16', '0.18', '0.20']);
  assert.deepEqual(shownTori(undefined, alphas), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.deepEqual(shownTori(' ', alphas), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.deepEqual(shownTori('0.10  0.02', alphas), [0, 4]);
  assert.deepEqual(shownTori('0.1 0.5', alphas), [4]);
  assert.deepEqual(shownTori('none', alphas), []);
  assert.equal(toriSpec(alphas.map(() => true)), null);
  assert.equal(toriSpec(alphas.map(() => false)), 'none');
  assert.equal(toriSpec(alphas.map((_, n) => n === 0 || n === 4)), '0.02 0.10');
  for (const shown of [[true, false, true], [false, false, false, false, false, false, false, false, false, true]]) {
    const all = alphas.map((_, n) => !!shown[n]);
    assert.deepEqual(shownTori(toriSpec(all), alphas), all.flatMap((on, n) => (on ? [n] : [])));
  }
  assert.equal(systemOf(undefined), 'earth-moon-l2');
  assert.equal(systemOf('sun-earth-l1'), 'sun-earth-l1');
  assert.equal(systemOf('bicircular-l1-horizontal'), 'bicircular-l1-horizontal');
  assert.equal(systemOf('bicircular-l1-vertical'), 'bicircular-l1-vertical');
  assert.equal(systemOf('toString'), 'earth-moon-l2');
  assert.equal(planeOf(undefined), 'xy');
  assert.equal(planeOf('xz'), 'xz');
  assert.equal(planeOf('yz'), 'xy');
});

test('a Poincaré section and the tori are displayed inside their boxes in both modes', { timeout: 120000 }, async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(deckUrl(DOTS, 'still'));
  await page.waitFor(deckSettled);
  const out = await page.evaluate(dotted);
  const [moon, sun, bicircular, all, one, two, none] = out;
  for (const b of out) {
    assert.equal(b.done, true, b.name);
    assert.equal(b.canvases, 1, b.name);
    assert.equal(b.period, 0, b.name);
    assert.ok(b.dark.n > 0 && b.light.n > 0, `${b.name}: ${b.dark.n} and ${b.light.n} pixels are drawn`);
    assert.notEqual(b.light.tint, b.dark.tint, `${b.name} is drawn in the same colors in both modes`);
  }
  for (const b of [moon, bicircular, all, one, two, none]) {
    assert.equal(b.fitted, true, b.name);
    assert.equal(b.dark.edge, 0, `${b.name} is cut at an edge of its box`);
    const scale = 540 / b.view.half;
    const slack = Math.min(720 - scale * (b.extent.x1 - b.extent.x0), 1080 - scale * (b.extent.y1 - b.extent.y0));
    assert.ok(slack > 27 && slack < 33, `${b.name}: the drawing is ${slack} px short of its box in the tighter direction`);
  }
  assert.deepEqual(sun.view, { cx: 0.1, cy: 0, half: 2 });
  assert.equal(sun.fitted, false);
  assert.ok(moon.dark.n > 5000, `${moon.dark.n} pixels of the section`);
  assert.ok(bicircular.dark.n > 5000, `${bicircular.dark.n} pixels of the bicircular section`);
  for (const mode of ['dark', 'light']) {
    assert.ok(bicircular[mode].blue > 0.95, `${bicircular[mode].blue} of the bicircular section is blue in the ${mode} mode`);
    assert.ok(moon[mode].blue < 0.8, `${moon[mode].blue} of the section in plasma is blue in the ${mode} mode`);
  }
  for (const mid of ['mid', 'midLight']) {
    assert.deepEqual(moon[mid], { diagonal: true, side: true, halos: [true, true] }, `${mid}: the elliptic center is not a disk, or the marks are not in --data-7`);
    assert.deepEqual(bicircular[mid], { diagonal: true, side: false, halos: [true, true] }, `${mid}: the hyperbolic center is not a cross, or the marks are not in --data-5`);
  }
  assert.ok(all.dark.n > two.dark.n && two.dark.n > 3 * none.dark.n, `${all.dark.n} pixels of ten tori, ${two.dark.n} of one, ${none.dark.n} of none`);
  assert.ok(Math.abs(moon.span - 0.5) < 1e-9 && Math.abs(sun.span - 13) < 1e-9, `${moon.span} ${sun.span}`);
  assert.ok(Math.abs(all.span - 23.1) < 1e-9, `${all.span}`);
  assert.ok(Math.abs(one.span - 14.4) < 1e-9 && Math.abs(none.span - 13.2) < 1e-9, `${one.span} ${none.span}`);
  assert.ok(one.extent.x1 - one.extent.x0 > 3 * (two.extent.x1 - two.extent.x0), 'the plane x, z is not drawn wider than the plane x, y');
  const warnings = await page.evaluate('window.warnings');
  assert.deepEqual(warnings.filter((w) => /data-tori/.test(w)), ['beeson: data-tori="0.5 0.04" is not none or a list of 0.02 to 0.20 in steps of 0.02']);
  assert.deepEqual(page.errors, []);
});

const PLAY = 'test/pages/backdrop-play.html';
const playState = `(() => { const b = Beeson.backdrops[0]; return { tracing: b.tracing, done: b.done, drawn: b.idx.some((j) => j > 0) }; })()`;
const HELD = { tracing: false, done: false, drawn: false };

test('a backdrop with a step of data-backdrop-play is kept at the start of its trace until this step, and traced from it on', { timeout: 120000 }, async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ motion: true });
  await page.goto(deckUrl(PLAY));
  await page.waitFor(deckSettled);
  await page.evaluate('Reveal.slide(1)');
  await page.waitFor('Reveal.getIndices().h === 1');
  await page.evaluate('new Promise((d) => requestAnimationFrame(() => requestAnimationFrame(d)))');
  assert.deepEqual(await page.evaluate(playState), HELD, 'the backdrop is not kept still before its step');
  assert.equal(await page.evaluate('Beeson.animated(Beeson.backdrops[0])'), false);
  await page.evaluate('Reveal.next()');
  await page.evaluate('new Promise((d) => requestAnimationFrame(() => requestAnimationFrame(d)))');
  assert.deepEqual(await page.evaluate(playState), HELD, 'the backdrop is started at the step before its own');
  await page.evaluate('Reveal.next()');
  await page.waitFor('Beeson.backdrops[0].tracing && Beeson.backdrops[0].idx.some((j) => j > 0)');
  assert.equal(await page.evaluate('Beeson.animated(Beeson.backdrops[0])'), true);
  await page.evaluate('Reveal.prev()');
  await page.waitFor('!Beeson.backdrops[0].tracing');
  assert.deepEqual(await page.evaluate(playState), HELD, 'the backdrop is not set back when its step is undone');
  await page.evaluate('Reveal.slide(2)');
  await page.waitFor('Reveal.getIndices().h === 2');
  await page.evaluate('Reveal.prev()');
  await page.waitFor('Reveal.getIndices().h === 1 && Beeson.backdrops[0].tracing');
  assert.equal(await page.evaluate(`document.querySelector('[data-backdrop-play]').classList.contains('visible')`), true);
  assert.deepEqual(page.errors, []);
});

const NORMAL_FORM = 'test/pages/backdrops-normal-form.html';
const toned = `((b) => {
  const css = getComputedStyle(b.el), probe = document.createElement('canvas').getContext('2d');
  const rgb = (name) => { probe.fillStyle = css.getPropertyValue(name).trim(); probe.fillRect(0, 0, 1, 1); return [...probe.getImageData(0, 0, 1, 1).data.slice(0, 3)]; };
  const tones = { violet: rgb('--violet'), accent: rgb('--accent') };
  const c = b.canvases[0], d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  const cx = c.width / 2, cy = c.height / 2, unit = c.height / 2;
  const out = { n: 0, corners: 0, width: c.width, height: c.height };
  for (const k of Object.keys(tones)) out[k] = { n: 0, rising: 0, falling: 0, off: 0 };
  for (let i = 0; i < d.length; i += 4) {
    const x = (i / 4) % c.width, y = Math.floor(i / 4 / c.width);
    if (d[i + 3] > 0 && Math.hypot((x - cx) / cx, (y - cy) / cy) > 1.05) out.corners++;
    if (d[i + 3] < 250) continue;
    out.n++;
    for (const [k, t] of Object.entries(tones)) {
      if (Math.abs(d[i] - t[0]) + Math.abs(d[i + 1] - t[1]) + Math.abs(d[i + 2] - t[2]) > 24) continue;
      const o = out[k];
      o.n++;
      if ((x - cx) * (y - cy) < 0) o.rising++;
      else o.falling++;
      o.off = Math.max(o.off, Math.abs((x - cx) + (y - cy)) / Math.SQRT2 / unit);
    }
  }
  return out;
})`;

function assertSaddle(drawn, label) {
  const { violet, accent } = drawn;
  assert.ok(drawn.n > 5000, `${label}: ${drawn.n} opaque pixels of the orbits`);
  assert.ok(violet.n > 500 && violet.falling > 20 * violet.rising, `${label}: the stable manifold is not drawn from the upper left to the lower right, ${JSON.stringify(violet)}`);
  assert.ok(accent.n > 500 && accent.rising > 20 * accent.falling, `${label}: the unstable manifold is not drawn from the lower left to the upper right, ${JSON.stringify(accent)}`);
  assert.equal(drawn.corners, 0, `${label}: the drawing is not faded toward the edge of its box`);
}

test('each page of the print view displays the normal form complete', { timeout: 120000 }, async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await printView(page, deckUrl(NORMAL_FORM, 'print-pdf'));
  const pages = await page.evaluate(`[...document.querySelectorAll('.pdf-page')].map((p) => {
    const el = p.querySelector('.backdrop');
    const b = Beeson.backdrops.find((o) => o.el === el);
    return { done: b.done, ...${toned}(b) };
  })`);
  assert.equal(pages.length, 2);
  for (const [i, p] of pages.entries()) {
    assert.equal(p.done, true);
    assertSaddle(p, `page ${i + 1}`);
  }
  assert.deepEqual(page.errors, []);
});


