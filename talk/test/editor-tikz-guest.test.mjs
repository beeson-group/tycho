import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { findTools } from '../scripts/figures.mjs';
import { startRelay } from '../scripts/relay.mjs';
import { fromHeader, writeFigure } from '../src/editor/tex/from-data.ts';
import { front } from './helpers/apply.mjs';
import { C, open, TALK } from './helpers/client.mjs';
import { center, click, press } from './helpers/editor.mjs';
import { post, startEdit, stopEdit, talkFolder, until } from './helpers/session.mjs';

const tools = findTools();
const WITHOUT_TEX = !tools.latex || !tools.dvisvgm ? 'latex and dvisvgm are not installed, as on the test runners of CI' : false;
const E = 'window.BeesonEditor';
const SECRET = 'a secret of the relay of the tests';
const CSV = 't,x,y\n0,1,0\n1,0.5,0.2\n2,0.25,0.3\n';
const DECAY = writeFigure(fromHeader('data/decay.csv', ['t', 'x', 'y']));
const ORBIT = '\\begin{tikzpicture}\n\\draw[accent] (0,0) circle (1);\n\\end{tikzpicture}\n';
const DECK = TALK.replace('<p>First slide</p>', '<p>First slide</p>\n  <div class="tikz" data-figure="decay" style="width: 500px; height: 300px"></div>\n  <div class="tikz" data-figure="orbit" style="width: 300px; height: 300px; translate: 600px -300px"></div>');
const PANEL = '#beeson-edit-panel-format';
const FIGURE = (name) => `.reveal .slides > section.present .tikz[data-figure="${name}"]`;

let browser;
before(async () => {
  browser = await launch({ offline: false });
});
after(() => browser?.close());

const typeSource = (page, text) => page.evaluate(`(() => { const t = document.querySelector('${SHEET} textarea'); t.value = ${JSON.stringify(text)}; t.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' })); })()`);
const wait = (page) => page.evaluate('new Promise((d) => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(() => d(true))), 50))');
const SHEET = 'dialog.beeson-edit-tikz';
test('a guest changes and adds TikZ figures, which are compiled on the host from the files of the talk only', { skip: WITHOUT_TEX, timeout: 240000 }, async (t) => {
  const folder = talkFolder(t, DECK);
  for (const dir of ['theme', 'brand']) cpSync(resolve(dir), join(folder.talk, dir), { recursive: true });
  for (const name of ['tikz', 'data']) mkdirSync(join(folder.talk, name));
  for (const [name, text] of [['data/decay.csv', CSV], ['tikz/decay.tex', DECAY], ['tikz/orbit.tex', ORBIT]]) writeFileSync(join(folder.talk, name), text);
  const edit = await startEdit(folder.talk, { env: { XDG_CONFIG_HOME: folder.config, APPDATA: folder.config } });
  t.after(async () => {
    await stopEdit(edit);
    rmSync(folder.root, { recursive: true, force: true });
  });
  const relay = await startRelay({ host: '127.0.0.1', secret: SECRET });
  t.after(() => relay.close());
  const shared = await post(edit.port, `${edit.base}.session/share`, { relay: relay.url, secret: SECRET });
  assert.equal(shared.status, 200, shared.text);
  const read = (name) => readFileSync(join(folder.talk, name), 'utf8');

  const page = await open(browser, shared.json().link, { name: 'Ben', width: 1600, height: 1000 });
  t.after(() => page.close());
  await front(page);
  assert.equal(await page.evaluate(`${C}.host`), false);
  await page.waitFor(`['decay', 'orbit'].every((n) => !!window.beesonFigures?.[n]) && !!document.querySelector('${FIGURE('orbit')} > svg')`, 90_000);

  const hash = await page.evaluate('window.beesonFigures.orbit.hash');
  const square = ORBIT.replace('circle (1)', '(1,1) rectangle (3,2)');
  await click(page, await center(page, FIGURE('orbit')), { count: 2 });
  await page.waitFor(`document.querySelector('${SHEET}')?.open && document.querySelector('${SHEET} textarea').value !== ''`);
  await typeSource(page, square);
  await press(page, 'Mod+Enter');
  await until(() => read('tikz/orbit.tex') === square, 'tikz/orbit.tex to hold the source of the guest');
  assert.ok(existsSync(join(folder.talk, 'tikz', 'locked.txt')));
  await page.waitFor(`!document.querySelector('${SHEET}')?.open && window.beesonFigures.orbit.hash !== ${JSON.stringify(hash)}`, 90_000);

  await page.evaluate(`${E}.state('shell.format').checked || ${E}.exec('shell.format')`);
  await click(page, await center(page, FIGURE('decay')));
  await wait(page);
  await page.waitFor(`document.querySelectorAll('${PANEL} .ed-tikz .curve').length === 2`);
  assert.equal(await page.evaluate(`document.querySelector('${PANEL} fieldset').disabled`), false);
  assert.match(await page.evaluate(`document.querySelector('${PANEL}').textContent`), /Compiled/);

  await page.evaluate(`${E}.exec('insert.tikzData', { files: [new File([${JSON.stringify(CSV)}], 'new.csv')] })`);
  await until(() => /data-figure="new"/.test(read('index.html')), 'index.html to hold the figure of the guest');
  assert.equal(read('data/new.csv'), CSV);
  await page.waitFor(`!!window.beesonFigures.new`, 90_000);
  await until(() => existsSync(join(folder.talk, 'tikz', 'new.js')), 'the output of the figure of the guest');
});
