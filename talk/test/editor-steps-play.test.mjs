import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { textProblems } from '../src/editor/model/scope.ts';
import { deckSettled, launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { click, frames, panes, press, saveAndReopen, type } from './helpers/editor.mjs';
import { clickRow, pickStep, ROW, rowMenu, stepRows } from './helpers/steps.mjs';

const PLATFORMS = ['mac', 'other'];
const REDO = { mac: 'Mod+Shift+Z', other: 'Mod+Y' };
const PANEL = '#beeson-edit-panel-format';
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

async function startPreview(page, { step = 0, before = '' } = {}) {
  const state = await page.evaluate(`(() => {
    ${before}
    const command = window.BeesonEditor.state('preview.steps');
    window.BeesonEditor.exec('preview.steps', { step: ${step} });
    return { started: document.documentElement.classList.contains('beeson-previewing'), command, fragments: document.querySelectorAll('.reveal section.present .fragment').length };
  })()`);
  assert.ok(state.started, `the command did not start the preview: ${JSON.stringify(state)}`);
}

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

const pairOf = (step) => [
  `<video class="for-dark${step}" src="videos/clip-dark.mp4" poster="videos/clip-dark.png" muted loop></video>`,
  `<video class="for-light${step}" src="videos/clip-light.mp4" poster="videos/clip-light.png" muted loop></video>`,
];
const PLAY_PAIR = pairOf(' fragment play" data-fragment-index="1');
const withPair = (source, pair) => source.replace(PLAY_PAIR[0], pair[0]).replace(PLAY_PAIR[1], pair[1]);

const CLIP = '<video src="../../videos/clip-dark.mp4" poster="../../videos/clip-dark.png" muted loop data-autoplay></video>';
const clip = (attrs) => `<video src="../../videos/clip-dark.mp4" poster="../../videos/clip-dark.png" muted loop${attrs}></video>`;
const STEP_CLIP = '<video class="fragment" data-fragment-index="1" src="../../videos/clip-dark.mp4" poster="../../videos/clip-dark.png" muted loop data-autoplay></video>';
const stepClip = (head, tail) => `<video${head} src="../../videos/clip-dark.mp4" poster="../../videos/clip-dark.png" muted loop${tail}></video>`;

const checks = (page) => page.evaluate(`[...document.querySelectorAll('${PANEL} .ed-check')].filter((l) => l.getClientRects().length).map((l) => {
  const i = l.querySelector('input');
  return { command: i.dataset.command, text: l.textContent, checked: i.checked, disabled: i.disabled };
})`);
const checkOf = async (page, command) => (await checks(page)).find((c) => c.command === command);
async function toggle(page, command) {
  await click(page, await page.evaluate(`(() => { const b = document.querySelector('${PANEL} input[data-command="${command}"]').closest('label').getBoundingClientRect(); return { x: b.left + 12, y: b.top + b.height / 2 }; })()`));
  await page.evaluate('window.BeesonEditor.status()');
  await sleep(50);
  await frames(page);
}

async function selectVideo(page) {
  const sel = await page.evaluate(`(() => { const v = [...document.querySelectorAll('.reveal section.present video')].find((v) => v.getClientRects().length); return v.classList.contains('for-light') ? 'video.for-light' : v.classList.contains('for-dark') ? 'video.for-dark' : 'video'; })()`);
  await click(page, `.reveal section.present ${sel}`);
  await frames(page);
  assert.deepEqual(await panes(page), ['video', 'arrange']);
}

async function saved(page, name) {
  const before = await rendered(page);
  const { text } = await saveAndReopen(page, name);
  assert.equal(text, before);
  assert.deepEqual(page.errors, []);
}

test('the class play of a video is in the scope rule of the editor', () => {
  assert.deepEqual(textProblems('<video class="fragment play" data-fragment-index="1" src="a.mp4" poster="a.png" muted></video>', new Set()), []);
});

let saves = 0;
for (const platform of PLATFORMS) {
  if (platform === 'other') test(`${platform}: the Steps pane lists the videos of slide 12 with the effect Play, offered only for a video after Fade In`, async (t) => {
    const page = await open(t, platform, { deck: 'test-deck.html', slide: CLICK_SLIDE });
    const source = page.source;
    assert.equal(await markOf(page, 'Video: '), 'Play', 'the row of the videos does not show the effect Play');
    assert.deepEqual(await effectsOf(page, 'Video: '), ['Fade In', '✓ Play', 'Fade Out']);
    assert.deepEqual(await effectsOf(page, 'Videos of one step'), ['✓ Fade In', 'Fade Out'], 'the menu of a list item offers Play');

    await pickStep(page, 'Video: ', 'Fade In');
    const faded = withPair(source, pairOf(' fragment" data-fragment-index="1'));
    sameText(await rendered(page), faded);
    assert.equal(await markOf(page, 'Video: '), null);
    assert.equal(await undoLabel(page), 'Undo Set Effect of Step');
    await undoRedo(page, platform, source, faded);

    await pickStep(page, 'Video: ', 'Play');
    sameText(await rendered(page), source);
    assert.equal(await markOf(page, 'Video: '), 'Play');
    await undoRedo(page, platform, faded, source);

    await pickStep(page, 'Video: ', 'Step', 'With the Slide');
    const plain = withPair(source, pairOf(''))
      .replace('<li class="fragment" data-fragment-index="2">Videos', '<li class="fragment" data-fragment-index="1">Videos')
      .replace('<li class="fragment" data-fragment-index="3">A video shown later', '<li class="fragment" data-fragment-index="2">A video shown later');
    sameText(await rendered(page), plain);
    await undoRedo(page, platform, source, plain);

    await exec(page, 'shell.format');
    await selectVideo(page);
    await toggle(page, 'figure.startOnClick');
    await frames(page);
    const [bare, at] = [pairOf(''), pairOf(' fragment play" data-fragment-index="3')];
    const last = plain.replace(bare[0], at[0]).replace(bare[1], at[1]);
    sameText(await rendered(page), last);
    await undoRedo(page, platform, plain, last);
    await saved(page, `r37-1-${++saves}.html`);
  });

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

  if (platform === 'other') test(`${platform}: Start on a click of the Video pane sets the effect Play of a video without a pair, and dims Autoplay`, async (t) => {
    const page = await open(t, platform, { pane: 'format' });
    const source = page.source;
    await selectVideo(page);
    const list = await checks(page);
    const at = list.findIndex((c) => c.command === 'figure.autoplay');
    assert.deepEqual(list[at], { command: 'figure.autoplay', text: 'Autoplay', checked: true, disabled: false });
    assert.deepEqual(list[at + 1], { command: 'figure.startOnClick', text: 'Start on a click', checked: false, disabled: false });

    await toggle(page, 'figure.startOnClick');
    const played = source.replace(CLIP, clip(' class="fragment play" data-fragment-index="3"'));
    sameText(await rendered(page), played);
    assert.equal((await checkOf(page, 'figure.startOnClick')).checked, true);
    assert.deepEqual(await checkOf(page, 'figure.autoplay'), { command: 'figure.autoplay', text: 'Autoplay', checked: false, disabled: true });
    assert.equal(await undoLabel(page), 'Undo Start on a Click');
    await undoRedo(page, platform, source, played);
    assert.equal((await checkOf(page, 'figure.startOnClick')).checked, true);

    await toggle(page, 'figure.startOnClick');
    const faded = source.replace(CLIP, clip(' class="fragment" data-fragment-index="3"'));
    sameText(await rendered(page), faded);
    assert.equal((await checkOf(page, 'figure.startOnClick')).checked, false);
    assert.deepEqual(await checkOf(page, 'figure.autoplay'), { command: 'figure.autoplay', text: 'Autoplay', checked: false, disabled: false });
    await undoRedo(page, platform, played, faded);
    await saved(page, `r37-1-${++saves}.html`);
  });

  if (platform === 'other') test(`${platform}: Start on a click of the Video pane is checked on slide 12, and its uncheck leaves the pair a step with the effect Fade In`, async (t) => {
    const page = await open(t, platform, { deck: 'test-deck.html', slide: CLICK_SLIDE, pane: 'format' });
    const source = page.source;
    await selectVideo(page);
    assert.equal((await checkOf(page, 'figure.startOnClick')).checked, true);
    assert.deepEqual(await checkOf(page, 'figure.autoplay'), { command: 'figure.autoplay', text: 'Autoplay', checked: false, disabled: true });
    await toggle(page, 'figure.startOnClick');
    const faded = withPair(source, pairOf(' fragment" data-fragment-index="1'));
    sameText(await rendered(page), faded);
    assert.equal((await checkOf(page, 'figure.autoplay')).disabled, false);
    await undoRedo(page, platform, source, faded);
    await toggle(page, 'figure.startOnClick');
    sameText(await rendered(page), source);
    await undoRedo(page, platform, faded, source);
    await saved(page, `r37-1-${++saves}.html`);
  });

  if (platform === 'other') test(`${platform}: Play Steps of the menu bar stops a preview that the Steps column started`, async (t) => {
    const page = await open(t, platform, { deck: 'test-deck.html', slide: CLICK_SLIDE });
    await startPreview(page);
    await exec(page, 'preview.steps');
    assert.deepEqual(await page.evaluate(`[document.documentElement.classList.contains('beeson-previewing'), document.querySelectorAll('.beeson-edit-play').length]`), [false, 0]);
  });

  if (platform === 'other') test(`${platform}: a preview of the steps of slide 12 plays its video at its step and rewinds it at its end`, async (t) => {
    const page = await open(t, platform, { deck: 'test-deck.html', slide: CLICK_SLIDE });
    const VIDEO = `[...document.querySelectorAll('.reveal section.present video')].find((v) => v.getClientRects().length)`;
    await sleep(500);
    assert.deepEqual(await page.evaluate(`(() => { const v = ${VIDEO}; return { paused: v.paused, time: v.currentTime }; })()`), { paused: true, time: 0 }, 'the editor plays the video');
    await startPreview(page);
    assert.equal(await page.evaluate(`${VIDEO}.paused`), true, 'the video is played before its step');
    await page.waitFor(`!${VIDEO}.paused && ${VIDEO}.currentTime > 0`);
    await page.waitFor(`!document.documentElement.classList.contains('beeson-previewing')`);
    await frames(page);
    assert.deepEqual(await page.evaluate(`(() => { const v = ${VIDEO}; return { paused: v.paused, time: v.currentTime }; })()`), { paused: true, time: 0 }, 'the video is not rewound at the end of the preview');
    sameText(await rendered(page), page.source);
    assert.deepEqual(page.errors, []);
  });

  if (platform === 'other') test(`${platform}: a preview of the Steps pane keeps the video of slide 12 at full opacity before and after its step`, async (t) => {
    const page = await open(t, platform, { deck: 'test-deck.html', slide: CLICK_SLIDE });
    await startPreview(page, {
      before: `
      window.__seen = [];
      const look = () => {
        const v = [...document.querySelectorAll('.reveal section.present video')].find((v) => v.getClientRects().length);
        if (document.documentElement.classList.contains('beeson-previewing')) window.__seen.push({ step: document.documentElement.dataset.previewStep, paused: v.paused, opacity: getComputedStyle(v).opacity });
        requestAnimationFrame(look);
      };
      requestAnimationFrame(look);`,
    });
    await page.waitFor(`!document.documentElement.classList.contains('beeson-previewing')`, 20000);
    const seen = await page.evaluate('window.__seen');
    assert.ok(seen.some((s) => s.step === '0') && seen.some((s) => !s.paused), 'the preview did not show the slide before the step of the video and then play it');
    const dim = seen.filter((s) => Number(s.opacity) < 0.99);
    assert.deepEqual(dim.slice(0, 3), [], 'the video is faded or dimmed by the preview');
    sameText(await rendered(page), page.source);
    assert.deepEqual(page.errors, []);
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

  if (platform === 'other') test(`${platform}: an image that replaces the video of slide 12 is a step with the effect Fade In`, async (t) => {
    const page = await open(t, platform, { deck: 'test-deck.html', slide: CLICK_SLIDE });
    const source = page.source;
    const at = await page.evaluate(`(() => { const v = [...document.querySelectorAll('.reveal section.present video')].find((v) => v.getClientRects().length); const r = v.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    const data = { items: [], files: [resolve('figures/figure-dark.png')], dragOperationsMask: 1 };
    for (const type of ['dragEnter', 'dragOver', 'drop']) await page.send('Input.dispatchDragEvent', { type, x: at.x, y: at.y, data });
    const FIGURE_BOX = `window.BeesonEditor.render().split('Starting a video on a click')[1].split('</section>')[0]`;
    await page.waitFor(`/<img[^>]*figure-dark/.test(${FIGURE_BOX}) && ${FIGURE_BOX}.split('<video').length === 2`, 30000);
    await frames(page);
    const img = (await page.evaluate(FIGURE_BOX)).match(/<img [^>]*>/)?.[0];
    assert.match(img ?? '', /^<img class="for-(dark|light) fragment" src="figures\/figure-dark-2\.png" data-fragment-index="1">$/, `the image is written ${img}`);
    assert.equal(await markOf(page, 'Figure: '), null);
    await press(page, 'Mod+Z');
    await frames(page);
    sameText(await rendered(page), source, 'an undo does not give the file before the drop');
  });

  if (platform === 'other') test(`${platform}: the hint of the QR pane says "displayed without the logo" when a text is displayed without the logo`, async (t) => {
    const page = await open(t, platform, { slide: 2, pane: 'format' });
    const source = page.source;
    await click(page, '.reveal section.present .qr');
    await frames(page);
    assert.deepEqual(await panes(page), ['qr', 'arrange']);
    const FIELD = `${PANEL} textarea[name="qr"]`;
    const hintOf = (p) => p.evaluate(`document.querySelector('${FIELD}').closest('.ed-field').querySelector('.ed-note').textContent`);
    const retype = async (p, text) => {
      await p.evaluate(`document.querySelector('${FIELD}').focus(); document.querySelector('${FIELD}').select(); true`);
      await type(p, text);
      await frames(p);
    };
    const long = 'https://example.com/' + 'a'.repeat(1280);
    await retype(page, long);
    assert.equal(await hintOf(page), '1300 of 2331 bytes, displayed without the logo');
    await retype(page, 'https://example.com/' + 'a'.repeat(1253));
    assert.equal(await hintOf(page), '1273 of 2331 bytes');
    await retype(page, long);
    await press(page, 'Enter');
    await page.evaluate('window.BeesonEditor.status()');
    await frames(page);
    const edited = source.replace('data-qr="https://github.com/beeson-group/slides"', `data-qr="${long}"`);
    sameText(await rendered(page), edited);
    assert.equal(await page.evaluate(`!!document.querySelector('.reveal section.present .qr svg') && !document.querySelector('.reveal section.present .qr .qr-logo')`), true, 'the code is not drawn without the logo');
    assert.equal(await undoLabel(page), 'Undo QR Code Text');
    await page.evaluate(`document.activeElement?.blur(); true`);
    await undoRedo(page, platform, source, edited);
    await saved(page, `r37-1-${++saves}.html`);

    const plain = await open(t, platform, { deck: 'test/pages/qr-plain.html', pane: 'format' });
    await click(plain, '.reveal section.present .qr');
    await frames(plain);
    await retype(plain, long);
    assert.equal(await hintOf(plain), '1300 of 2331 bytes');
  });
}

const VIEWERS = 'test/pages/viewer-play.html';
const AUTOPLAY = 'test/pages/viewer-autoplay.html';
const scene = (attrs) => `<tycho-viewer theme="dark" kiosk id="play"${attrs}>`;
const SCENE = scene(' class="figure-box fragment play" data-fragment-index="2"');
const LATER = (n) => `<p class="fragment" data-fragment-index="${n}">A later step.</p>`;
const INSIDE = '<div class="figure-box fragment play" data-fragment-index="1">\n        <tycho-viewer theme="dark" kiosk id="inside">';
const AFTER = (n) => `<p class="fragment" data-fragment-index="${n}">A paragraph after the scene.</p>`;

async function selectScene(page) {
  await click(page, '.reveal section.present tycho-viewer');
  await frames(page);
  assert.deepEqual(await panes(page), ['viewer', 'arrange']);
}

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

  if (platform === 'other') test(`${platform}: Start on a click of the Arrange pane of a scene is checked for a viewer of the style play, and its uncheck shows the viewer with its slide`, async (t) => {
    const page = await open(t, platform, { deck: VIEWERS, pane: 'format' });
    const source = page.source;
    await selectScene(page);
    assert.deepEqual(await checkOf(page, 'figure.startOnClick'), { command: 'figure.startOnClick', text: 'Start on a click', checked: true, disabled: false });
    await toggle(page, 'figure.startOnClick');
    const plain = source.replace(SCENE, scene(' class="figure-box"')).replace(LATER(3), LATER(2));
    sameText(await rendered(page), plain);
    assert.equal((await checkOf(page, 'figure.startOnClick')).checked, false);
    assert.equal(await undoLabel(page), 'Undo Start on a Click');
    await undoRedo(page, platform, source, plain);

    await toggle(page, 'figure.startOnClick');
    const last = plain.replace(scene(' class="figure-box"'), scene(' class="figure-box fragment play" data-fragment-index="3"'));
    sameText(await rendered(page), last);
    assert.equal((await checkOf(page, 'figure.startOnClick')).checked, true);
    await undoRedo(page, platform, plain, last);
    await saved(page, `r37-1-${++saves}.html`);
  });

  if (platform === 'other') test(`${platform}: Start on a click is checked for a viewer in a zone that is a step of the style play, and its uncheck takes the step off the zone`, async (t) => {
    const page = await open(t, platform, { deck: VIEWERS, slide: 2, pane: 'format' });
    const source = page.source;
    await selectScene(page);
    assert.equal((await checkOf(page, 'figure.startOnClick')).checked, true);
    await toggle(page, 'figure.startOnClick');
    const plain = source.replace(INSIDE, INSIDE.replace(' fragment play" data-fragment-index="1"', '"')).replace(AFTER(2), AFTER(1));
    sameText(await rendered(page), plain);
    assert.equal((await checkOf(page, 'figure.startOnClick')).checked, false);
    await undoRedo(page, platform, source, plain);

    await toggle(page, 'figure.startOnClick');
    const last = plain.replace('<tycho-viewer theme="dark" kiosk id="inside">', '<tycho-viewer theme="dark" kiosk id="inside" class="fragment play" data-fragment-index="2">');
    sameText(await rendered(page), last);
    assert.equal((await checkOf(page, 'figure.startOnClick')).checked, true);
    await undoRedo(page, platform, plain, last);
    await saved(page, `r37-1-${++saves}.html`);
  });

  if (platform === 'other') test(`${platform}: a picture and a paragraph do not have Start on a click in their Arrange pane`, async (t) => {
    const page = await open(t, platform, { pane: 'format' });
    await click(page, '.reveal section.present h2');
    await frames(page);
    assert.equal(await checkOf(page, 'figure.startOnClick'), undefined);
  });

  if (platform === 'other') test(`${platform}: a preview of the steps keeps a viewer of the style play at its first frame until its step, and plays it from its start`, async (t) => {
    const page = await open(t, platform, { deck: VIEWERS, motion: true });
    await page.waitFor(`!!document.getElementById('play').state`);
    await page.waitFor(`document.getElementById('play').playing`);
    await startPreview(page, {
      before: `
      window.__seen = [];
      const html = document.documentElement;
      const v = document.getElementById('play');
      const see = () => window.__seen.push({ step: html.dataset.previewStep, playing: v.playing, time: v.time });
      new MutationObserver(see).observe(html, { attributes: true, attributeFilter: ['data-preview-step'] });
      const look = () => {
        if (html.classList.contains('beeson-previewing')) see();
        requestAnimationFrame(look);
      };
      requestAnimationFrame(look);`,
    });
    await page.waitFor(`!document.documentElement.classList.contains('beeson-previewing')`, 20000);
    const seen = await page.evaluate('window.__seen');
    const before = seen.filter((s) => s.step === '0' || s.step === '1');
    assert.ok(before.length > 0, 'the preview did not show the slide before the step of the scene');
    assert.deepEqual(before.filter((s) => s.playing || s.time !== 0).slice(0, 3), [], 'the scene is played before its step');
    const from = seen.find((s) => s.step === '2' && s.playing);
    assert.ok(from && from.time < 0.5, `the scene is not played from its start at its step: ${JSON.stringify(from)}, read ${JSON.stringify(seen.filter((s) => s.step !== '0' && s.step !== '1').slice(0, 4))}`);
    await page.waitFor(`document.getElementById('play').playing`);
    sameText(await rendered(page), page.source);
    assert.deepEqual(page.errors, []);
  });

  if (platform === 'other') test(`${platform}: a viewer with data-autoplay keeps the attribute when Start on a click is checked and unchecked`, async (t) => {
    const page = await open(t, platform, { deck: AUTOPLAY, slide: 1, pane: 'format' });
    await selectScene(page);
    await toggle(page, 'figure.startOnClick');
    assert.equal((await checkOf(page, 'figure.startOnClick')).checked, true);
    await toggle(page, 'figure.startOnClick');
    sameText(await rendered(page), page.source);
    assert.deepEqual(page.errors, []);
  });

  if (platform === 'other') test(`${platform}: a viewer with data-autoplay is at rest in the editor after a preview of the steps, as before it`, async (t) => {
    const page = await open(t, platform, { deck: AUTOPLAY, slide: 1, motion: true });
    const state = `({ playing: auto.playing, time: auto.time })`;
    await page.waitFor('!!auto.state');
    await sleep(500);
    assert.deepEqual(await page.evaluate(state), { playing: false, time: 0 });
    await page.evaluate('auto.seek(2)');
    await startPreview(page);
    await page.waitFor(`!document.documentElement.classList.contains('beeson-previewing')`, 20000);
    await sleep(500);
    assert.deepEqual(await page.evaluate(state), { playing: false, time: 2 });
    assert.deepEqual(page.errors, []);
  });

  if (platform === 'other') test(`${platform}: the play button of the Steps pane is not shown beside the Slide Sorter`, async (t) => {
    const page = await open(t, platform, { deck: VIEWERS });
    const shown = () => page.evaluate(`document.querySelector('.beeson-edit-side .play').checkVisibility({ visibilityProperty: true })`);
    assert.equal(await shown(), true);
    for (const want of [false, true]) {
      await exec(page, 'view.lightTable');
      await frames(page);
      assert.equal(await shown(), want);
    }
    assert.deepEqual(page.errors, []);
  });

  if (platform === 'other') test(`${platform}: a preview from a step at which a viewer is shown, after another preview, plays the scene from its start`, async (t) => {
    const page = await open(t, platform, { deck: VIEWERS, motion: true });
    await page.waitFor(`!!document.getElementById('play').state`);
    await exec(page, 'preview.steps', { step: 0 });
    await page.waitFor(`!document.documentElement.classList.contains('beeson-previewing')`, 20000);
    await page.waitFor(`document.getElementById('play').playing && document.getElementById('play').time > 1.5`, 20000);
    await clickRow(page, 'A later step');
    await frames(page);
    await startPreview(page, {
      step: 2,
      before: `
      const html = document.documentElement;
      const v = document.getElementById('play');
      window.__from = [];
      new MutationObserver(() => window.__from.push({ playing: v.playing, time: v.time, step: html.dataset.previewStep })).observe(html, { attributes: true, attributeFilter: ['data-preview-step'] });`,
    });
    await page.waitFor('window.__from.length > 0');
    const now = (await page.evaluate('window.__from'))[0];
    assert.ok(now.playing && now.time < 1, `the scene is not played from its start: ${JSON.stringify(now)}`);
    await page.waitFor(`!document.documentElement.classList.contains('beeson-previewing')`, 20000);
    assert.deepEqual(page.errors, []);
  });
}
