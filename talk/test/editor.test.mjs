import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { deckSettled, deckUrl, launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { press as trusted } from './helpers/editor.mjs';
import { pickStep, stepRows } from './helpers/steps.mjs';

const deckText = readFileSync('test-deck.html', 'utf8');
const ready = 'window.BeesonEditor && window.BeesonEditor.ready.then(() => true)';
const openDeck = `window.BeesonEditor.open(${JSON.stringify(deckText)})`;

async function editorPage(browser, query = 'edit&still', deck = 'test-deck.html') {
  const page = await browser.newPage();
  await page.goto(deckUrl(deck, query));
  await page.waitFor(deckSettled);
  await page.waitFor(ready);
  return page;
}

const stepsOf = async (page) => (await stepRows(page)).map((r) => `${r.step} ${r.kind}`);
const LISTED = ['0 Heading', '0 Paragraph', '0 Figure', '1 Item', '2 Item', '3 Item'];
const FIGURE = 'Zero-velocity curves';

const FIGURE_ITEMS = [
  'Dark and light mode: export one file per mode, marked <code>for-dark</code> and <code>for-light</code>.',
  'You might have noticed a toggle on the top right: try clicking it on this slide.',
  'You should give black-on-white plots the class <code>invert</code> to invert them in dark mode.',
];
const stepped = (i) => `<li class="fragment" data-fragment-index="${i + 1}">${FIGURE_ITEMS[i]}</li>`;

function replaced(oldText, newText) {
  assert.equal(deckText.split(oldText).length, 2, `${oldText} is not unique in index.html`);
  return deckText.replace(oldText, newText);
}

test('a deck without ?edit does not load the editor, with ?edit it does on file://', async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const plain = await browser.newPage();
  await plain.goto(deckUrl('test-deck.html', 'still'));
  await plain.waitFor(deckSettled);
  assert.equal(await plain.evaluate(`!!document.querySelector('script[src$="editor.js"]') || 'BeesonEditor' in window`), false);
  assert.deepEqual(plain.errors, []);
  await plain.close();
  const page = await editorPage(browser);
  const status = await page.evaluate('window.BeesonEditor.status()');
  assert.equal(status.supported, true);
  assert.equal(status.state, 'waiting');
  assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('.beeson-edit-top button')].filter((b) => !b.hidden).map((b) => b.textContent.replace(/^\\d+%/, '%'))`), ['View', '', '%Zoom', 'Undo', 'Redo', 'Delete', 'Add Slide', 'Table', 'Text', 'Formula', 'Shape', '', 'Media', '', 'QR Code', 'Preview', '', 'Present', 'Save', 'Format', 'Steps']);
  assert.equal(await page.evaluate(`document.querySelector('.beeson-edit-dialog').hidden`), false);
  assert.match(await page.evaluate(`document.querySelector('.beeson-edit-dialog p').textContent`), /test-deck\.html in \//);
  assert.deepEqual(page.errors, []);
});

for (const [deck, least] of [['test-deck.html', 30], ['test-deck-3d.html', 20]]) {
  test(`every block of ${deck} is paired, and a save without an edit is byte-exact`, async (t) => {
    const browser = await launch();
    t.after(() => browser.close());
    const page = await editorPage(browser, undefined, deck);
    const text = readFileSync(deck, 'utf8');
    const status = await page.evaluate(`window.BeesonEditor.open(${JSON.stringify(text)})`);
    assert.deepEqual(status.problems, []);
    assert.ok(status.texts > least, `${status.texts} texts`);
    assert.equal(status.sections, (text.match(/<section/g) ?? []).length);
    assert.equal(await page.evaluate('window.BeesonEditor.render()'), text);
    const crlf = text.replace(/\r?\n/g, '\r\n');
    assert.deepEqual((await page.evaluate(`window.BeesonEditor.open(${JSON.stringify(crlf)})`)).problems, []);
    assert.equal(await page.evaluate('window.BeesonEditor.render()'), crlf);
    assert.deepEqual(page.errors, []);
  });
}

test('one edit of a text, a formula, the notes, or a line changes only that text', async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await editorPage(browser);
  assert.deepEqual((await page.evaluate(openDeck)).problems, []);
  const h2 = 'Show your steps one at a time';
  assert.equal(deckText.includes(`<h2>${h2}</h2>`), true);
  await page.evaluate(`[...document.querySelectorAll('.reveal h2')].find((h) => h.textContent === ${JSON.stringify(h2)}).firstChild.data = 'Show your steps one at a time now'`);
  assert.equal(await page.evaluate('window.BeesonEditor.render()'), replaced(`<h2>${h2}</h2>`, '<h2>Show your steps one at a time now</h2>'));
  await page.evaluate(`[...document.querySelectorAll('.reveal h2')].find((h) => h.textContent === 'Show your steps one at a time now').firstChild.data = ${JSON.stringify(h2)}`);
  assert.equal(await page.evaluate('window.BeesonEditor.render()'), deckText);

  await page.evaluate(`[...document.querySelectorAll('.reveal h2')].find((h) => h.textContent === ${JSON.stringify(h2)}).firstChild.data = 'a < b &\\u00a0c'`);
  assert.equal(await page.evaluate('window.BeesonEditor.render()'), replaced(`<h2>${h2}</h2>`, '<h2>a &lt; b &amp; c</h2>'));
  await page.evaluate(`[...document.querySelectorAll('.reveal h2')].find((h) => h.textContent === 'a < b &\\u00a0c').firstChild.data = ${JSON.stringify(h2)}`);

  const tex = '-2\\tilde U \\ge C';
  assert.equal(deckText.split(tex).length, 2);
  await page.evaluate(`(async () => {
    const items = MathJax.startup.document.getMathItemsWithin([document.body]);
    const item = items.find((i) => i.math === ${JSON.stringify(tex)});
    await window.BeesonEditor.setMath(item.typesetRoot, ${JSON.stringify(tex + ' + 1')});
  })()`);
  assert.equal(await page.evaluate('window.BeesonEditor.render()'), replaced(tex, `${tex} + 1`));
  assert.equal((await page.evaluate('window.BeesonEditor.status()')).dirty, true);
  await page.evaluate(`(async () => {
    const items = MathJax.startup.document.getMathItemsWithin([document.body]);
    const item = items.find((i) => i.math === ${JSON.stringify(tex + ' + 1')});
    await window.BeesonEditor.setMath(item.typesetRoot, ${JSON.stringify(tex)});
  })()`);
  assert.equal(await page.evaluate('window.BeesonEditor.render()'), deckText);

  const notes = [...deckText.matchAll(/<aside class="notes">([^<]*)<\/aside>/g)];
  assert.ok(notes.length > 0);
  const note = notes.find((m) => !m[1].includes('\\'));
  await page.evaluate(`[...document.querySelectorAll('.reveal aside.notes')].find((a) => a.textContent === ${JSON.stringify(note[1])}).firstChild.data = 'Changed notes.'`);
  assert.equal(await page.evaluate('window.BeesonEditor.render()'), replaced(note[0], '<aside class="notes">Changed notes.</aside>'));
  await page.evaluate(`[...document.querySelectorAll('.reveal aside.notes')].find((a) => a.textContent === 'Changed notes.').firstChild.data = ${JSON.stringify(note[1])}`);
  await page.evaluate(`{
    const slide = [...document.querySelectorAll('.reveal .slides > section')].find((s) => !s.querySelector('aside.notes'));
    const aside = document.createElement('aside'); aside.className = 'notes'; aside.textContent = 'New notes.';
    slide.append(aside);
  }`);
  const rendered = await page.evaluate('window.BeesonEditor.render()');
  assert.equal(rendered.split('<aside class="notes">New notes.</aside>\n').length, 2);
  assert.equal(rendered.replace('  <aside class="notes">New notes.</aside>\n', ''), deckText);
  await page.evaluate(`[...document.querySelectorAll('.reveal aside.notes')].find((a) => a.textContent === 'New notes.').remove()`);

  const li = [...deckText.matchAll(/<li[^>]*>([^<]+)<\/li>/g)].find((m) => deckText.split(m[0]).length === 2);
  await page.evaluate(`{
    const li = [...document.querySelectorAll('.reveal li')].find((l) => l.textContent === ${JSON.stringify(li[1])});
    li.firstChild.data = 'one';
    li.append(document.createElement('br'), 'two');
  }`);
  assert.equal(await page.evaluate('window.BeesonEditor.render()'), replaced(li[0], li[0].replace(li[1], 'one<br>two')));
  assert.deepEqual(page.errors, []);
});

test('the keys of reveal.js do not fire while a block is typed into', async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await editorPage(browser);
  assert.deepEqual((await page.evaluate(openDeck)).problems, []);
  const press = (key) => trusted(page, key === ' ' ? 'Space' : key);
  const slide = () => page.evaluate('Reveal.getIndices().h');
  assert.equal(await slide(), 0);
  await page.evaluate(`document.querySelector('.reveal h1').focus()`);
  assert.equal(await page.evaluate('document.activeElement.isContentEditable'), true);
  await press('ArrowRight', 39);
  await press(' ', 32);
  await press('n', 78);
  await press('d', 68);
  assert.equal(await slide(), 0);
  assert.equal(await page.evaluate(`document.documentElement.dataset.theme || 'dark'`), 'dark');
  await press('Escape', 27);
  assert.equal(await page.evaluate('document.activeElement.isContentEditable'), false);
  assert.equal(await page.evaluate('Reveal.isOverview()'), false);
  assert.equal(await page.evaluate(`!document.querySelector('.beeson-frame.selected').hidden`), true);
  await press('Escape', 27);
  assert.equal(await page.evaluate(`document.querySelector('.beeson-frame.selected').hidden`), true);
  await press('ArrowRight', 39);
  assert.equal(await slide(), 1);
  assert.deepEqual(page.errors, []);
});

test('a save writes the file through a handle, from a served deck', async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await serve('.');
  t.after(() => server.close());
  const page = await browser.newPage();
  await page.goto(`${server.origin}/test-deck.html?edit&still`);
  await page.waitFor(deckSettled);
  await page.waitFor(ready);
  const status = await page.evaluate('window.BeesonEditor.status()');
  assert.equal(status.state, 'loaded');
  assert.deepEqual(status.problems, []);
  await page.evaluate(`[...document.querySelectorAll('.reveal h2')].find((h) => h.textContent === 'Show your steps one at a time').firstChild.data = 'Saved'`);
  const written = await page.evaluate(`(async () => {
    const root = await navigator.storage.getDirectory();
    const handle = await root.getFileHandle('saved.html', { create: true });
    window.BeesonEditor.attach(handle);
    await window.BeesonEditor.save();
    return (await (await handle.getFile()).text());
  })()`);
  assert.equal(written, replaced('<h2>Show your steps one at a time</h2>', '<h2>Saved</h2>'));
  const after = await page.evaluate('window.BeesonEditor.status()');
  assert.equal(after.dirty, false);
  assert.match(after.message, /^Saved 1 edit to saved\.html/);
  assert.deepEqual(page.errors, []);
});

test('without the file pickers, a save is a download of the file with the edits', async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await editorPage(browser);
  await page.evaluate(`{
    window.showOpenFilePicker = undefined;
    window.showSaveFilePicker = undefined;
    URL.createObjectURL = (blob) => { window.__blob = blob; return 'blob:test'; };
    URL.revokeObjectURL = () => {};
    HTMLAnchorElement.prototype.click = function () { window.__download = this.download; };
  }`);
  assert.equal((await page.evaluate('window.BeesonEditor.status()')).supported, false);
  assert.deepEqual((await page.evaluate(openDeck)).problems, []);
  await page.evaluate(`[...document.querySelectorAll('.reveal h2')].find((h) => h.textContent === 'Show your steps one at a time').firstChild.data = 'Downloaded'`);
  await page.evaluate('window.BeesonEditor.save()');
  assert.equal(await page.evaluate('window.__download'), 'test-deck.html');
  assert.equal(await page.evaluate('window.__blob.text()'), replaced('<h2>Show your steps one at a time</h2>', '<h2>Downloaded</h2>'));
  const after = await page.evaluate('window.BeesonEditor.status()');
  assert.equal(after.dirty, false);
  assert.match(after.message, /^Saved a copy with 1 edit\. Replace test-deck\.html in \/.*, or set the browser to ask where to save each download/);
  assert.deepEqual(page.errors, []);
});

test('an invalid TeX is refused in the field with an error, and the formula on the slide is kept', async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await editorPage(browser);
  assert.deepEqual((await page.evaluate(openDeck)).problems, []);
  await page.evaluate(`(() => { const c = document.querySelector('.reveal .slides .math mjx-container'); const { h, v } = Reveal.getIndices(c.closest('section')); Reveal.slide(h, v); })()`);
  const before = await page.evaluate(`document.querySelector('.reveal section.present .math').innerHTML`);
  await page.evaluate(`document.querySelector('.reveal section.present mjx-container').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))`);
  await page.evaluate(`(() => { const f = document.querySelector('.beeson-math textarea'); f.value = f.value + ' \\\\frac{'; f.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await new Promise((done) => setTimeout(done, 600));
  assert.notEqual(await page.evaluate(`document.querySelector('.beeson-math .error').textContent`), '', 'the error is empty');
  assert.equal(await page.evaluate(`[...document.querySelectorAll('.beeson-math button')].find((b) => b.textContent === 'Apply').disabled`), true);
  await page.evaluate(`[...document.querySelectorAll('.beeson-math button')].find((b) => b.textContent === 'Apply').click()`);
  await new Promise((done) => setTimeout(done, 300));
  assert.ok(await page.evaluate(`!!document.querySelector('.beeson-math')`), 'the field is closed');
  assert.equal(await page.evaluate(`document.querySelector('.reveal section.present .math').innerHTML`), before);
  assert.equal(await page.evaluate(`document.querySelectorAll('.reveal section.present [data-mjx-error]').length`), 0);
  assert.deepEqual(page.errors, []);
});

test('a step set in the Steps pane writes the class and the index into the tag of the element, and nothing else', async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await editorPage(browser);
  assert.deepEqual((await page.evaluate(openDeck)).problems, []);
  await page.evaluate(`(() => { const img = document.querySelector('.reveal .slides section .figure-box > img'); const { h, v } = Reveal.getIndices(img.closest('section')); Reveal.slide(h, v); })()`);
  await page.evaluate(`window.BeesonEditor.exec('view.steps')`);
  await new Promise((done) => setTimeout(done, 300));
  assert.deepEqual(await stepsOf(page), LISTED);
  await pickStep(page, FIGURE, 'Step', 'Step 1');
  assert.deepEqual(await stepsOf(page), ['0 Heading', '0 Paragraph', '1 Item', '1 Figure', '2 Item', '3 Item']);
  assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('.beeson-badge')].map((b) => b.textContent)`), ['1', '2', '3', '1']);
  const expected = replaced('<figure class="figure-box">', '<figure class="figure-box fragment" data-fragment-index="1">');
  assert.equal(await page.evaluate('window.BeesonEditor.render()'), expected);
  await pickStep(page, 'You might have noticed', 'Step', 'With the Slide');
  const moved = ['0 Heading', '0 Paragraph', '0 Item', '1 Item', '1 Figure', '2 Item'];
  assert.deepEqual(await stepsOf(page), moved);
  const text = await page.evaluate('window.BeesonEditor.render()');
  assert.deepEqual((await page.evaluate(`window.BeesonEditor.open(${JSON.stringify(text)})`)).problems, []);
  assert.deepEqual(await stepsOf(page), moved);
  await page.evaluate(`window.BeesonEditor.exec('steps.oneByOne')`);
  assert.deepEqual(await stepsOf(page), ['0 Heading', '1 Paragraph', '2 Item', '3 Item', '4 Item', '5 Figure']);
  await page.evaluate(`window.BeesonEditor.exec('steps.allAtOnce')`);
  assert.deepEqual(await stepsOf(page), ['0 Heading', '0 Paragraph', '0 Item', '0 Item', '0 Item', '0 Figure']);
  const unstepped = FIGURE_ITEMS.reduce((text, item, i) => text.replace(stepped(i), `<li>${item}</li>`), deckText);
  assert.notEqual(unstepped, deckText);
  assert.equal(await page.evaluate('window.BeesonEditor.render()'), unstepped);
  assert.deepEqual(page.errors, []);
});

test('a figure dragged on the slide gets its offset as a translate style in its tag, and the arrow keys nudge it', async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await editorPage(browser, 'edit&still&edit-platform=other');
  assert.deepEqual((await page.evaluate(openDeck)).problems, []);
  const IMG = `document.querySelector('.reveal .slides section .figure-box > img')`;
  const AT = `const r = img.getBoundingClientRect();
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    const at = (type, cx, cy) => document.elementFromPoint(cx, cy).dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: cx, clientY: cy, button: 0, pointerId: 1, altKey: true }));
    const scale = Reveal.getScale();`;
  await page.evaluate(`(async () => {
    const img = ${IMG};
    const { h, v } = Reveal.getIndices(img.closest('section'));
    Reveal.slide(h, v);
    await new Promise((done) => setTimeout(done, 200));
    ${AT}
    at('pointermove', x, y);
    window.__moved = { h, hovered: !document.querySelector('.beeson-frame').hidden && document.querySelector('.beeson-handle').hidden };
    at('pointerdown', x, y);
    at('pointerup', x, y);
    return true;
  })()`);
  await trusted(page, 'Escape');
  await page.evaluate(`(() => {
    const img = ${IMG};
    ${AT}
    at('pointerdown', x, y);
    at('pointermove', x + 30 * scale, y + 20 * scale);
    at('pointermove', x + 60 * scale, y + 40 * scale);
    at('pointerup', x + 60 * scale, y + 40 * scale);
    window.__moved.translate = img.closest('.figure-box').style.translate;
    return true;
  })()`);
  await trusted(page, 'ArrowLeft');
  await trusted(page, 'Shift+ArrowUp');
  const moved = await page.evaluate(`(() => {
    const img = ${IMG};
    const { h, hovered, translate } = window.__moved;
    return { src: img.getAttribute('src'), hovered, translate, nudged: img.closest('.figure-box').style.translate, slide: Reveal.getIndices().h === h, selected: !document.querySelector('.beeson-frame.selected').hidden };
  })()`);
  const { src, ...rest } = moved;
  assert.deepEqual(rest, { hovered: true, translate: '60px 40px', nudged: '59px 30px', slide: true, selected: true });
  const figureAt = deckText.lastIndexOf('<figure class="figure-box">', deckText.indexOf(src));
  assert.ok(figureAt > 0);
  const expected = `${deckText.slice(0, figureAt)}<figure class="figure-box" style="translate: 59px 30px">${deckText.slice(figureAt + '<figure class="figure-box">'.length)}`;
  assert.equal(await page.evaluate('window.BeesonEditor.render()'), expected);
  await page.evaluate(`document.querySelector('.beeson-handle').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
  assert.equal(await page.evaluate('window.BeesonEditor.render()'), deckText);
  const block = await page.evaluate(`(async () => {
    const p = document.querySelector('.reveal section.present p');
    const r = p.getBoundingClientRect();
    const at = (type, cx, cy, target = document.elementFromPoint(cx, cy)) => target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: cx, clientY: cy, button: 0, pointerId: 1, altKey: true }));
    at('pointermove', r.left + 40, r.top + 10);
    const handle = document.querySelector('.beeson-handle');
    const hr = handle.getBoundingClientRect();
    const hx = hr.left + hr.width / 2, hy = hr.top + hr.height / 2;
    at('pointerdown', hx, hy, handle);
    at('pointermove', hx, hy + 20 * Reveal.getScale(), handle);
    at('pointerup', hx, hy + 20 * Reveal.getScale(), handle);
    return { handleShown: !handle.hidden, translate: p.style.translate, editing: document.activeElement === p };
  })()`);
  assert.deepEqual(block, { handleShown: true, translate: '0px 20px', editing: false });
  assert.equal(await page.evaluate('window.BeesonEditor.render()'), replaced('<p>Export your matplotlib figure with the styles of the template. It will show frameless.</p>', '<p style="translate: 0px 20px">Export your matplotlib figure with the styles of the template. It will show frameless.</p>'));
  assert.deepEqual(page.errors, []);
});

async function untilAcrossNavigation(page, expression, timeout = 15000) {
  const start = Date.now();
  for (;;) {
    try {
      if (await page.evaluate(expression)) return;
    } catch {
    }
    if (Date.now() - start > timeout) throw new Error(`timed out waiting for ${expression}`);
    await new Promise((done) => setTimeout(done, 50));
  }
}
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

test('one history undoes and redoes the typing, a formula, a step, and a move, with ⌘Z and ⌘⇧Z', async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await editorPage(browser, 'edit&still&edit-platform=other');
  assert.deepEqual((await page.evaluate(openDeck)).problems, []);
  const status = () => page.evaluate('window.BeesonEditor.status()');
  const render = () => page.evaluate('window.BeesonEditor.render()');
  const key = (key, extra = '') => trusted(page, `Meta+${extra ? 'Shift+' : ''}${key}`);
  assert.deepEqual([(await status()).undo, (await status()).redo], [false, false]);
  const h2 = 'Show your steps one at a time';
  await page.evaluate(`(() => {
    const h = [...document.querySelectorAll('.reveal h2')].find((h) => h.textContent === ${JSON.stringify(h2)});
    Reveal.slide(Reveal.getIndices(h.closest('section')).h);
    h.focus();
    const r = document.createRange(); r.selectNodeContents(h); r.collapse(false);
    const s = getSelection(); s.removeAllRanges(); s.addRange(r);
    document.execCommand('insertText', false, ' now');
  })()`);
  const typed = replaced(`<h2>${h2}</h2>`, `<h2>${h2} now</h2>`);
  assert.equal(await render(), typed);
  assert.equal((await status()).undo, true);
  await key('z');
  await sleep(200);
  assert.equal(await render(), deckText);
  assert.deepEqual([(await status()).undo, (await status()).redo], [false, true]);
  await key('z', 'shiftKey: true,');
  await sleep(200);
  assert.equal(await render(), typed);
  assert.equal(await page.evaluate('document.activeElement.textContent'), `${h2} now`);
  await key('z');
  await sleep(200);
  assert.equal(await render(), deckText);
  const tex = '-2\\tilde U \\ge C';
  const applied = replaced(tex, `${tex} + 1`);
  await page.evaluate(`(async () => {
    const items = MathJax.startup.document.getMathItemsWithin([document.body]);
    const item = items.find((i) => i.math === ${JSON.stringify(tex)});
    await window.BeesonEditor.setMath(item.typesetRoot, ${JSON.stringify(tex + ' + 1')});
    Reveal.slide(0);
  })()`);
  assert.equal(await render(), applied);
  await page.evaluate('window.BeesonEditor.undo()');
  assert.equal(await render(), deckText);
  assert.equal(await page.evaluate(`document.querySelector('.reveal section.present h2').textContent`), 'Explain concepts, visually');
  await page.evaluate('window.BeesonEditor.redo()');
  assert.equal(await render(), applied);
  await page.evaluate('window.BeesonEditor.undo()');
  assert.equal(await render(), deckText);
  await page.evaluate(`(() => { const img = document.querySelector('.reveal .slides section .figure-box > img'); Reveal.slide(Reveal.getIndices(img.closest('section')).h); })()`);
  await page.evaluate(`window.BeesonEditor.exec('view.steps')`);
  await sleep(200);
  await pickStep(page, FIGURE, 'Step', 'New Step');
  const figureStep = replaced('<figure class="figure-box">', '<figure class="figure-box fragment" data-fragment-index="4">');
  assert.equal(await render(), figureStep);
  await page.evaluate('window.BeesonEditor.undo()');
  assert.equal(await render(), deckText);
  assert.deepEqual(await stepsOf(page), LISTED);
  await page.evaluate('window.BeesonEditor.redo()');
  assert.equal(await render(), figureStep);
  assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('.beeson-badge')].map((b) => b.textContent)`), ['1', '2', '3', '4']);
  await page.evaluate('window.BeesonEditor.undo()');
  await page.evaluate(`window.BeesonEditor.exec('view.steps')`);
  await page.evaluate(`(() => {
    const img = document.querySelector('.reveal section.present .figure-box > img');
    const r = img.getBoundingClientRect();
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    const at = (type, cx, cy) => document.elementFromPoint(cx, cy).dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: cx, clientY: cy, button: 0, pointerId: 1, altKey: true }));
    const scale = Reveal.getScale();
    at('pointermove', x, y);
    at('pointerdown', x, y);
    at('pointerup', x, y);
    return true;
  })()`);
  await trusted(page, 'Escape');
  await page.evaluate(`(() => {
    const img = document.querySelector('.reveal section.present .figure-box > img');
    const r = img.getBoundingClientRect();
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    const at = (type, cx, cy) => document.elementFromPoint(cx, cy).dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: cx, clientY: cy, button: 0, pointerId: 1, altKey: true }));
    const scale = Reveal.getScale();
    at('pointerdown', x, y);
    at('pointermove', x + 60 * scale, y + 40 * scale);
    at('pointerup', x + 60 * scale, y + 40 * scale);
    return true;
  })()`);
  await trusted(page, 'ArrowLeft');
  const translate = () => page.evaluate(`document.querySelector('.reveal section.present .figure-box').style.translate`);
  assert.equal(await translate(), '59px 40px');
  await page.evaluate('window.BeesonEditor.undo()');
  assert.equal(await translate(), '60px 40px');
  await page.evaluate('window.BeesonEditor.undo()');
  assert.equal(await translate(), '');
  assert.equal(await render(), deckText);
  await page.evaluate('window.BeesonEditor.redo()');
  assert.equal(await translate(), '60px 40px');
  assert.notEqual(await render(), deckText);
  await page.evaluate(`[...document.querySelectorAll('.beeson-edit-top button')].find((b) => b.textContent === 'Undo').click()`);
  await sleep(100);
  assert.equal(await render(), deckText);
  assert.equal(await page.evaluate(`[...document.querySelectorAll('.beeson-edit-top button')].find((b) => b.textContent === 'Undo').disabled`), true);
  assert.deepEqual(page.errors, []);
});

test('Save as writes a chosen file, autosave saves after a pause, and unsaved edits are offered again after a reload', async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await serve('.');
  t.after(() => server.close());
  const page = await browser.newPage({ drafts: true });
  const url = `${server.origin}/test-deck.html?edit&still`;
  const status = () => page.evaluate('window.BeesonEditor.status()');
  const LIMIT = 60000;
  const load = async () => {
    await page.goto(url);
    await page.waitFor(deckSettled, LIMIT);
    await page.waitFor(ready, LIMIT);
    await page.waitFor('window.BeesonEditor.status().texts > 0', LIMIT);
  };
  const leave = () => void page.next('Page.javascriptDialogOpening', LIMIT).then(() => page.send('Page.handleJavaScriptDialog', { accept: true })).catch(() => {});
  await load();
  const h2 = 'Show your steps one at a time';
  const type = (from, to) => page.evaluate(`(() => { const h = [...document.querySelectorAll('.reveal h2')].find((h) => h.textContent === ${JSON.stringify(from)}); h.firstChild.data = ${JSON.stringify(to)}; h.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  const file = (name) => page.evaluate(`(async () => { const root = await navigator.storage.getDirectory(); const h = await root.getFileHandle(${JSON.stringify(name)}, { create: true }); return (await h.getFile()).text(); })()`);
  await page.evaluate(`window.showSaveFilePicker = async (o) => { window.__suggested = o.suggestedName; const root = await navigator.storage.getDirectory(); return root.getFileHandle('saved-as.html', { create: true }); }`);
  await type(h2, 'Saved as');
  await trusted(page, 'Meta+Shift+s');
  await page.waitFor('!window.BeesonEditor.status().dirty', LIMIT);
  assert.equal(await page.evaluate('window.__suggested'), 'test-deck.html');
  assert.equal(await file('saved-as.html'), replaced(`<h2>${h2}</h2>`, '<h2>Saved as</h2>'));
  let s = await status();
  assert.equal(s.file, 'saved-as.html');
  assert.match(s.message, /^Saved 1 edit to saved-as\.html at \d/);
  await page.evaluate(`[...document.querySelectorAll('.beeson-edit-header button')].find((b) => b.textContent === 'Autosave').click()`);
  s = await status();
  assert.equal(s.autosave, true);
  await type('Saved as', 'Autosaved');
  assert.equal((await status()).dirty, true);
  await page.waitFor('!window.BeesonEditor.status().dirty', LIMIT);
  assert.equal(await file('saved-as.html'), replaced(`<h2>${h2}</h2>`, '<h2>Autosaved</h2>'));
  assert.equal(await page.evaluate(`localStorage.getItem('beeson-autosave')`), '1');
  await page.evaluate('window.BeesonEditor.toggleAutosave()');
  assert.equal((await status()).autosave, false);
  await type('Autosaved', 'Drafted');
  await page.waitFor('window.BeesonEditor.status().draft', LIMIT);
  await leave();
  await load();
  s = await status();
  assert.equal(s.recover, true);
  assert.equal(s.dirty, false);
  assert.match(await page.evaluate(`document.querySelector('.beeson-edit-dialog.recover p').textContent`), /^Edits of test-deck\.html from .* were kept in this browser/);
  assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('.beeson-edit-dialog.recover button')].map((b) => b.textContent)`), ['Restore and save', 'Download a copy', 'Discard']);
  await page.evaluate(`[...document.querySelectorAll('.beeson-edit-dialog.recover button')].find((b) => b.textContent === 'Discard').click()`);
  s = await status();
  assert.deepEqual([s.recover, s.draft], [false, false]);
  await type(h2, 'Drafted twice');
  await page.waitFor('window.BeesonEditor.status().draft', LIMIT);
  await leave();
  await load();
  assert.equal((await status()).recover, true);
  await page.evaluate(`(async () => { window.__before = true; const root = await navigator.storage.getDirectory(); window.BeesonEditor.attach(await root.getFileHandle('restored.html', { create: true })); })()`);
  await page.evaluate(`[...document.querySelectorAll('.beeson-edit-dialog.recover button')].find((b) => b.textContent === 'Restore and save').click()`);
  await untilAcrossNavigation(page, '!window.__before && !!window.BeesonEditor && window.BeesonEditor.status().texts > 0', LIMIT);
  assert.equal(await file('restored.html'), replaced(`<h2>${h2}</h2>`, '<h2>Drafted twice</h2>'));
  s = await status();
  assert.deepEqual([s.recover, s.draft, s.dirty], [false, false, false]);
  assert.deepEqual(page.errors.filter((e) => !e.includes('beforeunload')), []);
});

test('a formula is reached with Tab and opened with Enter, and the controls carry labels', async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await editorPage(browser);
  assert.deepEqual((await page.evaluate(openDeck)).problems, []);
  await page.evaluate(`(() => { const c = document.querySelector('.reveal .slides .math mjx-container'); Reveal.slide(Reveal.getIndices(c.closest('section')).h); })()`);
  const info = await page.evaluate(`(() => { const c = document.querySelector('.reveal section.present .math mjx-container'); c.focus(); return { tabindex: c.getAttribute('tabindex'), role: c.getAttribute('role'), label: c.getAttribute('aria-label'), focused: document.activeElement === c }; })()`);
  assert.deepEqual(info, { tabindex: '0', role: 'button', label: 'Formula. Press Enter to open its TeX', focused: true });
  await trusted(page, 'Enter');
  assert.equal(await page.evaluate(`document.querySelector('.beeson-math textarea')?.getAttribute('aria-label')`), 'TeX of the formula');
  assert.equal(await page.evaluate(`document.activeElement.matches('.beeson-math :is(textarea, .cm-content)')`), true);
  assert.equal(await page.evaluate(`document.querySelector('.beeson-math').getAttribute('role')`), 'dialog');
  await trusted(page, 'Escape');
  assert.equal(await page.evaluate(`!!document.querySelector('.beeson-math')`), false);
  assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('.beeson-edit-bottom button')].slice(0, 2).map((b) => b.getAttribute('aria-label'))`), ['Previous slide', 'Next slide']);
  await page.evaluate(`[...document.querySelectorAll('.beeson-edit-bottom button')].find((b) => b.textContent === 'Notes').click()`);
  const outline = await page.evaluate(`(() => { const a = document.querySelector('.reveal section.present > aside.notes'); const s = getComputedStyle(a); return { focused: document.activeElement === a, style: s.outlineStyle, width: s.outlineWidth, color: s.outlineColor }; })()`);
  assert.equal(outline.focused, true);
  assert.equal(outline.color, 'rgba(0, 0, 0, 0)');
  assert.deepEqual(page.errors, []);
});

test('Open with unsaved changes asks first: Cancel keeps them, Open without saving puts the slide back as saved, and Save and open saves them', async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await editorPage(browser);
  assert.deepEqual((await page.evaluate(openDeck)).problems, []);
  const h2 = 'Show your steps one at a time';
  await page.evaluate(`window.pickerCalls = 0; window.written = null;
    const handle = { name: 'test-deck.html', getFile: async () => new File([window.written ?? ${JSON.stringify(deckText)}], 'test-deck.html', { type: 'text/html' }), createWritable: async () => ({ write: async (text) => { window.written = text; }, close: async () => {} }) };
    window.showOpenFilePicker = async () => { window.pickerCalls += 1; return [handle]; };
    window.showSaveFilePicker = async () => handle;`);
  const type = (text) => page.evaluate(`(() => { const h = [...document.querySelectorAll('.reveal h2')].find((h) => h.textContent === ${JSON.stringify(h2)}); Reveal.slide(Reveal.getIndices(h.closest('section')).h); h.focus(); const r = document.createRange(); r.selectNodeContents(h); r.collapse(false); const s = getSelection(); s.removeAllRanges(); s.addRange(r); document.execCommand('insertText', false, ${JSON.stringify(text)}); })()`);
  const open = () => page.evaluate(`{
    [...document.querySelectorAll('.beeson-edit-menubar [role=menuitem]')].find((b) => b.textContent === 'File').click();
    [...document.querySelectorAll('.beeson-edit-menu .item')].find((i) => i.querySelector('.label').textContent === 'Open…').click();
  }`);
  const choose = (text) => page.evaluate(`[...document.querySelectorAll('.beeson-edit-dialog.ask button')].find((b) => b.textContent === ${JSON.stringify(text)}).click()`);
  await type(' edited');
  assert.equal((await page.evaluate('window.BeesonEditor.status()')).dirty, true);
  await open();
  await sleep(100);
  const card = await page.evaluate(`(() => { const c = document.querySelector('.beeson-edit-dialog.ask'); return { hidden: c.hidden, title: c.querySelector('h3').textContent, buttons: [...c.querySelectorAll('button')].map((b) => b.textContent), focused: document.activeElement.textContent }; })()`);
  assert.deepEqual(card, { hidden: false, title: 'The deck has unsaved changes', buttons: ['Save and open…', 'Open without saving', 'Cancel'], focused: 'Cancel' });
  await choose('Cancel');
  await sleep(100);
  assert.equal((await page.evaluate('window.BeesonEditor.status()')).dirty, true);
  assert.equal(await page.evaluate('window.pickerCalls'), 0);
  assert.equal(await page.evaluate(`document.querySelector('.beeson-edit-dialog.ask').hidden`), true);
  await open();
  await sleep(100);
  await trusted(page, 'Escape');
  assert.equal(await page.evaluate(`document.querySelector('.beeson-edit-dialog.ask').hidden`), true);
  assert.equal((await page.evaluate('window.BeesonEditor.status()')).dirty, true);
  await open();
  await sleep(100);
  await choose('Open without saving');
  await untilAcrossNavigation(page, 'window.pickerCalls === 1');
  await sleep(200);
  let status = await page.evaluate('window.BeesonEditor.status()');
  assert.deepEqual({ dirty: status.dirty, problems: status.problems, undo: status.undo, draft: status.draft }, { dirty: false, problems: [], undo: false, draft: false });
  assert.equal(await page.evaluate(`[...document.querySelectorAll('.reveal h2')].some((h) => h.textContent === ${JSON.stringify(h2)})`), true);
  assert.equal(await page.evaluate('window.BeesonEditor.render()'), deckText);
  await type(' edited');
  assert.equal((await page.evaluate('window.BeesonEditor.status()')).dirty, true);
  await open();
  await sleep(100);
  assert.equal(await page.evaluate(`document.querySelector('.beeson-edit-dialog.ask').hidden`), false);
  await choose('Save and open…');
  await untilAcrossNavigation(page, 'window.pickerCalls === 2');
  await sleep(200);
  assert.equal(await page.evaluate('window.written'), replaced(`<h2>${h2}</h2>`, `<h2>${h2} edited</h2>`));
  status = await page.evaluate('window.BeesonEditor.status()');
  assert.deepEqual({ dirty: status.dirty, problems: status.problems }, { dirty: false, problems: [] });
  assert.equal(await page.evaluate('window.BeesonEditor.render()'), await page.evaluate('window.written'));
  assert.deepEqual(page.errors, []);
});

test('Open without saving after a save puts the slides back as last saved', async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await editorPage(browser);
  assert.deepEqual((await page.evaluate(openDeck)).problems, []);
  const h2 = 'Show your steps one at a time';
  await page.evaluate(`window.written = null;
    const handle = { name: 'test-deck.html', getFile: async () => new File([window.written], 'test-deck.html', { type: 'text/html' }), createWritable: async () => ({ write: async (text) => { window.written = text; }, close: async () => {} }) };
    window.showOpenFilePicker = async () => { throw new DOMException('', 'AbortError'); };
    window.showSaveFilePicker = async () => handle;`);
  const type = (text) => page.evaluate(`(() => { const h = [...document.querySelectorAll('.reveal h2')].find((h) => h.textContent.startsWith(${JSON.stringify(h2)})); Reveal.slide(Reveal.getIndices(h.closest('section')).h); h.focus(); const r = document.createRange(); r.selectNodeContents(h); r.collapse(false); const s = getSelection(); s.removeAllRanges(); s.addRange(r); document.execCommand('insertText', false, ${JSON.stringify(text)}); })()`);
  await type(' saved');
  await page.evaluate('window.BeesonEditor.save()');
  const saved = await page.evaluate('window.written');
  assert.equal(saved, replaced(`<h2>${h2}</h2>`, `<h2>${h2} saved</h2>`));
  await type(' later');
  assert.equal((await page.evaluate('window.BeesonEditor.status()')).dirty, true);
  await page.evaluate(`void window.BeesonEditor.exec('file.open')`);
  await sleep(100);
  await page.evaluate(`[...document.querySelectorAll('.beeson-edit-dialog.ask button')].find((b) => b.textContent === 'Open without saving').click()`);
  await sleep(300);
  assert.equal(await page.evaluate('window.BeesonEditor.render()'), saved);
  const status = await page.evaluate('window.BeesonEditor.status()');
  assert.deepEqual({ dirty: status.dirty, problems: status.problems }, { dirty: false, problems: [] });
  assert.deepEqual(page.errors, []);
});

test('with Notes on, a slide without notes gets an empty aside to type into, which is saved once it has text', async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await editorPage(browser);
  assert.deepEqual((await page.evaluate(openDeck)).problems, []);
  const status = () => page.evaluate('window.BeesonEditor.status()');
  await page.evaluate(`[...document.querySelectorAll('.beeson-edit-bottom button')].find((b) => b.textContent === 'Notes').click()`);
  assert.equal(await page.evaluate(`!!document.querySelector('.reveal .slides > section:nth-of-type(2) > aside.notes')`), false);
  await page.evaluate(`document.activeElement.blur()`);
  await trusted(page, 'ArrowRight');
  assert.equal(await page.evaluate('Reveal.getIndices().h'), 1);
  const aside = await page.evaluate(`(() => { const a = document.querySelector('.reveal section.present > aside.notes'); return a && { editable: a.isContentEditable, label: a.getAttribute('aria-label'), text: a.textContent }; })()`);
  assert.deepEqual(aside, { editable: true, label: 'Speaker notes', text: '' });
  assert.equal((await status()).dirty, false);
  assert.equal(await page.evaluate('window.BeesonEditor.render()'), deckText);
  await page.evaluate(`(() => { const a = document.querySelector('.reveal section.present > aside.notes'); a.focus(); document.execCommand('insertText', false, 'New notes.'); })()`);
  assert.equal((await status()).dirty, true);
  const rendered = await page.evaluate('window.BeesonEditor.render()');
  const line = '  <aside class="notes">New notes.</aside>\n';
  assert.equal(rendered.replace(line, ''), deckText);
  assert.equal(rendered.slice(0, rendered.indexOf(line)).split('<section').length - 1, 2);
  assert.deepEqual(page.errors, []);
});

test('an undo back to the saved text leaves the deck clean, and Present with unsaved changes asks first, where Discard changes puts the slides back as saved', async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await editorPage(browser);
  assert.deepEqual((await page.evaluate(openDeck)).problems, []);
  const status = () => page.evaluate('window.BeesonEditor.status()');
  const h2 = 'Show your steps one at a time';
  const type = (text) => page.evaluate(`(() => { const h = [...document.querySelectorAll('.reveal h2')].find((h) => h.textContent === ${JSON.stringify(h2)}); Reveal.slide(Reveal.getIndices(h.closest('section')).h); h.focus(); const r = document.createRange(); r.selectNodeContents(h); r.collapse(false); const s = getSelection(); s.removeAllRanges(); s.addRange(r); document.execCommand('insertText', false, ${JSON.stringify(text)}); })()`);
  await type(' edited');
  assert.equal((await status()).dirty, true);
  await page.evaluate('window.BeesonEditor.undo()');
  let s = await status();
  assert.deepEqual({ dirty: s.dirty, draft: s.draft, undo: s.undo }, { dirty: false, draft: false, undo: false });
  assert.equal(await page.evaluate(`[...document.querySelectorAll('.beeson-edit-top button')].find((b) => b.textContent === 'Save').classList.contains('on')`), false);
  await page.evaluate(`window.written = null;
    const handle = { name: 'test-deck.html', getFile: async () => new File([window.written ?? ${JSON.stringify(deckText)}], 'test-deck.html'), createWritable: async () => ({ write: async (text) => { window.written = text; }, close: async () => {} }) };
    window.showSaveFilePicker = async () => handle;`);
  const present = () => page.evaluate(`[...document.querySelectorAll('.beeson-edit-top button')].find((b) => b.textContent === 'Present').click()`);
  const choose = (text) => page.evaluate(`[...document.querySelectorAll('.beeson-edit-dialog.ask button')].find((b) => b.textContent === ${JSON.stringify(text)}).click()`);
  const shown = `!!document.querySelector('.beeson-edit-show')`;
  const endShow = async () => {
    for (let i = 0; i < 50 && (await page.evaluate(shown).catch(() => false)); i++) {
      await trusted(page, 'Escape');
      await sleep(200);
    }
    await untilAcrossNavigation(page, `!document.querySelector('.beeson-edit-show')`);
  };
  await type(' edited');
  await present();
  await sleep(100);
  const card = await page.evaluate(`(() => { const c = document.querySelector('.beeson-edit-dialog.ask'); return { hidden: c.hidden, buttons: [...c.querySelectorAll('button')].map((b) => b.textContent), focused: document.activeElement.textContent }; })()`);
  assert.deepEqual(card, { hidden: false, buttons: ['Save and present', 'Discard changes', 'Cancel'], focused: 'Cancel' });
  await choose('Cancel');
  await sleep(100);
  assert.equal(await page.evaluate(shown), false);
  await present();
  await sleep(100);
  await choose('Discard changes');
  await untilAcrossNavigation(page, shown);
  s = await status();
  assert.deepEqual({ dirty: s.dirty, written: await page.evaluate('window.written') }, { dirty: false, written: null });
  await endShow();
  assert.equal(await page.evaluate(`[...document.querySelectorAll('.reveal h2')].filter((h) => h.textContent === ${JSON.stringify(h2)}).length`), 1);
  await type(' edited');
  await present();
  await sleep(100);
  await choose('Save and present');
  await untilAcrossNavigation(page, shown);
  assert.equal(await page.evaluate('window.written'), replaced(`<h2>${h2}</h2>`, `<h2>${h2} edited</h2>`));
  assert.equal((await status()).dirty, false);
  await endShow();
  await present();
  await untilAcrossNavigation(page, shown);
  assert.equal(await page.evaluate(`document.querySelector('.beeson-edit-dialog.ask').hidden`), true);
  assert.deepEqual(page.errors, []);
});

const contrast = (a, b) => {
  const lum = (c) => {
    const [r, g, bl] = c.match(/[\d.]+/g).slice(0, 3).map((v) => {
      const s = Number(v) / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

test('a step is inserted before the others as one entry of the history, and a formula is listed by its TeX in the Steps pane', async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await editorPage(browser);
  assert.deepEqual((await page.evaluate(openDeck)).problems, []);
  await page.evaluate(`(() => { const img = document.querySelector('.reveal .slides section .figure-box > img'); Reveal.slide(Reveal.getIndices(img.closest('section')).h); })()`);
  await page.evaluate(`window.BeesonEditor.exec('view.steps')`);
  await sleep(300);
  assert.deepEqual(await stepsOf(page), LISTED);
  await page.evaluate(`window.BeesonEditor.exec('steps.move', { el: document.querySelector('.reveal section.present .figure-box'), gap: 0 })`);
  assert.deepEqual(await stepsOf(page), ['0 Heading', '0 Paragraph', '1 Figure', '2 Item', '3 Item', '4 Item']);
  let expected = replaced('<figure class="figure-box">', '<figure class="figure-box fragment" data-fragment-index="1">');
  expected = FIGURE_ITEMS.reduce((text, item, i) => text.replace(stepped(i), `<li class="fragment" data-fragment-index="${i + 2}">${item}</li>`), expected);
  assert.equal(await page.evaluate('window.BeesonEditor.render()'), expected);
  await trusted(page, 'Meta+z');
  assert.deepEqual(await stepsOf(page), LISTED);
  assert.equal(await page.evaluate('window.BeesonEditor.render()'), deckText);
  await page.evaluate(`(() => { const h = [...document.querySelectorAll('.reveal h2')].find((h) => h.textContent === 'Explain concepts, visually'); Reveal.slide(Reveal.getIndices(h.closest('section')).h); })()`);
  await sleep(300);
  const texts = (await stepRows(page)).map((r) => [r.kind, r.text]);
  const formulas = texts.filter(([kind]) => kind === 'Formula').map(([, text]) => text);
  assert.equal(formulas.length, 3);
  assert.ok(formulas[0].startsWith('U_g = -(1-\\mu)/\\rho_1'), formulas[0]);
  assert.ok(formulas[2].startsWith('\\tilde U = U_g + U_c'), formulas[2]);
  const item = texts.find(([kind, text]) => kind === 'Paragraph' && text.startsWith('Libration points'));
  assert.ok(item && item[1].startsWith('Libration points \\{\\mathcal{L}_{i}\\}_{i=1}^5 satisfy \\nabla'), JSON.stringify(texts));
  assert.deepEqual(page.errors, []);
});

test('a slide with elements faded out at a step is edited one layer at a time', async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const file = 'test/pages/layers.html';
  const text = readFileSync(file, 'utf8');
  const page = await browser.newPage();
  await page.goto(deckUrl(file, 'edit&still'));
  await page.waitFor(deckSettled);
  await page.waitFor(ready);
  assert.deepEqual((await page.evaluate(`window.BeesonEditor.open(${JSON.stringify(text)})`)).problems, []);
  const shown = (ids) => page.evaluate(`${JSON.stringify(ids)}.filter((id) => getComputedStyle(document.getElementById(id)).visibility === 'visible')`);
  const layers = () => page.evaluate(`(() => { const box = document.querySelector('.beeson-step-tabs'); return box.hidden ? null : [...box.querySelectorAll('button[aria-pressed]')].map((b) => (b.getAttribute('aria-pressed') === 'true' ? '*' : '') + b.textContent); })()`);
  const choose = (label) => page.evaluate(`[...document.querySelectorAll('.beeson-step-tabs button[aria-pressed]')].find((b) => b.textContent === ${JSON.stringify(label)}).click()`);
  const go = async (h) => { await page.evaluate(`Reveal.slide(${h})`); await sleep(100); };
  const swap = ['old-lead', 'old-step', 'old-span', 'new-lead', 'new-step'];

  assert.deepEqual(await shown(swap), ['new-lead', 'new-step']);
  assert.deepEqual(await layers(), ['Up to step 2', '*From step 3']);
  await choose('Up to step 2');
  assert.deepEqual(await layers(), ['*Up to step 2', 'From step 3']);
  assert.deepEqual(await shown(swap), ['old-lead', 'old-step', 'old-span']);

  const panels = ['panel-0', 'panel-1', 'panel-2', 'panel-3'];
  await go(1);
  assert.deepEqual(await layers(), ['Before step 1', 'Step 1', 'Step 2', '*From step 3']);
  assert.deepEqual(await shown(panels), ['panel-3']);
  await choose('Step 2');
  assert.deepEqual(await shown(panels), ['panel-2']);
  await choose('From step 3');
  assert.deepEqual(await shown(panels), ['panel-3']);

  await go(2);
  assert.equal(await layers(), null);
  assert.deepEqual(await shown(['plain-1', 'plain-2']), ['plain-1', 'plain-2']);

  await go(0);
  assert.deepEqual(await layers(), ['*Up to step 2', 'From step 3']);
  assert.equal(await page.evaluate('window.BeesonEditor.render()'), text);
  assert.deepEqual(page.errors, []);
});

test('an untrusted key or input event does not edit the deck, and a trusted one does', async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await editorPage(browser, 'edit&still&edit-platform=other');
  assert.deepEqual((await page.evaluate(openDeck)).problems, []);
  const h2 = 'Show your steps one at a time';
  const editing = `document.activeElement?.textContent === ${JSON.stringify(h2)} && document.activeElement.isContentEditable`;
  await page.evaluate(`(() => { const h = [...document.querySelectorAll('.reveal h2')].find((h) => h.textContent === ${JSON.stringify(h2)}); Reveal.slide(Reveal.getIndices(h.closest('section')).h); h.focus(); const r = document.createRange(); r.selectNodeContents(h); getSelection().removeAllRanges(); getSelection().addRange(r); return true; })()`);
  await page.evaluate(`(() => {
    const h = document.activeElement;
    h.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertText', data: 'x', bubbles: true, cancelable: true }));
    h.dispatchEvent(new InputEvent('beforeinput', { inputType: 'deleteContentBackward', bubbles: true, cancelable: true }));
    h.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true }));
    return true;
  })()`);
  await sleep(300);
  assert.equal(await page.evaluate('window.BeesonEditor.render()'), deckText);
  assert.equal(await page.evaluate(editing), true);
  await trusted(page, 'Escape');
  assert.equal(await page.evaluate(editing), false);
  assert.deepEqual(page.errors, []);
});
