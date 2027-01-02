import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { readFileSync,  } from 'node:fs';
import { deckSettled, launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { click, clickText, frames, press, previewFrames, readAtPlay, recordPreview, render, saveAndReopen, type } from './helpers/editor.mjs';
import { clickRow, pickStep, rowAt, stepRows } from './helpers/steps.mjs';

const PLATFORMS = ['mac', 'other'];
const REDO = { mac: 'Mod+Shift+Z', other: 'Mod+Y' };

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


async function open(t, platform, { deck = 'test-deck.html', text = readFileSync(deck, 'utf8'), width = 1920, height = 1080 } = {}) {
  const page = await browser.newPage({ width, height });
  t.after(() => page.close());
  await page.goto(`${server.origin}/${deck}?edit&still&edit-platform=${platform}`);
  await page.waitFor(deckSettled);
  await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
  page.source = text;
  await page.evaluate('localStorage.clear()');
  assert.deepEqual((await page.evaluate(`window.BeesonEditor.open(${JSON.stringify(text)})`)).problems, []);
  await page.evaluate(`window.BeesonEditor.exec('view.steps')`);
  return page;
}

async function slideOf(page, selector) {
  await page.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); Reveal.slide(Reveal.getIndices(el.closest('section')).h); })()`);
  await frames(page);
}

const rendered = (page) => page.evaluate('window.BeesonEditor.render()');
const undoLabel = (page) => page.evaluate(`window.BeesonEditor.state('edit.undo').label`);

async function undoRedo(page, platform, before, after) {
  await press(page, 'Mod+Z');
  assert.equal(await rendered(page), before, 'an undo does not give the file before the edit');
  await press(page, REDO[platform]);
  assert.equal(await rendered(page), after, 'a redo does not give the edit again');
}

for (const platform of PLATFORMS) {
  if (platform === 'other') test(`the menu of a row sets the step, the effect, and Show Last on ${platform}`, async (t) => {
    const page = await open(t, platform);
    await slideOf(page, 'div.math[data-keep]');
    const source = page.source;
    const where = '<p class="fragment" data-fragment-index="2">where';
    const coriolis = '<p class="fragment" data-fragment-index="3" data-highlight="coriolis">';
    const effective = '<p class="fragment" data-fragment-index="4" data-highlight="potential" data-tone="violet">';

    await pickStep(page, 'where', 'Step', 'Step 1');
    const joined = source
      .replace(where, '<p class="fragment" data-fragment-index="1">where')
      .replace(coriolis, '<p class="fragment" data-fragment-index="2" data-highlight="coriolis">')
      .replace(effective, '<p class="fragment" data-fragment-index="3" data-highlight="potential" data-tone="violet">');
    assert.equal(await rendered(page), joined);
    let r = await stepRows(page);
    assert.deepEqual(r.map((x) => x.step), ['0', '0', '1', '1', '2', '3']);
    assert.equal(r[3].selected, true, 'the row of the menu is not selected');
    await undoRedo(page, platform, source, joined);

    await press(page, 'Mod+Z');

    await pickStep(page, 'The Coriolis', 'Fade Out');
    const faded = source.replace(coriolis, '<p class="fragment fade-out" data-fragment-index="3" data-highlight="coriolis">');
    assert.equal(await rendered(page), faded);
    assert.equal((await stepRows(page))[4].mark, 'Fade Out');
    await undoRedo(page, platform, source, faded);

    await pickStep(page, 'The effective', 'Show Last');
    const last = faded.replace(effective, '<p class="fragment" data-highlight="potential" data-tone="violet" data-final>');
    assert.equal(await rendered(page), last);
    r = await stepRows(page);
    assert.equal(r[5].mark, 'Show Last');
    await undoRedo(page, platform, faded, last);

    await pickStep(page, 'The Coriolis', 'Step', 'With the Slide');
    const plain = last.replace('<p class="fragment fade-out" data-fragment-index="3" data-highlight="coriolis">', '<p data-highlight="coriolis">');
    assert.equal(await rendered(page), plain);
    await undoRedo(page, platform, last, plain);
    await saveAndReopen(page);
    assert.deepEqual(page.errors, []);
  });

  test(`a row selects its element, a selected element marks its row, and Alt with an arrow moves a step on ${platform}`, async (t) => {
    const page = await open(t, platform);
    await slideOf(page, '.reveal .slides section .figure-box > img');
    await click(page, '.reveal section.present .figure-box > img');
    await page.evaluate('window.BeesonEditor.status()');
    let r = await stepRows(page);
    assert.deepEqual(r.filter((x) => x.selected).map((x) => x.kind), ['Figure']);
    assert.equal(await page.evaluate(`document.querySelectorAll('.beeson-badge.on').length`), 0);

    await clickRow(page, 'You might');
    await page.evaluate('window.BeesonEditor.status()');
    r = await stepRows(page);
    assert.deepEqual(r.filter((x) => x.selected).map((x) => x.text.slice(0, 9)), ['You might']);
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('.beeson-badge.on')].map((b) => b.textContent)`), ['2']);
    assert.equal(await page.evaluate(`document.activeElement.classList.contains('row')`), true);
    const framed = await page.evaluate(`(() => {
      const li = [...document.querySelectorAll('.reveal section.present li')].find((li) => li.textContent.startsWith('You might')).getBoundingClientRect();
      return [...document.querySelectorAll('.beeson-frame.selected')].some((f) => { const b = f.getBoundingClientRect(); return b.width && Math.abs(b.left - li.left) < 12 && Math.abs(b.top - li.top) < 12; });
    })()`);
    assert.equal(framed, true, 'a click on a row does not select its element');

    await press(page, 'ArrowDown');
    r = await stepRows(page);
    assert.deepEqual(r.filter((x) => x.selected).map((x) => x.text.slice(0, 8)), ['You shou']);
    const source = page.source;
    await press(page, 'Alt+ArrowUp');
    await page.evaluate('window.BeesonEditor.status()');
    const earlier = source
      .replace('<li class="fragment" data-fragment-index="2">You might', '<li class="fragment" data-fragment-index="3">You might')
      .replace('<li class="fragment" data-fragment-index="3">You should', '<li class="fragment" data-fragment-index="2">You should');
    assert.equal(await rendered(page), earlier);
    assert.equal(await undoLabel(page), 'Undo Move Step Earlier');
    await undoRedo(page, platform, source, earlier);
    assert.deepEqual(page.errors, []);
  });

  if (platform === 'other') test(`Preview plays the steps of the slide and ends on its last layer on ${platform}`, async (t) => {
    const page = await open(t, platform, { deck: 'test/pages/layers.html' });
    const layers = () => page.evaluate(`[...document.querySelectorAll('.beeson-step-tabs button[aria-pressed]')].map((b) => (b.getAttribute('aria-pressed') === 'true' ? '*' : '') + b.textContent)`);
    assert.deepEqual(await layers(), ['Up to step 2', '*From step 3']);
    assert.deepEqual((await stepRows(page)).filter((r) => r.step !== '0').map((r) => [r.step, r.text.slice(0, 12)]), [['1', 'The old step'], ['2', 'The old span'], ['3', 'The old lead'], ['3', 'The new lead'], ['4', 'The new step']]);
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('.beeson-edit-side .row.fixed')].map((r) => !!r.querySelector('.more'))`), [false]);
    await recordPreview(page, `({
      shown: ['old-lead', 'old-step', 'old-span', 'new-lead', 'new-step'].filter((id) => { const el = document.getElementById(id); return getComputedStyle(el).visibility === 'visible' && !el.closest('.beeson-pv-off'); }),
      label: document.querySelector('.beeson-edit-side .play').title,
    })`);
    await click(page, '.beeson-edit-side .play');
    const played = await previewFrames(page);
    const at = (step) => played.find((f) => f.step === step);
    assert.deepEqual(played[0], { step: '0', playing: true, read: { shown: ['old-lead'], label: 'Stop' } });
    assert.deepEqual(at('2')?.read.shown, ['old-lead', 'old-step', 'old-span']);
    assert.deepEqual(at('4')?.read.shown, ['new-lead', 'new-step']);
    assert.deepEqual(await layers(), ['Up to step 2', '*From step 3']);
    assert.equal(await page.evaluate(`document.querySelectorAll('.beeson-pv-off, .beeson-pv-dim').length`), 0);
    assert.equal(await page.evaluate(`document.querySelector('.beeson-edit-side .play').title`), 'Preview Steps');

    await page.evaluate(`[...document.querySelectorAll('.beeson-step-tabs button[aria-pressed]')][0].click()`);
    await click(page, '.beeson-edit-side .play');
    await page.waitFor(`document.documentElement.classList.contains('beeson-previewing')`);
    await press(page, 'Escape');
    assert.equal(await page.evaluate(`document.documentElement.classList.contains('beeson-previewing')`), false);
    assert.deepEqual(await layers(), ['Up to step 2', '*From step 3']);
    assert.equal(await rendered(page), page.source);
    assert.deepEqual(page.errors, []);
  });

}

describe('Play From, code line steps, and Delay', () => {
  const PLATFORMS = ['mac', 'other'];
  const PANEL = '#beeson-edit-panel-format';
  const REDO = { mac: 'Mod+Shift+Z', other: 'Mod+Y' };
  const js = (v) => JSON.stringify(v);
  const rendered = (page) => page.evaluate('window.BeesonEditor.render()');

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

  async function open(t, platform, { deck = 'test-deck.html', text = readFileSync(deck, 'utf8'), at = 'pre > code', tab = 'format', width = 1600, height = 1000 } = {}) {
    const page = await browser.newPage({ width, height });
    t.after(() => page.close().catch(() => {}));
    await page.goto(`${server.origin}/${deck}?edit&still&edit-platform=${platform}`);
    await page.waitFor(deckSettled);
    await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
    page.source = text;
    await page.evaluate('localStorage.clear()');
    assert.deepEqual((await page.evaluate(`window.BeesonEditor.open(${js(text)})`)).problems, []);
    if (tab === 'format' && !(await page.evaluate(`window.BeesonEditor.state('shell.format').checked`))) await page.evaluate(`window.BeesonEditor.exec('shell.format')`);
    if (tab === 'steps') await page.evaluate(`window.BeesonEditor.exec('view.steps')`);
    await page.evaluate(`Reveal.slide(Reveal.getIndices(document.querySelector(${js(at)}).closest('section')).h)`);
    await frames(page);
    return page;
  }

  async function undoRedo(page, platform, before, after) {
    await press(page, 'Mod+Z');
    await frames(page);
    assert.equal(await rendered(page), before, 'an undo does not give the file before the edit');
    await press(page, REDO[platform]);
    await frames(page);
    assert.equal(await rendered(page), after, 'a redo does not give the edit again');
  }

  const LINES = 'data-line-numbers="1-3|4|5-7|8-9"';

  const lineRows = async (page) => (await stepRows(page)).filter((r) => /^Lines? \d/.test(r.kind)).map((r) => `${r.step} ${r.kind}`);

  const DIMMED = `(CSS.highlights.get('beeson-code-dim')?.size ?? 0)`;
  const dimmed = (page) => page.evaluate(DIMMED);

  for (const platform of PLATFORMS) {
    if (platform === 'other') test(`the line steps of a code box are rows of the Steps tab, kept in sync with its Code pane on ${platform}`, async (t) => {
      const page = await open(t, platform);
      const source = page.source;
      await page.evaluate(`window.BeesonEditor.exec('view.steps')`);
      await frames(page);
      assert.deepEqual(await lineRows(page), ['1 Line 4', '2 Lines 5–7', '3 Lines 8–9']);
      assert.deepEqual((await stepRows(page)).find((r) => r.kind === 'Line 4'), { step: '1', kind: 'Line 4', text: 'for z0 in np.linspace(Z_START, Z_END, STEPS + 1) / DU:', mark: null, selected: false });
      assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('.beeson-badge')].map((b) => b.textContent)`), ['1', '2', '3']);
      const at = await rowAt(page, 'if len(members)');
      await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y });
      await frames(page);
      assert.equal(await dimmed(page), 6);
      await clickText(page, at);
      await frames(page);
      assert.equal(await page.evaluate(`document.querySelector('.beeson-edit-side .play').title`), 'Play From Step 2');
      assert.deepEqual((await stepRows(page)).filter((r) => r.selected).map((r) => r.kind), ['Lines 5–7']);
      assert.equal(await page.evaluate(`window.BeesonEditor.state('code.small').enabled`), true);
      await press(page, 'Delete');
      await frames(page);
      assert.equal(await rendered(page), source);
      await page.evaluate(`window.BeesonEditor.exec('shell.format')`);
      await frames(page);
      const field = `${PANEL} input[name="line-steps"]`;
      await page.evaluate(`document.querySelector(${js(field)}).select()`);
      await clickText(page, field);
      await page.evaluate(`document.querySelector(${js(field)}).select()`);
      await type(page, '1-3|4|5-9');
      await press(page, 'Enter');
      await frames(page);
      const fewer = source.replace(LINES, 'data-line-numbers="1-3|4|5-9"');
      assert.equal(await rendered(page), fewer);
      await press(page, 'Escape');
      await undoRedo(page, platform, source, fewer);
      await page.evaluate(`window.BeesonEditor.exec('view.steps')`);
      await frames(page);
      assert.deepEqual(await lineRows(page), ['1 Line 4', '2 Lines 5–9']);
      await press(page, 'Mod+Z');
      await frames(page);
      assert.deepEqual(await lineRows(page), ['1 Line 4', '2 Lines 5–7', '3 Lines 8–9']);
      assert.deepEqual(page.errors, []);
    });

  }
});

describe('center, ghost, Dim, and lines as steps', () => {
  const DECK = 'test/pages/editor-r20-8.html';
  const SOURCE = readFileSync(DECK, 'utf8');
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

  const js = (v) => JSON.stringify(v);
  const undo = (page) => page.evaluate('Promise.resolve(window.BeesonEditor.undo()).then(() => true)');
  const redo = (page) => page.evaluate('Promise.resolve(window.BeesonEditor.redo()).then(() => true)');
  const exec = (page, id, arg) => page.evaluate(`Promise.resolve(window.BeesonEditor.exec(${js(id)}, ${js(arg ?? null)} ?? undefined)).then(() => true)`);
  const state = (page, id) => page.evaluate(`window.BeesonEditor.state(${js(id)})`);
  const undoLabel = async (page) => (await state(page, 'edit.undo')).label;

  async function load(t, platform, slide = 0) {
    const page = await browser.newPage({ width: 1600, height: 1000 });
    t.after(() => page.close().catch(() => {}));
    const url = `${server.origin}/${DECK}?edit&still&edit-platform=${platform}`;
    await page.send('Storage.clearDataForOrigin', { origin: server.origin, storageTypes: 'local_storage' });
    await page.goto(url);
    await page.waitFor(deckSettled);
    await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
    page.source = SOURCE;
    const s = await page.evaluate(`window.BeesonEditor.open(${js(SOURCE)})`);
    assert.deepEqual(s.problems, []);
    await page.evaluate(`Reveal.slide(${slide})`);
    await frames(page);
    return page;
  }

  function edited(edits) {
    let text = SOURCE;
    for (const [a, b] of edits) {
      assert.equal(text.split(a).length, 2, `${a} does not occur once in the deck`);
      text = text.replace(a, () => b);
    }
    return text;
  }

  async function roundTrip(page, expected, label) {
    assert.equal(await render(page), expected);
    if (label) assert.equal(await undoLabel(page), label);
    await undo(page);
    assert.equal(await render(page), SOURCE, 'the undo does not give the file back byte for byte');
    await redo(page);
    assert.equal(await render(page), expected, 'the redo does not give the edit back');
    const { text } = await saveAndReopen(page, `r20-8-${Math.random().toString(36).slice(2)}.html`);
    assert.equal(text, expected);
  }

  for (const [id, half, along] of [['push', 'slide', 'translateX'], ['push-up', 'slide-up', 'translateY']]) {
    test(`${id} writes ${half}-out on the slide and ${half}-in on the next one, is checked, and is played in the preview`, async (t) => {
      const page = await load(t, 'other');
      await exec(page, `slide.transition.${id}`);
      await frames(page);
      const expected = edited([['<section>\n  <h2>Centered', `<section data-transition="fade-in ${half}-out">\n  <h2>Centered`], ['<section>\n  <h2>Two lines', `<section data-transition="${half}-in fade-out">\n  <h2>Two lines`]]);
      assert.equal(await render(page), expected);
      const checked = [];
      for (const k of ['none', 'fade', 'magic', 'push', 'push-up']) if ((await state(page, `slide.transition.${k}`)).checked) checked.push(k);
      assert.deepEqual(checked, [id]);
      if (!(await state(page, 'shell.format')).checked) await exec(page, 'shell.format');
      await frames(page);
      assert.equal(await page.evaluate(`document.querySelector('${PANEL} [aria-label="Transition"]').textContent`), await page.evaluate(`window.BeesonEditor.state('slide.transition.${id}').label`));
      await roundTrip(page, expected, 'Undo Transition');
      const moves = await readAtPlay(page, `[...document.querySelectorAll('.beeson-edit-preview .shot')].map((s) => s.getAnimations().map((a) => [a.effect.getTiming().duration, a.effect.getTiming().easing, a.effect.getKeyframes().map((k) => k.transform)]))`, () => exec(page, 'slide.previewTransition'));
      const timing = [800, 'cubic-bezier(0.26, 0.86, 0.44, 0.985)'];
      assert.deepEqual(moves, [[[...timing, ['none', `${along}(-100%)`]]], [[...timing, [`${along}(100%)`, 'none']]]]);
      const other = id === 'push' ? 'push-up' : 'push';
      await exec(page, `slide.transition.${other}`);
      assert.equal((await state(page, `slide.transition.${other}`)).checked, true);
      assert.equal(await render(page), expected.replaceAll(`${half}-`, `${other === 'push' ? 'slide' : 'slide-up'}-`));
      await exec(page, 'slide.transition.fade');
      assert.equal(await render(page), SOURCE);
      assert.deepEqual(page.errors, []);
    });
  }

});

