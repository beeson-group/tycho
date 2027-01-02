import assert from 'node:assert/strict';
import { copyFileSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { deckSettled, deckUrl, launch } from '../scripts/chrome.mjs';
import { open, sessionUrl, talk, TALK, TEXT } from './helpers/client.mjs';
import { click, editorPage, render } from './helpers/editor.mjs';
import { until } from './helpers/session.mjs';

const js = (v) => JSON.stringify(v);
const PAGE = 'test/pages/logos.html';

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

const choose = (page, name, value) => page.evaluate(`(() => { const s = ${DIALOG}.querySelector('select[name=${name}]'); s.value = ${js(value)}; s.dispatchEvent(new Event('change', { bubbles: true })); return s.value; })()`);
const openDialog = async (page) => {
  await page.evaluate(`void window.BeesonEditor.exec('file.logos')`);
  await page.waitFor(`${DIALOG}?.open`);
};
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

const DECK = TALK.replace('<section>', '<section class="title">\n  <h1>Title</h1>\n</section>\n\n<section>');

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

