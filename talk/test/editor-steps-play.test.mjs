import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { deckSettled, launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { frames, press, saveAndReopen } from './helpers/editor.mjs';
import { pickStep, ROW, rowMenu, stepRows } from './helpers/steps.mjs';

const PLATFORMS = ['mac', 'other'];
const REDO = { mac: 'Mod+Shift+Z', other: 'Mod+Y' };
const DECK = 'test/pages/editor-r37-1.html';
const CLICK_SLIDE = 11;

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
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const rendered = (page) => page.evaluate('window.BeesonEditor.render()');

function sameText(actual, expected, message = 'the text differs') {
  if (actual === expected) return;
  const a = actual.split('\n'), e = expected.split('\n');
  const i = a.findIndex((line, k) => line !== e[k]);
  assert.fail(`${message} at line ${i + 1}:\n  actual:   ${a[i]?.trim()}\n  expected: ${e[i]?.trim()}`);
}
const undoLabel = (page) => page.evaluate(`window.BeesonEditor.state('edit.undo').label`);
const exec = (page, id, arg) => page.evaluate(`Promise.resolve(window.BeesonEditor.exec(${js(id)}${arg === undefined ? '' : `, ${js(arg)}`})).then(() => true)`);

async function open(t, platform, { deck = DECK, slide = 0, pane = 'steps', motion = false } = {}) {
  const page = await browser.newPage({ width: 1920, height: 1080, motion });
  t.after(() => page.close().catch(() => {}));
  await page.goto(`${server.origin}/${deck}?edit&still&edit-platform=${platform}`);
  await page.waitFor(deckSettled);
  await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
  await page.evaluate('localStorage.clear()');
  page.source = readFileSync(deck, 'utf8');
  assert.deepEqual((await page.evaluate(`window.BeesonEditor.open(${js(page.source)})`)).problems, []);
  if (pane === 'steps') await exec(page, 'view.steps');
  else if (!(await page.evaluate(`window.BeesonEditor.state('shell.format').checked`))) await exec(page, 'shell.format');
  await page.evaluate(`Reveal.slide(${slide})`);
  await sleep(150);
  await frames(page);
  return page;
}

async function undoRedo(page, platform, before, edited) {
  await press(page, 'Mod+Z');
  await frames(page);
  sameText(await rendered(page), before, 'an undo does not give the file before the edit');
  await press(page, REDO[platform]);
  await frames(page);
  sameText(await rendered(page), edited, 'a redo does not give the edit again');
}

const markOf = (page, name) => page.evaluate(`${ROW(name)}.querySelector('.more:not(.quiet)')?.title ?? null`);

async function effectsOf(page, name) {
  const labels = await rowMenu(page, name);
  await press(page, 'Escape');
  await page.waitFor(`!document.querySelector('.beeson-edit-menu')`);
  return labels.slice(0, labels.indexOf('Step'));
}

const STEP_CLIP = '<video class="fragment" data-fragment-index="1" src="../../videos/clip-dark.mp4" poster="../../videos/clip-dark.png" muted loop data-autoplay></video>';
const stepClip = (head, tail) => `<video${head} src="../../videos/clip-dark.mp4" poster="../../videos/clip-dark.png" muted loop${tail}></video>`;

async function saved(page, name) {
  const before = await rendered(page);
  const { text } = await saveAndReopen(page, name);
  assert.equal(text, before);
  assert.deepEqual(page.errors, []);
}

let saves = 0;
for (const platform of PLATFORMS) {
  if (platform === 'other') test(`${platform}: Play in the Steps pane starts a video without a pair at its step, without data-autoplay`, async (t) => {
    const page = await open(t, platform, { slide: 1 });
    const source = page.source;
    assert.deepEqual(await effectsOf(page, 'Video: '), ['✓ Fade In', 'Play', 'Fade Out']);
    assert.deepEqual((await stepRows(page)).filter((r) => r.selected).map((r) => r.kind), ['Video'], 'the row of the figure around the video is selected with it');
    assert.deepEqual(await effectsOf(page, 'A paragraph'), [], 'the menu of a paragraph displayed with the slide offers an effect');
    await pickStep(page, 'Video: ', 'Play');
    const played = source.replace(STEP_CLIP, stepClip(' class="fragment play" data-fragment-index="1"', ''));
    sameText(await rendered(page), played);
    assert.equal(await markOf(page, 'Video: '), 'Play');
    assert.equal(await undoLabel(page), 'Undo Set Effect of Step');
    await undoRedo(page, platform, source, played);

    await pickStep(page, 'Video: ', 'Fade In');
    const faded = source.replace(STEP_CLIP, stepClip(' class="fragment" data-fragment-index="1"', ''));
    sameText(await rendered(page), faded);
    await undoRedo(page, platform, played, faded);

    await pickStep(page, 'Video: ', 'Play');
    sameText(await rendered(page), played);
    await pickStep(page, 'Video: ', 'Step', 'With the Slide');
    const plain = source.replace(STEP_CLIP, stepClip('', ''));
    sameText(await rendered(page), plain);
    await undoRedo(page, platform, played, plain);
    await saved(page, `r37-1-${++saves}.html`);
  });

  for (const command of ['preview.steps', 'preview.slide']) {
    if (platform === 'other') test(`${platform}: ${command} of the toolbar plays the video of slide 12 at its step, with its poster before it`, async (t) => {
      const page = await open(t, platform, { deck: 'test-deck.html', slide: CLICK_SLIDE });
      await page.evaluate('window.BeesonEditor.preview.step = 700');
      await page.evaluate(`(() => {
        window.__seen = [];
        const look = () => {
          const host = document.querySelector('.beeson-edit-play .shot');
          const v = host && [...host.shadowRoot.querySelectorAll('video')].find((v) => v.getClientRects().length);
          if (v) {
            const s = getComputedStyle(v);
            window.__seen.push({ step: v.classList.contains('visible'), paused: v.paused, time: v.currentTime, opacity: s.opacity, visibility: s.visibility });
          }
          requestAnimationFrame(look);
        };
        requestAnimationFrame(look);
        window.BeesonEditor.exec(${js(command)});
        return true;
      })()`);
      await page.waitFor(`!!document.querySelector('.beeson-edit-play')`);
      await page.waitFor(`!document.querySelector('.beeson-edit-play')`, 20000);
      const seen = await page.evaluate('window.__seen');
      const before = seen.filter((s) => !s.step);
      const at = seen.filter((s) => s.step);
      assert.ok(before.length && at.length, `the layer did not show the slide before and after the step of the video: ${seen.length} frames`);
      assert.ok(at.some((s) => !s.paused && s.time > 0), 'the video of the layer is not played at its step');
      assert.deepEqual([...new Set(before.map((s) => `${s.paused ? 'paused' : 'playing'} ${s.visibility} ${s.opacity}`))], ['paused visible 1'], 'the poster is not shown before the step');
      assert.deepEqual([...new Set(at.map((s) => `${s.visibility} ${s.opacity}`))], ['visible 1'], 'the video is dimmed at the later steps');
      const VIDEO = `[...document.querySelectorAll('.reveal section.present video')].find((v) => v.getClientRects().length)`;
      assert.deepEqual(await page.evaluate(`(() => { const v = ${VIDEO}; return { paused: v.paused, time: v.currentTime }; })()`), { paused: true, time: 0 }, 'the video of the canvas is played');
      sameText(await rendered(page), page.source);
      assert.deepEqual(page.errors, []);
    });
  }

}

const VIEWERS = 'test/pages/viewer-play.html';
const scene = (attrs) => `<tycho-viewer theme="dark" kiosk id="play"${attrs}>`;
const SCENE = scene(' class="figure-box fragment play" data-fragment-index="2"');

for (const platform of PLATFORMS) {
  if (platform === 'other') test(`${platform}: the Steps pane offers Play for a tycho viewer, and writes it as fragment play on its tag`, async (t) => {
    const page = await open(t, platform, { deck: VIEWERS });
    const source = page.source;
    assert.equal(await markOf(page, 'Scene: '), 'Play');
    assert.deepEqual(await effectsOf(page, 'Scene: '), ['Fade In', '✓ Play', 'Fade Out']);
    await pickStep(page, 'Scene: ', 'Fade In');
    const faded = source.replace(SCENE, scene(' class="figure-box fragment" data-fragment-index="2"'));
    sameText(await rendered(page), faded);
    await undoRedo(page, platform, source, faded);
    await pickStep(page, 'Scene: ', 'Play');
    sameText(await rendered(page), source);
    assert.equal(await undoLabel(page), 'Undo Set Effect of Step');
    await undoRedo(page, platform, faded, source);
    await saved(page, `r37-1-${++saves}.html`);
  });

}
