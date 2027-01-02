import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { readFileSync } from 'node:fs';
import { deckSettled, launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { byteExact, center, click, drag, press, render, saveAndReopen, selectFigure, type, typeKeys } from './helpers/editor.mjs';

const FIGURE = '<figure class="figure-box">';
const EQUATIONS = 3;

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

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const settle = (page) => page.evaluate('new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(window.BeesonEditor.status()))))');

async function open(platform, deck = 'test-deck.html') {
  const page = await browser.newPage();
  await page.goto(`${server.origin}/${deck}?edit&still&edit-platform=${platform}`);
  await page.waitFor(deckSettled);
  await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
  page.source = readFileSync(deck, 'utf8');
  const status = await page.evaluate(`window.BeesonEditor.open(${JSON.stringify(page.source)})`);
  assert.deepEqual(status.problems, []);
  page.platform = platform;
  return page;
}

async function show(page, at) {
  const h = typeof at === 'number' ? at : await page.evaluate(`Reveal.getIndices(document.querySelector(${JSON.stringify(at)}).closest('section')).h`);
  await page.evaluate(`Reveal.slide(${h})`);
  await sleep(150);
}

const clipEvent = (page, type) =>
  page.evaluate(`(() => {
    const data = new DataTransfer();
    (document.activeElement ?? document.body).dispatchEvent(new ClipboardEvent(${JSON.stringify(type)}, { clipboardData: data, bubbles: true, cancelable: true }));
    window.clipped = data.getData('text/plain');
  })()`);

const pasteText = (page, text) =>
  page.evaluate(`(() => {
    const data = new DataTransfer();
    data.setData('text/plain', ${JSON.stringify(text)});
    (document.activeElement ?? document.body).dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  })()`);

const figureText = (source) => source.slice(source.indexOf(FIGURE), source.indexOf('</figure>') + '</figure>'.length);
const withTranslate = (text, t) => text.replace(FIGURE, `<figure class="figure-box" style="translate: ${t}">`);

let saves = 0;
async function roundTrip(page, undos = 1) {
  const edited = await render(page);
  assert.notEqual(edited, page.source, 'the edit did not change the text');
  for (let i = 0; i < undos; i++) await page.evaluate('window.BeesonEditor.undo()');
  await byteExact(page);
  assert.equal((await settle(page)).undo, false, `the edit is more than ${undos} entries of the history`);
  for (let i = 0; i < undos; i++) await page.evaluate('window.BeesonEditor.redo()');
  assert.equal(await render(page), edited);
  const { text } = await saveAndReopen(page, `elements-${++saves}.html`);
  assert.equal(text, edited);
  assert.deepEqual(page.errors, []);
}

for (const platform of ['mac', 'other']) {
  if (platform === 'other') test(`a figure cut is taken off the slide and put back by a paste (${platform})`, async (t) => {
    const page = await open(platform);
    t.after(() => page.close?.());
    await show(page, '.reveal .slides figure.figure-box');
    await selectFigure(page, '.reveal section.present figure.figure-box img.for-dark');
    await clipEvent(page, 'cut');
    await settle(page);
    const fig = figureText(page.source);
    assert.equal(await render(page), page.source.replace(`\n  ${fig}`, ''));
    assert.equal(await page.evaluate(`window.BeesonEditor.state('edit.undo').label`), 'Undo Cut');
    await pasteText(page, await page.evaluate('window.clipped'));
    await settle(page);
    assert.equal(await render(page), page.source, 'the figure is not put back at its place');
    await page.evaluate('window.BeesonEditor.undo()');
    await roundTrip(page);
  });

  if (platform === 'other') test(`Mod+D duplicates a selected figure with an offset, and a paragraph under itself (${platform})`, async (t) => {
    const page = await open(platform);
    t.after(() => page.close?.());
    await show(page, '.reveal .slides figure.figure-box');
    await selectFigure(page, '.reveal section.present figure.figure-box img.for-dark');
    await press(page, 'Mod+D');
    await settle(page);
    const fig = figureText(page.source);
    assert.equal(await render(page), page.source.replace(fig, `${fig}\n  ${withTranslate(fig, '20px 20px')}`));
    assert.equal(await page.evaluate(`window.BeesonEditor.state('edit.undo').label`), 'Undo Duplicate');
    await roundTrip(page);
    await page.evaluate(`window.BeesonEditor.open(${JSON.stringify(page.source)})`);
    await show(page, '.reveal .slides figure.figure-box');
    const p = await page.evaluate(`(() => { const r = document.querySelector('.reveal section.present > p').getBoundingClientRect(); return { x: r.right + 3, y: (r.top + r.bottom) / 2 }; })()`);
    await click(page, p);
    await press(page, 'Mod+D');
    await settle(page);
    const para = '<p>Export your matplotlib figure with the styles of the template. It will show frameless.</p>';
    assert.equal(await render(page), page.source.replace(para, `${para}\n  ${para.replace('<p>', '<p style="translate: 20px -138px">')}`).replace('<ul style="translate: 0px 20px">', '<ul style="translate: 0px -138px">'));
    assert.deepEqual(page.errors, []);
  });

  test(`a drag with the copy modifier leaves the figure and writes a copy where it is dropped (${platform})`, async (t) => {
    const page = await open(platform);
    t.after(() => page.close?.());
    await show(page, '.reveal .slides figure.figure-box');
    const copyKey = platform === 'mac' ? 'Alt' : 'Ctrl';
    await selectFigure(page, '.reveal section.present figure.figure-box img.for-dark');
    const scale = await page.evaluate('Reveal.getScale()');
    await drag(page, '.reveal section.present figure.figure-box img.for-dark', { dx: -200 * scale, dy: 100 * scale, modifiers: copyKey, hold: true });
    const during = await page.evaluate(`({ standin: !!document.querySelector('.beeson-standin'), copying: document.documentElement.classList.contains('beeson-copying'), readout: document.querySelector('.beeson-offset')?.textContent ?? '' })`);
    assert.deepEqual({ standin: during.standin, copying: during.copying }, { standin: true, copying: true });
    assert.match(during.readout, /^Copy/);
    const end = await center(page, '.reveal section.present figure.figure-box img.for-dark');
    await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: end.x, y: end.y, button: 'left', clickCount: 1, modifiers: platform === 'mac' ? 1 : 2 });
    await sleep(300);
    await settle(page);
    const edited = await render(page);
    const fig = figureText(page.source);
    const m = edited.match(/<figure class="figure-box" style="translate: (-?\d+)px (-?\d+)px">/);
    assert.ok(m, 'the copy does not have an offset');
    assert.ok(Math.abs(Number(m[1]) + 200) <= 12 && Math.abs(Number(m[2]) - 100) <= 12, `the copy is at ${m[1]}, ${m[2]}`);
    assert.equal(edited, page.source.replace(fig, `${fig}\n  ${withTranslate(fig, `${m[1]}px ${m[2]}px`)}`), 'the figure is moved, or the copy is not after it');
    assert.equal(await page.evaluate(`document.querySelectorAll('.beeson-standin').length`), 0);
    assert.equal(await page.evaluate(`window.BeesonEditor.state('edit.undo').label`), 'Undo Duplicate');
    await roundTrip(page);
  });

}

const slideOf = (text, h2) => {
  const at = text.indexOf(h2);
  return text.slice(text.lastIndexOf('<section', at), text.indexOf('</section>', at));
};

test('a text box is a p after the last block of the column, with the caret in it, and an empty one left by Esc is an empty p', async (t) => {
  const page = await open('mac');
  t.after(() => page.close?.());
  await show(page, '.reveal .slides figure.figure-box');
  await page.evaluate(`window.BeesonEditor.exec('insert.text')`);
  await settle(page);
  const pending = await page.evaluate(`(() => { const a = document.activeElement; return { tag: a.localName, prompt: getComputedStyle(a, '::before').content, after: a.previousElementSibling.localName, editable: a.isContentEditable }; })()`);
  assert.deepEqual(pending, { tag: 'p', prompt: '"Click to add text"', after: 'ul', editable: true });
  assert.equal(await render(page), page.source, 'the empty text box is written');
  assert.equal((await settle(page)).undo, true);
  await press(page, 'Escape');
  await settle(page);
  assert.equal(await page.evaluate(`document.querySelectorAll('.beeson-pending').length`), 0);
  assert.equal((await render(page)).match(/<p( [^>]*)?><\/p>/g)?.length, 1, 'the empty box is not written');
  await page.evaluate('window.BeesonEditor.undo()');
  assert.equal((await settle(page)).undo, false);
  assert.equal(await render(page), page.source);
  await page.evaluate(`window.BeesonEditor.exec('insert.text')`);
  await typeKeys(page, 'A new text box');
  await settle(page);
  const ul = page.source.slice(page.source.indexOf('<ul style="translate: 0px 20px">'), page.source.indexOf('</ul>', page.source.indexOf('<ul style="translate: 0px 20px">')) + 5);
  assert.equal(await render(page), page.source.replace(ul, `${ul}\n  <p style="translate: 0px 30px">A new text box</p>`));
  assert.equal(await page.evaluate(`document.activeElement.textContent`), 'A new text box');
  await roundTrip(page, 2);
});

test('a formula is inserted with Mod+Alt+E, its TeX is applied, and a formula left empty is taken off', async (t) => {
  const page = await open('mac');
  t.after(() => page.close?.());
  await show(page, '.reveal .slides figure.figure-box');
  await press(page, 'Mod+Alt+E');
  await sleep(200);
  assert.equal(await page.evaluate(`!!document.querySelector('.beeson-math') && document.activeElement.matches('textarea, .cm-content')`), true);
  await press(page, 'Escape');
  await sleep(300);
  await byteExact(page);
  assert.equal((await settle(page)).undo, false, 'the formula left empty is kept in the history');
  await page.evaluate(`window.BeesonEditor.exec('insert.formula')`);
  await sleep(200);
  await type(page, 'E = mc^2');
  await press(page, 'Mod+Enter');
  await page.waitFor(`!document.querySelector('.beeson-math')`);
  const ul = page.source.slice(page.source.indexOf('<ul style="translate: 0px 20px">'), page.source.indexOf('</ul>', page.source.indexOf('<ul style="translate: 0px 20px">')) + 5);
  assert.equal(await render(page), page.source.replace(ul, `${ul}\n  <div class="math">\\[E = mc^2\\]</div>`));
  await roundTrip(page, 2);
});

test('a code box and a footnote are written at the first input, and a QR code is selected in the column', async (t) => {
  const page = await open('mac');
  t.after(() => page.close?.());
  await show(page, EQUATIONS);
  const h2 = '<h2>Equations are first class citizens';
  await page.evaluate(`window.BeesonEditor.exec('insert.code')`);
  assert.equal(await page.evaluate(`getComputedStyle(document.activeElement, '::before').content`), '"Click to add code"');
  await type(page, 'x = 1');
  await settle(page);
  assert.match(slideOf(await render(page), h2), /<pre style="translate: -?\d+px -?\d+px"><code class="language-python">x = 1<\/code><\/pre>\n  <aside/, 'the code box is not after the last block');
  await press(page, 'Escape');
  await page.evaluate(`window.BeesonEditor.exec('insert.footnote')`);
  assert.equal(await page.evaluate(`getComputedStyle(document.activeElement, '::before').content`), '"Click to add a footnote"');
  await type(page, 'A note');
  await settle(page);
  assert.ok(slideOf(await render(page), h2).includes('<div class="foot">A note</div>\n  <aside'), 'the footnote is not before the notes');
  await press(page, 'Escape');
  await page.evaluate(`window.BeesonEditor.exec('insert.footnote')`);
  assert.equal(await page.evaluate(`document.activeElement.className`), 'foot');
  await press(page, 'Escape');
  await page.evaluate(`window.BeesonEditor.exec('insert.qr')`);
  await settle(page);
  assert.match(slideOf(await render(page), h2), /<pre style="translate: -?\d+px -?\d+px"><code class="language-python">x = 1<\/code><\/pre>\n  <div class="qr" data-qr="https:\/\/example.com" style="translate: -?\d+px -?\d+px"><\/div>/, 'the QR code is not after the last block');
  assert.equal(await page.evaluate(`!!document.querySelector('.reveal section.present .qr svg')`), true, 'the QR code is not drawn');
  assert.equal(await page.evaluate(`window.BeesonEditor.state('edit.duplicate').enabled`), true);
  await roundTrip(page, 5);
});

