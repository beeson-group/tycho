import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { byteExact, center, editorPage, frames, render, state } from './helpers/editor.mjs';

const DECK = 'test/pages/editor-table-rows.html';
const PICTURE = resolve('figures/figure-light.png');
const OTHER = resolve('figures/figure-dark.png');
const PDF = resolve('test/pages/figure.pdf');
const js = (v) => JSON.stringify(v);
const REFUSED = (name) => `${name} is not an image, a PDF, or a video`;
const WITHOUT_EDIT = /^TikZ figures are compiled only while the edit command runs\./;
const SLIDE = '.reveal .slides > section.present';
const CELL = `${SLIDE} tbody tr:nth-child(1) > :nth-child(1)`;
const ROW = '.beeson-edit-nav .row';
const LINE = `document.querySelector('.beeson-edit-nav .drop').hidden`;
const PLACES = `['.beeson-edit-nav', '.beeson-edit-canvas', '.reveal .slides', '.beeson-edit-bottom'].map((s) => { const r = document.querySelector(s).getBoundingClientRect(); return [s, r.x, r.y, r.width, r.height].join(' '); })`;

let browser;
let desk;
const on = (name) => join(desk, name);
before(async () => {
  browser = await launch();
  desk = mkdtempSync(join(tmpdir(), 'tycho-talk-desk-'));
  for (const name of ['plots', 'plots.png']) {
    mkdirSync(on(name));
    writeFileSync(join(on(name), 'inside.png'), 'a file in a folder');
  }
  writeFileSync(on('orbit.xyz'), '1 2 3\n');
  writeFileSync(on('notes.txt'), 'plain words\n');
  writeFileSync(on('circle.tex'), '\\begin{tikzpicture}\n\\draw (0,0) circle (1);\n\\end{tikzpicture}\n');
  writeFileSync(on('decay.csv'), 't,x\n0,1\n1,0.5\n');
});
after(async () => {
  await browser?.close();
  rmSync(desk, { recursive: true, force: true });
});

async function load(t) {
  const page = await editorPage(browser, { deck: DECK, clear: true, page: { width: 1440, height: 900 } });
  t.after(() => page.close());
  await page.evaluate(`window.addEventListener('dragover', (ev) => { window.cursor = ev.dataTransfer.dropEffect; })`);
  return page;
}

async function over(page, at, files) {
  const data = { items: [], files, dragOperationsMask: 1 };
  await page.evaluate('window.cursor = null');
  for (const type of ['dragEnter', 'dragOver']) await page.send('Input.dispatchDragEvent', { type, x: at.x, y: at.y, data });
  return page.evaluate(`(() => { const b = document.querySelector('.beeson-drop'); return [window.cursor, b && !b.hidden ? b.textContent : null]; })()`);
}

async function drop(page, at, files) {
  const shown = await over(page, at, files);
  await page.send('Input.dispatchDragEvent', { type: 'drop', x: at.x, y: at.y, data: { items: [], files, dragOperationsMask: 1 } });
  return shown;
}

async function leave(page, at, files) {
  const shown = await over(page, at, files);
  await page.send('Input.dispatchDragEvent', { type: 'dragCancel', x: at.x, y: at.y, data: { items: [], files, dragOperationsMask: 1 } });
  return shown;
}

const message = (page) => page.evaluate('window.BeesonEditor.status().message');
const says = (page, text) => page.waitFor(`window.BeesonEditor.status().message.replace(/^Unsaved changes\\. /, '') === ${js(text)}`, 10_000).catch(async () => assert.equal(await message(page), text));
const free = (page, x = 0.7, y = 0.6) => page.evaluate(`(() => { const r = document.querySelector(${js(SLIDE)}).getBoundingClientRect(); return { x: Math.round(r.left + r.width * ${x}), y: Math.round(r.top + r.height * ${y}) }; })()`);

async function pictures(page, n) {
  const all = `[...document.querySelectorAll(${js(`${SLIDE} img`)})].filter((i) => i.getBoundingClientRect().width > 0)`;
  await page.waitFor(`${all}.length === ${n} && ${all}.every((i) => i.complete && i.naturalWidth > 0) && window.BeesonEditor.selection().length > 0`, 20_000);
  await frames(page);
  return page.evaluate(`${all}.map((i) => { const r = (i.closest('.figure-box') ?? i).getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, x: r.left + r.width / 2, y: r.top + r.height / 2 }; })`);
}
const near = (a, b) => Math.abs(a.x - b.x) <= 2 && Math.abs(a.y - b.y) <= 2;
const meets = (a, b) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1;

test('a file dropped on a free area of the slide is placed at the pointer, and a second file of the drop is placed beside it', { timeout: 120_000 }, async (t) => {
  for (const file of [PICTURE, PDF]) {
    const page = await load(t);
    const places = await page.evaluate(PLACES);
    const at = await free(page);
    assert.deepEqual(await drop(page, at, [file]), ['copy', 'Add Image']);
    const [one] = await pictures(page, 1);
    assert.ok(near(one, at), `${file} dropped at ${js(at)} is placed at ${js(one)}`);
    assert.deepEqual(await page.evaluate(PLACES), places);
    await page.evaluate('window.BeesonEditor.undo()');
    await byteExact(page);
    assert.deepEqual(page.errors, []);
  }

  const page = await load(t);
  const at = await free(page);
  await drop(page, at, [PICTURE, OTHER]);
  const two = await pictures(page, 2);
  assert.ok(two.some((p) => near(p, at)), `no picture is placed at the pointer ${js(at)}: ${js(two)}`);
  assert.ok(!meets(two[0], two[1]), `the two pictures of one drop lie over each other: ${js(two)}`);
  await page.evaluate('window.BeesonEditor.undo()');
  await byteExact(page);
  assert.equal((await state(page, 'edit.undo')).enabled, false, 'one drop is more than one entry of Undo');
  assert.deepEqual(page.errors, []);
});

test('a picture dropped on a table cell goes into the cell, and a PDF, a video, and two pictures are placed on the slide', { timeout: 120_000 }, async (t) => {
  const page = await load(t);
  const at = await center(page, CELL);
  const cell = await page.evaluate(`(() => { const r = document.querySelector(${js(CELL)}).getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map(Math.round); })()`);
  assert.deepEqual(await over(page, at, [PICTURE]), ['copy', 'Add Image Here']);
  assert.deepEqual(await page.evaluate(`(() => { const r = document.querySelector('.beeson-drop').getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map(Math.round); })()`), cell, 'the hint does not frame the cell');
  assert.ok(await page.evaluate(`document.querySelector('.beeson-drop span').getBoundingClientRect().top >= document.querySelector('.beeson-drop').getBoundingClientRect().bottom`), 'the words of the hint lie over the cell');
  for (const [files, text] of [[[PDF], 'Add Image'], [[PICTURE, OTHER], 'Add Image'], [[resolve('videos/clip-dark.mp4')], 'Add Video']]) assert.deepEqual(await leave(page, at, files), ['copy', text]);
  const middles = `['.beeson-drop', '.beeson-drop span'].map((s) => { const r = document.querySelector(s).getBoundingClientRect(); return Math.round(r.top + r.height / 2); })`;
  await over(page, at, [PDF]);
  const [whole, words] = await page.evaluate(middles);
  assert.ok(Math.abs(whole - words) <= 1, 'the words of the hint are not in the middle of the slide');
  await leave(page, at, [PDF]);

  await drop(page, at, [PICTURE]);
  await pictures(page, 1);
  assert.match(await render(page), /<tr><td>L1<br><img src="figures\/figure-light\.png"><\/td>/);
  assert.equal((await state(page, 'edit.undo')).label, 'Undo Insert Image');

  assert.deepEqual(await drop(page, await center(page, CELL), [on('notes.txt'), OTHER]), ['copy', 'Add Image Here']);
  await pictures(page, 2);
  assert.match(await render(page), /<tr><td>L1<br><img src="figures\/figure-light\.png"><br><img src="figures\/figure-dark\.png"><\/td>/);
  await says(page, REFUSED('notes.txt'));
  for (let i = 0; i < 2; i++) await page.evaluate('window.BeesonEditor.undo()');
  await byteExact(page);
  assert.deepEqual(page.errors, []);
});

test('in a mixed drop on the slide each file that the slide takes is taken, and the message names the others', { timeout: 120_000 }, async (t) => {
  const page = await load(t);
  const at = await free(page);
  assert.deepEqual(await drop(page, at, [on('orbit.xyz'), PICTURE, on('plots.png'), on('notes.txt')]), ['copy', 'Add Media']);
  const [one] = await pictures(page, 1);
  assert.ok(near(one, at), `the picture dropped at ${js(at)} is placed at ${js(one)}`);
  await says(page, ['plots.png', 'orbit.xyz', 'notes.txt'].map(REFUSED).join('. '));

  assert.deepEqual(await drop(page, one, [on('notes.txt'), OTHER]), ['copy', 'Replace Image']);
  await page.waitFor(`window.BeesonEditor.render().includes('figures/figure-dark.png')`, 10_000);
  await pictures(page, 1);
  await says(page, REFUSED('notes.txt'));
  for (let i = 0; i < 2; i++) await page.evaluate('window.BeesonEditor.undo()');
  await byteExact(page);

  await drop(page, at, [on('plots.png')]);
  await says(page, REFUSED('plots.png'));
  await byteExact(page);
  assert.deepEqual(page.errors, []);
});

test('a TeX or a CSV file dropped on the slide is taken as From File… and From Data… take it, and a file that the slide does not take gets the refusing cursor', { timeout: 120_000 }, async (t) => {
  const page = await load(t);
  const at = await free(page);
  assert.deepEqual(await leave(page, at, [on('notes.txt')]), ['none', null]);
  assert.deepEqual(await leave(page, at, [on('notes.txt'), on('decay.csv')]), ['copy', 'Add TikZ Figure']);
  assert.deepEqual(await leave(page, at, [on('decay.csv')]), ['copy', 'Add TikZ Figure']);
  for (const name of ['circle.tex', 'decay.csv']) {
    await drop(page, at, [on('orbit.xyz')]);
    await says(page, REFUSED('orbit.xyz'));
    await drop(page, at, [on(name)]);
    await page.waitFor(`${WITHOUT_EDIT}.test(window.BeesonEditor.status().message)`, 20_000);
    await byteExact(page);
  }
  await drop(page, at, [on('circle.tex'), PICTURE, on('orbit.xyz')]);
  await pictures(page, 1);
  await page.waitFor(`window.BeesonEditor.status().message.includes(${js(`${REFUSED('orbit.xyz')}. TikZ figures are compiled only`)})`, 10_000);
  assert.deepEqual(page.errors, []);
});

test('a PDF dropped on the Navigator makes a Figure slide, the other files of the drop are named, and a folder, a TeX, and a CSV file get the refusing cursor', { timeout: 120_000 }, async (t) => {
  const page = await load(t);
  const at = await center(page, ROW);
  for (const names of [['plots'], ['circle.tex'], ['decay.csv'], ['notes.txt', 'plots']]) {
    assert.deepEqual(await leave(page, at, names.map(on)), ['none', null], names.join());
    assert.equal(await page.evaluate(LINE), true, `the line of the drop is displayed for ${names}`);
  }
  const places = await page.evaluate(PLACES);
  assert.deepEqual(await drop(page, at, [PDF]), ['copy', null]);
  const SLIDES = `document.querySelectorAll('.reveal .slides > section').length`;
  await page.waitFor(`${SLIDES} === 2 && document.querySelectorAll(${js(`${SLIDE}.figure .plate img[data-pdf]`)}).length === 2`, 20_000);
  assert.equal(await page.evaluate(LINE), true);
  assert.deepEqual(await page.evaluate(PLACES), places);
  await page.evaluate('window.BeesonEditor.undo()');
  await byteExact(page);

  assert.deepEqual(await drop(page, at, [on('circle.tex'), PICTURE, on('plots.png'), on('notes.txt')]), ['copy', null]);
  await page.waitFor(`${SLIDES} === 2 && document.querySelectorAll(${js(`${SLIDE}.figure .plate img`)}).length === 1`, 20_000);
  await says(page, ['plots.png', 'circle.tex', 'notes.txt'].map(REFUSED).join('. '));
  await page.evaluate('window.BeesonEditor.undo()');
  await byteExact(page);
  assert.deepEqual(page.errors, []);
});
