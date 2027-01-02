import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { deckSettled, launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { byteExact, center, clickText, drag, frames, press, render, saveAndReopen, selectFigure, type, undo } from './helpers/editor.mjs';

describe('the element changed by an undo is selected', () => {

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
  const wait = (page, ms = 300) => page.evaluate(`new Promise((d) => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(() => d(true))), ${ms}))`);
  let saves = 0;

  const SLIDE = '.reveal .slides section.present';
  const IMG = `${SLIDE} figure.figure-box img.for-dark`;
  const PARA = `${SLIDE} > p`;

  async function load(t, platform, slide) {
    const page = await browser.newPage({ width: 1600, height: 1000 });
    t.after(() => page.close().catch(() => {}));
    const url = `${server.origin}/test-deck.html?edit&still&edit-platform=${platform}`;
    await page.send('Storage.clearDataForOrigin', { origin: server.origin, storageTypes: 'local_storage' });
    await page.goto(url);
    await page.waitFor(deckSettled);
    await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
    page.source = readFileSync('test-deck.html', 'utf8');
    const s = await page.evaluate(`window.BeesonEditor.open(${js(page.source)})`);
    assert.deepEqual(s.problems, []);
    await page.evaluate(`Reveal.slide(${slide})`);
    await wait(page);
    return page;
  }

  const selected = (page) => page.evaluate(`(() => {
  const el = document.activeElement;
  const caret = el && el.closest('.reveal .slides') && el.isContentEditable ? el.localName : null;
  return { els: window.BeesonEditor.selection().map((e) => e.localName + (e.classList.contains('figure-box') ? '.figure-box' : '')), caret };
})()`);

  const caretOffset = (page) => page.evaluate(`(() => {
  const el = document.activeElement;
  const s = getSelection();
  if (!el || !s.rangeCount || !el.contains(s.anchorNode)) return null;
  const r = document.createRange();
  r.selectNodeContents(el);
  r.setEnd(s.anchorNode, s.anchorOffset);
  return r.toString().length;
})()`);

  const FIGURE_CHANGES = {
    Lock: { act: (page) => press(page, 'Mod+L') },
    Unlock: {
      setup: async (page) => {
        await press(page, 'Mod+L');
        await wait(page);
      },
      act: (page, platform) => press(page, platform === 'mac' ? 'Mod+Alt+L' : 'Mod+Shift+L'),
    },
    move: { act: (page) => press(page, 'ArrowRight') },
    resize: {
      act: async (page) => {
        const at = await page.evaluate(`(() => { const g = [...document.querySelectorAll('.beeson-grip[data-handle="se"]')].find((g) => g.getClientRects().length && !g.hidden); const r = g.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
        await drag(page, at, { dx: -60, dy: -40 });
      },
    },
  };

  for (const platform of ['other']) {
    test(`after an undo and a redo of a change of a figure that was deselected, the figure is selected (${platform})`, async (t) => {
      const page = await load(t, platform, 4);
      for (const [name, change] of Object.entries(FIGURE_CHANGES)) {
        await byteExact(page);
        await clickText(page, await center(page, IMG));
        await wait(page);
        await change.setup?.(page);
        const start = await render(page);
        await change.act(page, platform);
        await wait(page, 1100);
        const changed = await render(page);
        assert.notEqual(changed, start, `${name} does not change the file`);
        await press(page, 'Escape');
        await wait(page);
        assert.deepEqual((await selected(page)).els, [], `Esc does not deselect the figure after ${name}`);
        await press(page, 'Mod+Z');
        await wait(page);
        assert.equal(await render(page), start, 'the undo does not give back the file');
        assert.deepEqual(await selected(page), { els: ['figure.figure-box'], caret: null }, `the figure is not selected after the undo of ${name}`);
        await press(page, 'Escape');
        await wait(page);
        await press(page, 'Mod+Shift+Z');
        await wait(page);
        assert.equal(await render(page), changed, 'the redo does not give back the change');
        assert.deepEqual(await selected(page), { els: ['figure.figure-box'], caret: null }, `the figure is not selected after the redo of ${name}`);
        if (name === Object.keys(FIGURE_CHANGES).at(-1)) assert.equal((await saveAndReopen(page, `r15-6-${++saves}.html`)).text, changed);
        else {
          await undo(page);
          if (change.setup) await undo(page);
          await press(page, 'Escape');
          await wait(page);
        }
      }
      assert.deepEqual(page.errors, []);
    });

    test(`an undo and a redo of typing keep the caret in the text where it was (${platform})`, async (t) => {
      const page = await load(t, platform, 4);
      await clickText(page, await center(page, PARA));
      await press(page, 'End');
      await type(page, ' XY');
      await wait(page);
      const typed = await render(page);
      const end = (await caretOffset(page)) - 3;
      await press(page, 'Mod+Z');
      await wait(page);
      await byteExact(page);
      assert.deepEqual(await selected(page), { els: [], caret: 'p' }, 'the caret is not kept in the paragraph after the undo');
      assert.equal(await caretOffset(page), end);
      await press(page, 'Mod+Shift+Z');
      await wait(page);
      assert.equal(await render(page), typed);
      assert.deepEqual(await selected(page), { els: [], caret: 'p' }, 'the caret is not kept in the paragraph after the redo');
      assert.equal(await caretOffset(page), end + 3);
      await button(page, 'edit.undo');
      await byteExact(page);
      assert.deepEqual(await selected(page), { els: [], caret: 'p' }, 'Undo of the toolbar takes the caret out of the paragraph');
      await press(page, 'Mod+Shift+Z');
      await wait(page);
      const { text } = await saveAndReopen(page, `r15-6-${++saves}.html`);
      assert.equal(text, typed);
      assert.deepEqual(page.errors, []);
    });

    test(`an undo and a redo of typing in a paragraph left with Esc select the paragraph as a block (${platform})`, async (t) => {
      const page = await load(t, platform, 4);
      await clickText(page, await center(page, PARA));
      await press(page, 'End');
      await type(page, ' XY');
      await wait(page);
      const typed = await render(page);
      await press(page, 'Escape');
      await wait(page);
      assert.deepEqual(await selected(page), { els: ['p'], caret: null });
      await press(page, 'Mod+Z');
      await wait(page);
      await byteExact(page);
      assert.deepEqual(await selected(page), { els: ['p'], caret: null }, 'the paragraph is not selected as a block after the undo');
      await press(page, 'Mod+Shift+Z');
      await wait(page);
      assert.equal(await render(page), typed);
      assert.deepEqual(await selected(page), { els: ['p'], caret: null }, 'the paragraph is not selected as a block after the redo');
      assert.deepEqual(page.errors, []);
    });

  }

  async function button(page, id) {
    await clickText(page, await page.evaluate(`(() => {
    const r = document.querySelector('[data-command=${js(id)}]').getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`));
    await wait(page);
  }
});

describe('undo of a resize, move, or turn', () => {
  const LAYOUTS = 'test/pages/editor-layouts.html';
  const SECTIONS = [...readFileSync(LAYOUTS, 'utf8').matchAll(/<section[\s\S]*?<\/section>/g)].map((m) => m[0]);
  const MATH = SECTIONS.findIndex((s) => s.includes('<h2>Math, an ordered list, and a zone</h2>'));
  const FIGURE_BOX_IMG = '.reveal section.present .figure-box > img';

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

  async function editor(platform, { deck = LAYOUTS, n = MATH, mode = 'dark' } = {}) {
    await last?.close().catch(() => {});
    const page = await browser.newPage();
    last = page;
    await page.send('Page.bringToFront');
    const url = `${server.origin}/${deck}?edit&still&edit-platform=${platform}`;
    await page.send('Storage.clearDataForOrigin', { origin: server.origin, storageTypes: 'local_storage' });
    await page.goto(url);
    await page.waitFor(deckSettled);
    await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
    await page.evaluate(`document.documentElement.dataset.theme = '${mode}'`);
    page.source = readFileSync(deck, 'utf8');
    const status = await page.evaluate(`window.BeesonEditor.open(${JSON.stringify(page.source)})`);
    assert.deepEqual(status.problems, []);
    await page.evaluate(`Reveal.slide(${n})`);
    await frames(page);
    return page;
  }

  const redo = (page) => page.evaluate('window.BeesonEditor.redo()');
  const near = (a, b, by = 2) => Math.abs(a - b) <= by;

  const selected = (page) => page.evaluate(`window.BeesonEditor.selection().map((el) => [el.localName, ...el.classList].filter((c) => !c.startsWith('beeson-') && c !== 'visible' && c !== 'current-fragment').join('.'))`);
  const drawn = (page) => page.evaluate(`(() => {
  const box = (el) => { const r = el.getBoundingClientRect(); return { left: Math.round(r.left), top: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) }; };
  const shown = (el) => !el.hidden && getComputedStyle(el).display !== 'none';
  return {
    frames: [...document.querySelectorAll('.beeson-overlay .beeson-frame.selected')].filter(shown).map(box),
    grips: [...document.querySelectorAll('.beeson-overlay .beeson-grip')].filter(shown).length,
  };
})()`);
  const boxOf = (page, selector) => page.evaluate(`(() => {
  const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => e.getBoundingClientRect().width);
  const r = el.getBoundingClientRect();
  return { left: r.left, top: r.top, width: r.width, height: r.height };
})()`);
  const gripAt = (page, handle) => page.evaluate(`(() => {
  const g = [...document.querySelectorAll('.beeson-grip[data-handle="${handle}"]')].find((g) => !g.hidden);
  const r = g.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
})()`);

  async function framedOnce(page, ref, what) {
    const d = await drawn(page);
    assert.ok(!d.frames.some((f) => f.left <= 1 && f.top <= 1), `${what}: a frame is drawn at the corner of the window: ${JSON.stringify(d.frames)}`);
    assert.equal(d.frames.length, 1, `${what}: ${d.frames.length} frames are drawn: ${JSON.stringify(d.frames)}`);
    const [f, b] = [d.frames[0], ref.frames[0]];
    assert.ok(near(f.left, b.left) && near(f.top, b.top) && near(f.width, b.width) && near(f.height, b.height), `${what}: the frame ${JSON.stringify(f)} is not at ${JSON.stringify(b)}`);
    return d;
  }

  for (const platform of ['other']) {
    test(`${platform}: an undo and a redo of a resize and a move of a figure select the figure`, async () => {
      const page = await editor(platform);
      await selectFigure(page, FIGURE_BOX_IMG);
      await frames(page);
      assert.deepEqual(await selected(page), ['figure.figure-box.fragment'], 'Esc does not select the figure');
      const ref = await drawn(page);
      await drag(page, await gripAt(page, 'se'), { dx: -60, dy: -40 });
      await frames(page);
      const resized = await render(page);
      for (const [step, what] of [[undo, 'undo'], [redo, 'redo']]) {
        await step(page);
        await frames(page);
        assert.deepEqual(await selected(page), ['figure.figure-box.fragment'], `the ${what} of the resize does not select the figure`);
        const d = await drawn(page);
        assert.equal(d.frames.length, 1, `after the ${what} of the resize, ${d.frames.length} frames are drawn: ${JSON.stringify(d.frames)}`);
        assert.ok(!d.frames.some((f) => f.left <= 1 && f.top <= 1), `after the ${what} of the resize, a frame is drawn at the corner of the window`);
        assert.equal(d.grips, ref.grips, `the figure is not drawn with its ${ref.grips} grips after the ${what}`);
        if (what === 'undo') await framedOnce(page, ref, 'after the undo of the resize');
        if (what === 'undo') {
          await byteExact(page);
        } else assert.equal(await render(page), resized);
      }
      await undo(page);
      const img = await boxOf(page, FIGURE_BOX_IMG);
      await drag(page, { x: img.left + img.width / 2, y: img.top + img.height / 2 }, { dx: -80, dy: 30 });
      await frames(page);
      assert.match(await render(page), /<figure class="figure-box fragment" data-fragment-index="2" style="translate: -?\d+px -?\d+px">/);
      for (const [step, what] of [[undo, 'undo'], [redo, 'redo']]) {
        await step(page);
        await frames(page);
        assert.deepEqual(await selected(page), ['figure.figure-box.fragment'], `the ${what} of the move does not select the figure`);
        const d = await drawn(page);
        assert.equal(d.frames.length, 1, `after the ${what} of the move, ${d.frames.length} frames are drawn`);
        if (what === 'undo') await framedOnce(page, ref, 'after the undo of the move');
      }
      await undo(page);
      await byteExact(page);
      assert.deepEqual(page.errors, []);
    });
  }

});
