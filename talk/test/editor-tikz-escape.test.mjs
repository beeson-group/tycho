import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { fromHeader, writeFigure } from '../src/editor/tex/from-data.ts';
import { front } from './helpers/apply.mjs';
import { C, clean, open, TALK } from './helpers/client.mjs';
import { center, click, frames, press, type } from './helpers/editor.mjs';
import { FAKE } from './helpers/fake-engine.mjs';
import { managed } from './helpers/managed.mjs';
import { until } from './helpers/session.mjs';

const E = 'window.BeesonEditor';
const SHEET = 'dialog.beeson-edit-tikz';
const ASKED = `dialog.beeson-edit-dialog[open]:not(.beeson-edit-tikz)`;
const ORBIT = '\\begin{tikzpicture}\n\\draw[accent] (0,0) circle (1);\n\\end{tikzpicture}\n';
const DECAY = writeFigure(fromHeader('data/decay.csv', ['t', 'x']));
const tag = (name) => `<div class="tikz" data-figure="${name}" style="width: 400px; height: 200px"></div>`;
const DECK = (name) => TALK.replace('<p>First slide</p>', `<p>First slide</p>\n  ${tag(name)}`);
const SOURCE = `document.querySelector('${SHEET}[open] textarea')?.value`;
const CARET = `(() => { const t = document.querySelector('${SHEET} textarea'); return [t.selectionStart, t.selectionEnd, document.querySelector('${SHEET}').contains(document.activeElement) && document.activeElement.tagName !== 'BUTTON']; })()`;
const QUESTION = `(() => {
  const d = document.querySelector('${ASKED}');
  return d && { texts: [...d.children].filter((el) => !el.matches('.row') && el.checkVisibility() && el.textContent).map((el) => el.textContent), buttons: [...d.querySelectorAll('button')].map((b) => b.textContent), tooltips: [...d.querySelectorAll('[title]')].length };
})()`;

let browser;
const known = process.env.TYCHO_TALK_TEXBIN;
before(async () => {
  process.env.TYCHO_TALK_TEXBIN = resolve('test/tex');
  browser = await launch({ offline: false });
});
after(() => {
  if (known === undefined) delete process.env.TYCHO_TALK_TEXBIN;
  else process.env.TYCHO_TALK_TEXBIN = known;
  return browser?.close();
});

async function figure(t, name, text, { before, ...options } = {}) {
  const server = await managed(t, DECK(name), { ...FAKE, before });
  const root = resolve(server.file, '..');
  for (const [path, content] of [[`tikz/${name}.tex`, text], ['data/decay.csv', 't,x\n0,1\n1,0.5\n']]) {
    mkdirSync(resolve(root, path, '..'), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  const page = await open(browser, server.edit, { width: 1600, height: 1000, ...options });
  t.after(() => page.close());
  await front(page);
  return { page, source: () => readFileSync(join(root, 'tikz', `${name}.tex`), 'utf8'), select: async () => click(page, await center(page, `.reveal .slides > section.present .tikz[data-figure="${name}"]`)) };
}
async function answer(page, label) {
  const buttons = await page.evaluate(`[...document.querySelectorAll('${ASKED} button')].map((b) => { const r = b.getBoundingClientRect(); return { text: b.textContent, x: r.left + r.width / 2, y: r.top + r.height / 2 }; })`);
  await click(page, buttons.find((b) => b.text === label));
  await frames(page);
}
const undone = (page) => page.evaluate(`${C}.app.history.idle().then(() => true)`);

test('Escape in the source of a TikZ figure asks before it discards edits, Keep Editing returns to the caret, and without edits it closes the window', { timeout: 120_000 }, async (t) => {
  const { page, source, select } = await figure(t, 'orbit', ORBIT);
  await page.waitFor(`!!document.querySelector('.tikz[data-figure="orbit"] > svg')`, 30_000);
  await select();
  const show = async () => {
    await page.evaluate(`${E}.exec('format.tikzSource')`);
    await page.waitFor(`${SOURCE} === ${JSON.stringify(ORBIT)} && !!document.querySelector('${SHEET} .cm-editor')`);
  };
  await show();
  await press(page, 'Escape');
  await frames(page);
  assert.equal(await page.evaluate(SOURCE), undefined, 'the window is closed when nothing was typed');
  assert.equal(await page.evaluate(QUESTION), null);

  await show();
  for (let i = 0; i < 3; i++) await press(page, 'ArrowRight');
  await type(page, 'abc');
  const typed = `${ORBIT.slice(0, 3)}abc${ORBIT.slice(3)}`;
  assert.equal(await page.evaluate(SOURCE), typed);
  for (const keep of ['Keep Editing', 'Escape']) {
    await press(page, 'Escape');
    await frames(page);
    assert.deepEqual(await page.evaluate(QUESTION), { texts: ['Discard your edits?'], buttons: ['Keep Editing', 'Discard Edits'], tooltips: 0 }, keep);
    if (keep === 'Escape') await press(page, 'Escape');
    else await answer(page, keep);
    await frames(page);
    assert.equal(await page.evaluate(QUESTION), null, keep);
    assert.equal(await page.evaluate(SOURCE), typed, keep);
    assert.deepEqual(await page.evaluate(CARET), [6, 6, true], keep);
  }
  await type(page, 'd');
  assert.equal(await page.evaluate(SOURCE), typed.replace('abc', 'abcd'));
  await press(page, 'Escape');
  await frames(page);
  await answer(page, 'Discard Edits');
  assert.equal(await page.evaluate(SOURCE), undefined);
  assert.equal(source(), ORBIT);

  await show();
  await type(page, 'x');
  await click(page, await page.evaluate(`(() => { const r = [...document.querySelectorAll('${SHEET} button')].find((b) => b.textContent === 'Cancel').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`));
  await frames(page);
  assert.deepEqual([await page.evaluate(SOURCE), await page.evaluate(QUESTION)], [undefined, null], 'Cancel does not ask');
  assert.equal(source(), ORBIT);

  await page.evaluate(`${E}.exec('insert.tikzBlank')`);
  await page.waitFor(`!!${SOURCE}`);
  await press(page, 'Escape');
  await frames(page);
  assert.deepEqual([await page.evaluate(SOURCE), await page.evaluate(QUESTION)], [undefined, null], 'the starter of a new figure is not an edit');
  clean(page, [/tikz\/orbit\.js/]);
});

test('one Undo takes back a change of a field of a figure of From Data, one Redo makes it again, and the fields follow before the figure is compiled', { timeout: 120_000 }, async (t) => {
  let held = false;
  const { page, source, select } = await figure(t, 'decay', DECAY, { before: async (path) => held && path.endsWith('figures/answer') && new Promise(() => {}) });
  await page.evaluate(`${E}.state('shell.format').checked || ${E}.exec('shell.format')`);
  await select();
  const field = (label) => `#beeson-edit-panel-format [aria-label="${label}"] input[aria-label="${label}"], #beeson-edit-panel-format input[aria-label="${label}"]`;
  const value = (label) => `document.querySelector('${field(label)}')?.value`;
  await page.waitFor(`${value('Curve 1')} === 'x'`);
  const set = async (label, text) => {
    await page.evaluate(`document.querySelector('${field(label)}').scrollIntoView({ block: 'center' })`);
    await click(page, field(label));
    await press(page, 'Mod+A', { command: 'selectAll' });
    await type(page, text);
    await press(page, 'Enter');
  };
  await set('Curve 1', 'alpha');
  await until(() => source().includes('{alpha}'), 'the change to alpha');
  const alpha = source();
  await set('Curve 1', 'beta');
  await until(() => source().includes('{beta}'), 'the change to beta');
  const beta = source();
  await page.waitFor(`!${C}.figures.compiling && ${C}.figures.uncompiled === 0`);
  await page.evaluate('document.activeElement.blur()');
  held = true;
  for (const [id, text, label] of [['edit.undo', alpha, 'alpha'], ['edit.undo', DECAY, 'x'], ['edit.redo', alpha, 'alpha'], ['edit.redo', beta, 'beta']]) {
    await page.evaluate(`${E}.exec('${id}')`);
    await undone(page);
    assert.equal(source(), text, `${id} to ${label}`);
    await page.waitFor(`${value('Curve 1')} === '${label}'`, 5000);
  }
  assert.equal(await page.evaluate(`document.querySelectorAll('.reveal .slides .tikz').length`), 1);
  await set('Curve 1', 'gamma');
  await until(() => source().includes('gamma'), 'a change after Undo and Redo');
  assert.ok(!(await page.evaluate(`document.querySelector('#beeson-edit-panel-format').textContent`)).includes('Someone else'));
});

const TOLD = `window.__told = new Set();
new MutationObserver(() => document.querySelectorAll('.tikz-error').forEach((el) => window.__told.add(el.textContent))).observe(document, { childList: true, subtree: true, characterData: true });`;
test('in the app, nobody is told to run npm, neither after Insert nor in a show or a print view of a figure that is not compiled', { timeout: 120_000 }, async (t) => {
  const { page } = await figure(t, 'orbit', ORBIT, { script: TOLD });
  await page.waitFor(`!!document.querySelector('.tikz[data-figure="orbit"] > svg')`, 30_000);
  await page.evaluate(`${E}.exec('insert.tikzBlank')`);
  await page.waitFor(`!!${SOURCE}`);
  await press(page, 'Mod+Enter');
  await page.waitFor(`!!document.querySelector('.reveal .slides .tikz[data-figure="figure"] > svg')`, 30_000);
  const told = await page.evaluate('[...window.__told]');
  assert.deepEqual(told.filter((text) => /npm/.test(text)), [], told.join(' | '));

  const server = await managed(t, DECK('orbit'));
  for (const url of [server.show, `${server.show}?print-pdf&still`, server.edit, `${server.edit.replace('edit&session', 'print-pdf&still')}`]) {
    const view = await browser.newPage({ width: 1280, height: 800, script: TOLD });
    t.after(() => view.close());
    await view.goto(url);
    await view.waitFor(`window.Reveal?.isReady?.() && !!document.querySelector('.tikz') && Beeson.figures.ready.then(() => true)`, 30_000);
    await frames(view);
    assert.deepEqual(await view.evaluate(`[...document.querySelectorAll('.tikz-error')].map((el) => el.textContent)`), [], url);
  }
});
