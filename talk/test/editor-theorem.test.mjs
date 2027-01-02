import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { readFileSync } from 'node:fs';
import { deckSettled, launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { byteExact, clickText, press, render, saveAndReopen, showPane, type } from './helpers/editor.mjs';

const DECK = 'test/pages/tex/index.html';
const SOURCE = readFileSync(DECK, 'utf8');
const PANEL = '#beeson-edit-panel-format';
const NAMED = '<p class="theorem" data-kind="theorem" data-name="stable manifold">';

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
const settle = (page) => page.evaluate('new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))');
const exec = (page, id, arg) => page.evaluate(`window.BeesonEditor.exec(${js(id)}${arg === undefined ? '' : `, ${js(arg)}`})`);
const undo = (page) => page.evaluate('Promise.resolve(window.BeesonEditor.undo()).then(() => true)');
const redo = (page) => page.evaluate('Promise.resolve(window.BeesonEditor.redo()).then(() => true)');
const undoLabel = (page) => page.evaluate(`window.BeesonEditor.state('edit.undo').label`);

async function open(platform = 'mac') {
  const page = await browser.newPage();
  await page.goto(`${server.origin}/${DECK}?edit&still&edit-platform=${platform}`);
  await page.waitFor(deckSettled);
  await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
  page.source = SOURCE;
  const status = await page.evaluate(`window.BeesonEditor.open(${js(SOURCE)})`);
  assert.deepEqual(status.problems, []);
  return page;
}

const slideOf = (title) => `[...document.querySelectorAll('.reveal .slides > section')].find((s) => s.querySelector('h2')?.textContent === ${js(title)})`;
async function show(page, title) {
  await page.evaluate(`Reveal.slide(Reveal.getIndices(${slideOf(title)}).h)`);
  await sleep(150);
}

const rowAt = (page, text) => page.evaluate(`(() => {
  const i = [...document.querySelectorAll('.beeson-edit-menu:not(.main) .item')].find((i) => i.textContent.trim().startsWith(${js(text)}));
  if (!i) return null;
  const r = i.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
})()`);
const rows = (page) => page.evaluate(`[...document.querySelectorAll('.beeson-edit-menu:not(.main)')].at(-1) ? [...[...document.querySelectorAll('.beeson-edit-menu:not(.main)')].at(-1).querySelectorAll('.item .label')].map((l) => l.textContent.trim()) : []`);

const heads = (page, title) => page.evaluate(`[...${slideOf(title)}.querySelectorAll('p.theorem')].map((p) => p.dataset.head)`);

async function pane(page, selector) {
  await clickText(page, `.reveal section.present ${selector}`);
  await press(page, 'Escape');
  await settle(page);
  if (!(await page.evaluate(`window.BeesonEditor.state('shell.format').checked`))) await exec(page, 'shell.format');
  await sleep(150);
  await showPane(page, 'text');
}
const theoremSection = (page) => page.evaluate(`(() => {
  const s = document.querySelector('${PANEL} [data-pane="text"] > :has([aria-label="Kind"])');
  if (!s) return null;
  const warning = s.querySelector('.ed-warn');
  return { kind: s.querySelector('[aria-label="Kind"]')?.textContent.trim(), name: s.querySelector('input[name="theorem-name"]')?.value, warning: getComputedStyle(warning).visibility === 'visible' ? warning.title : null };
})()`);

async function setName(page, value) {
  await page.evaluate(`(() => { const i = document.querySelector('${PANEL} input[name="theorem-name"]'); i.focus(); i.select(); })()`);
  await press(page, 'Backspace');
  if (value) await type(page, value);
  await press(page, 'Enter');
  await page.evaluate('document.activeElement.blur()');
  await sleep(150);
  await settle(page);
}

test('the rows Kind and Name of the Text pane sets the kind and the name of a theorem, each undone, with the heads shown again', async (t) => {
  const page = await open();
  t.after(() => page.close?.());
  await show(page, 'Theorems');
  await pane(page, 'p.theorem[data-name]');
  assert.deepEqual(await theoremSection(page), { kind: 'Theorem', name: 'stable manifold', warning: null });

  const at = await page.evaluate(`(() => { const r = document.querySelector('${PANEL} [aria-label="Kind"]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await clickText(page, at);
  await sleep(100);
  assert.deepEqual(await rows(page), ['Theorem', 'Lemma', 'Proposition', 'Corollary', 'Definition', 'Example', 'Remark', 'Proof', 'Note']);
  await clickText(page, await rowAt(page, 'Lemma'));
  await sleep(150);
  await settle(page);
  const lemma = await render(page);
  assert.equal(lemma, SOURCE.replace(NAMED, NAMED.replace('"theorem" data-name', '"lemma" data-name')));
  assert.equal(await undoLabel(page), 'Undo Theorem Kind');
  assert.deepEqual(await heads(page, 'Theorems'), ['Definition 1.', 'Lemma 1 (stable manifold).', 'Proof.']);
  assert.equal((await theoremSection(page)).kind, 'Lemma');
  await undo(page);
  await settle(page);
  await byteExact(page);
  assert.deepEqual(await heads(page, 'Theorems'), ['Definition 1.', 'Theorem 1 (stable manifold).', 'Proof.']);
  assert.equal((await theoremSection(page)).kind, 'Theorem');
  await redo(page);
  assert.equal(await render(page), lemma);
  await undo(page);

  await setName(page, 'unstable manifold');
  const renamed = await render(page);
  assert.equal(renamed, SOURCE.replace(NAMED, NAMED.replace('stable manifold', 'unstable manifold')));
  assert.equal(await undoLabel(page), 'Undo Theorem Name');
  assert.equal((await heads(page, 'Theorems'))[1], 'Theorem 1 (unstable manifold).');
  await setName(page, '');
  const unnamed = await render(page);
  assert.equal(unnamed, SOURCE.replace(NAMED, '<p class="theorem" data-kind="theorem">'));
  assert.equal((await heads(page, 'Theorems'))[1], 'Theorem 1.');
  await undo(page);
  await settle(page);
  assert.equal(await render(page), renamed);
  assert.equal((await theoremSection(page)).name, 'unstable manifold');
  await undo(page);
  await settle(page);
  await byteExact(page);
  assert.equal((await theoremSection(page)).name, 'stable manifold');
  await setName(page, 'unstable manifold');
  await saveAndReopen(page, 'theorem-name.html');

  await show(page, 'More theorems');
  await pane(page, 'p.theorem[data-kind="conjecture"]');
  assert.deepEqual(await theoremSection(page), { kind: 'conjecture', name: '', warning: 'The kind conjecture is not defined in the preamble.' });
  assert.deepEqual(page.errors, []);
});
