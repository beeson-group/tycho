import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { deckSettled, launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { textProblems, themeClasses } from '../src/editor/model/scope.ts';
import { byteExact, click, frames, press, render, saveAndReopen, state, type, typeKeys } from './helpers/editor.mjs';
import { SMALL, sizeArgs } from './helpers/small.mjs';
import { smartLink } from '../src/editor/text/substitute.ts';

const LAYOUTS = 'test/pages/editor-layouts.html';
const PLATFORMS = ['mac', 'other'];
const THEME = new Set(themeClasses(readFileSync('theme/beeson.css', 'utf8')));

const FIRST = '<li class="fragment" data-fragment-index="1">A first item</li>';
const PARAGRAPH = '<p>A paragraph with <strong>bold</strong>, <em>italic</em>, <code>code</code>, and \\(x^2\\) inline.</p>';
const LIST = `<ul>
    ${FIRST}
    <li class="fragment" data-fragment-index="2">A second item
      <ul>
        <li>A nested item</li>
      </ul>
    </li>
  </ul>`;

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

let last = null;

async function textPage(platform) {
  await last?.close().catch(() => {});
  const page = await browser.newPage();
  last = page;
  await page.goto(`${server.origin}/${LAYOUTS}?edit&still&edit-platform=${platform}`);
  await page.waitFor(deckSettled);
  await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
  page.source = readFileSync(LAYOUTS, 'utf8');
  const status = await page.evaluate(`window.BeesonEditor.open(${JSON.stringify(page.source)})`);
  assert.deepEqual(status.problems, []);
  await page.evaluate('Reveal.slide(2)');
  return page;
}

const select = (page, selector, has, start, end = start) =>
  page.evaluate(`(() => {
    const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => e.textContent.includes(${JSON.stringify(has)}));
    const at = (k) => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let left = k;
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (left <= n.length) return [n, left];
        left -= n.length;
      }
      return [el, el.childNodes.length];
    };
    el.closest('[contenteditable="true"]').focus();
    const r = document.createRange();
    r.setStart(...at(${start}));
    r.setEnd(...at(${end}));
    getSelection().removeAllRanges();
    getSelection().addRange(r);
    return true;
  })()`);

const exec = (page, id, arg) => page.evaluate(`window.BeesonEditor.exec(${JSON.stringify(id)}${arg ? `, ${JSON.stringify(arg)}` : ''})`);
const undo = (page) => page.evaluate('window.BeesonEditor.undo()');
const redo = (page) => page.evaluate('window.BeesonEditor.redo()');

async function raw(page, key, code, keyCode, mods) {
  await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code, windowsVirtualKeyCode: keyCode, modifiers: mods });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: keyCode, modifiers: mods });
}

async function inScope(page) {
  const now = textProblems(await page.evaluate('window.BeesonEditor.render()'), THEME);
  for (const p of textProblems(page.source, THEME)) {
    const i = now.indexOf(p);
    if (i >= 0) now.splice(i, 1);
  }
  assert.deepEqual(now, []);
}

async function roundTrip(page, edits, label, before = []) {
  await byteExact(page, edits);
  await inScope(page);
  if (label) assert.equal((await state(page, 'edit.undo')).label, `Undo ${label}`);
  await undo(page);
  await byteExact(page, before);
  await redo(page);
  await byteExact(page, edits);
}

let saves = 0;

async function saved(page, edits) {
  const { text } = await saveAndReopen(page, `text-${++saves}.html`);
  page.source = text;
  await byteExact(page);
  assert.ok(edits.every(([, after]) => text.includes(after)));
}

for (const platform of PLATFORMS) {
  const mod = platform === 'mac' ? 4 : 2;

  if (platform === 'other') test(`Return splits a list item at the caret, and Backspace at the start of the second joins them on ${platform}`, async () => {
    const page = await textPage(platform);
    const split = [FIRST, `<li class="fragment" data-fragment-index="1">A first</li>\n    <li class="fragment" data-fragment-index="1"> item</li>`];
    await select(page, '.reveal section.present li', 'A first item', 7);
    await press(page, 'Enter');
    await roundTrip(page, [split], 'New Paragraph');
    await select(page, '.reveal section.present li', ' item', 0);
    await press(page, 'Backspace');
    await byteExact(page);
    assert.equal((await state(page, 'edit.undo')).label, 'Undo Join Paragraphs');
    await undo(page);
    await byteExact(page, [split]);
    await select(page, '.reveal section.present li', 'A first', 7);
    await press(page, 'Delete');
    await byteExact(page);
    await undo(page);
    await byteExact(page, [split]);
    await saved(page, [split]);
    assert.deepEqual(page.errors, []);
  });

  if (platform === 'other') test(`Tab nests a list item in a ul of the item before, and Shift+Tab takes it out on ${platform}`, async () => {
    const page = await textPage(platform);
    await select(page, '.reveal section.present li', 'A first item', 3);
    await press(page, 'Tab');
    await byteExact(page);
    assert.equal(await page.evaluate('window.BeesonEditor.status().undo'), false);
    await select(page, '.reveal section.present li', 'A first item', 12);
    await press(page, 'Enter');
    await type(page, 'Another');
    const top = [FIRST, `${FIRST}\n    <li class="fragment" data-fragment-index="1">Another</li>`];
    await byteExact(page, [top]);
    await press(page, 'Tab');
    const nested = [FIRST, '<li class="fragment" data-fragment-index="1">A first item\n      <ul>\n        <li class="fragment" data-fragment-index="1">Another</li>\n      </ul>\n    </li>'];
    await roundTrip(page, [nested], 'Increase Indent Level', [top]);
    await select(page, '.reveal section.present li li', 'Another', 3);
    await press(page, 'Shift+Tab');
    await roundTrip(page, [top], 'Decrease Indent Level', [nested]);
    await undo(page);
    await byteExact(page, [nested]);
    await saved(page, [nested]);
    assert.deepEqual(page.errors, []);
  });

  if (platform === 'other') test(`a list is switched between chevrons, numbers, and paragraphs on ${platform}`, async () => {
    const page = await textPage(platform);
    await select(page, '.reveal section.present li', 'A first item', 3);
    assert.deepEqual(await state(page, 'text.list.ul'), { id: 'text.list.ul', label: 'Arrows', enabled: true, checked: true });
    await exec(page, 'text.list.ol');
    const ol = [LIST, LIST.replace(/^<ul>/, '<ol>').replace(/<\/ul>$/, '</ol>')];
    await roundTrip(page, [ol], 'List Style');
    await undo(page);
    await select(page, '.reveal section.present li', 'A first item', 3);
    await exec(page, 'text.list.none');
    const none = [`<ul>\n    ${FIRST}`, '<p class="fragment" data-fragment-index="1">A first item</p>\n  <ul>'];
    await roundTrip(page, [none], 'List Style');
    await undo(page);
    await select(page, '.reveal section.present > p', 'A paragraph', 3);
    await exec(page, 'text.list.ul');
    const ul = [PARAGRAPH, `<ul>\n    ${PARAGRAPH.replace(/^<p>/, '<li>').replace(/<\/p>$/, '</li>')}\n  </ul>`];
    await roundTrip(page, [ul], 'List Style');
    await saved(page, [ul]);
    assert.deepEqual(page.errors, []);
  });

  test(`a link to a slide is written as href="#/7", from the dialog of Mod+K and from exec on ${platform}`, async () => {
    const page = await textPage(platform);
    await select(page, '.reveal section.present > p', 'A paragraph', 2, 11);
    await press(page, 'Mod+K');
    await page.waitFor(`document.querySelector('dialog.beeson-edit-link[open]') !== null`);
    assert.equal(await page.evaluate('window.BeesonEditor.status().undo'), false);
    const words = await page.evaluate(`(() => {
      const [range] = CSS.highlights.get('beeson-link');
      const probe = document.createElement('i');
      probe.style.backgroundColor = 'color-mix(in srgb, var(--ed-select) 30%, transparent)';
      document.body.append(probe);
      const out = { text: range.toString(), tint: getComputedStyle(range.startContainer.parentElement, '::highlight(beeson-link)').backgroundColor, want: getComputedStyle(probe).backgroundColor };
      probe.remove();
      return out;
    })()`);
    assert.deepEqual([words.text, words.tint], ['paragraph', words.want], 'the words are not tinted while the dialog of their link is open');
    await click(page, 'dialog.beeson-edit-link [data-kind="slide"]');
    await page.evaluate(`(() => { const s = document.querySelector('dialog.beeson-edit-link select'); s.value = '7'; s.dispatchEvent(new Event('change')); s.focus(); })()`);
    await press(page, 'Enter');
    await page.waitFor(`window.BeesonEditor.render().includes('href="#/7"')`);
    const link = [PARAGRAPH, PARAGRAPH.replace('paragraph', '<a href="#/7">paragraph</a>')];
    await roundTrip(page, [link], 'Link');
    await select(page, '.reveal section.present a', 'paragraph', 3);
    assert.equal((await state(page, 'text.link')).label, 'Edit Link…');
    await press(page, 'Mod+K');
    await page.waitFor(`document.querySelector('dialog.beeson-edit-link[open]') !== null`);
    assert.equal(await page.evaluate(`document.querySelector('dialog.beeson-edit-link select').value`), '7');
    await click(page, 'dialog.beeson-edit-link .remove');
    await page.waitFor(`!window.BeesonEditor.render().includes('href="#/7"')`);
    await byteExact(page);
    await undo(page);
    await byteExact(page, [link]);
    await select(page, '.reveal section.present > p', 'A paragraph', 17, 21);
    await press(page, 'Mod+K');
    await page.waitFor(`document.activeElement?.name === 'href'`);
    await press(page, 'Escape');
    await page.waitFor(`document.querySelector('dialog.beeson-edit-link') === null`);
    await byteExact(page, [link]);
    await press(page, 'Mod+K');
    await page.waitFor(`document.activeElement?.name === 'href'`);
    await type(page, 'example.com');
    await press(page, 'Enter');
    await page.waitFor(`window.BeesonEditor.render().includes('example.com')`);
    const web = [PARAGRAPH, link[1].replace('<strong>bold</strong>', '<a href="https://example.com"><strong>bold</strong></a>')];
    await byteExact(page, [web]);
    await inScope(page);
    await undo(page);
    await byteExact(page, [link]);
    await saved(page, [link]);
    assert.deepEqual(page.errors, []);
  });

  test(`code, the tones, and Clear Formatting on the words of a selection on ${platform}`, async () => {
    const page = await textPage(platform);
    const word = (html) => [PARAGRAPH, PARAGRAPH.replace('paragraph', html)];
    await select(page, '.reveal section.present > p', 'A paragraph', 2, 11);
    await exec(page, 'text.code');
    await roundTrip(page, [word('<code>paragraph</code>')], 'Code');
    await select(page, '.reveal section.present > p', 'A paragraph', 2, 11);
    await exec(page, 'text.code');
    for (const tone of ['accent', 'violet', 'blue', 'red', 'subtle', 'muted']) {
      await exec(page, `text.tone.${tone}`);
      await byteExact(page, [word(`<span class="tone-${tone}">paragraph</span>`)]);
      assert.equal((await state(page, `text.tone.${tone}`)).checked, true);
    }
    await inScope(page);
    await exec(page, 'text.tone.text');
    await byteExact(page);
    await select(page, '.reveal section.present > p', 'A paragraph', 5);
    await press(page, 'Mod+B');
    await roundTrip(page, [word('<strong>paragraph</strong>')], 'Bold');
    await select(page, '.reveal section.present > p', 'A paragraph', 5);
    await exec(page, 'text.tone.accent');
    await select(page, '.reveal section.present > p', 'A paragraph', 0, 35);
    if (platform === 'mac') await raw(page, '\\', 'Backslash', 220, mod);
    else await press(page, 'Mod+Space');
    const clear = [PARAGRAPH, '<p>A paragraph with bold, italic, code, and \\(x^2\\) inline.</p>'];
    await roundTrip(page, [clear], 'Clear Formatting', [word('<strong><span class="tone-accent">paragraph</span></strong>')]);
    await saved(page, [clear]);
    assert.deepEqual(page.errors, []);
  });

  test(`the paragraph styles on ${platform}`, async () => {
    const page = await textPage(platform);
    const as = (open, close) => [PARAGRAPH, PARAGRAPH.replace(/^<p>/, open).replace(/<\/p>$/, close)];
    const block = () => select(page, '.reveal section.present > :is(p, h3, div)', 'A paragraph', 3);
    const steps = [
      [() => exec(page, 'text.style.subheading'), as('<h3>', '</h3>'), 'Paragraph Style', 'h3'],
      [() => exec(page, 'text.style.small'), as('<p class="small">', '</p>'), 'Paragraph Style', 'p'],
      [() => exec(page, 'text.style.footnote'), as('<div class="foot">', '</div>'), 'Paragraph Style', 'div'],
      [() => exec(page, 'text.style.caption'), as('<p class="caption">', '</p>'), 'Paragraph Style', 'p'],
    ];
    await block();
    assert.equal((await state(page, 'text.style.body')).checked, true);
    let before = [];
    for (const [run, edit, label, tag] of steps) {
      await run();
      assert.equal(await page.evaluate('document.activeElement.localName'), tag);
      await roundTrip(page, [edit], label, before);
      before = [edit];
      await block();
    }
    assert.equal((await state(page, 'text.style.caption')).checked, true);
    await exec(page, 'text.style.body');
    await byteExact(page);
    await press(page, 'Escape');
    assert.equal(await page.evaluate('document.activeElement.localName'), 'body');
    await exec(page, 'text.style.subheading');
    await byteExact(page, [as('<h3>', '</h3>')]);
    await saved(page, [as('<h3>', '</h3>')]);
    assert.deepEqual(page.errors, []);
  });
}

describe('list levels and notes dash lists', () => {
  const LAYOUTS = 'test/pages/editor-layouts.html';
  const PLATFORMS = ['mac', 'other'];
  const TEXT = 2;
  const NOTES = '.reveal section.present > aside.notes';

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
  const exec = (page, id, arg) => page.evaluate(`window.BeesonEditor.exec(${js(id)}${arg === undefined ? '' : `, ${js(arg)}`})`);
  const undo = (page) => page.evaluate('window.BeesonEditor.undo()');
  const redo = (page) => page.evaluate('window.BeesonEditor.redo()');
  const undoLabel = (page) => page.evaluate(`window.BeesonEditor.state('edit.undo').label`);

  async function load(t, platform, n = 0, deck = LAYOUTS) {
    const page = await browser.newPage({ width: 1600, height: 1000 });
    t.after(() => page.close().catch(() => {}));
    await page.goto(`${server.origin}/${deck}?edit&still&edit-platform=${platform}`);
    await page.waitFor(deckSettled);
    await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
    page.source = readFileSync(deck, 'utf8');
    const s = await page.evaluate(`window.BeesonEditor.open(${js(page.source)})`);
    assert.deepEqual(s.problems, []);
    await page.evaluate(`Reveal.slide(${n})`);
    await frames(page);
    return page;
  }

  let saves = 0;
  async function roundTrip(page, edited, undos = 1) {
    assert.equal(await render(page), edited);
    for (let i = 0; i < undos; i++) await undo(page);
    await byteExact(page);
    for (let i = 0; i < undos; i++) await redo(page);
    assert.equal(await render(page), edited);
    const { text } = await saveAndReopen(page, `r7-4-${++saves}.html`);
    assert.equal(text, edited);
    page.source = text;
    return text;
  }

  async function caretIn(page, selector, at = null) {
    await click(page, selector);
    await frames(page);
    return page.evaluate(`(() => {
    const el = document.querySelector(${js(selector)});
    const r = document.createRange();
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let placed = false;
    for (let n = walker.nextNode(); n && ${js(at)} !== null; n = walker.nextNode()) {
      const i = n.data.indexOf(${js(at)});
      if (i >= 0) { r.setStart(n, i + ${js(at ?? '')}.length); placed = true; break; }
    }
    if (!placed) { r.selectNodeContents(el); r.collapse(false); }
    getSelection().removeAllRanges();
    getSelection().addRange(r);
    return true;
  })()`);
  }

  function unzip(file) {
    const end = file.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    const parts = new Map();
    let at = file.readUInt32LE(end + 16);
    for (let n = 0; n < file.readUInt16LE(end + 10); n += 1) {
      const method = file.readUInt16LE(at + 10);
      const size = file.readUInt32LE(at + 20);
      const nameLength = file.readUInt16LE(at + 28);
      const local = file.readUInt32LE(at + 42);
      const name = file.toString('utf8', at + 46, at + 46 + nameLength);
      const start = local + 30 + file.readUInt16LE(local + 26) + file.readUInt16LE(local + 28);
      const data = file.subarray(start, start + size);
      parts.set(name, method === 8 ? inflateRawSync(data) : data);
      at += 46 + nameLength;
    }
    return parts;
  }

  for (const platform of PLATFORMS) {

    if (platform === 'other') test(`a line of the speaker notes becomes a dash list with a dash and a space, Return, and Backspace (${platform})`, async (t) => {
      const page = await load(t, platform, TEXT);
      if (!(await state(page, 'view.notes')).checked) await exec(page, 'view.notes');
      await frames(page);
      const notes = '<aside class="notes">Notes of a content slide.</aside>';
      await caretIn(page, NOTES);
      await press(page, 'Enter');
      await typeKeys(page, '- first');
      await frames(page);
      assert.equal(await render(page), page.source.replace(notes, '<aside class="notes">Notes of a content slide.<ul><li>first</li></ul></aside>'));
      await press(page, 'Enter');
      await typeKeys(page, 'second');
      await press(page, 'Enter');
      await press(page, 'Enter');
      await typeKeys(page, 'after');
      await frames(page);
      const listed = '<aside class="notes">Notes of a content slide.<ul><li>first</li><li>second</li></ul>after</aside>';
      assert.equal(await render(page), page.source.replace(notes, listed));
      page.source = page.source.replace(notes, listed);
      await caretIn(page, `${NOTES} li:nth-child(2)`);
      await page.evaluate(`(() => { const r = document.createRange(); r.setStart(document.querySelector(${js(`${NOTES} li:nth-child(2)`)}).firstChild, 0); getSelection().removeAllRanges(); getSelection().addRange(r); })()`);
      await press(page, 'Backspace');
      await frames(page);
      assert.equal(await undoLabel(page), 'Undo Join Paragraphs');
      const joined = '<aside class="notes">Notes of a content slide.<ul><li>first</li></ul>second<br>after</aside>';
      await roundTrip(page, page.source.replace(listed, joined));
      assert.deepEqual(page.errors, []);
    });

  }

  test('the speaker view of reveal.js and the PowerPoint file show the list of the notes', async (t) => {
    let n = 0;
    const listed = readFileSync(LAYOUTS, 'utf8').replace(/<section[\s\S]*?<\/section>\n*/g, (s) => (n++ === TEXT ? s : '')).replace('<aside class="notes">Notes of a content slide.</aside>', '<aside class="notes">Notes of a content slide.<ul><li>first</li><li>second</li></ul>after</aside>');
    const deck = 'test/pages/r7-4-notes.tmp.html';
    writeFileSync(deck, listed);
    t.after(() => rmSync(deck, { force: true }));
    const page = await load(t, 'mac', 0, deck);
    assert.equal(await render(page), listed);
    await page.close();
    const show = await browser.newPage({ width: 1280, height: 720 });
    t.after(() => show.close().catch(() => {}));
    await show.goto(`${server.origin}/${deck}`);
    await show.waitFor(deckSettled);
    const notes = await show.evaluate(`Reveal.getSlideNotes(Reveal.getSlides().find((s) => s.querySelector('h2')?.textContent === 'Text, a list, and a backdrop'))`);
    assert.equal(notes, 'Notes of a content slide.<ul><li>first</li><li>second</li></ul>after');
    assert.match(readFileSync('theme/vendor/reveal/notes.js', 'utf8'), /notesValue\.innerHTML = data\.notes;/);
    const folder = mkdtempSync(join(tmpdir(), 'beeson-r7-4-'));
    try {
      const output = join(folder, 'deck.pptx');
      const run = spawnSync(process.execPath, ['scripts/export-pptx.mjs', '--still', ...sizeArgs(SMALL), deck, output], { encoding: 'utf8' });
      assert.equal(run.status, 0, run.stderr);
      const parts = unzip(readFileSync(output));
      const name = [...parts.keys()].find((n) => /^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(n) && parts.get(n).toString().includes('Notes of a content slide.'));
      assert.ok(name, 'the notes of the slide are not in the PowerPoint file');
      const xml = parts.get(name).toString();
      const paragraphs = [...xml.matchAll(/<a:t>([^<]*)<\/a:t>/g)].map((m) => m[1]);
      assert.deepEqual(paragraphs, ['Notes of a content slide.', '– first', '– second', 'after']);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  test('an address at the end of the text before a space is found, without the punctuation after it', () => {
    assert.deepEqual(smartLink('see https://example.com/a.'), { start: 4, end: 25, href: 'https://example.com/a' });
    assert.deepEqual(smartLink('www.example.com'), { start: 0, end: 15, href: 'https://www.example.com' });
    assert.deepEqual(smartLink('(me@example.org)'), { start: 1, end: 15, href: 'mailto:me@example.org' });
    assert.deepEqual(smartLink('to me@example.org,'), { start: 3, end: 17, href: 'mailto:me@example.org' });
    assert.deepEqual(smartLink('https://en.wikipedia.org/wiki/Halo_(orbit)'), { start: 0, end: 42, href: 'https://en.wikipedia.org/wiki/Halo_(orbit)' });
    assert.equal(smartLink('e.g.'), null);
    assert.equal(smartLink('http://'), null);
    assert.equal(smartLink('a \\(www.x.org'), null);
  });
});

