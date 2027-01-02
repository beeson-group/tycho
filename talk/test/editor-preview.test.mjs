import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { deckSettled, launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { click, clickText, frames, press, render } from './helpers/editor.mjs';
import { GLYPHS } from '../../web/src/runtime/icons.ts';

const FROM_STEP = 'preview.steps from a step';

describe('the Preview button of the toolbar', () => {
  const DECK = 'test/pages/editor-r22-2.html';
  const MAIN = '.beeson-edit-top [data-command="preview.slide"]';
  const LAYER = '.beeson-edit-play';
  const BOTH = 0, BACKDROP = 1, STEPS = 2;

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

  const exec = (page, id, arg) => page.evaluate(`window.BeesonEditor.exec(${JSON.stringify(id)}${arg ? `, ${JSON.stringify(arg)}` : ''})`);
  const status = (page) => page.evaluate('window.BeesonEditor.status()');
  const selected = (page) => page.evaluate(`window.BeesonEditor.selection().map((el) => el.matches('.backdrop') ? 'backdrop' : el.localName)`);
  const rafs = (page) => page.evaluate('Beeson.backdrops.filter((b) => b.raf).length');
  const layer = (page) => page.evaluate(`!!document.querySelector('${LAYER}')`);
  const centerOf = (page, selector) => page.evaluate(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  const face = (page) => page.evaluate(`(() => {
  const b = document.querySelector('${MAIN}');
  return { label: b.querySelector('.label').textContent, d: [...b.querySelectorAll('svg path')].map((p) => p.getAttribute('d')), pressed: b.getAttribute('aria-pressed') === 'true' };
})()`);
  const PLAY = GLYPHS.play.filled;
  const PAUSE = GLYPHS.pause.filled;

  async function previewPage(platform, n, { motion = false, step = 1000 } = {}) {
    await last?.close().catch(() => {});
    const page = await browser.newPage(motion ? { motion: true } : undefined);
    last = page;
    await page.goto(`${server.origin}/${DECK}?edit${motion ? '' : '&still'}&edit-platform=${platform}`);
    await page.waitFor(deckSettled);
    await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
    page.source = readFileSync(DECK, 'utf8');
    const s = await page.evaluate(`window.BeesonEditor.open(${JSON.stringify(page.source)})`);
    assert.deepEqual(s.problems, []);
    await page.evaluate(`if (window.BeesonEditor.preview) window.BeesonEditor.preview.step = ${step}`);
    await page.evaluate(`Reveal.slide(${n})`);
    await frames(page);
    return page;
  }

  async function unchanged(page, selection = []) {
    assert.equal(await render(page), page.source, 'the preview changed the file');
    const s = await status(page);
    assert.equal(s.undo, false, 'the preview added an entry to the history');
    assert.equal(s.dirty, false, 'the preview marked the deck as changed');
    assert.deepEqual(await selected(page), selection, 'the preview changed the selection');
  }

  const SAMPLE = `(() => {
  const out = [];
  const sample = () => {
    const host = document.querySelector('${LAYER} .shot');
    const s = host?.shadowRoot?.querySelector('.slides > section');
    const sig = s ? [...s.querySelectorAll(':scope > p, :scope > .backdrop')].map((p) => (p.classList.contains('beeson-off') || getComputedStyle(p).visibility === 'hidden' ? 'off' : p.style.opacity === '0.45' ? 'dim' : 'on') + (p.querySelector('.key.hl-accent') ? '+' : '')).join(' ') : 'none';
    if (out[out.length - 1] !== sig) out.push(sig);
    if (sig !== 'none' || out.length === 1) requestAnimationFrame(sample);
  };
  window.__samples = out;
  sample();
})()`;

  for (const platform of ['other']) {
    if (platform === 'other') test(`Play Steps displays each step as the show displays it, one per step delay, and the slide complete after the last (${platform})`, async () => {
      const page = await previewPage(platform, STEPS, { step: 300 });
      const drawn = () => page.evaluate(`[...document.querySelectorAll('section.present > *')].map((el) => [el.className, el.getAttribute('style'), getComputedStyle(el).opacity])`);
      const before = await drawn();
      const started = Date.now();
      await page.evaluate(SAMPLE);
      await exec(page, 'preview.steps');
      await page.waitFor(`window.__samples.at(-1) === 'none' && window.__samples.length > 1`, 8000);
      const took = Date.now() - started;
      assert.deepEqual(await page.evaluate('window.__samples'), ['none', 'off on off', 'on on off', 'dim off off', 'dim off on+', 'on off on+', 'none']);
      assert.ok(took >= 1400 && took < 4000, `the steps took ${took} ms`);
      await unchanged(page);
      assert.deepEqual(await drawn(), before, 'the slide is not drawn as the editor draws it');
    });

    if (platform === 'other') test(`Play Slide traces the backdrop and then plays the steps, and Preview reads Stop with the icon pause while it plays (${platform})`, async () => {
      const page = await previewPage(platform, BOTH, { motion: true, step: 250 });
      await clickText(page, await centerOf(page, 'section.present h2'));
      await press(page, 'Escape');
      const selection = await selected(page);
      assert.deepEqual(selection, ['h2']);
      await page.evaluate(SAMPLE);
      await clickText(page, await centerOf(page, MAIN));
      await frames(page);
      assert.ok((await rafs(page)) > 0, 'the backdrop is not traced first');
      assert.equal(await layer(page), false, 'the steps are played before the trace ends');
      assert.deepEqual(await face(page), { label: 'Stop', d: PAUSE, pressed: true });
      await page.waitFor(`!!document.querySelector('${LAYER}')`, 4000);
      assert.equal(await rafs(page), 0, 'the trace runs during the steps');
      assert.deepEqual(await face(page), { label: 'Stop', d: PAUSE, pressed: true });
      await page.waitFor(`window.__samples.at(-1) === 'none' && window.__samples.length > 1`, 4000);
      assert.deepEqual(await page.evaluate('window.__samples'), ['none', 'off off on', 'on off on', 'dim on on', 'on on on', 'none']);
      await frames(page);
      assert.deepEqual(await face(page), { label: 'Preview', d: PLAY, pressed: false });
      await unchanged(page, selection);
    });

    if (platform === 'other') test(`a click on Stop, Esc, a press on the canvas, a change of slide, and an edit each stop a preview at once (${platform})`, async () => {
      const page = await previewPage(platform, BOTH, { motion: true, step: 5000 });
      const playing = async (how) => {
        await exec(page, 'preview.steps');
        await frames(page);
        assert.equal(await layer(page), true, `the steps are not played before ${how}`);
      };
      const stopped = async (how) => {
        await frames(page);
        assert.equal(await layer(page), false, `${how} does not stop the steps`);
        assert.equal(await rafs(page), 0, `${how} does not stop the trace`);
        assert.deepEqual(await face(page), { label: 'Preview', d: PLAY, pressed: false }, `Preview after ${how}`);
      };
      await playing('the click on Stop');
      await clickText(page, await centerOf(page, MAIN));
      await stopped('a click on Stop');
      await unchanged(page);
      await playing('Esc');
      await press(page, 'Escape');
      await stopped('Esc');
      await exec(page, 'preview.backdrop');
      await frames(page);
      await press(page, 'Escape');
      await stopped('Esc during a trace');
      await playing('a press on the canvas');
      await clickText(page, await centerOf(page, 'section.present h2'));
      await stopped('a press on the canvas');
      await press(page, 'Escape');
      await press(page, 'Escape');
      await unchanged(page);
      await playing('a change of slide');
      await page.evaluate(`Reveal.slide(${BACKDROP})`);
      await stopped('a change of slide');
      await exec(page, 'preview.backdrop');
      await frames(page);
      await page.evaluate(`Reveal.slide(${BOTH})`);
      await stopped('a change of slide during a trace');
      await unchanged(page);
      await playing('an edit');
      await exec(page, 'slide.hide');
      await stopped('an edit');
      assert.notEqual(await render(page), page.source);
    });

  }
});

describe('no selection frame displayed during a preview', () => {
  const DECK = 'test/pages/editor-r32-3.html';
  const MAIN = '.beeson-edit-top [data-command="preview.slide"]';
  const PREVIEWS = ['preview.backdrop', 'preview.slide', 'preview.steps', FROM_STEP, 'slide.previewTransition'];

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

  const centerOf = (page, selector) => page.evaluate(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);

  async function previewPage(platform) {
    await last?.close().catch(() => {});
    const page = await browser.newPage({ width: 1600, height: 1000, motion: true });
    last = page;
    await page.goto(`${server.origin}/${DECK}?edit&edit-platform=${platform}`);
    await page.waitFor(deckSettled);
    await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
    page.source = readFileSync(DECK, 'utf8');
    const s = await page.evaluate(`window.BeesonEditor.open(${JSON.stringify(page.source)})`);
    assert.deepEqual(s.problems, []);
    await page.evaluate('window.BeesonEditor.preview.step = 3000');
    await page.waitFor(`window.BeesonEditor.state('preview.backdrop').enabled`);
    await frames(page);
    return page;
  }

  const DRAWN = `(() => {
  const shown = (el) => {
    if (el.hidden) return false;
    for (let e = el; e && e !== document.documentElement; e = e.parentElement) {
      const s = getComputedStyle(e);
      if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) === 0) return false;
    }
    const r = el.getBoundingClientRect();
    return r.width > 0 || r.height > 0;
  };
  const parts = {
    frame: '.beeson-overlay .beeson-frame.selected',
    hover: '.beeson-overlay .beeson-frame:not(.selected)',
    grip: '.beeson-overlay .beeson-grip',
    handle: '.beeson-overlay .beeson-handle',
    size: '.beeson-overlay .beeson-offset',
    snap: '.beeson-overlay .beeson-guide',
    end: '.beeson-line-layer .beeson-line-end',
    cut: '.beeson-backdrop-cuts > *',
  };
  const drawn = {};
  for (const [name, sel] of Object.entries(parts)) {
    const n = [...document.querySelectorAll(sel)].filter(shown).length;
    if (n) drawn[name] = n;
  }
  const sel = window.BeesonEditor.selection();
  const a = document.activeElement;
  const s = getSelection();
  const editing = !!(a && a.isContentEditable && s.rangeCount && s.isCollapsed);
  if (editing && !['transparent', 'rgba(0, 0, 0, 0)'].includes(getComputedStyle(a).caretColor)) drawn.caret = 1;
  return {
    drawn,
    focus: a ? a.localName + (a.isContentEditable ? ':' + a.textContent.slice(0, 12) : '') : null,
    offset: editing ? s.anchorOffset : null,
    selection: sel.map((el) => el.matches('.backdrop') ? 'backdrop' : el.localName + (el.classList.contains('shape') ? '.shape' : '')),
  };
})()`;
  const measure = (page) => page.evaluate(DRAWN);

  const SELECTIONS = {
    block: async (page) => { await clickText(page, 'section.present h2'); await press(page, 'Escape'); },
    caret: async (page) => { await clickText(page, 'section.present > p:not(.fragment)'); },
    figure: async (page) => { await clickText(page, 'section.present figure img'); },
    shape: async (page) => { await clickText(page, 'section.present .shape.tone-blue'); },
    line: async (page) => { await clickText(page, await centerOf(page, 'section.present svg.line line')); },
    backdrop: async (page) => { await page.evaluate(`window.BeesonEditor.exec('preview.selectBackdrop')`); },
    several: async (page) => {
      await clickText(page, 'section.present h2');
      await press(page, 'Escape');
      await click(page, 'section.present .shape.tone-blue', { modifiers: 'Shift' });
    },
  };

  const playingOf = (id) => (id === FROM_STEP ? `document.documentElement.classList.contains('beeson-previewing')`
    : id.startsWith('preview.') ? `document.querySelector('${MAIN}').getAttribute('aria-pressed') === 'true'` : `!!document.querySelector('.beeson-edit-preview')`);

  async function start(page, id) {
    await page.evaluate(`(() => { void window.BeesonEditor.exec(${id === FROM_STEP ? `'preview.steps', { step: 0 }` : JSON.stringify(id)}); return true; })()`);
    await page.waitFor(playingOf(id), 3000);
    await frames(page);
  }

  async function select(page, kind) {
    await page.evaluate('Reveal.slide(0)');
    await frames(page);
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 995 });
    await SELECTIONS[kind](page);
    await frames(page);
    return measure(page);
  }

  async function untouched(page) {
    const s = await page.evaluate('window.BeesonEditor.status()');
    assert.equal(s.undo, false, 'a preview made an entry of the history');
    assert.equal(s.dirty, false, 'a preview marked the file changed');
    assert.equal(await page.evaluate('window.BeesonEditor.render()'), page.source);
  }

  for (const platform of ['other']) {
    test(`a preview does not make an entry of the history or change a byte of the file (${platform})`, async () => {
      const page = await previewPage(platform);
      await select(page, 'several');
      for (const id of PREVIEWS) {
        await start(page, id);
        await press(page, 'Escape');
        await frames(page);
      }
      await untouched(page);
    });

  }

  for (const platform of ['other']) {
    test(`a key typed in a text during a preview stops the preview before it is written (${platform})`, async () => {
      const page = await previewPage(platform);
      if (!(await page.evaluate(`window.BeesonEditor.state('view.steps').checked`))) await page.evaluate(`window.BeesonEditor.exec('view.steps')`);
      await page.evaluate(`(() => {
      window.__inputs = [];
      for (const type of ['beforeinput', 'input']) document.addEventListener(type, (ev) => {
        const t = ev.target instanceof Element ? ev.target : null;
        window.__inputs.push({ type, playing: document.documentElement.classList.contains('beeson-playing'), off: !!t?.closest('.beeson-pv-off') });
      }, true);
      new MutationObserver((records) => {
        if (records.some((r) => [...r.addedNodes].some((n) => n.localName === 'p'))) window.__inputs.push({ type: 'paragraph', playing: document.documentElement.classList.contains('beeson-playing'), off: false });
      }).observe(document.querySelector('.reveal .slides'), { childList: true, subtree: true });
      return true;
    })()`);
      for (const id of [FROM_STEP, 'preview.slide', 'slide.previewTransition']) {
        for (const key of ['q', 'Backspace', 'Enter']) {
          await page.evaluate('Reveal.slide(0)');
          await frames(page);
          await clickText(page, 'section.present p.fragment');
          await press(page, 'End');
          await frames(page);
          const text = await page.evaluate(`document.querySelector('section.present p.fragment').textContent`);
          const count = () => page.evaluate(`document.querySelectorAll('section.present p').length`);
          const paragraphs = await count();
          if (id === FROM_STEP) {
            await click(page, '.beeson-edit-side button.play');
            await page.waitFor(playingOf(id), 3000);
            await frames(page);
          } else await start(page, id);
          assert.ok(await page.evaluate(playingOf(id)), `${id} does not play`);
          await page.evaluate('window.__inputs.length = 0');
          await press(page, key);
          await frames(page);
          const inputs = await page.evaluate('window.__inputs');
          if (key !== 'Enter') assert.ok(inputs.length, `${key} typed during ${id} is not written`);
          assert.deepEqual(inputs.filter((i) => i.playing || i.off), [], `${key} written into the text while ${id} plays`);
          assert.equal(await page.evaluate(playingOf(id)), false, `${key} typed in a text does not stop ${id}`);
          const now = await page.evaluate(`document.querySelector('section.present p.fragment').textContent`);
          if (key === 'Enter') assert.equal(await count(), paragraphs + 1, `Enter typed during ${id} does not make a paragraph`);
          else assert.equal(now, key === 'q' ? `${text}q` : text.slice(0, -1), `the text after ${key} typed during ${id}`);
          assert.equal(await page.evaluate(`document.activeElement.isContentEditable`), true, `the focus after ${key} typed during ${id}`);
          await press(page, 'Escape');
          await press(page, 'Escape');
          await page.evaluate(`window.BeesonEditor.exec('edit.undo')`);
          await frames(page);
          assert.equal(await page.evaluate('window.BeesonEditor.render()'), page.source, `the undo of ${key} typed during ${id}`);
        }
      }
    });
  }
});

