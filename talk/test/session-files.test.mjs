import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { startRelay } from '../scripts/relay.mjs';
import { clean, loads, open, sessionUrl, TALK, talk } from './helpers/client.mjs';
import { center, click, contrast, drag, press, typeKeys } from './helpers/editor.mjs';
import { front } from './helpers/apply.mjs';
import { until } from './helpers/session.mjs';
import { entries } from './helpers/zip.mjs';

const SECRET = 'the secret of the group for this test';
const TREE = '.beeson-file-tree';
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 20" width="40" height="20"><rect width="40" height="20" fill="teal"/></svg>';
const row = (path) => `${TREE} .row[data-path="${path}"]`;
const has = (selector) => `!!document.querySelector(${JSON.stringify(selector)})`;
const SWITCH = (label) => `[...document.querySelectorAll('.beeson-session-switch button')].find((b) => b.textContent === '${label}')`;
const PATHS = `[...document.querySelectorAll('${TREE} .row')].map((r) => r.dataset.path)`;
const MENU = `[...document.querySelectorAll('.beeson-edit-menu [role=menuitem]')].map((b) => b.textContent.trim())`;
const NOTE = `document.querySelector('${TREE} .note')?.textContent`;
const PLACES = `['.beeson-edit-nav', '.beeson-session-switch', '.beeson-edit-canvas', '.reveal .slides', '.beeson-edit-bottom'].map((s) => { const r = document.querySelector(s).getBoundingClientRect(); return [s, r.x, r.y, r.width, r.height].join(' '); })`;

async function served(t, options) {
  const server = await talk(t, options);
  const at = (path) => join(server.talk, ...path.split('/'));
  const put = (path, bytes = path) => {
    mkdirSync(join(at(path), '..'), { recursive: true });
    writeFileSync(at(path), bytes);
  };
  put('figures/logo.svg', SVG);
  put('figures/old/plot.svg', SVG);
  put('data/orbits.csv', 'x,y\n1,2\n');
  put('preamble.tex', '\\newcommand{\\LL}[1]{L_{#1}}\n');
  return { ...server, at, put, has: (path) => existsSync(at(path)) };
}

async function showFiles(page) {
  await page.evaluate(`${SWITCH('Files')}.click()`);
  await page.waitFor(has(row('index.html')), 10_000);
}

async function pick(page, path, label) {
  await page.evaluate(`document.querySelector(${JSON.stringify(`${row(path)} .more`)}).click()`);
  await page.waitFor(`${MENU}.length > 0`, 5000);
  if (!label) return page.evaluate(MENU);
  await page.evaluate(`[...document.querySelectorAll('.beeson-edit-menu [role=menuitem]')].find((b) => b.textContent.trim() === '${label}').click()`);
}

async function dropOn(page, at, paths) {
  const data = { items: [], files: paths, dragOperationsMask: 1 };
  for (const type of ['dragEnter', 'dragOver', 'drop']) await page.send('Input.dispatchDragEvent', { type, x: at.x, y: at.y, data });
}

test('the host manages the files of the talk in the editor, and the deck and the other parts stay in place', { timeout: 180_000 }, async (t) => {
  const server = await served(t);
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const page = await open(browser, sessionUrl(server.edit));
  const before = await page.evaluate(PLACES);
  await showFiles(page);
  assert.deepEqual(await page.evaluate(PLACES), before);
  assert.deepEqual(await page.evaluate(PATHS), ['figures', 'videos', 'tikz', 'data', 'src', 'index.html', 'preamble.tex']);
  assert.deepEqual(
    await page.evaluate(`(() => { const n = document.querySelector('.beeson-edit-nav'); const a = n.getBoundingClientRect(); const s = document.querySelector('.beeson-session-switch').getBoundingClientRect(); const r = document.querySelector('${TREE}').getBoundingClientRect(); return [r.x - a.x - n.clientLeft, r.y - s.bottom, r.width - n.clientWidth, r.bottom - a.bottom].map(Math.round); })()`),
    [0, 0, 0, 0],
  );

  await click(page, row('figures'));
  await page.waitFor(has(row('figures/logo.svg')), 5000);
  assert.deepEqual(await pick(page, 'figures/logo.svg'), ['Insert on Slide', 'Download', 'Rename', 'Delete']);
  await press(page, 'Escape');
  await page.waitFor(`!document.querySelector('.beeson-edit-menu')`, 5000);
  const more = await center(page, `${row('figures')} .more`);
  await click(page, more);
  await page.waitFor(`${MENU}.join() === 'New file,New folder,Download as zip'`, 5000);
  await click(page, more);
  await page.waitFor(`!document.querySelector('.beeson-edit-menu')`, 5000);

  await pick(page, 'figures', 'New folder');
  await page.waitFor(`document.activeElement.matches('${TREE} .name-field')`, 5000);
  await typeKeys(page, 'logos');
  await press(page, 'Enter');
  await page.waitFor(has(row('figures/logos')), 5000);
  assert.ok(server.has('figures/logos'));
  await page.waitFor(`document.activeElement.dataset.path === 'figures/logos'`, 5000);

  await pick(page, 'videos', 'New file');
  await page.waitFor(`document.activeElement.matches('${TREE} .name-field')`, 5000);
  await press(page, 'Enter');
  await page.waitFor(`${NOTE} === 'Type a name'`, 5000);
  await pick(page, 'videos', 'New file');
  await page.waitFor(`document.activeElement.matches('${TREE} .name-field')`, 5000);
  await typeKeys(page, 'second.mp4');
  await press(page, 'Enter');
  await page.waitFor(`document.activeElement.dataset.path === 'videos/second.mp4'`, 5000);
  await page.waitFor(`${NOTE} === undefined`, 5000);

  const from = await center(page, row('figures/logo.svg'));
  const to = await center(page, row('figures/logos'));
  await drag(page, from, { dx: to.x - from.x, dy: to.y - from.y, hold: true });
  assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('${TREE} .over')].map((r) => r.dataset.path)`), ['figures/logos']);
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...to, button: 'left', clickCount: 1 });
  await page.waitFor(has(row('figures/logos/logo.svg')), 5000);
  assert.ok(server.has('figures/logos/logo.svg') && !server.has('figures/logo.svg'));

  await page.evaluate(`document.querySelector('${row('figures/logos/logo.svg')}').focus()`);
  await press(page, 'F2');
  await page.waitFor(`document.activeElement.matches('${TREE} .name-field')`, 5000);
  assert.equal(await page.evaluate('document.activeElement.value.slice(document.activeElement.selectionStart, document.activeElement.selectionEnd)'), 'logo');
  await typeKeys(page, 'princeton');
  await press(page, 'Enter');
  await page.waitFor(has(row('figures/logos/princeton.svg')), 5000);
  await page.waitFor(`document.activeElement.dataset.path === 'figures/logos/princeton.svg'`, 5000);
  assert.ok(server.has('figures/logos/princeton.svg'));

  const desk = join(server.root, 'desk');
  mkdirSync(desk);
  for (const name of ['halo.svg', 'notes.zip', 'run.py']) writeFileSync(join(desk, name), name.endsWith('.svg') ? SVG : name);
  const blank = await page.evaluate(`(() => { const r = document.querySelector('${TREE} .rows').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.bottom - 6 }; })()`);
  await dropOn(page, blank, [join(desk, 'notes.zip')]);
  await page.waitFor(`${NOTE} === 'Choose a folder for notes.zip'`, 5000);
  await dropOn(page, blank, [join(desk, 'halo.svg')]);
  await page.waitFor(`${NOTE} === 'Uploaded figures/halo.svg'`, 5000);
  await dropOn(page, await center(page, row('src')), [join(desk, 'run.py')]);
  await page.waitFor(has(row('src/run.py')), 5000);
  assert.equal(readFileSync(server.at('figures/halo.svg'), 'utf8'), SVG);
  assert.equal(await page.evaluate(`document.querySelectorAll('.reveal .slides img').length`), 0);

  await page.evaluate(`window.confirm = (text) => (window.__asked = text, true)`);
  await page.evaluate(`document.querySelector('${row('src/run.py')}').focus()`);
  await press(page, 'Delete');
  await page.waitFor(`!${has(row('src/run.py'))}`, 5000);
  assert.equal(await page.evaluate('window.__asked'), 'Delete src/run.py?');
  assert.ok(!server.has('src/run.py'));
  assert.ok(await page.evaluate(`document.activeElement.matches('${TREE} .row')`), 'the next row has the focus after a delete');
  await pick(page, 'figures/old', 'Delete');
  await page.waitFor(`!${has(row('figures/old'))}`, 5000);
  assert.ok(!server.has('figures/old'));

  assert.equal(readFileSync(server.file, 'utf8'), TALK, 'the deck is changed by the File Tree');
  await pick(page, 'figures/halo.svg', 'Insert on Slide');
  await page.waitFor(`document.querySelectorAll('.reveal .slides img[src="figures/halo.svg"]').length === 1`, 10_000);
  await until(() => server.read().includes('figures/halo.svg'), 'the deck to name the inserted figure');
  assert.equal(server.read().replace(/\n *<figure[^>]*>\s*<img[^>]*figures\/halo\.svg[^>]*>\s*<\/figure>/, ''), TALK);

  const slide = await center(page, '.reveal .slides > section.present');
  const image = await center(page, row('figures/logos/princeton.svg'));
  await drag(page, image, { dx: slide.x - image.x, dy: slide.y + 150 - image.y, hold: true });
  await page.waitFor(`document.querySelector('.beeson-drop:not([hidden])')?.textContent === 'Add Image'`, 5000);
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: slide.x, y: slide.y + 150, button: 'left', clickCount: 1 });
  await page.waitFor(`document.querySelectorAll('.reveal .slides img[src="figures/logos/princeton.svg"]').length === 1`, 10_000);

  server.put('data/late.csv', 'x\n');
  await page.evaluate(`document.querySelector('${row('data')}').click(); window.dispatchEvent(new Event('focus'))`);
  await page.waitFor(has(row('data/late.csv')), 5000);

  for (const value of ['dark', 'light']) {
    await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value }] });
    await dropOn(page, blank, [join(desk, 'notes.zip')]);
    await page.waitFor(has(`${TREE} .note.error`), 5000);
    const [ink, ground] = await page.evaluate(`(() => { const s = getComputedStyle(document.querySelector('${TREE} .note.error')); return [s.color, s.backgroundColor]; })()`);
    assert.ok(contrast(ink, ground) >= 4.5, `the error note in the ${value} theme`);
  }

  await page.evaluate(`${SWITCH('Slides')}.click()`);
  await page.waitFor(`!${has(TREE)}`, 5000);
  assert.deepEqual(await page.evaluate(PLACES), before);
  clean(page);
});

test('a renamed file stays on its slide on each open page and after a reload, and one Undo and one Redo rename it back and again', { timeout: 120_000 }, async (t) => {
  const server = await served(t);
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const page = await open(browser, sessionUrl(server.edit));
  await showFiles(page);
  const desk = join(server.root, 'orbit.svg');
  writeFileSync(desk, SVG);
  await dropOn(page, await center(page, '.reveal .slides > section.present'), [desk]);
  await until(() => server.read().includes('src="figures/orbit.svg"'), 'the deck to name the figure');
  const deck = server.read();
  const other = await open(browser, sessionUrl(server.edit), { name: 'Bob' });
  const shown = (name) => `(() => { const i = document.querySelector('.reveal .slides img[src^="figures/${name}.svg"]'); return !!i && i.complete && i.naturalWidth === 40; })()`;
  await other.waitFor(shown('orbit'), 10_000);

  await front(page);
  await page.evaluate(`window.dispatchEvent(new Event('focus'))`);
  await click(page, row('figures'));
  await page.waitFor(has(row('figures/orbit.svg')), 5000);
  await page.evaluate(`document.querySelector('${row('figures/orbit.svg')}').focus()`);
  await press(page, 'F2');
  await page.waitFor(`document.activeElement.matches('${TREE} .name-field')`, 5000);
  await typeKeys(page, 'halo');
  await press(page, 'Enter');
  for (const [name, gone, key] of [['halo', 'orbit', 'Mod+Z'], ['orbit', 'halo', 'Mod+Shift+Z'], ['halo', 'orbit', null]]) {
    await until(() => server.read() === deck.replaceAll('figures/orbit.svg', `figures/${name}.svg`), `the deck to name ${name}.svg`);
    assert.deepEqual([server.has(`figures/${name}.svg`), server.has(`figures/${gone}.svg`)], [true, false]);
    for (const p of [other, page]) {
      await front(p);
      await p.waitFor(shown(name), 10_000);
    }
    await page.waitFor(`${has(row(`figures/${name}.svg`))} && !${has(row(`figures/${gone}.svg`))}`, 5000);
    if (key) await press(page, key);
  }
  assert.equal(await loads(other), 1);
  await page.goto(sessionUrl(server.edit));
  await page.waitFor(shown('halo'), 20_000);
  clean(page);
  clean(other);
});

test('on a phone the files are a sheet over the editor, moved by a long press', { timeout: 120_000 }, async (t) => {
  const server = await served(t);
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const page = await open(browser, sessionUrl(server.edit), { width: 390, height: 844, mobile: true });
  await page.evaluate(`window.BeesonEditor.exec('app.files')`);
  await page.waitFor(has(`${TREE}.sheet .row`), 10_000);
  assert.deepEqual(await page.evaluate(`(() => { const r = document.querySelector('${TREE}').getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; })()`), [0, 0, 390, 844]);
  assert.ok(await page.evaluate(`!!document.elementFromPoint(200, 20).closest('${TREE}')`), 'the sheet is over the title bar');
  await page.evaluate(`document.querySelector('${row('figures')}').click()`);
  await page.waitFor(has(row('figures/logo.svg')), 5000);
  const held = await center(page, row('figures/logo.svg'));
  const onto = await center(page, row('data'));
  const touch = (type, at) => page.send('Input.dispatchTouchEvent', { type, touchPoints: at ? [at] : [] });
  await touch('touchStart', held);
  await new Promise((done) => setTimeout(done, 700));
  for (let i = 1; i <= 5; i++) await touch('touchMove', { x: held.x, y: held.y + ((onto.y - held.y) * i) / 5 });
  await page.waitFor(`document.querySelector('${row('data')}').classList.contains('over')`, 5000);
  await touch('touchEnd');
  await until(() => server.has('data/logo.svg'), 'a long press and a drag to move logo.svg into data');
  await pick(page, 'figures/old', 'Rename');
  await page.waitFor(`document.activeElement.matches('${TREE} .name-field')`, 5000);
  assert.ok(await page.evaluate(`parseFloat(getComputedStyle(document.activeElement).fontSize) >= 16`), 'Safari zooms into a field with a smaller font');
  await page.evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  await page.evaluate(`document.querySelector('${TREE} header button').click()`);
  await page.waitFor(`!${has(TREE)}`, 5000);
  assert.equal(readFileSync(server.file, 'utf8'), TALK);
  clean(page);
});

test('a guest lists, downloads, and inserts the files of the talk, and changes none of them', { timeout: 120_000 }, async (t) => {
  const relay = await startRelay({ host: '127.0.0.1', secret: SECRET });
  t.after(() => relay.close());
  const server = await served(t, { args: ['--relay', relay.url], env: { TYCHO_TALK_RELAY_SECRET: SECRET } });
  await until(async () => (await fetch(`${relay.url}/${server.edit.key}/index.html`)).status === 200, 'the edit command to register with the relay');
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const page = await open(browser, `${relay.url}/${server.edit.key}/index.html?edit&session`, { name: 'Bob', script: `HTMLAnchorElement.prototype.click = function () { if (this.download) (window.__saved ??= []).push([this.download, this.href]); };` });
  await showFiles(page);
  assert.equal(await page.evaluate(has(`${TREE} .tools`)), false);
  await page.evaluate(`document.querySelector('${row('figures')}').click()`);
  await page.waitFor(has(row('figures/logo.svg')), 5000);
  assert.deepEqual(await pick(page, 'figures/logo.svg'), ['Insert on Slide', 'Download']);
  await pick(page, 'figures', 'Download as zip');
  await page.waitFor(`${NOTE} === 'Downloaded figures.zip'`, 20_000);
  const bytes = await page.evaluate(`fetch(window.__saved[0][1]).then((r) => r.arrayBuffer()).then((b) => [...new Uint8Array(b)])`);
  assert.deepEqual(entries(Buffer.from(bytes)).map((e) => e.name).sort(), ['figures/logo.svg', 'figures/old/plot.svg']);
  await dropOn(page, await center(page, row('data')), [server.at('preamble.tex')]);
  await page.evaluate(`document.querySelector('${row('figures/logo.svg')}').focus()`);
  await press(page, 'F2');
  await press(page, 'Delete');
  assert.equal(await page.evaluate(has(`${TREE} .name-field`)), false);
  assert.ok(server.has('figures/logo.svg') && !server.has('data/preamble.tex'));
  await pick(page, 'figures/logo.svg', 'Insert on Slide');
  await until(() => server.read().includes('src="figures/logo.svg"'), 'the figure of a guest to reach the deck of the host');
  clean(page);
});
