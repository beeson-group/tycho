import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { deckSettled, launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { textProblems, themeClasses } from '../src/editor/model/scope.ts';
import { byteExact, click, frames, press, saveAndReopen, state, type, typeKeys, undo } from './helpers/editor.mjs';

const LAYOUTS = 'test/pages/editor-layouts.html';
const PLATFORMS = ['mac', 'other'];
const THEME = new Set(themeClasses(readFileSync('theme/beeson.css', 'utf8')));
const P = '.reveal section.present > p';

const PARAGRAPH = '<p>A paragraph with <strong>bold</strong>, <em>italic</em>, <code>code</code>, and \\(x^2\\) inline.</p>';
const word = (html, w = 'paragraph') => [PARAGRAPH, PARAGRAPH.replace(w, html)];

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
  await page.send('Page.bringToFront');
  await page.goto(`${server.origin}/${LAYOUTS}?edit&still&edit-platform=${platform}`);
  await page.waitFor(deckSettled);
  await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
  page.source = readFileSync(LAYOUTS, 'utf8');
  const status = await page.evaluate(`window.BeesonEditor.open(${JSON.stringify(page.source)})`);
  assert.deepEqual(status.problems, []);
  if (!(await state(page, 'shell.format')).checked) await exec(page, 'shell.format');
  await page.evaluate('Reveal.slide(2)');
  await frames(page);
  return page;
}

const pointIn = (selector, has) => `
  const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => e.textContent.includes(${JSON.stringify(has)}));
  const at = (k) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let left = k;
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (left <= n.length) return [n, left];
      left -= n.length;
    }
    return [el, el.childNodes.length];
  };`;

const select = (page, selector, has, start, end = start) =>
  page.evaluate(`(() => {
    ${pointIn(selector, has)}
    el.closest('[contenteditable="true"]').focus();
    const r = document.createRange();
    r.setStart(...at(${start}));
    r.setEnd(...at(${end}));
    getSelection().removeAllRanges();
    getSelection().addRange(r);
    return true;
  })()`);

const caretBefore = (page, selector, w) =>
  page.evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const i = n.data.indexOf(${JSON.stringify(w)});
      if (i < 0 || n.parentElement.closest('mjx-container')) continue;
      el.closest('[contenteditable="true"]').focus();
      getSelection().collapse(n, i);
      return true;
    }
    return false;
  })()`);

const exec = (page, id, arg) => page.evaluate(`window.BeesonEditor.exec(${JSON.stringify(id)}${arg ? `, ${JSON.stringify(arg)}` : ''})`);
const redo = (page) => page.evaluate('window.BeesonEditor.redo()');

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
  const { text } = await saveAndReopen(page, `tools-${++saves}.html`);
  page.source = text;
  await byteExact(page);
  assert.ok(edits.every(([, after]) => text.includes(after)));
}

for (const platform of PLATFORMS) {
  if (platform === 'other') test(`smart quotes and dashes are typed, an undo takes back only the substitution, and the switches are kept on ${platform}`, async () => {
    const page = await textPage(platform);
    const at = (text) => [PARAGRAPH, PARAGRAPH.replace('A paragraph', `A ${text}paragraph`)];
    assert.equal((await state(page, 'text.smart.quotes')).checked, true);
    await select(page, P, 'A paragraph', 2);
    await typeKeys(page, '"');
    await byteExact(page, [at('“')]);
    assert.equal((await state(page, 'edit.undo')).label, 'Undo Smart Quote');
    await undo(page);
    await byteExact(page, [at('"')]);
    await redo(page);
    await byteExact(page, [at('“')]);
    await typeKeys(page, "it's -- a - ");
    await byteExact(page, [at('“it’s — a – ')]);
    await undo(page);
    await byteExact(page, [at('“it’s — a - ')]);
    await redo(page);
    await inScope(page);
    await select(page, P + ' code', 'code', 2);
    await typeKeys(page, "'");
    await page.evaluate(`document.execCommand('insertText', false, '"')`);
    const kept = PARAGRAPH.replace('A paragraph', 'A “it’s — a – paragraph').replace('<code>code</code>', `<code>co'"de</code>`);
    await byteExact(page, [[PARAGRAPH, kept]]);
    await exec(page, 'text.smart.quotes');
    assert.equal((await state(page, 'text.smart.quotes')).checked, false);
    assert.ok(await caretBefore(page, P, 'inline'));
    await typeKeys(page, '"--');
    const off = kept.replace(' inline', ' "—inline');
    await byteExact(page, [[PARAGRAPH, off]]);
    await saved(page, [[PARAGRAPH, off]]);
    const again = await textPage(platform);
    assert.equal((await state(again, 'text.smart.quotes')).checked, false);
    assert.equal((await state(again, 'text.smart.dashes')).checked, true);
    await exec(again, 'text.smart.quotes');
    assert.equal(await again.evaluate(`localStorage.getItem('beeson-edit-smart-quotes')`), 'on');
    assert.deepEqual(again.errors, []);
  });

  test(`a link to an email with a subject and to a phone number is written from the popover on ${platform}`, async () => {
    const page = await textPage(platform);
    await select(page, P, 'A paragraph', 2, 11);
    await press(page, 'Mod+K');
    await page.waitFor(`document.querySelector('dialog.beeson-edit-link[open]') !== null`);
    await click(page, 'dialog.beeson-edit-link [data-kind="email"]');
    await page.waitFor(`document.activeElement?.name === 'mailto'`);
    await type(page, 'me@example');
    assert.equal(await page.evaluate(`document.querySelector('dialog.beeson-edit-link .done').disabled`), true);
    assert.equal(await page.evaluate(`document.querySelector('dialog.beeson-edit-link .note').textContent`), 'This is not an email address.');
    await type(page, '.com');
    await press(page, 'Tab');
    assert.equal(await page.evaluate('document.activeElement?.name'), 'subject');
    await type(page, 'Halo orbits');
    await press(page, 'Enter');
    await page.waitFor(`window.BeesonEditor.render().includes('mailto:')`);
    const mail = word('<a href="mailto:me@example.com?subject=Halo%20orbits">paragraph</a>');
    await roundTrip(page, [mail], 'Link');
    await select(page, '.reveal section.present a', 'paragraph', 3);
    await press(page, 'Mod+K');
    await page.waitFor(`document.querySelector('dialog.beeson-edit-link [data-kind="email"][aria-checked="true"]') !== null`);
    assert.deepEqual(await page.evaluate(`['mailto', 'subject'].map((n) => document.querySelector('dialog.beeson-edit-link [name="' + n + '"]').value)`), ['me@example.com', 'Halo orbits']);
    await press(page, 'Escape');
    await page.waitFor(`document.querySelector('dialog.beeson-edit-link') === null`);
    await select(page, P, 'italic', 23, 29);
    await exec(page, 'text.link', { kind: 'phone' });
    await page.waitFor(`document.activeElement?.name === 'tel'`);
    await type(page, '+1 (609) 258-3000');
    await press(page, 'Enter');
    await page.waitFor(`window.BeesonEditor.render().includes('tel:')`);
    const phone = [PARAGRAPH, mail[1].replace('<em>italic</em>', '<a href="tel:+1(609)258-3000"><em>italic</em></a>')];
    await roundTrip(page, [phone], 'Link', [mail]);
    await saved(page, [phone]);
    assert.deepEqual(page.errors, []);
  });
}
