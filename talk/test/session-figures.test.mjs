import assert from 'node:assert/strict';
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { figureHash, figureScript } from '../scripts/figures.mjs';
import { ENGINE_FOLDER } from '../src/layout.mjs';
import { FigureWatcher } from '../theme/edit.mjs';
import { front } from './helpers/apply.mjs';
import { C, clean, converge, open, sessionUrl, STATE, TALK } from './helpers/client.mjs';
import { startEdit, stopEdit, talkFolder } from './helpers/session.mjs';

let browser;
before(async () => {
  browser = await launch({ offline: false });
});
after(() => browser?.close());

const WITHOUT_ENGINE = { recursive: true, filter: (path) => !path.endsWith(basename(ENGINE_FOLDER)) };
const FIGURE = '<div class="tikz" data-figure="orbit" style="width: 300px; height: 200px"></div>';
const DECK = TALK.replace('<p>First slide</p>', `<p>First slide</p>\n  ${FIGURE}\n  ${FIGURE}`);
const output = (hash, mark) => {
  const svg = (mode) => `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20" data-mark="${mark}-${mode}"><rect id="tikz-orbit-${mode}-a" width="40" height="20"/></svg>`;
  return figureScript('orbit', { hash, width: 40, height: 20, scale: 1, parts: [], inputs: [], dark: svg('dark'), light: svg('light') });
};
const MARKS = `[...document.querySelectorAll('.reveal .slides .tikz[data-figure="orbit"] > svg')].map((svg) => svg.dataset.mark).join(' ')`;

test('a new output of a figure on disk is displayed on every page, in each instance of the figure', { timeout: 120_000 }, async (t) => {
  const folder = talkFolder(t, DECK);
  for (const dir of ['theme', 'brand']) cpSync(resolve(dir), join(folder.talk, dir), WITHOUT_ENGINE);
  mkdirSync(join(folder.talk, 'tikz'));
  mkdirSync(join(folder.root, 'no-tex'));
  writeFileSync(join(folder.talk, 'tikz', 'orbit.tex'), '\\begin{tikzpicture}\\draw (0,0) -- (1,1);\\end{tikzpicture}\n');
  writeFileSync(join(folder.talk, 'tikz', 'orbit.js'), output('1111111111111111', 'one'));
  const server = { ...folder, file: join(folder.talk, 'index.html'), read: () => DECK };
  server.edit = await startEdit(folder.talk, { env: { XDG_CONFIG_HOME: folder.config, APPDATA: folder.config, TYCHO_TALK_TEXBIN: join(folder.root, 'no-tex') } });
  t.after(async () => {
    await stopEdit(server.edit);
    rmSync(folder.root, { recursive: true, force: true });
  });
  const list = [await open(browser, sessionUrl(server.edit), { name: 'Ann' }), await open(browser, sessionUrl(server.edit), { name: 'Ben' })];
  t.after(() => Promise.all(list.map((page) => page.close())));
  await converge(server, list);
  for (const page of list) {
    await front(page);
    await page.waitFor(`${MARKS} === 'one-dark one-dark'`);
    await page.evaluate(`window.__figures = []; ${C}.on('figures', (state) => window.__figures.push(state.outputs.orbit))`);
  }
  writeFileSync(join(folder.talk, 'tikz', 'orbit.js'), output('2222222222222222', 'two'));
  for (const page of list) {
    await front(page);
    await page.waitFor(`${MARKS} === 'two-dark two-dark'`, 20_000);
    assert.equal(await page.evaluate(`${C}.figures.outputs.orbit`), '2222222222222222');
    assert.deepEqual(await page.evaluate('window.__figures'), ['2222222222222222']);
    assert.equal(await page.evaluate(`window.beesonFigures.orbit.hash`), '2222222222222222');
  }
  const ids = await list[0].evaluate(`[...document.querySelectorAll('.tikz[data-figure="orbit"] rect')].map((r) => r.id).join(' ')`);
  assert.equal(new Set(ids.split(' ')).size, 2, ids);
  const late = await open(browser, sessionUrl(server.edit), { name: 'Cy' });
  t.after(() => late.close());
  await front(late);
  await late.waitFor(`${MARKS} === 'two-dark two-dark'`);
  for (const page of [...list, late]) clean(page);
});

test('the title bar tells the figure being compiled, the count of the figures not compiled, and the last compile until the next edit', { timeout: 120_000 }, async (t) => {
  const folder = talkFolder(t, DECK);
  for (const dir of ['theme', 'brand']) cpSync(resolve(dir), join(folder.talk, dir), WITHOUT_ENGINE);
  mkdirSync(join(folder.talk, 'tikz'));
  mkdirSync(join(folder.root, 'no-tex'));
  writeFileSync(join(folder.talk, 'tikz', 'orbit.tex'), '\\begin{tikzpicture}\\draw (0,0) -- (1,1);\\end{tikzpicture}\n');
  writeFileSync(join(folder.talk, 'tikz', 'orbit.js'), output('1111111111111111', 'one'));
  const edit = await startEdit(folder.talk, { env: { XDG_CONFIG_HOME: folder.config, APPDATA: folder.config, TYCHO_TALK_TEXBIN: join(folder.root, 'no-tex') } });
  t.after(async () => {
    await stopEdit(edit);
    rmSync(folder.root, { recursive: true, force: true });
  });
  const page = await open(browser, sessionUrl(edit), { name: 'Ann' });
  t.after(() => page.close());
  await page.waitFor(`${C}.connection === 'online' && !!${C}.figures`);
  const tell = (state) => page.evaluate(`${C}.takeFigures(${JSON.stringify({ outputs: { orbit: '1111111111111111' }, compiling: null, errors: {}, compiled: {}, uncompiled: 0, compiler: 'found', ...state })})`);
  await tell({ compiling: 'orbit', uncompiled: 1 });
  await page.waitFor(`${STATE} === 'Compiling orbit.tex'`);
  await tell({ uncompiled: 1 });
  await page.waitFor(`${STATE} === '1 figure is not compiled'`);
  await tell({ uncompiled: 2 });
  await page.waitFor(`${STATE} === '2 figures are not compiled'`);
  const at = Date.UTC(2026, 0, 2, 22, 51);
  await tell({ compiled: { orbit: at } });
  const time = await page.evaluate(`new Date(${at}).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })`);
  await page.waitFor(`${STATE} === ${JSON.stringify(`Compiled orbit.tex at ${time}`)}`);
  await tell({ compiled: { orbit: at } });
  assert.equal(await page.evaluate(STATE), `Compiled orbit.tex at ${time}`);
  await page.evaluate(`window.BeesonEditor.doc.setTag(document.querySelector('.reveal .slides p'), { style: { left: '20px' } }, 'Move')`);
  await page.waitFor(`!/^(Compiled|Saving)/.test(${STATE})`, 20_000);
  assert.match(await page.evaluate(STATE), /^(Saved to index\.html|\d figures? (is|are) not compiled)$/);
  clean(page);
});

const PLACES = `(() => [...document.querySelectorAll('.beeson-edit-titlebar :is(.lead, .doc, .file, .right, button, [role=menuitem]), .beeson-edit-top, .reveal')].map((el) => {
  const r = el.getBoundingClientRect();
  return [el.className, r.left, r.top, r.width, r.height].join(' ');
}))()`;
const SAID = `document.querySelector('.beeson-edit-titlebar .doc .state').textContent`;

async function statesOfOneSave(t) {
  const { root, talk } = talkFolder(t, DECK);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(talk, 'tikz'));
  const write = (label) => writeFileSync(join(talk, 'tikz', 'orbit.tex'), `\\begin{tikzpicture}\\node {${label}};\\end{tikzpicture}\n`);
  write('one');
  const compile = async ({ dir, name, source, box }) => {
    if (source.includes('error')) return { errors: [{ file: `tikz/${name}.tex`, line: 1, message: 'Undefined control sequence' }], inputs: [] };
    const figure = { hash: figureHash({ dir, source, box, inputs: [] }), width: 40, height: 20, scale: 1, parts: [], inputs: [], dark: '<svg/>', light: '<svg/>' };
    return { figure, text: figureScript(name, figure) };
  };
  const told = [];
  let watcher = null;
  watcher = new FigureWatcher(talk, DECK, { compile, tools: { latex: 'latex', dvisvgm: 'dvisvgm' }, onChange: () => watcher && told.push(watcher.state()) });
  await watcher.idle();
  const saved = async (label) => {
    told.length = 0;
    write(label);
    watcher.changed();
    await watcher.idle();
    return [...told];
  };
  const states = { before: watcher.state(), compiled: await saved('two'), failed: await saved('error') };
  await watcher.stop();
  return states;
}

test('from the save of a figure to the end of its compile the title bar tells only the compile, tells a figure that failed, and keeps its parts in place', { timeout: 120_000 }, async (t) => {
  const states = await statesOfOneSave(t);
  const folder = talkFolder(t, DECK);
  for (const dir of ['theme', 'brand']) cpSync(resolve(dir), join(folder.talk, dir), WITHOUT_ENGINE);
  mkdirSync(join(folder.root, 'no-tex'));
  mkdirSync(join(folder.talk, 'tikz'));
  writeFileSync(join(folder.talk, 'tikz', 'orbit.js'), output('1111111111111111', 'one'));
  const edit = await startEdit(folder.talk, { env: { XDG_CONFIG_HOME: folder.config, APPDATA: folder.config, TYCHO_TALK_TEXBIN: join(folder.root, 'no-tex') } });
  t.after(async () => {
    await stopEdit(edit);
    rmSync(folder.root, { recursive: true, force: true });
  });
  for (const [name, width, height] of [['Ann', 1280, 800], ['Ben', 880, 700], ['Cy', 390, 844]]) {
    const page = await open(browser, sessionUrl(edit), { name, width, height, mobile: width < 600 });
    await page.waitFor(`${C}.connection === 'online' && !!${C}.figures`);
    const shown = async (state) => {
      await page.evaluate(`${C}.takeFigures(${JSON.stringify({ ...state, outputs: {} })})`);
      const text = await page.evaluate(STATE);
      await page.waitFor(`${SAID} === ${JSON.stringify(text)}`);
      return { text, places: await page.evaluate(PLACES) };
    };
    const { places } = await shown(states.before);
    assert.ok(places.length > 10, `${places.length} parts at ${width} px`);
    const texts = [];
    for (const state of [...states.compiled, ...states.failed]) {
      const now = await shown(state);
      texts.push(now.text.replace(/ at .*/, ''));
      assert.deepEqual(now.places, places, `the parts moved at ${width} px with ${now.text}`);
    }
    assert.deepEqual(texts, ['Compiling orbit.tex', 'Compiled orbit.tex', 'Compiling orbit.tex', '1 figure is not compiled'], `at ${width} px`);
    clean(page);
    await page.close();
  }
});
