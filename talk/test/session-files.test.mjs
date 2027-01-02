import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { startRelay } from '../scripts/relay.mjs';
import { C, clean, loads, open, sessionUrl, TALK, talk } from './helpers/client.mjs';
import { center, click, contrast, drag, press, typeKeys } from './helpers/editor.mjs';
import { front } from './helpers/apply.mjs';
import { asksTwice } from './helpers/second-click.mjs';
import { guestKey, stopEdit, until } from './helpers/session.mjs';
import { entries } from './helpers/zip.mjs';

const SECRET = 'the secret of the group for this test';
const TREE = '.beeson-file-tree';
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 20" width="40" height="20"><rect width="40" height="20" fill="teal"/></svg>';
const row = (path) => `${TREE} .row[data-path="${path}"]`;
const has = (selector) => `!!document.querySelector(${JSON.stringify(selector)})`;
const SWITCH = (label) => `[...document.querySelectorAll('.beeson-session-switch button')].find((b) => b.textContent === '${label}')`;
const PATHS = `[...document.querySelectorAll('${TREE} .row')].map((r) => r.dataset.path)`;
const MENU = `[...document.querySelectorAll('.beeson-edit-menu [role=menuitem]')].map((b) => b.textContent.trim())`;
const ON_SLIDES = `[...document.querySelectorAll('.reveal .slides img')].map((img) => img.getAttribute('src').split('?')[0])`;
const NOTE = `document.querySelector('${TREE} .note')?.textContent`;
const THUMB_IS_TEAL = `(() => { const pic = document.querySelector('.beeson-edit-nav .row .pic:not([data-due])'), image = pic?.shadowRoot.querySelector('.beeson-picture'); if (!image) return false; const pen = Object.assign(document.createElement('canvas'), { width: image.naturalWidth, height: image.naturalHeight }).getContext('2d'); pen.drawImage(image, 0, 0); const { data } = pen.getImageData(0, 0, image.naturalWidth, image.naturalHeight); return data.some((v, i) => i % 4 === 0 && v < 4 && Math.abs(data[i + 1] - 128) < 4 && Math.abs(data[i + 2] - 128) < 4); })()`;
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

async function rename(page, path, to) {
  await front(page);
  await page.evaluate(`window.dispatchEvent(new Event('focus'))`);
  const folder = path.slice(0, path.lastIndexOf('/'));
  await page.waitFor(has(row(folder)), 5000);
  if (!(await page.evaluate(has(row(path))))) await click(page, row(folder));
  await page.waitFor(has(row(path)), 5000);
  await page.evaluate(`document.querySelector('${row(path)}').focus()`);
  await press(page, 'F2');
  await page.waitFor(`document.activeElement.matches('${TREE} .name-field')`, 5000);
  await typeKeys(page, to);
  await press(page, 'Enter');
  await page.waitFor(`!document.querySelector('${TREE} .name-field') && ${has(row(`${folder}/${to}${path.slice(path.lastIndexOf('.'))}`))}`, 10_000);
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

  assert.equal(readFileSync(server.file, 'utf8'), TALK, 'the deck is changed by the File Tree');
  await pick(page, 'figures/halo.svg', 'Insert on Slide');
  await page.waitFor(`${ON_SLIDES}.filter((path) => path === 'figures/halo.svg').length === 1`, 10_000);
  await until(() => server.read().includes('figures/halo.svg'), 'the deck to name the inserted figure');
  assert.equal(server.read().replace(/\n *<figure[^>]*>\s*<img[^>]*figures\/halo\.svg[^>]*>\s*<\/figure>/, ''), TALK);

  const slide = await center(page, '.reveal .slides > section.present');
  const image = await center(page, row('figures/logos/princeton.svg'));
  await drag(page, image, { dx: slide.x - image.x, dy: slide.y + 150 - image.y, hold: true });
  await page.waitFor(`document.querySelector('.beeson-drop:not([hidden])')?.textContent === 'Add Image'`, 5000);
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: slide.x, y: slide.y + 150, button: 'left', clickCount: 1 });
  await page.waitFor(`${ON_SLIDES}.filter((path) => path === 'figures/logos/princeton.svg').length === 1`, 10_000);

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

test('the message that a file is refused stays on the File Tree when an earlier action is finished, and the next action takes it away', { timeout: 120_000 }, async (t) => {
  const server = await served(t);
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const page = await open(browser, sessionUrl(server.edit));
  const desk = join(server.root, 'desk');
  mkdirSync(desk);
  for (const name of ['notes.zip', 'run.py']) writeFileSync(join(desk, name), name);
  await showFiles(page);
  await click(page, row('figures'));
  await page.waitFor(has(row('figures/logo.svg')), 5000);
  await page.evaluate(`(() => {
    const { fetch } = window;
    window.fetch = (...request) => {
      const list = new URL(request[0]?.url ?? request[0], location.href).pathname.endsWith('/files') && (request[1]?.method ?? 'GET') === 'GET';
      return list && window.holding ? new Promise((done) => (window.answer = () => done(fetch(...request)))) : fetch(...request);
    };
    return true;
  })()`);
  const earlier = {
    'figures/old/logo.svg': async () => {
      const from = await center(page, row('figures/logo.svg'));
      const to = await center(page, row('figures/old'));
      await drag(page, from, { dx: to.x - from.x, dy: to.y - from.y });
    },
    'src/run.py': async () => dropOn(page, await center(page, row('src')), [join(desk, 'run.py')]),
  };
  for (const [path, act] of Object.entries(earlier)) {
    await page.evaluate('window.answer = null, window.holding = true');
    await act();
    await page.waitFor('!!window.answer', 10_000);
    const blank = await page.evaluate(`(() => { const r = document.querySelector('${TREE} .rows').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.bottom - 6 }; })()`);
    await dropOn(page, blank, [join(desk, 'notes.zip')]);
    await page.waitFor(`${NOTE} === 'Choose a folder for notes.zip'`, 5000);
    await page.evaluate('window.holding = false, window.answer(), true');
    await page.waitFor(has(row(path)), 10_000);
    assert.equal(await page.evaluate(NOTE), 'Choose a folder for notes.zip', `after ${path} is in its folder`);
  }
  await pick(page, 'src', 'New folder');
  await page.waitFor(`document.activeElement.matches('${TREE} .name-field')`, 5000);
  await typeKeys(page, 'later');
  await press(page, 'Enter');
  await page.waitFor(has(row('src/later')), 10_000);
  assert.equal(await page.evaluate(NOTE), undefined);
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
  const shown = (name) => `(() => { const i = document.querySelector('.reveal .slides img:is([src^="figures/${name}.svg"], [src^="blob:"])'); return !!i && i.complete && i.naturalWidth === 40; })()`;
  await other.waitFor(shown('orbit'), 10_000);

  await rename(page, 'figures/orbit.svg', 'halo');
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
  await front(other);
  await other.waitFor(THUMB_IS_TEAL, 20_000);
  clean(page);
  clean(other);
});

test('a rename writes the new name into the head, the styles, and the scripts of each open page without a reload, and the earlier Undo entries of everybody stay', { timeout: 180_000 }, async (t) => {
  const deck = TALK.replace('</head>', '<link rel="stylesheet" href="src/look.css">\n<style id="head">.mark { background: url(figures/logo.svg); }</style>\n<script src="src/boot.js"></script>\n<script id="ran" type="application/json">{"logo": "figures/logo.svg"}</script>\n</head>')
    .replace('  <p>First slide</p>\n', '  <p>First slide</p>\n  <img id="pic" src="./figures/logo.svg" alt="logo" style="width: 40px">\n  <style id="own">.own { background: url("figures/logo.svg"); }</style>\n');
  const server = await served(t, { deck });
  server.put('src/look.css', '.mark { width: 7px; background: url(../figures/logo.svg); }\n');
  server.put('src/boot.js', 'window.__booted = (window.__booted ?? 0) + 1;\n');
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const ann = await open(browser, sessionUrl(server.edit));
  const bob = await open(browser, sessionUrl(server.edit), { name: 'Bob' });
  await showFiles(ann);
  const width = (page, px) => front(page).then(() => page.evaluate(`BeesonEditor.doc.setTag(document.querySelector('#pic'), { style: { width: '${px}px' } }, 'resize')`));
  const deckIs = (text, what) => until(() => server.read() === text, what).catch((e) => assert.equal(server.read(), text, e.message));
  const live = `[document.querySelector('#head').textContent, document.querySelector('#own').textContent, document.querySelector('#ran').textContent, document.querySelector('#pic').getAttribute('src'), document.querySelector('head > link[href^="src/"]').getAttribute('href'), document.querySelector('head > script[src^="src/"]').getAttribute('src')]`;
  const names = (figure, look, boot) => ['.mark { background: url(figures/' + figure + '.svg); }', '.own { background: url("figures/' + figure + '.svg"); }', '{"logo": "figures/' + figure + '.svg"}', './figures/' + figure + '.svg', 'src/' + look + '.css', 'src/' + boot + '.js'];
  const shows = async (...given) => {
    for (const page of [ann, bob]) {
      await front(page);
      await page.waitFor(`JSON.stringify(${live}) === ${JSON.stringify(JSON.stringify(names(...given)))}`, 10_000).catch(async (e) => assert.deepEqual(await page.evaluate(live), names(...given), e.message));
      assert.deepEqual(await page.evaluate(`window.__booted`), 1);
      assert.equal(await loads(page), 1);
    }
  };

  await width(bob, 60);
  await deckIs(deck.replace('width: 40px', 'width: 60px'), 'the size of Bob');
  await ann.waitFor(`document.querySelector('#pic').style.width === '60px'`, 5000);
  await front(bob);
  await bob.evaluate(`BeesonEditor.doc.setTag(document.querySelector('#pic'), { attrs: { src: 'figures/old/plot.svg' } }, 'replace')`);
  await bob.evaluate(`BeesonEditor.undo()`);
  await bob.evaluate(`BeesonEditor.doc.setTag(document.querySelector('#pic'), { attrs: { alt: 'the logo' } }, 'describe')`);
  const described = deck.replace('width: 40px', 'width: 60px').replace('alt="logo"', 'alt="the logo"');
  await deckIs(described, 'the text of Bob');
  await ann.waitFor(`document.querySelector('#pic').alt === 'the logo'`, 5000);
  await front(ann);
  await ann.evaluate(`BeesonEditor.doc.setTag(document.querySelector('.reveal .slides h2'), { style: { width: '300px' } }, 'resize')`);
  await ann.evaluate(`BeesonEditor.doc.setTag(document.querySelector('.reveal .slides h2'), { style: { width: '400px' } }, 'resize')`);
  const sized = described.replace('<h2>One', '<h2 style="width: 400px">One');
  await deckIs(sized, 'the sizes of Ann');

  await rename(ann, 'figures/logo.svg', 'halo');
  await deckIs(sized.replaceAll('figures/logo.svg', 'figures/halo.svg'), 'the deck to name halo.svg');
  await shows('halo', 'look', 'boot');
  await rename(ann, 'src/look.css', 'style');
  await rename(ann, 'src/boot.js', 'begin');
  await deckIs(sized.replaceAll('figures/logo.svg', 'figures/halo.svg').replace('src/look.css', 'src/style.css').replace('src/boot.js', 'src/begin.js'), 'the deck to name the files in src');
  await shows('halo', 'style', 'begin');
  await ann.waitFor(`document.querySelectorAll('head > link[href^="src/"]').length === 1`, 5000);

  await front(ann);
  for (let i = 0; i < 3; i++) await ann.evaluate(`BeesonEditor.undo()`);
  await deckIs(sized, 'the names from before the renames');
  await shows('logo', 'look', 'boot');
  await front(ann);
  for (let i = 0; i < 2; i++) await ann.evaluate(`BeesonEditor.undo()`);
  await deckIs(described, 'the heading from before the sizes of Ann');
  await front(bob);
  assert.equal(await bob.evaluate(`BeesonEditor.status().undo`), true);
  for (let i = 0; i < 2; i++) await bob.evaluate(`BeesonEditor.undo()`);
  await deckIs(deck, 'the deck from before all edits');
  await shows('logo', 'look', 'boot');
  clean(ann);
  clean(bob);
});

const QUESTION = 'dialog.beeson-edit-dialog[open]';
const ASKED = `(() => { const d = document.querySelector('${QUESTION}'); return d && [d.querySelector('h3').textContent, ...[...d.querySelectorAll('.row button')].map((b) => b.textContent), document.activeElement.textContent].join(' | '); })()`;
const question = (name) => `Replace "${name}"? | Cancel | Replace | Cancel`;
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

async function choose(page, paths) {
  const { result } = await page.send('Runtime.evaluate', { expression: `document.querySelector('${TREE} input[type=file]')` });
  await page.send('DOM.setFileInputFiles', { files: paths, objectId: result.objectId });
}

function desktop(server, files) {
  const desk = join(server.root, 'desk');
  mkdirSync(desk, { recursive: true });
  for (const [name, text] of Object.entries(files)) writeFileSync(join(desk, name), text);
  return (...names) => names.map((name) => join(desk, name));
}

test('a file is replaced only after the question, which is asked once for all names that exist, at 1440 and 390 px', { timeout: 180_000 }, async (t) => {
  const server = await served(t);
  const long = `${'orbit-of-the-halo-family-'.repeat(7)}a.csv`;
  const from = desktop(server, { 'orbits.csv': 'new', 'second.csv': 'new', 'third.csv': 'new', 'fourth.csv': 'new', [long]: 'new' });
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const text = (name) => readFileSync(server.at(`data/${name}`), 'utf8');
  for (const [name, size] of [['Ann', { width: 1440, height: 900 }], ['Ben', { width: 390, height: 844, mobile: true }]]) {
    for (const file of ['orbits.csv', 'second.csv', 'third.csv', long]) server.put(`data/${file}`, 'old');
    rmSync(server.at('data/fourth.csv'), { force: true });
    const page = await open(browser, sessionUrl(server.edit), { name, ...size });
    if (size.mobile) await page.evaluate(`window.BeesonEditor.exec('app.files')`);
    else await showFiles(page);
    await page.waitFor(has(row('data')), 10_000);
    if (!(await page.evaluate(has(row('data/orbits.csv'))))) await click(page, row('data'));
    await page.waitFor(has(row('data/third.csv')), 5000);
    const send = size.mobile ? (...names) => choose(page, from(...names)) : async (...names) => dropOn(page, await center(page, row('data')), from(...names));
    const button = (label) => page.evaluate(`(() => { const r = [...document.querySelectorAll('${QUESTION} .row button')].find((b) => b.textContent === '${label}').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    const asked = (file, what) => page.waitFor(`${ASKED} === ${JSON.stringify(question(file))}`, 5000).catch(async () => assert.equal(await page.evaluate(ASKED), question(file), what));
    const several = async (what) => {
      const all = 'Replace 3 files? | Cancel | Replace | Cancel';
      await page.waitFor(`${ASKED} === ${JSON.stringify(all)}`, 5000).catch(async () => assert.equal(await page.evaluate(ASKED), all, what));
      assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('${QUESTION} li')].map((e) => e.textContent)`), ['orbits.csv', 'second.csv', 'third.csv'], what);
    };
    const closed = () => page.waitFor(`!document.querySelector('${QUESTION}')`, 5000);
    const parts = `[...document.querySelectorAll('${TREE}, ${TREE} .tools button, ${TREE} .row, .beeson-edit-titlebar, .reveal .slides, .beeson-edit-bottom')].map((e) => { const r = e.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].join(' '); })`;

    await send('orbits.csv');
    await asked('orbits.csv', `one file at ${size.width} px`);
    await press(page, 'Escape');
    await closed();
    const before = await page.evaluate(parts);
    await send('orbits.csv');
    await asked('orbits.csv', 'after Escape');
    assert.deepEqual(await page.evaluate(parts), before, 'the other parts while the question is asked');
    await press(page, 'Enter');
    await closed();
    await send('orbits.csv');
    await asked('orbits.csv', 'after Return');
    await press(page, 'Tab');
    await page.waitFor(`document.activeElement.textContent === 'Replace'`, 5000);
    await pause(600);
    await press(page, 'Enter');
    await closed();
    assert.equal(await page.evaluate(NOTE), undefined, 'nothing is uploaded');
    assert.deepEqual(await page.evaluate(parts), before);
    assert.equal(text('orbits.csv'), 'old');

    await send('orbits.csv', 'second.csv', 'third.csv', 'fourth.csv');
    await several('several files');
    await click(page, await button('Cancel'));
    await closed();
    await page.waitFor(`${NOTE} === 'Uploaded data/fourth.csv' && ${has(row('data/fourth.csv'))}`, 10_000);
    assert.deepEqual(['orbits.csv', 'second.csv', 'third.csv', 'fourth.csv'].map(text), ['old', 'old', 'old', 'new']);
    await send('orbits.csv', 'second.csv', 'third.csv');
    await several('the same files again');
    await click(page, await button('Replace'), { count: 2 });
    await several('after a double click on Replace');
    assert.deepEqual(['orbits.csv', 'second.csv', 'third.csv'].map(text), ['old', 'old', 'old'], 'a file is written before the answer');
    await pause(600);
    await click(page, await button('Replace'));
    await closed();
    await page.waitFor(`${NOTE} === 'Uploaded 3 files'`, 10_000);
    assert.deepEqual(['orbits.csv', 'second.csv', 'third.csv'].map(text), ['new', 'new', 'new']);

    await send(long);
    await asked(long, 'a long name');
    assert.deepEqual(
      await page.evaluate(`(() => { const d = document.querySelector('${QUESTION}'); const r = d.getBoundingClientRect(); return [d.scrollWidth - d.clientWidth, r.left >= 0 && r.right <= innerWidth]; })()`),
      [0, true],
      'a long name is wrapped',
    );
    await press(page, 'Escape');
    await closed();
    assert.equal(text(long), 'old');
    clean(page);
    await page.close();
  }
});

test('a file that the File Tree does not list yet is not replaced, and the files of an upload that failed are listed', { timeout: 120_000 }, async (t) => {
  const server = await served(t);
  const from = desktop(server, { 'late.csv': 'new', 'one.csv': 'one', 'two.csv': 'two' });
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const page = await open(browser, sessionUrl(server.edit));
  await showFiles(page);
  const data = await center(page, row('data'));
  await front(page);
  server.put('data/late.csv', 'old');
  await dropOn(page, data, from('late.csv'));
  await page.waitFor(`${NOTE} === 'data/late.csv exists'`, 5000).catch(async () => assert.equal(await page.evaluate(NOTE), 'data/late.csv exists'));
  await page.waitFor(has(row('data')), 5000);
  assert.equal(readFileSync(server.at('data/late.csv'), 'utf8'), 'old');

  await page.evaluate(`(() => {
    const { fetch } = window;
    window.fetch = (...request) => {
      const path = new URL(request[0]?.url ?? request[0], location.href).pathname;
      return path.endsWith('/two.csv') ? Promise.resolve(new Response('{"error":"the disk is full"}', { status: 507 })) : fetch(...request);
    };
  })()`);
  await dropOn(page, data, from('one.csv', 'two.csv'));
  await page.waitFor(`${NOTE} === 'the disk is full' && ${has(row('data/one.csv'))}`, 5000).catch(async () => assert.deepEqual(await page.evaluate(`[${NOTE}, ${PATHS}]`), ['the disk is full', 'with data/one.csv']));
  assert.ok(await page.evaluate(`document.querySelector('${TREE} .note').classList.contains('error')`));
  assert.equal(readFileSync(server.at('data/one.csv'), 'utf8'), 'one');
  assert.equal(server.has('data/two.csv'), false);
  clean(page, [/status of 409/]);
});

test('what one person deleted or replaced comes back under the name that another person gave the file since', { timeout: 120_000 }, async (t) => {
  const deck = TALK.replace('  <p>First slide</p>\n', '  <p>First slide</p>\n  <img id="pic" src="figures/logo.svg" alt="">\n  <img id="other" src="figures/old/plot.svg" alt="">\n');
  const server = await served(t, { deck });
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const ann = await open(browser, sessionUrl(server.edit));
  const bob = await open(browser, sessionUrl(server.edit), { name: 'Bob' });
  await showFiles(ann);
  await front(bob);
  await bob.evaluate(`BeesonEditor.doc.setTag(document.querySelector('#other'), { attrs: { src: 'figures/logo.svg' } }, 'replace')`);
  await bob.evaluate(`BeesonEditor.doc.setTag(document.querySelector('#other'), { attrs: { src: 'figures/old/plot.svg' } }, 'replace')`);
  await bob.evaluate(`BeesonEditor.doc.remove(document.querySelector('#pic'))`);
  await until(() => !server.read().includes('figures/logo.svg'), 'the deck without the picture');
  await bob.waitFor(`${C}.acked()`, 5000);
  const before = await bob.evaluate(`${C}.since`);
  await rename(ann, 'figures/logo.svg', 'halo');
  await until(() => server.has('figures/halo.svg'), 'the new name');
  await front(bob);
  await bob.waitFor(`${C}.since !== ${JSON.stringify(before)} && ${C}.sync.version === ${C}.since && !${C}.driving`, 5000);
  await bob.evaluate(`BeesonEditor.undo()`);
  const back = deck.replace('figures/logo.svg', 'figures/halo.svg');
  await until(() => server.read() === back, 'the picture under its new name').catch((e) => assert.equal(server.read(), back, e.message));
  await bob.waitFor(`document.querySelector('#pic').complete && document.querySelector('#pic').naturalWidth === 40`, 5000);
  await bob.evaluate(`BeesonEditor.undo()`);
  await until(() => server.read() === back.replace('figures/old/plot.svg', 'figures/halo.svg'), 'the replaced picture under its new name').catch((e) => assert.equal(server.read(), back, e.message));
  assert.deepEqual([await loads(ann), await loads(bob)], [1, 1]);
  clean(ann);
  clean(bob);
});

test('two pictures that swap their names keep their places on each open page, also with Undo and Redo pressed fast', { timeout: 120_000 }, async (t) => {
  const deck = TALK.replace('  <p>First slide</p>\n', '  <p>First slide</p>\n  <img id="pic" src="figures/logo.svg" alt="">\n  <img id="other" src="figures/mark.svg" alt="">\n');
  const server = await served(t, { deck });
  server.put('figures/mark.svg', SVG.replace('width="40" height="20"', 'width="22" height="11"'));
  await stopEdit(server.edit);
  const edit = await server.start();
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const ann = await open(browser, sessionUrl(edit));
  const bob = await open(browser, sessionUrl(edit), { name: 'Bob' });
  const swapped = deck.replace('logo.svg', 'free.svg').replace('mark.svg', 'logo.svg').replace('free.svg', 'mark.svg');
  const drawn = `['#pic', '#other'].map((id) => { const i = document.querySelector(id); return i.complete && i.naturalWidth; })`;
  const is = async (text, widths, what) => {
    await until(() => server.read() === text, what).catch((e) => assert.equal(server.read(), text, e.message));
    for (const page of [ann, bob]) {
      await front(page);
      await page.waitFor(`JSON.stringify(${drawn}) === '${JSON.stringify(widths)}'`, 10_000).catch(async (e) => assert.deepEqual(await page.evaluate(drawn), widths, `${what}: ${e.message}`));
    }
  };
  const fast = async (way, n) => {
    await front(ann);
    await ann.evaluate(`Promise.all(Array.from({ length: ${n} }, () => BeesonEditor.${way}()))`);
  };

  await showFiles(ann);
  await is(deck, [40, 22], 'the deck');
  await ann.evaluate(`BeesonEditor.doc.setTag(document.querySelector('#pic'), { attrs: { src: 'figures/mark.svg' } }, 'replace')`);
  await ann.evaluate(`BeesonEditor.doc.setTag(document.querySelector('#other'), { attrs: { src: 'figures/logo.svg' } }, 'replace')`);
  await is(swapped, [22, 40], 'the pictures replaced by each other');
  await rename(ann, 'figures/mark.svg', 'free');
  await rename(ann, 'figures/logo.svg', 'mark');
  await rename(ann, 'figures/free.svg', 'logo');
  await is(deck, [22, 40], 'the names swapped');
  await fast('undo', 3);
  await is(swapped, [22, 40], 'the names from before the swap');
  await fast('undo', 2);
  await is(deck, [40, 22], 'the deck from before all edits');
  await fast('redo', 5);
  await is(deck, [22, 40], 'the names swapped again');
  assert.ok(!server.has('figures/free.svg'));
  await fast('undo', 5);
  await is(deck, [40, 22], 'the deck from before all edits again');
  assert.deepEqual([await loads(ann), await loads(bob)], [1, 1]);
  for (const page of [ann, bob]) assert.deepEqual(page.errors.filter((e) => !/404 \(Not Found\) \S+\/figures\/(logo|mark|free)\.svg/.test(e)), []);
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

test('a file and a folder are deleted by the second button of the red entry, and the Delete key opens it with both buttons', { timeout: 180_000 }, async (t) => {
  const server = await served(t);
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  for (const [name, size, kept] of [['Ann', { width: 1440, height: 900 }, 'figures/logo.svg'], ['Ben', { width: 390, height: 844, mobile: true }, 'figures/old']]) {
    const page = await open(browser, sessionUrl(server.edit), { name, ...size });
    await page.evaluate(`window.confirm = () => (window.__asked = true)`);
    await showFiles(page);
    await click(page, row('figures'));
    await page.waitFor(has(row(kept)), 5000);
    await click(page, row('figures/old'));
    await page.waitFor(has(row('figures/old/plot.svg')), 5000);
    await asksTwice(page, {
      label: 'Delete',
      touch: !!size.mobile,
      open: async () => click(page, `${row(kept)} .more`),
      others: `${TREE}, ${TREE} .row, .beeson-edit-titlebar, .reveal .slides, .beeson-edit-bottom`,
      kept: () => server.has(kept),
    });
    await page.waitFor(`!${has(row(kept))} && document.activeElement.matches('${TREE} .row')`, 5000);

    server.put('src/run.py');
    await page.evaluate(`window.dispatchEvent(new Event('focus'))`);
    await page.waitFor(has(row('src')), 5000);
    if (!(await page.evaluate(has(row('src/run.py'))))) await click(page, row('src'));
    await page.waitFor(has(row('src/run.py')), 5000);
    const inRow = (focused) => `document.querySelector('.beeson-edit-menu .hi')?.textContent === ${focused}`;
    const shut = `!document.querySelector('.beeson-edit-menu')`;
    await page.evaluate(`document.querySelector('${row('src/run.py')}').focus()`);
    await press(page, 'Delete');
    await page.waitFor(inRow(`'Cancel'`), 5000);
    await press(page, 'Enter');
    await page.waitFor(inRow(`'Delete'`), 5000);
    await press(page, 'Escape');
    await page.waitFor(`${shut} && document.activeElement.matches('${row('src/run.py')}')`, 5000);
    await press(page, 'Delete');
    await page.waitFor(inRow(`'Cancel'`), 5000);
    assert.ok(server.has('src/run.py'));
    for (const key of ['ArrowRight', 'Enter']) await press(page, key);
    await page.waitFor(`${shut} && !${has(row('src/run.py'))} && document.activeElement.matches('${TREE} .row')`, 5000);
    assert.ok(!server.has('src/run.py'));
    assert.equal(await page.evaluate('window.__asked'), undefined, 'the browser asks');
    clean(page);
    await page.close();
  }
});

test('a guest lists, downloads, and inserts the files of the talk, and changes none of them', { timeout: 120_000 }, async (t) => {
  const relay = await startRelay({ host: '127.0.0.1', secret: SECRET });
  t.after(() => relay.close());
  const server = await served(t, { args: ['--relay', relay.url], env: { TYCHO_TALK_RELAY_SECRET: SECRET } });
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const page = await open(browser, `${relay.url}/${await guestKey(server.edit)}/index.html?edit&session`, { name: 'Bob', script: `HTMLAnchorElement.prototype.click = function () { if (this.download) (window.__saved ??= []).push([this.download, this.href]); };` });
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
