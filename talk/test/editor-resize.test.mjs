import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { deckSettled, launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { textProblems, themeClasses } from '../src/editor/model/scope.ts';
import { byteExact, click, clickText, drag, press, render, saveAndReopen, showPane, state, type, undo } from './helpers/editor.mjs';

describe('pictures displayed at the size written', () => {
  const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
  const PLATFORMS = ['mac', 'other'];
  const LAYOUTS = 'test/pages/editor-layouts.html';
  const THEME = new Set(themeClasses(readFileSync('theme/beeson.css', 'utf8')));
  const SECTIONS = [...readFileSync(LAYOUTS, 'utf8').matchAll(/<section[\s\S]*?<\/section>/g)].map((m) => m[0]);
  const MATH = SECTIONS.findIndex((s) => s.includes('<h2>Math, an ordered list, and a zone</h2>'));
  const FIGURE_BOX_IMG = '.reveal section.present .figure-box > img';
  const PANEL = '#beeson-edit-panel-format';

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

  let last = null;
  let saves = 0;

  async function editor(platform, n = MATH) {
    await last?.close().catch(() => {});
    const page = await browser.newPage();
    last = page;
    await page.send('Page.bringToFront');
    const url = `${server.origin}/${LAYOUTS}?edit&still&edit-platform=${platform}`;
    await page.send('Storage.clearDataForOrigin', { origin: server.origin, storageTypes: 'local_storage' });
    await page.goto(url);
    await page.waitFor(deckSettled);
    await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
    page.source = readFileSync(LAYOUTS, 'utf8');
    const status = await page.evaluate(`window.BeesonEditor.open(${JSON.stringify(page.source)})`);
    assert.deepEqual(status.problems, []);
    await page.evaluate(`Reveal.slide(${n})`);
    await frames(page);
    return page;
  }

  const redo = (page) => page.evaluate('window.BeesonEditor.redo()');
  const frames = (page) => page.evaluate('new Promise((d) => requestAnimationFrame(() => requestAnimationFrame(() => d(true))))');
  const near = (a, b, by = 2) => Math.abs(a - b) <= by;

  async function inScope(page) {
    const now = textProblems(await render(page), THEME);
    for (const p of textProblems(page.source, THEME)) {
      const i = now.indexOf(p);
      if (i >= 0) now.splice(i, 1);
    }
    assert.deepEqual(now, []);
  }

  async function roundTrip(page, edited) {
    await undo(page);
    await frames(page);
    await byteExact(page);
    await redo(page);
    await frames(page);
    assert.equal(await render(page), edited, 'a redo does not write the edit again');
    await inScope(page);
    await saveAndReopen(page, `r5-2-${++saves}.html`);
  }

  const screen = (page, x, y) => page.evaluate(`(() => {
  const s = document.querySelector('.reveal .slides');
  const r = s.getBoundingClientRect(), k = r.width / s.offsetWidth;
  return { x: r.left + ${x} * k, y: r.top + ${y} * k };
})()`);
  const slideBox = (page, selector) => page.evaluate(`(() => {
  const s = document.querySelector('.reveal .slides');
  const r = s.getBoundingClientRect(), k = r.width / s.offsetWidth;
  const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => e.getBoundingClientRect().width);
  const b = el.getBoundingClientRect();
  return { left: (b.left - r.left) / k, top: (b.top - r.top) / k, width: b.width / k, height: b.height / k };
})()`);

  const pictureBox = (page, selector) => page.evaluate(`(() => {
  const s = document.querySelector('.reveal .slides');
  const sr = s.getBoundingClientRect(), k = sr.width / s.offsetWidth;
  const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => e.getBoundingClientRect().width);
  const r = el.getBoundingClientRect();
  const [w, h] = el instanceof HTMLImageElement ? [el.naturalWidth, el.naturalHeight] : [el.videoWidth, el.videoHeight];
  let b = { left: r.left, top: r.top, width: r.width, height: r.height };
  if (w && h && getComputedStyle(el).objectFit === 'contain') {
    const q = Math.min(r.width / w, r.height / h);
    b = { left: r.left + (r.width - w * q) / 2, top: r.top + (r.height - h * q) / 2, width: w * q, height: h * q };
  }
  return { left: (b.left - sr.left) / k, top: (b.top - sr.top) / k, width: b.width / k, height: b.height / k };
})()`);

  async function arrange(page) {
    await showPane(page, 'arrange');
    return sizeFields(page);
  }
  const sizeFields = (page) => page.evaluate(`(() => {
  const f = (n) => document.querySelector('${PANEL} #beeson-edit-num-' + n);
  return { w: f('width')?.value ?? null, h: f('height')?.value ?? null, wOff: !!f('width')?.disabled, hOff: !!f('height')?.disabled };
})()`);

  async function setField(page, name, value) {
    const at = await page.evaluate(`(() => { const r = document.querySelector('${PANEL} #beeson-edit-num-${name}').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await click(page, at, { count: 3 });
    await press(page, 'Mod+A');
    await page.send('Input.insertText', { text: String(value) });
    await press(page, 'Enter');
    await sleep(80);
  }

  async function selectFigureBoxFigure(page) {
    await clickText(page, FIGURE_BOX_IMG);
    await frames(page);
  }



  const gripsAt = (page) => page.evaluate(`Object.fromEntries([...document.querySelectorAll('.beeson-grip[data-member="0"]')].filter((g) => !g.hidden).map((g) => { const r = g.getBoundingClientRect(); return [g.dataset.handle, { x: r.left + r.width / 2, y: r.top + r.height / 2 }]; }))`);
  const scaleOf = async (page) => (await screen(page, 1, 0)).x - (await screen(page, 0, 0)).x;
  const fitOf = (page, selector) => page.evaluate(`getComputedStyle([...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => e.getBoundingClientRect().width)).objectFit`);
  const SPLIT = SECTIONS.findIndex((s) => s.includes('<h2>A split slide</h2>'));
  const IMG_STYLE = (style) => new RegExp(`<img class="for-dark"[^>]* style="${style}">`);

  for (const platform of PLATFORMS) {
    if (platform === 'other') test(`${platform}: a corner grip and W and H keep the aspect of an image, also with a value that an earlier editor stored, and Shift on a corner frees it`, async () => {
      const page = await editor(platform);
      await page.evaluate(`localStorage.setItem('beeson-edit-constrain-image', 'off')`);
      await selectFigureBoxFigure(page);
      await arrange(page);
      const k = await scaleOf(page);
      await drag(page, (await gripsAt(page)).se, { dx: -100 * k, dy: -20 * k });
      await frames(page);
      let box = await slideBox(page, FIGURE_BOX_IMG);
      assert.ok(near(box.width / box.height, 600 / 720, 0.01), `the corner grip changes the aspect to ${Math.round(box.width)} by ${Math.round(box.height)}`);
      assert.match(await render(page), IMG_STYLE('width: \\d+px'), 'a height is written by a resize that keeps the aspect');
      await undo(page);
      await frames(page);
      await byteExact(page);

      await drag(page, (await gripsAt(page)).se, { dx: -100 * k, dy: -120 * k, modifiers: 'Shift' });
      await frames(page);
      box = await slideBox(page, FIGURE_BOX_IMG);
      assert.ok(near(box.width, 500, 3) && near(box.height, 640, 3), `the corner grip with Shift draws the image at ${Math.round(box.width)} by ${Math.round(box.height)}, not at 500 by 640`);
      assert.match(await render(page), IMG_STYLE('width: \\d+px; height: \\d+px'), 'the height of an image stretched with Shift is not written');
      assert.equal(await fitOf(page, FIGURE_BOX_IMG), 'fill', 'the stretched picture is fitted in its box, not stretched to it');
      const aspect = box.width / box.height;
      await drag(page, (await gripsAt(page)).e, { dx: -100 * k });
      await frames(page);
      box = await slideBox(page, FIGURE_BOX_IMG);
      assert.ok(near(box.width / box.height, aspect, 0.01), `the grip e of a stretched image changes its aspect from ${aspect.toFixed(3)} to ${(box.width / box.height).toFixed(3)}`);
      await clickText(page, FIGURE_BOX_IMG);
      await frames(page);
      await setField(page, 'width', 200);
      box = await slideBox(page, FIGURE_BOX_IMG);
      assert.ok(near(box.width, 200) && near(box.height, 200 / aspect), `the field W of a stretched image draws it at ${Math.round(box.width)} by ${Math.round(box.height)}`);
      await setField(page, 'height', 300);
      box = await slideBox(page, FIGURE_BOX_IMG);
      assert.ok(near(box.width, 300 * aspect) && near(box.height, 300), `the field H of a stretched image draws it at ${Math.round(box.width)} by ${Math.round(box.height)}`);
      const edited = await render(page);
      for (let n = 0; n < 3; n++) await undo(page);
      await frames(page);
      assert.match(await render(page), IMG_STYLE('width: \\d+px; height: \\d+px'), 'the undo of the field W and the grip e does not give the stretched image back');
      await undo(page);
      await frames(page);
      await byteExact(page);
      for (let n = 0; n < 4; n++) await redo(page);
      assert.equal(await render(page), edited);
      await inScope(page);
      await saveAndReopen(page, `r5-2-${++saves}.html`);
      assert.deepEqual(page.errors, []);
    });

    if (platform === 'other') test(`${platform}: a video keeps its aspect until a corner is dragged with Shift, and a QR code keeps its square`, async () => {
      const page = await editor(platform, SPLIT);
      const VIDEO = '.reveal section.present .figure-box > video';
      await clickText(page, VIDEO);
      await clickText(page, VIDEO);
      await frames(page);
      await arrange(page);
      await page.waitFor(`document.querySelector(${JSON.stringify(VIDEO)}).videoWidth > 0`);
      const before = await pictureBox(page, VIDEO);
      await setField(page, 'height', 300);
      const small = await pictureBox(page, VIDEO);
      assert.ok(near(small.width / small.height, before.width / before.height, 0.01) && near(small.height, 300), `the video of height 300 is drawn at ${Math.round(small.width)} by ${Math.round(small.height)}`);
      await undo(page);
      await frames(page);
      await byteExact(page);
      const k = await scaleOf(page);
      await drag(page, (await gripsAt(page)).se, { dx: -100 * k, dy: -300 * k, modifiers: 'Shift' });
      await frames(page);
      const box = await slideBox(page, VIDEO);
      assert.ok(near(box.width, before.width - 100, 3) && near(box.height, before.height - 300, 3), `the corner grip with Shift draws the video at ${Math.round(box.width)} by ${Math.round(box.height)}, not at ${before.width - 100} by ${before.height - 300}`);
      assert.equal(await fitOf(page, VIDEO), 'fill', 'the stretched video is letterboxed');
      const edited = await render(page);
      assert.match(edited, /<video src="..\/..\/videos\/clip-dark.mp4" [^>]*style="width: \d+px; height: \d+px(; translate: [^"]+)?">/);
      await roundTrip(page, edited);

      await page.evaluate('Reveal.slide(0)');
      await frames(page);
      await clickText(page, '.reveal section.present .qr');
      await arrange(page);
      await setField(page, 'height', 260);
      const qr = await slideBox(page, '.reveal section.present .qr');
      assert.ok(near(qr.width, 260) && near(qr.height, 260), `the QR code of height 260 is drawn at ${Math.round(qr.width)} by ${Math.round(qr.height)}`);
      assert.match(await render(page), /<div class="qr" [^>]*style="width: 260px[^"]*"/);
      assert.deepEqual(page.errors, []);
    });
  }

  const LEAD = `[...document.querySelectorAll('.reveal section.present p')].find((p) => p.textContent === 'The lead-in of a display')`;
  const leadBox = (page) => page.evaluate(`(() => {
  const s = document.querySelector('.reveal .slides');
  const sr = s.getBoundingClientRect(), k = sr.width / s.offsetWidth, b = ${LEAD}.getBoundingClientRect();
  return { left: (b.left - sr.left) / k, top: (b.top - sr.top) / k, width: b.width / k, height: b.height / k, x: b.left + 20, y: b.top + b.height / 2 };
})()`);

  for (const platform of PLATFORMS) {
    if (platform === 'other') test(`${platform}: the side and corner grips of a text block set its width, which W shows, and its height follows its text`, async () => {
      const page = await editor(platform);
      const lead = await leadBox(page);
      await clickText(page, lead);
      await press(page, 'Escape');
      await frames(page);
      const grips = await gripsAt(page);
      assert.deepEqual(Object.keys(grips).sort(), ['e', 'ne', 'nw', 'se', 'sw', 'w'], `a text block shows the grips ${Object.keys(grips).join(' ')}`);
      const k = await scaleOf(page);
      await drag(page, grips.e, { dx: -400 * k });
      await frames(page);
      let box = await leadBox(page);
      assert.ok(near(box.width, lead.width - 400, 9), `the paragraph narrowed by 400 from ${Math.round(lead.width)} is ${Math.round(box.width)} wide`);
      assert.ok(near(box.left, lead.left, 1), 'the grip e moves the left edge of the paragraph');
      let edited = await render(page);
      assert.match(edited, new RegExp(`<p style="width: ${Math.round(box.width)}px">The lead-in of a display</p>`), 'the width of the paragraph is not written in px');
      const fields = await arrange(page);
      assert.deepEqual([fields.w, fields.wOff, fields.hOff], [String(Math.round(box.width)), false, true], `W and H of a text block are ${JSON.stringify(fields)}`);
      await setField(page, 'width', 200);
      box = await leadBox(page);
      assert.ok(near(box.width, 200) && box.height > lead.height * 1.5, `the paragraph of width 200 is ${Math.round(box.width)} by ${Math.round(box.height)}, and its text does not wrap`);
      edited = await render(page);
      assert.match(edited, /<p style="width: 200px">The lead-in of a display<\/p>/);
      await undo(page);
      await undo(page);
      await frames(page);
      await byteExact(page);
      await redo(page);
      await redo(page);
      assert.equal(await render(page), edited);
      await inScope(page);
      await saveAndReopen(page, `r5-2-${++saves}.html`);
      assert.deepEqual(page.errors, []);
    });
  }

});

describe('locked figure menus, code line steps, and readouts', () => {
  const LAYOUTS = 'test/pages/editor-layouts.html';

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

  const js = (v) => JSON.stringify(v);
  const exec = (page, id, arg) => page.evaluate(`window.BeesonEditor.exec(${js(id)}${arg === undefined ? '' : `, ${js(arg)}`})`);
  const frames = (page) => page.evaluate('new Promise((d) => requestAnimationFrame(() => requestAnimationFrame(() => d(true))))');

  async function load(t, platform, { deck = LAYOUTS, n = 0, size = { width: 1600, height: 1000 } } = {}) {
    const page = await browser.newPage(size);
    t.after(() => page.close().catch(() => {}));
    await page.send('Storage.clearDataForOrigin', { origin: server.origin, storageTypes: 'local_storage' });
    await page.goto(`${server.origin}/${deck}?edit&still&edit-platform=${platform}`);
    await page.waitFor(deckSettled);
    await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
    page.source = readFileSync(deck, 'utf8');
    const s = await page.evaluate(`window.BeesonEditor.open(${js(page.source)})`);
    assert.deepEqual(s.problems, []);
    if (!(await state(page, 'shell.format')).checked) await exec(page, 'shell.format');
    await page.evaluate(`Reveal.slide(${n})`);
    await frames(page);
    return page;
  }

  let saves = 0;
  async function roundTrip(page, edits) {
    await byteExact(page, edits);
    const edited = await render(page);
    await page.evaluate('window.BeesonEditor.undo()');
    await byteExact(page);
    await page.evaluate('window.BeesonEditor.redo()');
    assert.equal(await render(page), edited);
    const { text } = await saveAndReopen(page, `r6-8-${++saves}.html`);
    assert.equal(text, edited);
    page.source = text;
  }

  const CODE = '<code class="language-python" data-line-numbers="1-3|4|5-7|8-9">def halo_family():';
  const SEED = '    x0, vy0 = SEED\n';

  const caretAt = (page, offset) =>
    page.evaluate(`(() => {
    const code = document.querySelector('.reveal section.present pre > code');
    code.closest('[contenteditable="true"]').focus();
    const walk = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
    let left = ${offset};
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      if (left <= n.data.length) { getSelection().setBaseAndExtent(n, left, n, left); return true; }
      left -= n.data.length;
    }
    return false;
  })()`);

  const GT = ['if len(members) >= 2:', 'if len(members) &gt;= 2:'];

  for (const platform of ['other']) {
    test(`a line typed or deleted in a code box shifts its line steps in one entry (${platform})`, async (t) => {
      const page = await load(t, platform, { deck: 'test-deck.html' });
      await page.evaluate(`Reveal.slide(Reveal.getIndices(document.querySelector('pre > code').closest('section')).h)`);
      await frames(page);
      const source = page.source;
      const text = await page.evaluate(`document.querySelector('.reveal section.present pre > code').textContent`);
      const end3 = text.indexOf(SEED) + SEED.length - 1;
      assert.ok(await caretAt(page, end3));
      await press(page, 'Enter');
      await frames(page);
      const shifted = CODE.replace('1-3|4|5-7|8-9', '1-3|5|6-8|9-10');
      const typed = [[CODE, shifted], [SEED, `${SEED}    \n`], GT];
      await byteExact(page, typed);
      await type(page, 'pass');
      await frames(page);
      await byteExact(page, [[CODE, shifted], [SEED, `${SEED}    pass\n`], GT]);
      await page.evaluate('window.BeesonEditor.undo()');
      await byteExact(page, typed);
      await page.evaluate('window.BeesonEditor.undo()');
      await byteExact(page);
      await page.evaluate('window.BeesonEditor.redo()');
      await byteExact(page, typed);
      await page.evaluate('window.BeesonEditor.undo()');
      await byteExact(page);
      assert.ok(await caretAt(page, end3 + 1));
      await press(page, 'Backspace');
      await frames(page);
      const joined = [[CODE, CODE.replace('1-3|4|5-7|8-9', '1-3|3|4-6|7-8')], [SEED + '    for', '    x0, vy0 = SEED    for'], GT];
      await roundTrip(page, joined);
      assert.notEqual(page.source, source);
      assert.deepEqual(page.errors, []);
    });

  }

});
