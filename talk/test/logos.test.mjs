import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { singleOf } from '../src/edit/single.ts';
import { deckSettled, deckUrl, launch } from '../scripts/chrome.mjs';
import { open, sessionUrl, talk, TALK, TEXT } from './helpers/client.mjs';
import { center, click, editorPage, frames, press, render, state } from './helpers/editor.mjs';
import { until } from './helpers/session.mjs';

const js = (v) => JSON.stringify(v);
const PAGE = 'test/pages/logos.html';
const FILE = 'figures/logos/mark.png';

let browser;
before(async () => {
  browser = await launch({ offline: false });
});
after(() => browser?.close());

const imageOf = (section, pseudo) => `(() => { const s = getComputedStyle(document.querySelector(${js(section)}), ${js(pseudo)}); return s.content === 'none' || s.backgroundImage === 'none' ? null : s.backgroundImage.replace(/^.*\\/(?=[^/]+\\/[^/]+$)|["')]+$/g, '').replace(/[?].*$/, ''); })()`;
const LOGO = imageOf('.reveal .slides > section:not(.title):not(.closing)', '::after');
const LOCKUP = imageOf('.reveal .slides > section.title', '::before');
const QR = `!!document.querySelector('.qr > .qr-logo')`;
const PLACES = `[...document.querySelectorAll('.reveal .slides > section > *, .reveal .slides > section .title-text > *')].map((el) => [el.offsetLeft, el.offsetTop, el.offsetWidth, el.offsetHeight])`;
const DIALOG = `document.querySelector('dialog.beeson-edit-logos')`;

async function show(t, body) {
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.goto(deckUrl(PAGE, 'still'));
  await page.waitFor(deckSettled);
  const places = await page.evaluate(PLACES);
  await page.evaluate(`(() => { ${body} })()`);
  return { page, places };
}

test('a deck without a choice shows both logos, and each class hides one of them', { timeout: 60_000 }, async (t) => {
  const { page } = await show(t, '');
  assert.deepEqual([await page.evaluate(LOGO), await page.evaluate(LOCKUP), await page.evaluate(QR)], ['brand/logo.png', 'brand/lockup-dark.png', true]);
  await page.evaluate(`document.documentElement.dataset.theme = 'light'`);
  assert.equal(await page.evaluate(LOCKUP), 'brand/lockup-light.png');
  await page.evaluate(`document.body.classList.add('no-logo')`);
  await page.waitFor(`!(${QR})`);
  assert.deepEqual([await page.evaluate(LOGO), await page.evaluate(LOCKUP)], [null, 'brand/lockup-light.png']);
  await page.evaluate(`document.body.className = 'no-lockup'`);
  await page.waitFor(QR);
  assert.deepEqual([await page.evaluate(LOGO), await page.evaluate(LOCKUP)], ['brand/logo.png', null]);
  assert.deepEqual(page.errors, []);
});

test('an image of the talk is shown in both modes in place of each logo, and the parts of the slides stay in place', { timeout: 60_000 }, async (t) => {
  const { page, places } = await show(t, `document.body.dataset.logo = '../../figures/figure-dark.png'; document.body.dataset.lockup = '../../figures/figure-light.png'`);
  await page.waitFor(`${LOGO} === 'figures/figure-dark.png'`);
  for (const theme of ['dark', 'light']) {
    await page.evaluate(`document.documentElement.dataset.theme = ${js(theme)}`);
    assert.deepEqual([await page.evaluate(LOGO), await page.evaluate(LOCKUP), await page.evaluate(QR)], ['figures/figure-dark.png', 'figures/figure-light.png', true]);
  }
  assert.deepEqual(await page.evaluate(PLACES), places);
  assert.deepEqual(page.errors, []);
});

test('a logo whose file is deleted leaves empty space, and the QR code is drawn whole', { timeout: 60_000 }, async (t) => {
  const { page, places } = await show(t, `document.body.dataset.logo = 'gone.png'; document.body.dataset.lockup = 'gone.png'`);
  await page.waitFor(`${LOGO} === null && ${LOCKUP} === null && !(${QR}) && !!document.querySelector('.qr > svg')`);
  assert.deepEqual(await page.evaluate(PLACES), places);
});

const choose = (page, name, value) => page.evaluate(`(() => { const s = ${DIALOG}.querySelector('select[name=${name}]'); s.value = ${js(value)}; s.dispatchEvent(new Event('change', { bubbles: true })); return s.value; })()`);
const openDialog = async (page) => {
  await page.evaluate(`void window.BeesonEditor.exec('file.logos')`);
  await page.waitFor(`${DIALOG}?.open`);
};
const give = (page, name, file, type) =>
  page.evaluate(
    `(async () => { ${DIALOG}.querySelector('select[name=${name}] + button').click(); await new Promise((d) => setTimeout(d)); const i = document.querySelector('.beeson-media-input'); const d = new DataTransfer(); d.items.add(new File(['x'], ${js(file)}, { type: ${js(type)} })); i.files = d.files; i.dispatchEvent(new Event('change')); })()`,
  );
const still = (page) => page.evaluate(`Promise.all(${DIALOG}.getAnimations().map((a) => a.finished)).then(() => true)`);

test('Logos… writes only the start tag of the body, for each logo on its own, and is undone', { timeout: 120_000 }, async (t) => {
  const page = await editorPage(browser);
  t.after(() => page.close());
  assert.match(page.source, /<body>/);
  const places = await page.evaluate(PLACES);
  const tagged = (tag) => page.source.replace('<body>', tag);
  const reads = async (tag) => {
    await page.waitFor(`window.BeesonEditor.render().includes(${js(tag)})`);
    assert.equal(await render(page), tagged(tag));
  };
  await openDialog(page);
  assert.deepEqual(await page.evaluate(`[...${DIALOG}.querySelectorAll('select')].map((s) => [s.name, s.value, s.options[0].text, s.options[1].text])`), [['lockup', ':default', 'Princeton Engineering', 'None'], ['logo', ':default', 'Beeson Group', 'None']]);
  await choose(page, 'logo', ':none');
  await reads('<body class="no-logo">');
  assert.deepEqual([await page.evaluate(LOGO), await page.evaluate(LOCKUP)], [null, 'brand/lockup-dark.png']);
  await choose(page, 'lockup', 'figures/figure-light.png');
  await reads('<body class="no-logo" data-lockup="figures/figure-light.png">');
  assert.equal(await page.evaluate(LOCKUP), 'figures/figure-light.png');
  await choose(page, 'logo', ':default');
  await reads('<body data-lockup="figures/figure-light.png">');
  await page.evaluate(`${DIALOG}.querySelector('.row button').click()`);
  assert.deepEqual(await page.evaluate(PLACES), places);
  for (let i = 0; i < 3; i++) await page.evaluate('window.BeesonEditor.undo()');
  assert.equal(await render(page), page.source);
  assert.deepEqual([await page.evaluate(LOGO), await page.evaluate(LOCKUP)], ['brand/logo.png', 'brand/lockup-dark.png']);
  await page.evaluate('window.BeesonEditor.redo()');
  assert.equal(await render(page), tagged('<body class="no-logo">'));
  assert.deepEqual(page.errors, []);
});

test('the thumbnails of the editor show the logos of the talk', { timeout: 120_000 }, async (t) => {
  const page = await editorPage(browser, { deck: PAGE });
  t.after(() => page.close());
  await page.evaluate(`document.documentElement.classList.contains('beeson-nav') || window.BeesonEditor.exec('view.navigator')`);
  const shown = (section, pseudo) => `[...document.querySelectorAll('.beeson-edit-nav .row *')].map((el) => el.shadowRoot?.querySelector(${js(section)})).filter(Boolean).map((el) => getComputedStyle(el, ${js(pseudo)})).map((s) => (s.content === 'none' ? 'none' : s.backgroundImage))[0]`;
  const logo = shown('section:not(.title)', '::after');
  await page.waitFor(`${logo}?.endsWith('brand/logo.png")')`);
  await page.evaluate(`window.BeesonEditor.doc.setTag(document.body, { attrs: { 'data-logo': '../../figures/figure-dark.png' } })`);
  await page.waitFor(`${logo}?.endsWith('figures/figure-dark.png")')`);
  assert.deepEqual(page.errors, []);
});

for (const width of [390, 1280]) {
  test(`the dialog Logos fits a window of ${width} px, and its parts stay in place when a logo is chosen`, { timeout: 120_000 }, async (t) => {
    const page = await editorPage(browser, { page: { width, height: 844, mobile: width < 600 } });
    t.after(() => page.close());
    assert.equal((await state(page, 'file.logos')).enabled, true);
    await openDialog(page);
    await still(page);
    const boxes = `[${DIALOG}, ...${DIALOG}.querySelectorAll('*:not(option, optgroup)')].map((el) => { const r = el.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom].map(Math.round); })`;
    const at = await page.evaluate(boxes);
    for (const [left, , right] of at) assert.ok(left >= 0 && right <= width, `${left} to ${right}`);
    for (const value of [':none', 'figures/figure-light.png', ':default']) {
      for (const name of ['logo', 'lockup']) await choose(page, name, value);
      await frames(page);
      assert.deepEqual(await page.evaluate(boxes), at, value);
    }
    const refusal = `${DIALOG}.querySelector('[role=alert]').textContent`;
    for (const [file, type] of [['notes.txt', 'text/plain'], ['broken.png', 'image/png']]) {
      await give(page, 'logo', file, type);
      await page.waitFor(`${refusal} === '${file} is not an image'`, 5000);
      assert.deepEqual(await page.evaluate(boxes), at, file);
      assert.equal(await render(page), page.source);
      await choose(page, 'lockup', ':default');
      await page.waitFor(`${refusal} === ''`, 5000);
    }
  });
}

const DECK = TALK.replace('<section>', '<section class="title">\n  <h1>Title</h1>\n</section>\n\n<section>');
const mark = (server) => join(server.talk, FILE);

test('in a session, a logo is uploaded into figures/logos/, shown to the others, and gone once its file is deleted', { timeout: 60_000 }, async (t) => {
  const server = await talk(t, { deck: DECK });
  const ann = await open(browser, sessionUrl(server.edit), { name: 'Ann' });
  const ben = await open(browser, sessionUrl(server.edit), { name: 'Ben' });
  t.after(() => Promise.all([ann.close(), ben.close()]));
  const source = join(server.root, 'mark.png');
  copyFileSync(resolve('figures/figure-dark.png'), source);
  await ann.send('Page.bringToFront');
  await ann.send('Page.setInterceptFileChooserDialog', { enabled: true });
  await openDialog(ann);
  await still(ann);
  const chooser = ann.next('Page.fileChooserOpened', 10_000);
  await click(ann, 'dialog.beeson-edit-logos select[name=logo] + button');
  await ann.send('DOM.setFileInputFiles', { files: [source], backendNodeId: (await chooser).backendNodeId });
  await until(() => /<body data-logo="figures\/logos\/mark[^"]*\.png">/.test(server.read()), 'the logo to be in the deck');
  const path = /data-logo="([^"]+)"/.exec(server.read())[1];
  assert.deepEqual(readFileSync(join(server.talk, path)), readFileSync(source));
  assert.equal(server.read().replace(/<body[^>]*>/, '<body>'), DECK);
  const base = path.slice('figures/'.length);
  await ben.waitFor(`${LOGO} === ${js(base)}`);
  assert.equal(await ben.evaluate(TEXT), server.read());
  await ben.evaluate(`document.querySelector('.reveal .slides h1').focus()`);
  await ben.evaluate(`window.BeesonEditor.doc.setTag(document.body, { classes: { 'no-lockup': true } })`);
  await ann.waitFor(`${LOCKUP} === null`);
  await until(() => server.read().includes(`<body data-logo="${path}" class="no-lockup">`), 'both choices to be in the deck');
  rmSync(join(server.talk, path));
  await ben.waitFor(`${LOGO} === null`);
  assert.deepEqual(ben.errors.filter((e) => !/404/.test(e)), []);
});

test('in the offline editor, the File Tree shows figures/logos/, and a logo replaced or deleted there changes on the slides', { timeout: 60_000 }, async (t) => {
  const svg = (width) => `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="20"><rect width="${width}" height="20" fill="teal"/></svg>`;
  const server = await talk(t, { deck: DECK.replace('<body>', '<body data-lockup="figures/logos/mark.svg">') });
  const file = join(server.talk, 'figures', 'logos', 'mark.svg');
  mkdirSync(join(server.talk, 'figures', 'logos'), { recursive: true });
  writeFileSync(file, svg(40));
  const page = await open(browser, sessionUrl(server.edit));
  t.after(() => page.close());
  await page.send('Page.bringToFront');
  const deck = server.read();
  const lockup = `getComputedStyle(document.querySelector('.reveal')).getPropertyValue('--lockup')`;
  const row = (path) => `.beeson-file-tree .row[data-path="${path}"]`;
  const has = (path) => `!!document.querySelector(${js(row(path))})`;
  await page.waitFor(`${lockup}.includes('figures/logos/mark.svg')`);
  const first = await page.evaluate(lockup);
  await page.evaluate(`[...document.querySelectorAll('.beeson-session-switch button')].find((b) => b.textContent === 'Files').click()`);
  for (const path of ['figures', 'figures/logos']) {
    await page.waitFor(has(path), 10_000);
    await click(page, row(path));
  }
  await page.waitFor(has('figures/logos/mark.svg'), 10_000);

  const desk = join(server.root, 'mark.svg');
  writeFileSync(desk, svg(80));
  const at = await center(page, row('figures/logos'));
  for (const type of ['dragEnter', 'dragOver', 'drop']) await page.send('Input.dispatchDragEvent', { type, ...at, data: { items: [], files: [desk], dragOperationsMask: 1 } });
  await page.waitFor(`document.querySelector('dialog[open] h3')?.textContent === 'Replace "mark.svg"?'`, 5000);
  await new Promise((done) => setTimeout(done, 600));
  await click(page, 'dialog[open] .danger');
  await until(() => readFileSync(file, 'utf8') === svg(80), 'the logo to be replaced');
  await page.waitFor(`${lockup}.includes('figures/logos/mark.svg') && ${lockup} !== ${js(first)}`, 10_000);

  await page.evaluate(`document.querySelector(${js(row('figures/logos/mark.svg'))}).focus()`);
  for (const key of ['Delete', 'ArrowRight', 'Enter']) await press(page, key);
  await page.waitFor(`${lockup} === 'none'`, 10_000);
  assert.equal(existsSync(file), false);
  assert.equal(server.read(), deck);
});

test('the single web page of a talk carries its logos', { timeout: 60_000 }, async (t) => {
  const server = await talk(t, { deck: DECK.replace('<body>', `<body class="no-lockup" data-logo="${FILE}">`) });
  mkdirSync(join(server.talk, 'figures/logos'), { recursive: true });
  copyFileSync(resolve('figures/figure-dark.png'), mark(server));
  assert.ok(existsSync(mark(server)));
  const { single, missing } = await singleOf(server.talk, server.read(), null, 1e9);
  assert.deepEqual(missing, []);
  const html = (await single.piece(0, single.size)).toString('utf8');
  assert.match(html, /<body class="no-lockup" data-logo="data:image\/png;base64,/);
  const file = join(server.root, 'single.html');
  writeFileSync(file, html);
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.goto(`file://${file}`);
  await page.waitFor(deckSettled);
  const [logo, lockup] = await page.evaluate(`[getComputedStyle(document.querySelector('.reveal .slides > section:not(.title)'), '::after').backgroundImage.slice(0, 26), ${LOCKUP}]`);
  assert.deepEqual([logo, lockup], ['url("data:image/png;base64', null]);
});
