import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { findTools } from '../scripts/figures.mjs';
import { front } from './helpers/apply.mjs';
import { clean, open, sessionUrl, talk, TALK } from './helpers/client.mjs';
import { center, click, frames } from './helpers/editor.mjs';
import { until } from './helpers/session.mjs';

const tools = findTools();
const WITHOUT_TEX = !tools.latex || !tools.dvisvgm ? 'latex and dvisvgm are not installed, as on the test runners of CI' : false;
const TREE = '.beeson-file-tree';
const SLIDE = '.reveal .slides > section.present';
const row = (path) => `${TREE} .row[data-path="${path}"]`;
const NOTE = `document.querySelector('${TREE} .note')?.textContent`;
const PLACES = `['.beeson-edit-nav', '.beeson-session-switch', '.beeson-edit-canvas', '.reveal .slides', '.beeson-edit-bottom', '${TREE}', '${TREE} .tools'].map((s) => { const r = document.querySelector(s).getBoundingClientRect(); return [s, r.x, r.y, r.width, r.height].join(' '); })`;

let browser;
before(async () => {
  browser = await launch({ offline: false });
});
after(() => browser?.close());

function deskOf(t, files) {
  const desk = mkdtempSync(join(tmpdir(), 'tycho-talk-desk-'));
  t.after(() => rmSync(desk, { recursive: true, force: true }));
  for (const [path, bytes] of Object.entries(files)) {
    mkdirSync(dirname(join(desk, path)), { recursive: true });
    if (bytes !== null) writeFileSync(join(desk, path), bytes);
  }
  return (name) => join(desk, name);
}

async function drop(page, at, files) {
  const data = { items: [], files, dragOperationsMask: 1 };
  for (const type of ['dragEnter', 'dragOver', 'drop']) await page.send('Input.dispatchDragEvent', { type, x: at.x, y: at.y, data });
}

const says = (page, text) => page.waitFor(`${NOTE} === ${JSON.stringify(text)}`, 10_000).catch(async () => assert.equal(await page.evaluate(NOTE), text));

const QUESTION = 'dialog.beeson-edit-dialog[open]';
const ASKED = `document.querySelector('${QUESTION} h3')?.textContent`;
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

test('a dropped folder is replaced after one question if the File Tree has one of its files, Cancel leaves out only this folder, and a folder without such a file is uploaded without a question', { timeout: 180_000 }, async (t) => {
  const on = deskOf(t, { 'runs/a.csv': 'new', 'runs/b.csv': 'new', 'runs/deep/c.csv': 'new', 'runs/late.csv': 'new', 'plots/d.csv': 'new', 'plots/empty/.keep': '', 'mixed/e.csv': 'new', 'loose.csv': 'new', 'other.csv': 'new' });
  const server = await talk(t);
  const at = (path) => join(server.talk, 'data', ...path.split('/'));
  const put = (path, text) => {
    mkdirSync(dirname(at(path)), { recursive: true });
    writeFileSync(at(path), text);
  };
  const text = (path) => (existsSync(at(path)) ? readFileSync(at(path), 'utf8') : null);
  for (const path of ['runs/a.csv', 'runs/deep/c.csv', 'runs/kept.csv', 'runs/deep/kept.csv', 'plots/kept.csv', 'mixed/e.csv', 'loose.csv']) put(path, 'old');
  const page = await open(browser, sessionUrl(server.edit));
  await front(page);
  await page.evaluate(`[...document.querySelectorAll('.beeson-session-switch button')].find((b) => b.textContent === 'Files').click()`);
  await page.waitFor(`!!document.querySelector('${row('data')}')`, 10_000);
  await click(page, row('data'));
  await page.waitFor(`!!document.querySelector('${row('data/runs')}')`, 5000);
  const send = async (...names) => drop(page, await center(page, row('data')), names.map(on));
  const asked = (name) => page.waitFor(`${ASKED} === ${JSON.stringify(`Replace "${name}"?`)}`, 5000).catch(async () => assert.equal(await page.evaluate(ASKED), `Replace "${name}"?`));
  const answer = async (label) => {
    await pause(600);
    await page.evaluate(`[...document.querySelectorAll('${QUESTION} .row button')].find((b) => b.textContent === '${label}').click()`);
  };
  const closed = () => page.waitFor(`!document.querySelector('${QUESTION}')`, 5000);
  const places = await page.evaluate(PLACES);

  await send('plots');
  await says(page, 'Uploaded data/plots/d.csv');
  assert.equal(await page.evaluate(ASKED), undefined, 'a folder of which no file exists is asked for');
  assert.deepEqual(['plots/d.csv', 'plots/kept.csv'].map(text), ['new', 'old']);
  assert.ok(existsSync(at('plots/empty')));

  await send('runs');
  await asked('runs');
  assert.deepEqual(await page.evaluate(PLACES), places, 'the other parts while the question is asked');
  await answer('Cancel');
  await closed();
  await pause(300);
  assert.deepEqual(['runs/a.csv', 'runs/b.csv', 'runs/deep/c.csv', 'runs/late.csv'].map(text), ['old', null, 'old', null]);

  await send('runs', 'mixed', 'plots', 'loose.csv', 'other.csv');
  await asked('runs');
  await answer('Cancel');
  await asked('mixed');
  await answer('Replace');
  await asked('plots');
  await answer('Cancel');
  await asked('loose.csv');
  await answer('Replace');
  await closed();
  await says(page, 'Uploaded 3 files');
  assert.deepEqual(['runs/a.csv', 'runs/b.csv', 'mixed/e.csv', 'loose.csv', 'other.csv'].map(text), ['old', null, 'new', 'new', 'new']);

  await send('runs');
  await asked('runs');
  put('runs/late.csv', 'theirs');
  await answer('Replace');
  await closed();
  await says(page, 'data/runs/late.csv exists');
  assert.deepEqual(['runs/a.csv', 'runs/b.csv', 'runs/deep/c.csv', 'runs/late.csv'].map(text), ['new', 'new', 'new', 'theirs'], 'a file that another person added while the question was asked is replaced');

  await send('runs');
  await asked('runs');
  await answer('Replace');
  await closed();
  await says(page, 'Uploaded 4 files');
  assert.deepEqual(['runs/a.csv', 'runs/b.csv', 'runs/deep/c.csv', 'runs/late.csv'].map(text), ['new', 'new', 'new', 'new']);
  assert.deepEqual(['runs/kept.csv', 'runs/deep/kept.csv', 'plots/kept.csv'].map(text), ['old', 'old', 'old'], 'a file that is only in the old folder is not kept');
  assert.deepEqual(await page.evaluate(PLACES), places);

  clean(page, [/status of 409/]);
});

test('a TeX and a CSV file dropped on the slide make a TikZ figure at the pointer, and in an empty placeholder they fill it', { skip: WITHOUT_TEX, timeout: 240_000 }, async (t) => {
  const circle = '\\begin{tikzpicture}\n\\draw[accent] (0,0) circle (1);\n\\end{tikzpicture}\n';
  const on = deskOf(t, { 'circle.tex': circle, 'decay.csv': 't,x\n0,1\n1,0.5\n2,0.25\n', 'orbit.xyz': 'words' });
  const server = await talk(t, { deck: TALK.replace('  <p>First slide</p>\n</section>', '  <p>First slide</p>\n</section>\n\n<section class="figure">\n  <h2>Empty</h2>\n  <div class="plate"></div>\n</section>') });
  const page = await open(browser, sessionUrl(server.edit), { width: 1440, height: 900 });
  await front(page);
  await page.waitFor(`!!window.BeesonSession.client().figures`);
  const drawn = (name) => page.waitFor(`!!document.querySelector('.reveal .slides .tikz[data-figure="${name}"] > svg') && !!window.beesonFigures?.[${JSON.stringify(name)}]`, 60_000);
  const at = await page.evaluate(`(() => { const r = document.querySelector('${SLIDE}').getBoundingClientRect(); return { x: Math.round(r.left + r.width * 0.6), y: Math.round(r.top + r.height * 0.55) }; })()`);
  await drop(page, at, [on('circle.tex'), on('orbit.xyz')]);
  await until(() => server.read().includes('data-figure="circle"'), 'index.html to hold the figure circle');
  assert.equal(readFileSync(join(server.talk, 'tikz/circle.tex'), 'utf8'), circle);
  const said = `document.querySelector('.beeson-edit-note:not([hidden]) span')?.textContent`;
  await page.waitFor(`${said} === 'orbit.xyz is not an image, a PDF, or a video'`, 10_000).catch(async () => assert.fail(`the note says ${await page.evaluate(said)}, and the status is ${await page.evaluate('window.BeesonEditor.status().message')}`));
  await drawn('circle');
  await frames(page);
  const placed = await center(page, `${SLIDE} .tikz[data-figure="circle"]`);
  assert.ok(Math.hypot(placed.x - at.x, placed.y - at.y) <= 2, `the figure dropped at ${JSON.stringify(at)} is placed at ${JSON.stringify(placed)}`);

  await page.evaluate('Reveal.slide(1)');
  await page.waitFor(`!!document.querySelector('${SLIDE}.figure .plate')`);
  await drop(page, await center(page, `${SLIDE} .plate`), [on('decay.csv')]);
  await until(() => /<div class="plate">\s*<div class="tikz" data-figure="decay"/.test(server.read()), 'the plate of index.html to hold the figure decay');
  assert.equal(readFileSync(join(server.talk, 'data/decay.csv'), 'utf8'), 't,x\n0,1\n1,0.5\n2,0.25\n');
  await drawn('decay');

  const picture = await open(browser, sessionUrl(server.edit), { name: 'Ben', width: 1440, height: 900 });
  await front(picture);
  await picture.evaluate('Reveal.slide(2)');
  await drop(picture, await center(picture, `${SLIDE} ul`), [resolve('figures/figure-light.png')]);
  await until(() => server.read().includes('src="figures/figure-light'), 'index.html to hold the picture');
  const on2 = await center(picture, `${SLIDE} img`);
  await drop(picture, on2, [on('circle.tex')]);
  await until(() => server.read().includes('data-figure="circle-2"'), 'index.html to hold the figure circle-2');
  assert.ok(server.read().includes('src="figures/figure-light'), 'a TeX file replaces the picture that it is dropped on');
  for (const p of [page, picture]) clean(p, [/tikz\/[\w-]+\.js/]);
});
