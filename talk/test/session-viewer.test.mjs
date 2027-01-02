import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { caretAtEnd } from './helpers/apply.mjs';
import { openProject } from '../theme/edit.mjs';
import { C, clean, loads, ONLINE, open, TALK } from './helpers/client.mjs';
import { center, click, drag, type, typeKeys } from './helpers/editor.mjs';
import { until } from './helpers/session.mjs';

const MATHJAX = '<script src="theme/mathjax-config.js"></script>\n<script src="theme/vendor/mathjax/tex-svg.js"></script>\n</head>';
const DECK = TALK.replace('</head>', MATHJAX).replace('<p>First slide</p>', '<p>First slide</p>\n  <p class="formula">A square \\(x^2\\) in a line</p>\n  <img src="brand/favicon-32x32.png" alt="" style="width: 120px">\n  <div class="shape rounded" style="width: 300px; height: 150px; translate: 1300px 300px"></div>\n  <svg class="line" width="320" height="1" style="translate: 1200px 800px"><line x1="0" y1="0" x2="320" y2="0"></line></svg>\n  <div class="figure-box" style="width: 300px; height: 200px; translate: 200px 700px"></div>');
const APP = 'window.BeesonSession.client().app';

async function project(t, caller) {
  const root = mkdtempSync(join(tmpdir(), 'slides-viewer-'));
  writeFileSync(join(root, 'index.html'), DECK);
  const session = openProject({ root, managed: true, overlays: { theme: resolve('theme'), brand: resolve('brand') } });
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const at = req.url.indexOf('?');
    const path = at < 0 ? req.url : req.url.slice(0, at);
    const request = { method: req.method, path, query: at < 0 ? '' : req.url.slice(at + 1), headers: req.headers, body: Buffer.concat(chunks), direct: true };
    const answer = await session.handle(request, path.replace(/^\/p\/1\//, ''), caller);
    const b = answer.body;
    res.writeHead(answer.status, answer.headers);
    res.end(b === undefined ? undefined : typeof b === 'object' && !Buffer.isBuffer(b) ? readFileSync(b.file).subarray(b.start, b.end + 1) : b);
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
    await session.close();
    rmSync(root, { recursive: true, force: true });
  });
  return `http://127.0.0.1:${server.address().port}/p/1/index.html?edit&session`;
}

test('a viewer of a managed project gets no editable text, no Format panel, and no placeholders, moves and writes nothing, and has every edit command off as view only', { timeout: 180_000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const page = await open(browser, await project(t, { userId: 'gh-viewer-1', name: 'Jannik', role: 'viewer' }), { name: 'Jannik' });
  const first = `document.querySelector('.reveal .slides > section')`;
  await page.waitFor(`!!${first}.querySelector('p.formula mjx-container')`, 60_000);

  const editable = `document.querySelectorAll('.reveal .slides [contenteditable="true"]').length`;
  assert.equal(await page.evaluate(editable), 0);
  await page.evaluate(`${APP}.commands.run('view.notes').then(() => true)`);
  assert.equal(await page.evaluate(editable), 0);
  await page.evaluate(`${APP}.commands.run('view.notes').then(() => true)`);
  assert.deepEqual(await page.evaluate(`(() => {
    const tab = document.getElementById('beeson-edit-tab-format');
    return { disabled: tab.disabled, title: tab.title, hidden: document.getElementById('beeson-edit-panel-format').hidden, format: document.documentElement.classList.contains('beeson-format') };
  })()`), { disabled: true, title: 'View only', hidden: true, format: false });
  assert.notEqual(await page.evaluate(`localStorage.getItem('beeson-inspector')`), '0');
  await click(page, '.beeson-edit-bottom .dock.right');
  assert.deepEqual(await page.evaluate(`(() => {
    const has = (name) => document.documentElement.classList.contains(name);
    return { format: has('beeson-format'), steps: has('beeson-steps'), comments: has('beeson-comments') };
  })()`), { format: false, steps: false, comments: true });
  await click(page, '.beeson-edit-bottom .dock.right');
  assert.deepEqual(await page.evaluate(`(() => {
    const c = ${APP}.commands;
    const of = (id) => { const s = c.state(id); return [s.enabled, s.why ?? null]; };
    return Object.fromEntries(['element.delete', 'insert.text', 'shell.format', 'view.steps', 'edit.undo', 'navigate.next', 'file.present', 'view.comments', 'insert.comment'].map((id) => [id, of(id)]));
  })()`), {
    'element.delete': [false, 'View only'],
    'insert.text': [false, 'View only'],
    'shell.format': [false, 'View only'],
    'view.steps': [false, 'View only'],
    'edit.undo': [false, 'View only'],
    'navigate.next': [true, null],
    'file.present': [true, null],
    'view.comments': [true, null],
    'insert.comment': [true, null],
  });

  await click(page, `.reveal .slides > section h2`);
  await typeKeys(page, 'Xy');
  assert.equal(await page.evaluate(`${first}.querySelector('h2').textContent`), 'One');

  await click(page, `.reveal .slides > section p.formula mjx-container`, { count: 2 });
  assert.equal(await page.evaluate(`${APP}.math.isOpen()`), false);

  assert.equal(await page.evaluate(`document.querySelectorAll('.beeson-placeholder').length`), 0);

  const img = `${first}.querySelector('img').getAttribute('style')`;
  await drag(page, await center(page, '.reveal .slides > section img'), { dx: 160, dy: 90 });
  assert.equal(await page.evaluate(img), 'width: 120px');

  const shape = `${first}.querySelector('.shape').innerHTML`;
  await click(page, '.reveal .slides > section .shape', { count: 2 });
  assert.equal(await page.evaluate(shape), '');
  await click(page, '.reveal .slides > section h2');
  await click(page, '.reveal .slides > section .shape');
  await typeKeys(page, 'Z');
  assert.equal(await page.evaluate(shape), '');

  const line = `${first}.querySelector('svg.line').getAttribute('style')`;
  await click(page, '.reveal .slides > section h2');
  const stroke = await page.evaluate(`(() => { const r = ${first}.querySelector('svg.line line').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top }; })()`);
  await drag(page, stroke, { dx: 100, dy: -120 });
  assert.equal(await page.evaluate(line), 'translate: 1200px 800px');

  const order = `[...document.querySelectorAll('.reveal .slides > section h2')].map((h) => h.textContent).join()`;
  const row = await page.evaluate(`(() => { const r = document.querySelectorAll('.beeson-edit-nav .row')[0].getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, h: r.height }; })()`);
  await drag(page, row, { dy: row.h * 2.5 });
  assert.equal(await page.evaluate(order), 'One,Two');
  await page.evaluate(`${APP}.commands.run('view.lightTable').then(() => true)`);
  await page.waitFor(`document.querySelectorAll('.beeson-edit-sorter .tile').length === 2`);
  const tile = await center(page, '.beeson-edit-sorter .tile');
  const end = await page.evaluate(`(() => { const r = document.querySelectorAll('.beeson-edit-sorter .tile')[1].getBoundingClientRect(); return { x: r.right - 4, y: r.top + r.height / 2 }; })()`);
  await drag(page, tile, { dx: end.x - tile.x, dy: end.y - tile.y, steps: 20 });
  assert.equal(await page.evaluate(order), 'One,Two');

  assert.equal(await page.evaluate(`${APP}.history.canUndo`), false);
  await page.evaluate(`${APP}.commands.run('view.comments').then(() => (localStorage.setItem('beeson-inspector', '0'), window.__before = true, location.reload()))`);
  await page.waitFor(`!window.__before && ${ONLINE} && document.querySelector('#beeson-edit-tab-comments[aria-selected="true"]') && ${APP}.readOnly`, 60_000);
  assert.equal(await page.evaluate(`localStorage.getItem('beeson-inspector')`), '0', 'the panel that a viewer reads changes the setting of the editor');
  clean(page);
});

test('a person whose role changes between editor and viewer during a session is told so, and the page loads again in the new role', { timeout: 180_000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const ann = { userId: 'gh-ann-1', name: 'Ann', role: 'editor' };
  const page = await open(browser, await project(t, ann), { name: 'Ann' });
  const editable = `document.querySelectorAll('.reveal .slides [contenteditable="true"]').length > 0`;
  const told = (title) => page.waitFor(`document.querySelector('dialog[open] h3')?.textContent === ${JSON.stringify(title)}`, 30_000);
  const loadAgain = async () => {
    const count = await loads(page);
    const at = await page.evaluate(`(() => { const r = [...document.querySelectorAll('dialog[open] button')].find((b) => b.textContent === 'Load again').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await click(page, at).catch((e) => {
      if (!/Inspected target navigated or closed/.test(e.message)) throw e;
    });
    await until(async () => (await loads(page).catch(() => 0)) > count, 'the page to load again');
    await page.waitFor(`document.readyState === 'complete' && ${ONLINE}`, 60_000);
  };
  assert.equal(await page.evaluate(editable), true);

  ann.role = 'viewer';
  await caretAtEnd(page, `document.querySelector('.reveal .slides > section h2')`);
  await type(page, ' refused');
  await told('You can now only view this deck');
  assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('dialog[open] button')].map((b) => b.textContent)`), ['Download a copy', 'Load again']);
  await loadAgain();
  assert.equal(await page.evaluate(editable), false);
  assert.equal(await page.evaluate(`${C}.readOnly`), true);

  ann.role = 'editor';
  await page.evaluate(`${C}.rejoin().then(() => true)`);
  await told('You can now edit this deck');
  await loadAgain();
  await page.waitFor(editable);
  assert.equal(await page.evaluate(`${C}.readOnly`), false);
  clean(page, [/status of 403/]);
});

test('a viewer finds the restores and the button of History off as view only', { timeout: 180_000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const page = await open(browser, await project(t, { userId: 'gh-viewer-1', name: 'Jannik', role: 'viewer' }), { name: 'Jannik' });
  await page.evaluate(`${APP}.commands.run('file.history').then(() => true)`);
  await page.waitFor(`!!document.querySelector('.beeson-session-history .point')`, 60_000);
  assert.deepEqual(await page.evaluate(`(() => { const b = document.querySelector('.beeson-session-history button.go'); return [b.textContent, b.disabled, b.title, document.querySelector('.beeson-session-history input.message').disabled]; })()`), ['Tag Version', true, 'View only', true]);
  await click(page, '.beeson-session-history .fold');
  await page.waitFor(`!!document.querySelector('.beeson-session-history .point.version')`);
  await click(page, '.beeson-session-history .point.version');
  await page.waitFor(`document.querySelector('.beeson-session-compare:not([hidden]) .side iframe')?.contentDocument?.querySelector('section.present')`);
  const buttons = await page.evaluate(`[...document.querySelectorAll('.beeson-session-compare :is(.actions, .close) button')].map((b) => [b.textContent || b.getAttribute('aria-label'), b.disabled, b.title])`);
  assert.deepEqual(buttons, [['Restore Slide', true, 'View only'], ['Restore All Slides', true, 'View only'], ['Close', false, '']]);
  clean(page);
});
