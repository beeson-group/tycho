import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { deckSettled, launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { byteExact, clickText, drag, press, saveAndReopen, selectFigure, type } from './helpers/editor.mjs';

const PLATFORMS = ['mac', 'other'];
const FIG = '.reveal section.present .figure-box > img';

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

async function open(t, platform, width = 1600) {
  const page = await browser.newPage({ width, height: 1000 });
  t.after(() => page.close());
  await page.send('Storage.clearDataForOrigin', { origin: server.origin, storageTypes: 'local_storage' });
  await page.goto(`${server.origin}/test-deck.html?edit&still&edit-platform=${platform}`);
  await page.waitFor(deckSettled);
  await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
  page.source = readFileSync('test-deck.html', 'utf8');
  const status = await page.evaluate(`window.BeesonEditor.open(${JSON.stringify(page.source)})`);
  assert.deepEqual(status.problems, []);
  return page;
}

const frames = (page) => page.evaluate('new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))');
const stage = (page) => page.evaluate(`(() => { const s = window.BeesonEditorShell.stage; return { zoom: s.zoom, scale: s.scale, fit: s.fitScale(), viewport: s.viewport.toJSON(), left: s.el.scrollLeft, top: s.el.scrollTop }; })()`);
const setZoom = async (page, z) => { await page.evaluate(`window.BeesonEditorShell.stage.setZoom(${z})`); await frames(page); };

const rectOf = (page, selector) => page.evaluate(`(() => { const r = [...document.querySelectorAll(${JSON.stringify(selector)})].map((e) => e.getBoundingClientRect()).find((r) => r.width && r.height); return r && r.toJSON(); })()`);

async function figureSlide(page) {
  await page.evaluate(`Reveal.slide(Reveal.getIndices(document.querySelector('.reveal .slides section .figure-box > img').closest('section')).h)`);
  await frames(page);
}

async function centerOn(page, at) {
  await page.evaluate(`(() => { const s = window.BeesonEditorShell.stage; const v = s.viewport; s.el.scrollLeft += ${at.x} - (v.left + v.width / 2); s.el.scrollTop += ${at.y} - (v.top + v.height / 2); })()`);
  await frames(page);
}

const wheel = (page, at, { dx = 0, dy = 0, modifiers = 0 } = {}) => page.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: at.x, y: at.y, deltaX: dx, deltaY: dy, modifiers });

test('a pinch of the trackpad zooms the canvas about the pointer', async (t) => {
  const page = await open(t, 'mac');
  await page.evaluate(`window.BeesonEditor.exec('shell.format')`);
  await figureSlide(page);
  const img = await rectOf(page, FIG);
  const at = { x: img.left + img.width / 3, y: img.top + img.height / 3 };
  const under = () => page.evaluate(`window.BeesonEditorShell.stage.toSlide(${JSON.stringify(at)})`);
  const before = await under();
  for (let i = 0; i < 4; i++) await wheel(page, at, { dy: -40, modifiers: 2 });
  await frames(page);
  const s = await stage(page);
  assert.ok(s.zoom > s.fit * 1.5, `the pinch zoomed to ${s.zoom} from ${s.fit}`);
  const now = await under();
  assert.ok(Math.abs(now.x - before.x) < 1 && Math.abs(now.y - before.y) < 1, `the point under the pointer moved from ${JSON.stringify(before)} to ${JSON.stringify(now)}`);
  assert.deepEqual(page.errors, []);
});

for (const platform of PLATFORMS) {
  test(`a drag and a resize of a figure write the same slide px at 50, 100, and 200 percent as at Fit, on the platform ${platform}`, async (t) => {
    const widthWithoutAutoscrollAtDragEnds = 1800;
    const page = await open(t, platform, widthWithoutAutoscrollAtDragEnds);
    await figureSlide(page);
    const lines = page.source.split('\n');
    const figureBox = async () => (await page.evaluate('window.BeesonEditor.render()')).split('\n').filter((l, i) => l !== lines[i]).join('\n');
    const undo = async () => { await press(page, 'Mod+Z'); await frames(page); };
    const clear = async () => {
      for (let i = 0; i < 3 && !(await page.evaluate(`document.querySelector('.beeson-frame.selected').hidden`)); i++) await press(page, 'Escape');
      assert.equal(await page.evaluate(`document.querySelector('.beeson-frame.selected').hidden`), true, 'the selection is not cleared');
    };
    const ready = async (z) => {
      await setZoom(page, z);
      const r = await rectOf(page, FIG);
      if (z !== null) await centerOn(page, { x: r.left + r.width / 2, y: r.top + r.height / 2 });
      await clear();
      await selectFigure(page, FIG);
      return (await stage(page)).scale;
    };
    const free = platform === 'mac' ? 'Meta' : 'Alt';
    const results = {};
    for (const z of [null, 0.5, 1, 2]) {
      let s = await ready(z);
      await drag(page, FIG, { dx: 60 * s, dy: 40 * s, modifiers: free });
      await frames(page);
      const moved = await figureBox();
      await undo();
      await byteExact(page);
      await setZoom(page, z);
      const off = await page.evaluate(`(() => { const s = window.BeesonEditorShell.stage; const r = [...document.querySelectorAll(${JSON.stringify(FIG)})].map((e) => e.getBoundingClientRect()).find((r) => r.width); return s.toSlide({ x: r.left + r.width / 2, y: 0 }).x - 960; })()`);
      if (z !== null) {
        const r = await rectOf(page, FIG);
        await centerOn(page, { x: r.left + r.width / 2 - ((off - 3) * z) / 2, y: r.top + r.height / 2 });
      }
      await clear();
      await selectFigure(page, FIG);
      s = (await stage(page)).scale;
      await drag(page, FIG, { dx: -(off - 3) * s, dy: 0 });
      await frames(page);
      const snapped = await figureBox();
      const center = await page.evaluate(`(() => { const s = window.BeesonEditorShell.stage; const r = [...document.querySelectorAll(${JSON.stringify(FIG)})].map((e) => e.getBoundingClientRect()).find((r) => r.width); return s.toSlide({ x: r.left + r.width / 2, y: 0 }).x; })()`);
      assert.ok(Math.abs(center - 960) < 1, `at ${z}: the center of the figure is at ${center}, not snapped to 960`);
      await undo();
      await byteExact(page);
      s = await ready(z);
      await clickText(page, FIG);
      await clickText(page, FIG);
      const grip = () => page.evaluate(`(() => { const r = document.querySelector('.beeson-grip[data-handle=se]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
      if (z !== null) await centerOn(page, await grip());
      const se = await grip();
      await drag(page, se, { dx: 80 * s, dy: 80 * s, modifiers: free });
      await frames(page);
      const resized = await figureBox();
      await undo();
      await byteExact(page);
      results[z] = { moved, snapped, resized };
    }
    assert.match(results.null.moved, /<figure class="figure-box" style="translate: 60px 40px">/);
    assert.match(results.null.snapped, /<figure class="figure-box" style="translate: -?\d+px( -?\d+px)?">/);
    assert.match(results.null.resized, /width: \d+px/);
    for (const z of [0.5, 1, 2]) assert.deepEqual(results[z], results.null, `at ${z} the file got ${JSON.stringify(results[z])}, at Fit ${JSON.stringify(results.null)}`);
    assert.deepEqual(page.errors, []);
  });
}

for (const platform of PLATFORMS) {
  test(`text typed into the notes pane is written into the aside, undone, redone, and saved, on the platform ${platform}`, async (t) => {
    const page = await open(t, platform);
    await page.evaluate(`window.BeesonEditor.exec('view.notes')`);
    await frames(page);
    const look = await page.evaluate(`(() => {
      const a = document.querySelector('.reveal section.present > aside.notes');
      const r = a.getBoundingClientRect(), p = document.querySelector('.beeson-edit-pane').getBoundingClientRect();
      return { focused: document.activeElement === a, over: Math.abs(r.left - p.left) < 1 && Math.abs(r.top - p.top) < 1 && Math.abs(r.width - p.width) < 1 && Math.abs(r.height - p.height) < 1, font: getComputedStyle(a).fontFamily === getComputedStyle(document.querySelector('.beeson-edit-bottom')).fontFamily };
    })()`);
    assert.deepEqual(look, { focused: true, over: true, font: true });
    const end = await page.evaluate(`(() => { const a = document.activeElement; const r = document.createRange(); r.selectNodeContents(a); r.collapse(false); const s = getSelection(); s.removeAllRanges(); s.addRange(r); return a.textContent.slice(-12); })()`);
    await type(page, ' Typed in the pane.');
    await frames(page);
    const edit = [`${end}</aside>`, `${end} Typed in the pane.</aside>`];
    await byteExact(page, [edit]);
    await press(page, 'Mod+Z');
    await frames(page);
    await byteExact(page);
    await press(page, platform === 'mac' ? 'Mod+Shift+Z' : 'Mod+Y');
    await frames(page);
    await byteExact(page, [edit]);
    const { text, status } = await saveAndReopen(page, `notes-${platform}.html`);
    assert.equal(text, page.source.replace(edit[0], edit[1]));
    assert.deepEqual(status.problems, []);
    assert.deepEqual(page.errors, []);
  });
}

