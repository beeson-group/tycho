import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { findTools } from '../scripts/figures.mjs';
import { fromHeader, writeFigure } from '../src/editor/tex/from-data.ts';
import { front } from './helpers/apply.mjs';
import { open, sessionUrl, TALK } from './helpers/client.mjs';
import { press } from './helpers/editor.mjs';
import { startEdit, stopEdit, talkFolder, until } from './helpers/session.mjs';

const tools = findTools();
const WITHOUT_TEX = !tools.latex || !tools.dvisvgm ? 'latex and dvisvgm are not installed, as on the test runners of CI' : false;
const E = 'window.BeesonEditor';

let browser;
before(async () => {
  browser = await launch({ offline: false });
});
after(() => browser?.close());

async function session(t, { tex = true } = {}) {
  const folder = talkFolder(t, TALK);
  for (const dir of ['theme', 'brand', 'styles']) if (existsSync(dir)) cpSync(resolve(dir), join(folder.talk, dir), { recursive: true });
  mkdirSync(join(folder.root, 'no-tex'));
  const edit = await startEdit(folder.talk, { env: { XDG_CONFIG_HOME: folder.config, APPDATA: folder.config, ...(tex ? {} : { TYCHO_TALK_TEXBIN: join(folder.root, 'no-tex') }) } });
  t.after(async () => {
    await stopEdit(edit);
    rmSync(folder.root, { recursive: true, force: true });
  });
  const page = await open(browser, sessionUrl(edit), { name: 'Ann' });
  t.after(() => page.close());
  await front(page);
  await page.waitFor(`!!window.BeesonSession.client().figures`);
  const read = (name) => (existsSync(join(folder.talk, name)) ? readFileSync(join(folder.talk, name), 'utf8') : null);
  return { page, read, talk: folder.talk };
}

const file = (text, name) => `{ files: [new File([${JSON.stringify(text)}], ${JSON.stringify(name)})] }`;
const TAG = (name) => new RegExp(`<div class="tikz" data-figure="${name}" style="width: 800px; height: 600px(; translate: -?\\d+px -?\\d+px)?"></div>`);

test('From File…, From Data…, and Blank write a source under a free name and put a figure of 800 by 600 px on the slide, which the edit command compiles', { skip: WITHOUT_TEX, timeout: 240000 }, async (t) => {
  const { page, read } = await session(t);
  const drawn = (name) => page.waitFor(`!!document.querySelector('.reveal .slides .tikz[data-figure="${name}"] > svg') && !!window.beesonFigures?.[${JSON.stringify(name)}]`, 60_000);

  const orbit = '\\begin{tikzpicture}\n\\draw[accent] (0,0) circle (1);\n\\end{tikzpicture}\n';
  await page.evaluate(`${E}.exec('insert.tikzFile', ${file(orbit, 'Orbit.tex')})`);
  await until(() => TAG('orbit').test(read('index.html')), 'index.html to hold the figure orbit');
  assert.equal(read('tikz/orbit.tex'), orbit);
  assert.deepEqual(await page.evaluate(`${E}.selection().map((e) => e.dataset.figure)`), ['orbit']);
  await drawn('orbit');

  const csv = 't,x,y pos\n0,1,0\n1,0.5,0.2\n2,0.25,0.3\n';
  await page.evaluate(`${E}.exec('insert.tikzData', ${file(csv, 'decay.csv')})`);
  await until(() => TAG('decay').test(read('index.html')), 'index.html to hold the figure decay');
  assert.equal(read('data/decay.csv'), csv);
  assert.equal(read('tikz/decay.tex'), writeFigure(fromHeader('data/decay.csv', ['t', 'x', 'y pos'])));
  await drawn('decay');
  assert.deepEqual(await page.evaluate('window.beesonFigures.decay.parts'), ['x', 'y-pos']);
  assert.ok(!read('index.html').includes('data-part'));

  await page.evaluate(`${E}.exec('insert.tikzFile', ${file(orbit, 'orbit.tex')})`);
  await until(() => TAG('orbit-2').test(read('index.html')), 'index.html to hold the figure orbit-2');
  await page.evaluate(`${E}.exec('insert.tikzBlank')`);
  await page.waitFor(`document.querySelector('dialog.beeson-edit-tikz')?.open && document.querySelector('dialog.beeson-edit-tikz textarea').value !== ''`);
  await press(page, 'Mod+Enter');
  await until(() => TAG('figure').test(read('index.html')), 'index.html to hold the figure figure');
  assert.match(read('tikz/figure.tex'), /^\\begin\{tikzpicture\}[\s\S]*\\end\{tikzpicture\}\n$/);
  await drawn('figure');
  assert.deepEqual(page.errors.filter((e) => !/tikz\/[\w-]+\.js/.test(e)), []);
});
