import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { deckUrl, launch, printView } from '../scripts/chrome.mjs';
import { launch as launchDriver, safariSkip, serve } from '../scripts/webdriver.mjs';
import { choose, click, editorPage, places, render, state, undo } from './helpers/editor.mjs';

const PRINT = 300000;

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

function printedDeck(t, slides) {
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
<body data-paper="48in 36in">
<div class="reveal"><div class="slides">${slides}</div></div>
${['vendor/reveal/reveal', 'vendor/reveal/notes', 'beeson'].map(script).join('\n')}
<script>Beeson.start({});</script>
</body>
</html>`);
  return deckUrl(`${dir}/index.html`, 'print-pdf&still');
}

const SIZES = ['48 × 36 in', '36 × 48 in', 'A0 Landscape', 'A0 Portrait', 'Custom…'];
const ratio = (page) => page.evaluate(`(() => { const r = document.querySelector('.reveal .slides').getBoundingClientRect(); return r.width / r.height; })()`);
const bodyOf = async (page) => (await render(page)).match(/<body[^>]*>/)[0];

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

const LOOP = '<div class="backdrop" data-backdrop="tubes" data-loop style="width: 1920px; height: 1440px"></div>';

test('the canvases of a poster printed on a phone are within the area limit of Safari', { timeout: PRINT }, async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ width: 390, height: 844, mobile: true });
  await printView(page, printedDeck(t, `<section>${LOOP}</section>`));
  await page.waitFor(`document.querySelector('.backdrop canvas')?.width > 2000`);
  const [width, height] = await page.evaluate(`(() => { const c = document.querySelector('.backdrop canvas'); return [c.width, c.height]; })()`);
  assert.ok(width * height <= 4097 * 4097, `${width} by ${height} px`);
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
