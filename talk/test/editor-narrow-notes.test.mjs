import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launch } from '../scripts/chrome.mjs';
import { center, click, editorPage, press } from './helpers/editor.mjs';

let browser;
let dir;
before(async () => {
  browser = await launch();
  dir = mkdtempSync(join(tmpdir(), 'beeson-notes-'));
});
after(async () => {
  await browser?.close();
  rmSync(dir, { recursive: true, force: true });
});

const js = (v) => JSON.stringify(v);

async function dropRefused(page, name) {
  const path = join(dir, name);
  writeFileSync(path, 'not a picture');
  const at = await center(page, '.reveal section.present');
  const data = { items: [], files: [path], dragOperationsMask: 1 };
  for (const type of ['dragEnter', 'dragOver', 'drop']) await page.send('Input.dispatchDragEvent', { type, x: at.x, y: at.y, data });
  await page.waitFor(`window.BeesonEditor.status().message.includes(${js(name)})`);
}

const shown = (page, words) => page.evaluate(`(() => {
  const el = [...document.querySelectorAll('[aria-live]')].find((e) => e.textContent.includes(${js(words)}) && e.checkVisibility());
  if (!el) return null;
  const r = el.getBoundingClientRect();
  const whole = el.scrollWidth <= el.clientWidth + 1 && r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight;
  return whole ? el.textContent : null;
})()`);

for (const [label, size, name] of [
  ['a phone', { width: 390, height: 844, mobile: true }, 'orbit.xyz'],
  ['a window narrower than 900 px', { width: 899, height: 800 }, 'orbit.xyz'],
  ['a window where the title bar cuts the note', { width: 1000, height: 800 }, 'a-figure-of-the-transfer-from-the-l1-halo-orbit-to-the-l2-halo-orbit-of-the-earth-and-the-moon.xyz'],
]) {
  test(`a warning note is shown in full in ${label}, and × closes it (#57)`, { timeout: 120000 }, async (t) => {
    const page = await editorPage(browser, { page: size });
    t.after(() => page.close());
    await dropRefused(page, name);
    await page.evaluate('new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))');
    assert.match((await shown(page, `${name} is not`)) ?? '', new RegExp(`${name.replace(/\./g, '\\.')} is not an image`));
    await press(page, 'Escape');
    assert.ok(await shown(page, `${name} is not`), 'a key that edits nothing closes the note');
    await click(page, '.beeson-edit-note button.close');
    await page.waitFor(`![...document.querySelectorAll('[aria-live]')].some((e) => e.textContent.includes(${js(name)}) && e.checkVisibility())`);
    assert.deepEqual(page.errors, []);
  });
}

test('an edit and an undo each close the reason of an error outside a session', { timeout: 120000 }, async (t) => {
  const page = await editorPage(browser, { page: { width: 1280, height: 800 } });
  t.after(() => page.close());
  const reason = `document.querySelector('.beeson-edit-note:not([hidden])')?.textContent ?? ''`;
  for (const command of ['slide.duplicate', 'edit.undo']) {
    await dropRefused(page, 'orbit.xyz');
    await page.waitFor(`(${reason}).includes('orbit.xyz is not an image')`);
    await page.evaluate(`window.BeesonEditor.exec('${command}')`);
    await page.waitFor(`!(${reason}).includes('orbit.xyz')`, 5000);
  }
  assert.deepEqual(page.errors, []);
});

test('an autosave keeps the reason of an error, and a closed message on a text past the slide does not come back at a save', { timeout: 120000 }, async (t) => {
  const page = await editorPage(browser, { page: { width: 1150, height: 800 } });
  t.after(() => page.close());
  const said = `document.querySelector('.beeson-edit-note:not([hidden]) span')?.textContent ?? ''`;
  const run = (name) => page.evaluate(`window.BeesonEditor.exec('${name}')`);
  const write = (words) => page.evaluate(`(() => { const h = Reveal.getCurrentSlide().querySelector('h1'); h.firstChild.data = 'word '.repeat(${words}); h.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  const saved = () => page.waitFor(`!window.BeesonEditor.status().dirty && window.BeesonEditor.status().message.startsWith('Saved')`, 20000);
  await page.evaluate(`window.BeesonEditor.attach({ name: 'deck.html', createWritable: async () => ({ write: async () => {}, close: async () => {} }) }), true`);
  await write(400);
  await page.waitFor(`window.BeesonEditor.status().message.includes('past the slide')`);
  await run('file.save');
  await saved();
  await page.waitFor(`/^\\d+ elements? runs? past the slide/.test(${said})`);
  await click(page, '.beeson-edit-note button.close');
  for (const words of [401, 402]) {
    await write(words);
    await page.waitFor(`window.BeesonEditor.status().message.startsWith('Unsaved edits. 1 element runs past')`);
    assert.doesNotMatch(await page.evaluate(said), /past the slide/);
    await run('file.save');
    await saved();
    await page.evaluate('new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))');
    assert.doesNotMatch(await page.evaluate(said), /past the slide/);
  }
  await run('file.autosave');
  await write(403);
  await dropRefused(page, 'orbit.xyz');
  assert.equal(await page.evaluate('window.BeesonEditor.status().dirty'), true);
  await page.waitFor('!window.BeesonEditor.status().dirty', 20000);
  assert.match(await page.evaluate(said), /^orbit\.xyz is not an image/);
  assert.deepEqual(page.errors, []);
});

test('the same error is shown again after it was closed, and not at a save, on a phone', { timeout: 120000 }, async (t) => {
  const page = await editorPage(browser, { page: { width: 390, height: 844, mobile: true } });
  t.after(() => page.close());
  const said = `document.querySelector('.beeson-edit-note:not([hidden]) span')?.textContent ?? ''`;
  for (const [text, reason] of [
    ['<!doctype html><title>Another deck</title><div class="reveal"><div class="slides"><section><p>Other</p></section></div></div>', 'This file is not the deck on the page'],
    ['<!doctype html><title>Not a deck</title>', 'the file does not have a div.slides element'],
  ]) {
    for (let i = 0; i < 2; i++) {
      await page.evaluate(`Promise.resolve(window.BeesonEditor.open(${js(text)})).then(() => true, () => true)`);
      await page.waitFor(`(${said}).includes(${js(reason)})`, 5000);
      await click(page, '.beeson-edit-note button.close');
      await page.waitFor(`(${said}) === ''`, 5000);
    }
  }
  await page.evaluate(`(document.querySelector('.reveal .slides').innerHTML = '<section></section>', Reveal.sync(), Reveal.slide(0), window.BeesonEditor.open('<div class="reveal"><div class="slides"><section></section></div></div>'), true)`);
  await page.waitFor(`(${said}).includes('This file is not the deck on the page')`, 5000);
  await click(page, '.beeson-edit-note button.close');
  await page.evaluate(`(window.__saves = 0, window.BeesonEditor.attach({ name: 'deck.html', createWritable: async () => ({ write: async () => {}, close: async () => { window.__saves++; } }) }), window.BeesonEditor.exec('file.save').then(() => true))`);
  await page.waitFor('window.__saves === 1');
  await page.evaluate('new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))');
  assert.equal(await page.evaluate(said), '', 'the closed message came back at a save');
});

test('every row of the menus of the editor is at least 24 px tall (#82)', { timeout: 120000 }, async (t) => {
  const page = await editorPage(browser, { page: { width: 390, height: 844, mobile: true } });
  t.after(() => page.close());
  const heights = {};
  for (const name of ['File', 'Edit', 'Insert', 'Slide', 'Arrange', 'View']) {
    await page.evaluate(`[...document.querySelectorAll('.beeson-edit-menubar [role=menuitem]')].find((b) => b.textContent === ${js(name)}).click()`);
    await page.waitFor(`document.querySelectorAll('.beeson-edit-menu .item').length > 0`);
    heights[name] = await page.evaluate(`Math.min(...[...document.querySelectorAll('.beeson-edit-menu .item')].map((i) => i.getBoundingClientRect().height))`);
    await press(page, 'Escape');
    await page.waitFor(`!document.querySelector('.beeson-edit-menu')`);
  }
  for (const [name, h] of Object.entries(heights)) assert.ok(h >= 24, `a row of the menu ${name} is ${h} px tall`);
  assert.deepEqual(page.errors, []);
});
