import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { deckSettled, deckUrl, launch, openDeck, printView } from '../scripts/chrome.mjs';
import { launch as launchDriver, safariSkip, serve } from '../scripts/webdriver.mjs';
import { bodyTag, posterSlide } from '../app/server/posters.ts';
import { choose, click, editorPage, places, render, state, undo } from './helpers/editor.mjs';
import { paperText, parsePaper, slideSizeOf } from '../src/paper.ts';

const PRINT = 300000;

test('a paper size is read in inches, millimeters, and centimeters', () => {
  assert.deepEqual(parsePaper('48in 36in'), { width: 48, height: 36, unit: 'in' });
  assert.deepEqual(parsePaper('841mm 1189mm'), { width: 841, height: 1189, unit: 'mm' });
  assert.deepEqual(parsePaper('59.4cm 84.1cm'), { width: 59.4, height: 84.1, unit: 'cm' });
  for (const wrong of [null, '', '48in', '48in 36mm', '0in 36in', '48 36', '900in 36in', '48in 36in; }']) assert.equal(parsePaper(wrong), null, String(wrong));
  assert.equal(paperText(parsePaper('841mm 1189mm')), '841mm 1189mm');
});

test('the long side of a poster is 1920 px', () => {
  const size = (text) => Object.values(slideSizeOf(parsePaper(text)));
  assert.deepEqual(size('48in 36in'), [1920, 1440]);
  assert.deepEqual(size('36in 48in'), [1440, 1920]);
  assert.deepEqual(size('1189mm 841mm'), [1920, 1358]);
  assert.deepEqual(size('841mm 1189mm'), [1358, 1920]);
});

function printed(pdf) {
  const text = pdf.toString('latin1');
  const boxes = [...text.matchAll(/\/MediaBox \[([^\]]+)\]/g)].map(([, box]) => box.trim().split(/\s+/).map(Number));
  const images = [...text.matchAll(/\/Subtype \/Image\b[^>]*?\/Width (\d+)[^>]*?\/Height (\d+)|\/Width (\d+)[^>]*?\/Height (\d+)[^>]*?\/Subtype \/Image\b/g)].map((m) => [Number(m[1] ?? m[3]), Number(m[2] ?? m[4])]);
  return { boxes, images };
}

test('a poster is printed on one page of its paper size, with sharp orbits', { timeout: PRINT }, async (t) => {
  const papers = { '48in 36in': [3456, 2592], '36in 48in': [2592, 3456], '1189mm 841mm': [3370.39, 2383.94] };
  const browser = await launch();
  t.after(() => browser.close());
  for (const [paper, points] of Object.entries(papers)) {
    const page = await browser.newPage();
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `new MutationObserver((_, o) => { if (document.body) { document.body.dataset.paper = '${paper}'; o.disconnect(); } }).observe(document, { childList: true, subtree: true })` });
    await printView(page, deckUrl('test/pages/poster.html', 'print-pdf&still'));
    const corner = await page.evaluate(`(() => {
      const r = document.querySelector('.corner').getBoundingClientRect(), p = document.querySelector('.pdf-page').getBoundingClientRect();
      return [(r.right - p.left) / p.width, document.querySelectorAll('.pdf-page').length];
    })()`);
    const { boxes, images } = printed(await page.pdf());
    assert.equal(boxes.length, 1, paper);
    boxes[0].slice(2).forEach((side, i) => assert.ok(Math.abs(side - points[i]) < 1.5, `${paper}: ${boxes[0]}`));
    assert.equal(corner[1], 1);
    if (paper === '48in 36in') {
      assert.ok(Math.abs(corner[0] - 1) < 1e-3, `the corner is at ${corner[0]}`);
      assert.ok(images.some(([w]) => w / 48 >= 150), `images of ${images.join(' and ')} px`);
    }
    await page.close();
  }
});

test('a deck without a paper size keeps its 16:9 slides', { timeout: PRINT }, async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await printView(page, deckUrl('test/pages/video-steps.html', 'print-pdf&still'));
  const { boxes } = printed(await page.pdf());
  assert.equal(boxes.length, 4);
  for (const box of boxes) assert.deepEqual(box.slice(2).map(Math.round), [1440, 810]);
});

test('a poster has the shape of its paper in the show, without a progress bar and a slide number', { timeout: PRINT }, async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await openDeck(page, deckUrl('test/pages/poster.html'));
  await page.waitFor(`window.Reveal?.isReady()`);
  const { ratio, shown } = await page.evaluate(`(() => {
    const r = document.querySelector('.reveal .slides').getBoundingClientRect();
    return { ratio: r.width / r.height, shown: ['.progress', '.slide-number'].filter((s) => document.querySelector(s)?.checkVisibility()) };
  })()`);
  assert.ok(Math.abs(ratio - 4 / 3) < 1e-3, `the ratio is ${ratio}`);
  assert.deepEqual(shown, []);
});

function deckWith(t, slides, { body = '<body data-paper="48in 36in">', options = '{}', query = 'still' } = {}) {
  const dir = mkdtempSync('test/pages/poster-');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const theme = '../../../theme';
  const style = (name) => `<link rel="stylesheet" href="${theme}/${name}.css">`;
  const script = (name) => `<script src="${theme}/${name}.js"></script>`;
  writeFileSync(`${dir}/index.html`, `<!doctype html>
<html lang="en" data-theme="light">
<head>
<meta charset="utf-8">
${['vendor/reveal/reset', 'vendor/reveal/reveal', 'vendor/fonts/stix-two-text', 'beeson'].map(style).join('\n')}
${['mathjax-config', 'vendor/mathjax/tex-svg'].map(script).join('\n')}
</head>
${body}
<div class="reveal"><div class="slides">${slides}</div></div>
${['vendor/reveal/reveal', 'vendor/reveal/notes', 'beeson'].map(script).join('\n')}
<script>Beeson.start(${options});</script>
</body>
</html>`);
  return deckUrl(`${dir}/index.html`, query);
}

const SIZES = ['48 × 36 in', '36 × 48 in', 'A0 Landscape', 'A0 Portrait', 'Custom…'];
const shownIn = (page, selector) => page.evaluate(`[...document.querySelectorAll('${selector}')].filter((el) => el.checkVisibility()).map((el) => (el.getAttribute('aria-label') ?? el.textContent).trim())`);
const ratio = (page) => page.evaluate(`(() => { const r = document.querySelector('.reveal .slides').getBoundingClientRect(); return r.width / r.height; })()`);
const bodyOf = async (page) => (await render(page)).match(/<body[^>]*>/)[0];

test('the editor of a poster has one page, without the navigator, the steps, the show, and the notes', { timeout: PRINT }, async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const talk = await editorPage(browser);
  const page = await editorPage(browser, { deck: 'test/pages/poster.html' });
  const [inTalk, inPoster] = [await shownIn(talk, '.beeson-edit-top .tb, .beeson-edit-menubar button'), await shownIn(page, '.beeson-edit-top .tb, .beeson-edit-menubar button')];
  assert.ok(inTalk.some((name) => name.startsWith('Play')), inTalk.join(', '));
  assert.ok(!inPoster.some((name) => /^(Play|Preview|Add Slide|Slide$|Steps)/.test(name)), inPoster.join(', '));
  assert.deepEqual(await shownIn(page, '.beeson-edit-nav'), []);
  for (const id of ['file.present', 'file.export.pptx', 'view.notes', 'view.lightTable', 'slide.new']) assert.equal((await state(page, id))?.enabled ?? false, false, id);
  assert.equal((await state(talk, 'poster.size.1')).enabled, false);
});

test('the size of a poster is changed in the editor, its objects stay in place, and Undo takes it back', { timeout: PRINT }, async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  for (const width of [1440, 390]) {
    const page = await editorPage(browser, { deck: 'test/pages/poster.html', page: { width, height: 900, mobile: width < 600 } });
    if (!(await state(page, 'shell.format')).checked) await page.evaluate(`window.BeesonEditor.exec('shell.format').then(() => true)`);
    const corner = () => page.evaluate(`(() => { const { offsetLeft, offsetTop } = document.querySelector('.corner'); return [offsetLeft, offsetTop]; })()`);
    const [at, rest] = [await corner(), await places(page, '.ed-num, .ed-drop .value')];
    await click(page, '.beeson-edit-inspector .ed-drop [aria-label="Size"]');
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('.beeson-edit-menu .item .label')].map((e) => e.textContent)`), SIZES);
    await page.evaluate(`document.querySelectorAll('.beeson-edit-menu .item')[3].click()`);
    await page.waitFor(`document.body.dataset.paper === '841mm 1189mm'`);
    await page.waitFor(`document.querySelector('.reveal .slides').offsetWidth === 1358`);
    assert.ok(Math.abs((await ratio(page)) - 1358 / 1920) < 2e-3);
    assert.equal(await bodyOf(page), '<body data-paper="841mm 1189mm">');
    assert.deepEqual(await corner(), at);
    assert.deepEqual(await places(page, '.ed-num, .ed-drop .value'), rest);
    await choose(page, 'Size', 'Custom…');
    await page.evaluate(`window.BeesonEditor.exec('poster.size.set', { width: 24, height: 36, unit: 'in' })`);
    assert.equal(await bodyOf(page), '<body data-paper="24in 36in">');
    await undo(page);
    await undo(page);
    await page.waitFor(`document.body.dataset.paper === '48in 36in' && document.querySelector('.reveal .slides').offsetWidth === 1920`);
    assert.equal(await render(page), page.source);
    await page.close();
  }
});

test('the two templates keep every object on the page in each size', { timeout: PRINT }, async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  for (const template of ['better', 'manifolds']) {
    for (const text of ['48in 36in', '36in 48in', '1189mm 841mm', '841mm 1189mm']) {
      const paper = parsePaper(text);
      const page = await browser.newPage();
      await openDeck(page, deckWith(t, posterSlide({ template, paper }, null).html.replaceAll('src="figures/', 'src="../../../figures/'), { body: bodyTag(paper) }));
      await page.waitFor(`[...document.querySelectorAll('section > .math')].every((math) => math.querySelector('mjx-container'))`);
      await page.waitFor(deckSettled);
      const out = await page.evaluate(`(() => {
        const s = document.querySelector('.reveal .slides').getBoundingClientRect();
        return [...document.querySelectorAll('.slides section > :not([data-locked])')].filter((el) => el.checkVisibility()).filter((el) => { const r = el.getBoundingClientRect(); return r.left < s.left - 1 || r.top < s.top - 1 || r.right > s.right + 1 || r.bottom > s.bottom + 1; }).map((el) => el.outerHTML.slice(0, 80));
      })()`);
      assert.deepEqual(out, [], `${template}, ${text}`);
      assert.equal(await page.evaluate(`[...document.images].filter((image) => !image.naturalWidth).length`), 0);
      await page.close();
    }
  }
});

const LOOP = '<div class="backdrop" data-backdrop="tubes" data-loop style="width: 1920px; height: 1440px"></div>';

test('a poster with speaker notes is one page, and its dots have 150 dots per inch', { timeout: PRINT }, async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await printView(page, deckWith(t, `<section><div class="backdrop" data-backdrop="poincare" style="width: 1920px; height: 1440px"></div><aside class="notes">A note</aside></section>`, { options: "{ showNotes: 'separate-page' }", query: 'print-pdf&still' }));
  await page.waitFor(`document.querySelector('.backdrop canvas')?.width > 300`);
  assert.ok((await page.evaluate(`document.querySelector('.backdrop canvas').width`)) / 48 >= 150);
  assert.equal(printed(await page.pdf()).boxes.length, 1);
});

test('the canvases of a poster printed on a phone are within the area limit of Safari', { timeout: PRINT }, async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ width: 390, height: 844, mobile: true });
  await printView(page, deckWith(t, `<section>${LOOP}</section>`, { query: 'print-pdf&still' }));
  await page.waitFor(`document.querySelector('.backdrop canvas')?.width > 2000`);
  const [width, height] = await page.evaluate(`(() => { const c = document.querySelector('.backdrop canvas'); return [c.width, c.height]; })()`);
  assert.ok(width * height <= 4097 * 4097, `${width} by ${height} px`);
});

test('nothing moves on a poster in the show, while the same backdrop moves on a talk', { timeout: PRINT }, async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  for (const [body, moves] of [['<body data-paper="48in 36in">', false], ['<body>', true]]) {
    const page = await browser.newPage({ motion: true });
    await openDeck(page, deckWith(t, `<section>${LOOP}</section>`, { body, query: '' }));
    await page.waitFor(`document.querySelector('.backdrop canvas')?.width > 300`);
    await new Promise((done) => setTimeout(done, 500));
    assert.equal(await page.evaluate(`!!Beeson.backdrops[0].raf`), moves, body);
    await page.close();
  }
});

test('a backdrop of a 16:9 talk is fitted to the slide also when its section has a height of its own', { timeout: PRINT }, async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const fitted = [];
  for (const style of ['', ' style="height: 800px"']) {
    const page = await browser.newPage();
    await openDeck(page, deckWith(t, `<section${style}><div class="backdrop" data-backdrop="tubes" style="left: 960px; top: 100px; width: 800px; height: 600px"></div></section>`, { body: '<body>' }));
    fitted.push(await page.evaluate(`Beeson.fitWindow(document.querySelector('.backdrop'))`));
    await page.close();
  }
  assert.ok(fitted[0].half > 0);
  assert.deepEqual(fitted[1], fitted[0]);
});

for (const [browser, skip] of Object.entries({ firefox: false, safari: safariSkip() })) {
  test(`a poster is laid out at its paper size in the print view of ${browser}`, { skip, timeout: PRINT }, async (t) => {
    const server = await serve('.');
    t.after(() => server.close());
    const driver = await launchDriver(browser);
    t.after(() => driver.close());
    const page = driver.newPage();
    await page.goto(`${server.origin}/test/pages/poster.html?print-pdf&still`);
    await page.waitFor(`!!document.querySelector('.pdf-page > section') && Beeson.backdrops.length > 0 && document.querySelector('.backdrop canvas')?.width > 4000`, 60000);
    const shown = await page.evaluate(`(() => {
      const p = document.querySelector('.pdf-page').getBoundingClientRect(), c = document.querySelector('.corner').getBoundingClientRect();
      const canvas = document.querySelector('.backdrop canvas'), small = Object.assign(document.createElement('canvas'), { width: 480, height: 360 }), g = small.getContext('2d');
      g.drawImage(canvas, 0, 0, 480, 360);
      const inked = g.getImageData(0, 0, 480, 360).data.filter((v, i) => i % 4 === 3 && v > 0).length;
      return { page: [p.width, p.height], corner: [c.right - p.left, c.bottom - p.top], width: canvas.width, inked };
    })()`);
    shown.page.forEach((side, i) => assert.ok(Math.abs(side - [4608, 3456][i]) < 2, `the page is ${shown.page}`));
    shown.corner.forEach((side, i) => assert.ok(Math.abs(side - [4608, 3456][i]) < 3, `the corner is at ${shown.corner}`));
    assert.ok(shown.width / 48 >= 150, `the canvas is ${shown.width} px wide`);
    assert.ok(shown.inked > 1000, `${shown.inked} points of the orbits are displayed`);
  });
}
