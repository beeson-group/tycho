import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { editorPage, render } from './helpers/editor.mjs';

let browser;
before(async () => {
  browser = await launch({ timeout: 180000 });
});
after(async () => {
  await browser?.close();
});

const DESKTOP = { width: 1600, height: 1000 };
const PHONE = { width: 390, height: 844, mobile: true };
const WIDEST = 360;

const SLIDES = `[...document.querySelectorAll('.reveal .slides > section')]`;
const DRAWN = `[...document.querySelectorAll('.pic[data-drawn]')].reduce((sum, pic) => sum + Number(pic.dataset.drawn), 0)`;
const DRAWN_SLIDES = `[...document.querySelectorAll('.beeson-edit-nav .row .pic')].flatMap((pic, i) => (pic.dataset.drawn ? [i] : []))`;
const RESTED = `document.querySelectorAll('.beeson-edit-nav .row .pic').length === ${SLIDES}.length
  && [...document.querySelectorAll('.beeson-edit-nav .row .pic')].every((pic) => !pic.checkVisibility() || (innerWidth < 600 && pic.hasAttribute('data-away')) || (pic.shadowRoot?.querySelector('.beeson-thumb') && !pic.hasAttribute('data-due')))`;
const TILES = `(() => {
  const box = document.querySelector('.beeson-edit-sorter .groups').getBoundingClientRect();
  const slides = ${SLIDES};
  const heading = (root) => [...(root?.querySelectorAll('h1, h2') ?? [])].find((h) => !h.closest('aside.notes, .backdrop')) ?? null;
  return [...document.querySelectorAll('.beeson-edit-sorter .tile')].map((tile, i) => {
    const pic = tile.querySelector('.pic');
    const r = pic.getBoundingClientRect();
    const drawn = heading(pic.shadowRoot);
    return { i, seen: r.height > 0 && r.bottom > box.top && r.top < box.bottom, want: heading(slides[i])?.textContent ?? null, text: drawn && getComputedStyle(drawn).display !== 'none' && drawn.getClientRects().length ? drawn.textContent : null };
  });
})()`;
const FIRST_FRAME = `new Promise((done) => {
  void window.BeesonEditor.exec('view.lightTable').then(() => requestAnimationFrame(() => {
    const paint = new MessageChannel();
    paint.port1.onmessage = () => done(${TILES});
    paint.port2.postMessage(0);
  }));
})`;

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function settled(page) {
  let last = -1;
  for (let same = 0; same < 4; ) {
    const now = await page.evaluate(DRAWN);
    same = now === last ? same + 1 : 0;
    last = now;
    await sleep(250);
  }
  return last;
}

async function open(t, size, { deck = 'index.html', script } = {}) {
  const page = await editorPage(browser, { deck, query: 'edit', clear: true, page: size, client: script });
  t.after(() => page.close().catch(() => {}));
  await page.waitFor(RESTED, 60000);
  await settled(page);
  return page;
}

const toggle = (page) => page.evaluate(`window.BeesonEditor.exec('view.lightTable').then(() => true)`);
const keep = (page) => page.evaluate(`(() => { window.kept = [...document.querySelectorAll('.beeson-edit-sorter .pic')].map((pic) => pic.shadowRoot?.querySelector('.beeson-thumb') ?? null); return window.kept.filter(Boolean).length; })()`);
const replaced = (page) => page.evaluate(`[...document.querySelectorAll('.beeson-edit-sorter .pic')].flatMap((pic, i) => (window.kept[i] && pic.shadowRoot?.querySelector('.beeson-thumb') !== window.kept[i] ? [i] : []))`);

function complete(tiles, what) {
  const seen = tiles.filter((tile) => tile.seen);
  assert.ok(seen.length >= 3, `only ${seen.length} tiles are in view ${what}`);
  for (const { i, want, text } of seen) if (want !== null) assert.equal(text, want, `the tile of slide ${i + 1} does not display its slide in the first frame ${what}`);
  return seen;
}

test('the slide sorter displays every tile in view in its first frame and draws no slide, at its first and its second opening', { timeout: 180000 }, async (t) => {
  const page = await open(t, DESKTOP);
  const drawn = await page.evaluate(DRAWN);
  complete(await page.evaluate(FIRST_FRAME), 'at the first opening');
  assert.equal(await settled(page), drawn, 'slides are drawn again at the first opening');
  assert.ok((await keep(page)) >= 3);
  await toggle(page);
  complete(await page.evaluate(FIRST_FRAME), 'at the second opening');
  assert.equal(await settled(page), drawn, 'slides are drawn again at the second opening');
  assert.deepEqual(await replaced(page), [], 'tiles are filled again at the second opening');
  assert.deepEqual(page.errors, []);
});

test('the size slider of the slide sorter scales the tiles without a new picture, with canvases that are sharp in the largest tile', { timeout: 180000 }, async (t) => {
  const page = await open(t, DESKTOP);
  await toggle(page);
  const drawn = await settled(page);
  await keep(page);
  const sizes = `[...document.querySelectorAll('.beeson-edit-sorter .pic')].filter((pic) => pic.shadowRoot?.querySelector('.beeson-thumb')).map((pic) => {
    const box = pic.getBoundingClientRect();
    const slide = pic.shadowRoot.querySelector('.slides').getBoundingClientRect();
    return { off: Math.abs(slide.width - box.width), soft: [...pic.shadowRoot.querySelectorAll('.beeson-thumb canvas')].filter((c) => c.width).flatMap((c) => { const r = c.getBoundingClientRect(); return r.width > 0 && c.width < r.width * devicePixelRatio - 1 ? [c.className + ' ' + c.width + ' in ' + r.width] : []; }) };
  })`;
  for (const width of [120, 300, WIDEST]) {
    await page.evaluate(`(() => { const slider = document.querySelector('.beeson-edit-sorter input[type=range]'); slider.value = '${width}'; slider.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    for (const { off, soft } of await page.evaluate(sizes)) {
      assert.ok(off < 1, `a slide is ${off} px off the width of its tile at ${width} px`);
      assert.deepEqual(soft, [], `a canvas has fewer pixels than its place at ${width} px`);
    }
    assert.equal(await settled(page), drawn, `slides are drawn again at ${width} px`);
    assert.deepEqual(await replaced(page), [], `tiles are filled again at ${width} px`);
  }
  assert.deepEqual(page.errors, []);
});

test('a section that is closed while the size slider is moved has complete tiles of the new size in the first frame after it is opened again', { timeout: 180000 }, async (t) => {
  const page = await open(t, DESKTOP);
  await toggle(page);
  await settled(page);
  const head = `document.querySelectorAll('.beeson-edit-sorter .head')[1]`;
  await page.evaluate(`${head}.click()`);
  await sleep(500);
  assert.equal(await page.evaluate(`${head}.getAttribute('aria-expanded')`), 'false', 'the section is not closed, and the case is not checked');
  await page.evaluate(`(() => { const slider = document.querySelector('.beeson-edit-sorter input[type=range]'); slider.value = '300'; slider.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await sleep(500);
  const tiles = await page.evaluate(`new Promise((done) => {
    ${head}.click();
    requestAnimationFrame(() => {
      const paint = new MessageChannel();
      paint.port1.onmessage = () => done(${TILES}.map((tile) => {
        const pic = document.querySelectorAll('.beeson-edit-sorter .tile .pic')[tile.i];
        return { ...tile, off: Math.abs((pic.shadowRoot?.querySelector('.slides')?.getBoundingClientRect().width ?? 0) - pic.getBoundingClientRect().width) };
      }));
      paint.port2.postMessage(0);
    });
  })`);
  for (const { i, off } of complete(tiles, 'after the section is opened')) assert.ok(off < 1, `slide ${i + 1} is ${off} px off the width of its tile`);
  assert.deepEqual(page.errors, []);
});

test('an edit while the slide sorter is closed is in its tile in the first frame of the next opening, and no other tile is filled again', { timeout: 180000 }, async (t) => {
  const page = await open(t, DESKTOP);
  await toggle(page);
  await settled(page);
  await keep(page);
  await toggle(page);
  await page.evaluate(`(() => { ${SLIDES}[3].querySelector('h2').textContent = 'Changed while closed'; return true; })()`);
  await sleep(500);
  await page.waitFor(RESTED, 30000);
  const tiles = complete(await page.evaluate(FIRST_FRAME), 'after the edit');
  assert.equal(tiles.find((tile) => tile.i === 3)?.text, 'Changed while closed');
  assert.deepEqual(await replaced(page), [3]);
  assert.deepEqual(page.errors, []);
});

test('the tile of a hidden slide, which has no thumbnail in the navigator, is complete in the first frame', { timeout: 180000 }, async (t) => {
  const page = await open(t, DESKTOP);
  await page.evaluate(`Reveal.slide(2)`);
  await page.evaluate(`window.BeesonEditor.exec('slide.hide')`);
  await render(page);
  await page.evaluate(`Reveal.slide(4)`);
  await sleep(500);
  await settled(page);
  assert.equal(await page.evaluate(`document.querySelectorAll('.beeson-edit-nav .row .pic')[2].checkVisibility()`), false, 'the hidden slide has a thumbnail, and the case is not checked');
  const tiles = complete(await page.evaluate(FIRST_FRAME), 'with a hidden slide');
  assert.ok(tiles.some((tile) => tile.i === 2), 'the tile of the hidden slide is not in view, and the case is not checked');
  assert.deepEqual(page.errors, []);
});

const NAV_OFF = `try { localStorage.setItem('beeson-nav', '0'); } catch {}`;

test('without a navigator, the tiles in view are complete in the first frame', { timeout: 180000 }, async (t) => {
  const page = await open(t, DESKTOP, { script: NAV_OFF });
  assert.equal(await page.evaluate(`document.querySelector('.beeson-edit-nav .row .pic').checkVisibility()`), false, 'the navigator is shown, and the case is not checked');
  complete(await page.evaluate(FIRST_FRAME), 'without a navigator');
  await page.waitFor(`${TILES}.every((tile) => !tile.seen || tile.want === null || tile.text === tile.want)`, 30000);
  assert.deepEqual(page.errors, []);
});

test('on a phone, only the slides whose tiles are in view are drawn before the slide sorter is opened', { timeout: 180000 }, async (t) => {
  const page = await open(t, PHONE);
  const ahead = await page.evaluate(DRAWN_SLIDES);
  const seen = complete(await page.evaluate(FIRST_FRAME), 'on a phone').map((tile) => tile.i);
  assert.equal(seen[0], 0);
  assert.deepEqual(ahead.slice(0, seen.length), seen, 'the slides drawn ahead are not those in view');
  assert.ok(ahead.length <= seen.length + 2, `${ahead.length} slides are drawn ahead for ${seen.length} tiles in view`);
  await page.evaluate(`document.querySelector('.beeson-edit-sorter .tile:last-child').scrollIntoView()`);
  await page.waitFor(`${TILES}.every((tile) => !tile.seen || tile.want === null || tile.text === tile.want)`, 30000);
  assert.deepEqual(page.errors, []);
});
