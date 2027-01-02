import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { deckSettled, launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { byteExact, captured, click, frames, press, render, saveAndReopen, showPane, state, type } from './helpers/editor.mjs';

const PLATFORMS = ['mac', 'other'];
const PANEL = '#beeson-edit-panel-format';
const FIGURE = 4;
const VIDEO = 10;

const DARK = '<img class="for-dark" src="figures/figure-dark.png" alt="Zero-velocity curves of the Earth–Moon system, dark version">';
const LIGHT = '<img class="for-light" src="figures/figure-light.png" alt="Zero-velocity curves of the Earth–Moon system, light version">';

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
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const selection = (page) => page.evaluate(`window.BeesonEditor.selection().map((e) => e.localName + (e.className ? '.' + [...e.classList].join('.') : ''))`);
let saves = 0;

async function load(t, platform, { n = 0, mode = 'light', query = 'edit&still' } = {}) {
  const page = await browser.newPage({ width: 1600, height: 1000 });
  t.after(() => page.close().catch(() => {}));
  await page.send('Page.setInterceptFileChooserDialog', { enabled: true });
  const url = `${server.origin}/test-deck.html?${query}&theme=${mode}&edit-platform=${platform}`;
  await page.send('Storage.clearDataForOrigin', { origin: server.origin, storageTypes: 'local_storage' });
  await page.goto(url);
  await page.waitFor(deckSettled);
  await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
  page.source = readFileSync('test-deck.html', 'utf8');
  const s = await page.evaluate(`window.BeesonEditor.open(${js(page.source)})`);
  assert.deepEqual(s.problems, []);
  if (!(await state(page, 'shell.format')).checked) await exec(page, 'shell.format');
  if (n) await page.evaluate(`Reveal.slide(${n})`);
  await frames(page);
  return page;
}

async function roundTrip(page, undos = 1) {
  const edited = await render(page);
  assert.notEqual(edited, page.source, 'the action does not change the file');
  for (let i = 0; i < undos; i++) await page.evaluate('window.BeesonEditor.undo()');
  await byteExact(page);
  for (let i = 0; i < undos; i++) await page.evaluate('window.BeesonEditor.redo()');
  assert.equal(await render(page), edited);
  await page.evaluate('window.showDirectoryPicker = async () => navigator.storage.getDirectory()');
  const { text } = await saveAndReopen(page, `r9-9-${++saves}.html`);
  assert.equal(text, edited);
  assert.deepEqual(page.errors, []);
  page.source = text;
  return edited;
}

const setMode = async (page, mode) => {
  await page.evaluate(`document.documentElement.dataset.theme = ${js(mode)}`);
  await frames(page);
};

const SHOWN = `(() => {
  const slide = document.querySelector('.reveal:not(.beeson-peek) .slides > section.present');
  const s = slide.getBoundingClientRect();
  const cap = slide.querySelector('figcaption')?.getBoundingClientRect();
  const imgs = [...slide.querySelectorAll('figure img')].filter((i) => i.getBoundingClientRect().width > 0);
  return { n: imgs.length, files: imgs.map((i) => i.getAttribute('src')), filters: imgs.map((i) => getComputedStyle(i).filter), inside: imgs.every((i) => i.getBoundingClientRect().bottom <= s.bottom + 1) && (!cap || cap.bottom <= s.bottom + 1) };
})()`;

async function shownIn(page, files) {
  for (const mode of ['light', 'dark']) {
    await setMode(page, mode);
    const s = await page.evaluate(SHOWN);
    assert.equal(s.n, 1, `the ${mode} mode shows ${s.n} images`);
    assert.ok(s.inside, `the figure runs below the slide in the ${mode} mode`);
    assert.equal(s.files[0], files[mode], `the ${mode} mode shows ${s.files[0]}`);
  }
  await setMode(page, 'light');
}

async function shownAs(page, label) {
  await click(page, `${PANEL} [aria-label="Shown in"]`);
  await page.evaluate(`[...document.querySelectorAll('.beeson-edit-menu .item')].find((i) => i.querySelector('.label').textContent === ${js(label)}).click()`);
  await sleep(150);
  await frames(page);
}

async function tap(page, text) {
  const at = await page.evaluate(`(() => {
    const el = [...document.querySelectorAll('${PANEL} button, ${PANEL} label.ed-check')].find((b) => b.textContent.trim() === ${js(text)} || b.textContent.trim().startsWith(${js(text)} + ','));
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  assert.ok(at, `the inspector does not have a control ${text}`);
  await click(page, at);
  await sleep(150);
  await frames(page);
}

const centerOf = (page, selector) =>
  page.evaluate(`(() => { const el = [...document.querySelectorAll(${js(selector)})].find((e) => e.getBoundingClientRect().width > 0); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);


const menuItems = (page) => page.evaluate(`[...document.querySelectorAll('.beeson-edit-menu')].at(-1) ? [...[...document.querySelectorAll('.beeson-edit-menu')].at(-1).querySelectorAll('.item')].filter((i) => i.getClientRects().length).map((i) => i.textContent.trim().replace(/\\s+/g, ' ')) : []`);

const itemAt = (page, label) => page.evaluate(`(() => {
  const item = [...document.querySelectorAll('.beeson-edit-menu .item')].filter((i) => i.getClientRects().length).find((i) => i.textContent.trim().startsWith(${js(label)}));
  if (!item) return null;
  const r = item.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
})()`);

async function openSubmenu(page, bar, label) {
  await click(page, await page.evaluate(`(() => {
    const r = [...document.querySelectorAll('.beeson-edit-menubar [role=menuitem]')].find((b) => b.textContent.trim() === ${js(bar)}).getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`));
  await page.waitFor(`!!document.querySelector('.beeson-edit-menu .item')`, 3000);
  const at = await itemAt(page, label);
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y });
  await page.waitFor(`document.querySelectorAll('.beeson-edit-menu').length > 1`, 3000);
}

async function selectAll(page) {
  const at = await page.evaluate(`(() => { const r = document.querySelector('.reveal .slides > section.present').getBoundingClientRect(); return { x: r.right - 20, y: r.bottom - 60 }; })()`);
  await click(page, at);
  await press(page, 'Mod+A');
  await frames(page);
}

const shownImage = `.reveal:not(.beeson-peek) .slides > section.present figure img`;
async function selectPicture(page) {
  const at = await page.evaluate(`(() => { const r = [...document.querySelectorAll(${js(shownImage)})].map((i) => i.getBoundingClientRect()).find((r) => r.width); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await click(page, at);
  await click(page, at);
  await frames(page);
}

for (const platform of PLATFORMS) {
  if (platform === 'other') test(`${platform}: Shown in on an image of a pair keeps one image in each mode, and a choice back gives the first file`, async (t) => {
    const page = await load(t, platform, { n: FIGURE });
    const files = { dark: 'figures/figure-dark.png', light: 'figures/figure-light.png' };
    await selectPicture(page);
    assert.deepEqual(await selection(page), ['img.for-light']);

    await shownAs(page, 'Both');
    await byteExact(page, [[`${DARK}\n    ${LIGHT}`, LIGHT.replace(' class="for-light"', '')]]);
    await shownIn(page, { dark: files.light, light: files.light });
    assert.equal((await state(page, 'figure.mode.both')).checked, true);
    await shownAs(page, 'Light');
    await byteExact(page);
    await shownIn(page, files);
    await shownAs(page, 'Both');
    await roundTrip(page);

    const page2 = await load(t, platform, { n: FIGURE });
    await selectPicture(page2);
    await shownAs(page2, 'Dark');
    await byteExact(page2, [[DARK, DARK.replace('for-dark', 'for-light')], [LIGHT, LIGHT.replace('for-light', 'for-dark')]]);
    await shownIn(page2, { dark: files.light, light: files.dark });
    assert.deepEqual(await selection(page2), ['img.for-light'], 'the image shown after the swap is not selected');
    await roundTrip(page2);
    await selectPicture(page2);
    await shownAs(page2, 'Dark');
    await byteExact(page2, [[DARK.replace('for-dark', 'for-light'), DARK], [LIGHT.replace('for-light', 'for-dark'), LIGHT]]);
    await shownIn(page2, files);
  });

  test(`${platform}: Distribute Evenly follows Vertically in the menu and the pane, and spaces the selection both ways as one entry`, async (t) => {
    const page = await load(t, platform, { n: 2 });
    await selectAll(page);
    assert.ok((await selection(page)).length >= 3, 'the elements of the slide are not selected');
    const page2 = await load(t, platform, { n: 2 });
    await selectAll(page2);
    await exec(page2, 'arrange.distribute.horizontal');
    await exec(page2, 'arrange.distribute.vertical');
    const both = await render(page2);
    assert.notEqual(both, page2.source);
    await page2.close();

    await openSubmenu(page, 'Arrange', 'Distribute');
    const items = (await menuItems(page)).map((i) => i.replace(/\s*[⌘⌥⇧^].*$|\s*(Ctrl|Alt)\+.*$/, ''));
    assert.deepEqual(items.slice(-3), ['Distribute Horizontally', 'Distribute Vertically', 'Distribute Evenly']);
    await click(page, await itemAt(page, 'Distribute Evenly'));
    await frames(page);
    assert.equal(await render(page), both);
    assert.equal((await state(page, 'edit.undo')).label, 'Undo Distribute Evenly');
    await showPane(page, 'arrange');
    const buttons = await page.evaluate(`[...document.querySelectorAll('.beeson-edit-inspector [role="group"][aria-label="Distribute"] button')].map((b) => b.title)`);
    assert.deepEqual(buttons, ['Distribute Horizontally', 'Distribute Vertically', 'Distribute Evenly']);
    await roundTrip(page);
  });
}

const NOTE_FILE = join(mkdtempSync(join(tmpdir(), 'r9-9-')), 'note.txt');
writeFileSync(NOTE_FILE, 'a note, not a picture\n');

const shownVideo = `.reveal:not(.beeson-peek) .slides > section.present video`;
const focused = (page) => page.evaluate(`(() => { const a = document.activeElement; return a ? a.localName + (a.type ? '.' + a.type : '') : null; })()`);
const rectOf = (page, selector) => page.evaluate(`(() => { const el = [...document.querySelectorAll(${js(selector)})].find((e) => e.getBoundingClientRect().width > 0); if (!el) return null; const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, width: r.width, height: r.height }; })()`);

async function selectVideo(page) {
  const at = await centerOf(page, shownVideo);
  await click(page, at);
  await click(page, at);
  await frames(page);
  assert.deepEqual((await selection(page)).map((s) => s.split('.')[0]), ['video']);
  await page.waitFor(`!!document.querySelector('${PANEL} input[name=poster-frame]:not([disabled])')`, 10000);
}

async function undoRedoKeys(page, platform, before, edited, control) {
  assert.equal(await focused(page), control, `the focus is not on the ${control}`);
  await press(page, 'Mod+Z');
  await page.waitFor(`window.BeesonEditor.render() === ${js(before)}`, 5000).catch(() => {});
  assert.equal(await render(page), before, `Undo does nothing with the focus on the ${control}`);
  await press(page, platform === 'mac' ? 'Mod+Shift+Z' : 'Mod+Y');
  await page.waitFor(`window.BeesonEditor.render() === ${js(edited)}`, 5000).catch(() => {});
  assert.equal(await render(page), edited, `Redo does nothing with the focus on the ${control}`);
}
for (const platform of PLATFORMS) {
  if (platform === 'other') test(`${platform}: Undo and Redo act on the deck with the focus on a slider or a checkbox of the inspector, and not in a text field`, async (t) => {
    const page = await load(t, platform, { n: VIDEO });
    await selectVideo(page);
    const before = await render(page);
    const r = await rectOf(page, `${PANEL} input[name=poster-frame]`);
    await click(page, { x: r.left + r.width * 0.6, y: r.top + r.height / 2 });
    await captured(page, `window.BeesonEditor.render() !== ${js(before)}`);
    const poster = await render(page);
    await undoRedoKeys(page, platform, before, poster, 'input.range');

    const onLoop = `document.activeElement?.closest('label.ed-check')?.textContent.trim() === 'Loop'`;
    for (let i = 0; i < 8 && !(await page.evaluate(onLoop)); i++) await press(page, 'Tab');
    assert.ok(await page.evaluate(onLoop), 'Tab does not reach the Loop checkbox');
    await press(page, 'Space');
    await frames(page);
    const looped = await render(page);
    assert.notEqual(looped, poster, 'Loop does not change the file');
    await undoRedoKeys(page, platform, poster, looped, 'input.checkbox');

    await tap(page, 'Arrange');
    const x = await rectOf(page, `${PANEL} input[name=X]:not([disabled])`);
    await click(page, { x: x.left + x.width / 2, y: x.top + x.height / 2 });
    assert.equal(await focused(page), 'input.text');
    await type(page, '9');
    await press(page, 'Mod+Z');
    await frames(page);
    assert.equal(await render(page), looped, 'Undo in a text field undoes the deck');
    assert.equal((await state(page, 'edit.undo')).label, 'Undo Loop');
  });
}


const PLAYED = `(() => {
  const v = window.BeesonEditor.selection()[0];
  const slider = document.querySelector('${PANEL} input[name=poster-frame]');
  const play = slider?.parentElement.querySelector('button.ed-play');
  return { paused: v.paused, time: v.currentTime, slider: Number(slider?.value), label: play?.getAttribute('aria-label') ?? null, before: !!play && !!(play.compareDocumentPosition(slider) & Node.DOCUMENT_POSITION_FOLLOWING) };
})()`;
const RECORD = `(() => {
  const v = window.BeesonEditor.selection()[0];
  window.__plays = [];
  window.__click = null;
  window.__recorded = v;
  window.__events = [];
  for (const type of ['seeking', 'seeked', 'waiting', 'playing', 'pause', 'play', 'ended', 'emptied', 'loadstart', 'stalled', 'abort', 'canplay', 'loadeddata']) v.addEventListener(type, () => window.__events.push([Math.round(performance.now()), type, Number(v.currentTime.toFixed(2)), v.paused, v.readyState]));
  const add = () => window.__plays.push({ at: performance.now(), paused: v.paused, time: v.currentTime, slider: Number(document.querySelector('${PANEL} input[name=poster-frame]')?.value) });
  v.addEventListener('timeupdate', add);
  document.addEventListener('click', (e) => {
    if (!window.__click && e.target.closest?.('${PANEL} button.ed-play')) window.__click = { at: performance.now(), paused: v.paused, time: v.currentTime };
  });
  window.__pauses = [];
  const pause = v.pause;
  v.pause = function () {
    window.__pauses.push({ at: performance.now(), time: v.currentTime, by: new Error().stack.split('\\n').slice(2, 6).join(' < ') });
    return pause.call(this);
  };
  return true;
})()`;
const RECORDED = `(() => {
  const v = window.BeesonEditor.selection()[0];
  const play = document.querySelector('${PANEL} button.ed-play');
  return JSON.stringify({ now: Math.round(performance.now()), same: v === window.__recorded, connected: window.__recorded.isConnected, recorded: { time: window.__recorded.currentTime, paused: window.__recorded.paused }, events: window.__events, times: window.__plays.map((p) => [Math.round(p.at), Number(p.time.toFixed(2)), p.paused]), videos: [...document.querySelectorAll('video')].map((x) => [x === window.__recorded, Number(x.currentTime.toFixed(2)), x.paused, x.isConnected]), click: window.__click, plays: window.__plays.length, last: window.__plays.slice(-3), pauses: window.__pauses, video: v && { paused: v.paused, time: v.currentTime, ready: v.readyState, ended: v.ended }, play: play && { label: play.getAttribute('aria-label'), disabled: play.disabled } });
})()`;
const playAt = (page) => page.evaluate(`(() => { const r = document.querySelector('${PANEL} button.ed-play').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);

const playedOn = (plays, from, click, duration) => plays.find((p) => !p.paused && (p.time > from + 0.5 || (p.time < from - 0.1 && from + (p.at - click?.at) / 1000 >= duration)));

async function playInPlace(t, platform) {
  const page = await load(t, platform, { n: VIDEO, query: 'edit' });
  await selectVideo(page);
  const r = await rectOf(page, `${PANEL} input[name=poster-frame]`);
  await click(page, { x: r.left + r.width * 0.5, y: r.top + r.height / 2 });
  await captured(page, `window.BeesonEditor.render() !== ${js(page.source)}`);
  const edited = await render(page);
  const undo = (await state(page, 'edit.undo')).label;
  const from = (await page.evaluate(PLAYED)).slider;
  let s = await page.evaluate(PLAYED);
  assert.equal(s.label, 'Play', 'the Video pane does not have a Play button');
  assert.ok(s.before, 'the Play button is not beside the slider');

  await page.evaluate(RECORD);
  await click(page, await playAt(page));
  const later = `(${playedOn})(window.__plays, ${from}, window.__click, window.__recorded.duration)`;
  await page.waitFor(`!!${later}`, 60000).catch(async (error) => { throw new Error(`${error.message}: ${await page.evaluate(RECORDED)}`); });
  await page.waitFor(`document.querySelector('${PANEL} button.ed-play')?.getAttribute('aria-label') === 'Pause'`);
  const started = await page.evaluate('window.__click');
  assert.ok(started && !started.paused && Math.abs(started.time - from) < 0.1, `Play starts the video at ${JSON.stringify(started)} and not at the frame ${from} of the slider`);
  const { first, duration } = await page.evaluate('({ first: window.__plays.find((p) => !p.paused), duration: window.BeesonEditor.selection()[0].duration })');
  const ran = (first.at - started.at) / 1000;
  const time = first.time < from - 0.1 && from + ran >= duration ? first.time + duration : first.time;
  assert.ok(time >= from - 0.1 && time < from + ran + 0.5, `the video plays from ${first.time}, read ${ran} s after the click, and not from the frame ${from} of the slider`);
  const on = await page.evaluate(later);
  assert.ok(Math.abs(on.slider - on.time) < 0.5, `the slider at ${on.slider} does not follow the video at ${on.time}`);
  s = await page.evaluate(PLAYED);
  assert.equal(s.paused, false, 'the video does not play');
  assert.equal(s.label, 'Pause');
  await click(page, await playAt(page));
  await frames(page);
  s = await page.evaluate(PLAYED);
  assert.equal(s.paused, true, 'Pause does not pause the video');
  assert.equal(s.label, 'Play');
  assert.equal(await render(page), edited, 'the preview changes the file');
  assert.equal((await state(page, 'edit.undo')).label, undo, 'the preview is an entry of the history');

  await click(page, await playAt(page));
  const video = `[...document.querySelectorAll(${js(shownVideo)})].find((v) => v.getBoundingClientRect().width > 0)`;
  await page.waitFor(`!!(window.__played = ${video}) && !window.__played.paused`);
  await page.evaluate(`Reveal.slide(${VIDEO - 1})`);
  await page.waitFor('window.__played.paused').catch(() => {});
  assert.equal(await page.evaluate('window.__played.paused'), true, 'the video plays on after a change of the slide');
  await page.evaluate(`Reveal.slide(${VIDEO})`);
  await frames(page);
  await selectVideo(page);
  await click(page, await playAt(page));
  await page.waitFor('!window.__played.paused');
  await click(page, await page.evaluate(`(() => { const r = document.querySelector('.reveal .slides > section.present').getBoundingClientRect(); return { x: r.left + 40, y: r.bottom - 60 }; })()`));
  await page.waitFor('window.BeesonEditor.selection().length === 0').catch(() => {});
  assert.deepEqual(await selection(page), []);
  assert.equal(await page.evaluate('window.__played.paused'), true, 'the video plays on after a change of the selection');
  assert.equal(await render(page), edited);
  assert.deepEqual(page.errors, []);
}

for (const platform of ['other']) {
  test(`${platform}: Play in the Video pane plays the video in place from the frame of the slider, as a preview that stops on a change of the selection or the slide`, (t) => playInPlace(t, platform));
}

