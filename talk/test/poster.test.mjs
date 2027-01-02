import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deckUrl, launch, openDeck, printView } from '../scripts/chrome.mjs';
import { launch as launchDriver, safariSkip, serve } from '../scripts/webdriver.mjs';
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

for (const [browser, skip] of Object.entries({ firefox: false, safari: safariSkip() })) {
  test(`a poster is laid out at its paper size in the print view of ${browser}`, { skip, timeout: PRINT }, async (t) => {
    const server = await serve('.');
    const driver = await launchDriver(browser);
    t.after(async () => {
      await driver.close();
      server.close();
    });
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
