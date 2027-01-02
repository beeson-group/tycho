import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { deckSettled, deckUrl, launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { textProblems, themeClasses } from '../src/editor/model/scope.ts';
import { byteExact, click, clickText, frames, press, render, saveAndReopen, state, type } from './helpers/editor.mjs';

const DECK = 'test/pages/drafts.html';
const SOURCE = readFileSync(DECK, 'utf8');
const THEME = new Set(themeClasses(readFileSync('theme/beeson.css', 'utf8')));
const DRAFT_SLIDE = '    <section data-draft>\n      <h2>A   draft\n        slide</h2>\n      <p id="drafted">Words to change.</p>\n    </section>\n';
const HIDDEN_DRAFT = '    <section data-visibility="hidden" data-draft>\n      <h2>A hidden draft</h2>\n    </section>\n';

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
const exec = async (page, id, arg) => {
  await page.evaluate(`Promise.resolve(window.BeesonEditor.exec(${js(id)}${arg === undefined ? '' : `, ${arg}`})).then(() => true)`);
  await frames(page);
};

async function open(t, { platform = 'mac', theme = 'dark', size = { width: 1440, height: 900 } } = {}) {
  const page = await browser.newPage(size);
  t.after(() => page.close());
  await page.goto(`${server.origin}/${DECK}?edit&still&theme=${theme}&edit-platform=${platform}`);
  await page.waitFor(deckSettled);
  await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
  page.source = SOURCE;
  await page.evaluate('localStorage.clear()');
  assert.deepEqual((await page.evaluate(`window.BeesonEditor.open(${js(SOURCE)})`)).problems, []);
  await frames(page);
  return page;
}

async function showNavigator(page) {
  await page.evaluate(`document.documentElement.classList.contains('beeson-nav') || window.BeesonEditor.exec('view.navigator')`);
  await page.waitFor(`document.querySelectorAll('.beeson-edit-nav .row').length === 4`);
  await frames(page);
}

async function row(page, n) {
  const at = await page.evaluate(`(() => {
    const r = document.querySelectorAll('.beeson-edit-nav .row')[${n}];
    r.scrollIntoView({ block: 'nearest' });
    const b = r.getBoundingClientRect();
    return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
  })()`);
  await clickText(page, at);
  await frames(page);
}

const menuLabels = (page) =>
  page.evaluate(`[...document.querySelectorAll('.beeson-edit-menu .item .label')].map((el) => el.textContent ?? '')`);

test('a draft slide keeps its markup when another element is edited and the deck is saved, and has no draft mark in the editor or show', async (t) => {
  const page = await open(t);
  await showNavigator(page);
  assert.equal(await page.evaluate(`document.querySelectorAll('.beeson-draft-chip').length`), 0);
  const navLabels = await page.evaluate(`[...document.querySelectorAll('.beeson-edit-nav .row')].map((r) => r.getAttribute('aria-label') ?? '')`);
  assert.equal(navLabels.some((label) => /, draft\b/i.test(label)), false, navLabels.join(' | '));
  await exec(page, 'view.lightTable');
  await page.waitFor(`document.querySelectorAll('.beeson-edit-sorter .tile').length === 4`);
  assert.equal(await page.evaluate(`document.querySelectorAll('.beeson-draft-chip').length`), 0);
  const sorterLabels = await page.evaluate(`[...document.querySelectorAll('.beeson-edit-sorter .tile')].map((r) => r.getAttribute('aria-label') ?? '')`);
  assert.equal(sorterLabels.some((label) => /, draft\b/i.test(label)), false, sorterLabels.join(' | '));
  await exec(page, 'view.lightTable');
  await frames(page);

  const at = await page.evaluate(`(() => { const r = document.querySelector('#finished').getBoundingClientRect(); return { x: r.left + 40, y: r.top + r.height / 2 }; })()`);
  await clickText(page, at);
  await press(page, 'End');
  await type(page, ' Edited');
  await page.waitFor(`window.BeesonEditor.render().includes('Its words. Edited')`);
  await byteExact(page, [['Its words.', 'Its words. Edited']]);
  const { text } = await saveAndReopen(page, 'kept-draft.html');
  assert.equal(text, SOURCE.replace('Its words.', 'Its words. Edited'));
  assert.ok(text.includes(DRAFT_SLIDE));
  assert.ok(text.includes(HIDDEN_DRAFT));
  assert.deepEqual(textProblems(text, THEME), textProblems(SOURCE, THEME));
  assert.deepEqual(page.errors, []);

  const shown = await browser.newPage();
  t.after(() => shown.close());
  await shown.goto(deckUrl(DECK, 'still'));
  await shown.waitFor(deckSettled);
  assert.equal(await shown.evaluate('Reveal.getTotalSlides()'), 3);
  await shown.evaluate('Reveal.slide(1)');
  assert.equal(await shown.evaluate(`Reveal.getCurrentSlide().hasAttribute('data-draft')`), true);
  assert.equal(await shown.evaluate(`!!document.querySelector('.beeson-draft-chip')`), false);
  assert.doesNotMatch(readFileSync('theme/beeson.js', 'utf8'), /data-draft|beeson-draft/);
  assert.deepEqual(shown.errors, []);
});

test('a draft slide can be selected, moved, copied, duplicated, and deleted, and a hidden draft can be shown with Hide Slide', async (t) => {
  const page = await open(t);
  await showNavigator(page);

  await row(page, 1);
  assert.equal(await page.evaluate('Reveal.getIndices().h'), 1);
  assert.equal(await page.evaluate(`Reveal.getCurrentSlide().hasAttribute('data-draft')`), true);

  await exec(page, 'slide.moveDown');
  const moved = await render(page);
  assert.ok(moved.indexOf(HIDDEN_DRAFT) < moved.indexOf(DRAFT_SLIDE));
  assert.deepEqual(textProblems(moved, THEME), textProblems(SOURCE, THEME));
  await exec(page, 'edit.undo');
  assert.equal(await render(page), SOURCE);

  await row(page, 1);
  await exec(page, 'slide.duplicate');
  await page.waitFor(`document.querySelectorAll('.reveal .slides > section').length === 5`);
  const drafts = `[...document.querySelectorAll('.reveal .slides > section')].map((s) => s.hasAttribute('data-draft'))`;
  assert.deepEqual(await page.evaluate(drafts), [false, true, true, true, false]);
  const duplicated = await render(page);
  assert.equal(duplicated.split(DRAFT_SLIDE).length, 3);
  assert.deepEqual(textProblems(duplicated, THEME), textProblems(SOURCE, THEME));
  await exec(page, 'edit.undo');
  assert.equal(await render(page), SOURCE);

  await row(page, 1);
  await page.evaluate(`window.__clip = new DataTransfer()`);
  await exec(page, 'slide.copy', 'window.__clip');
  await row(page, 3);
  await exec(page, 'slide.paste', `window.__clip.getData('text/plain')`);
  await page.waitFor(`document.querySelectorAll('.reveal .slides > section').length === 5`);
  assert.deepEqual(await page.evaluate(drafts), [false, true, true, false, true]);
  assert.deepEqual(textProblems(await render(page), THEME), textProblems(SOURCE, THEME));
  await exec(page, 'edit.undo');
  assert.equal(await render(page), SOURCE);

  await row(page, 1);
  await exec(page, 'slide.delete');
  await page.waitFor(`document.querySelectorAll('.reveal .slides > section').length === 3`);
  assert.equal(await render(page), SOURCE.replace(DRAFT_SLIDE, ''));
  await exec(page, 'edit.undo');
  assert.equal(await render(page), SOURCE);

  await row(page, 2);
  await exec(page, 'slide.hide');
  await byteExact(page, [['<section data-visibility="hidden" data-draft>', '<section data-draft>']]);
  assert.deepEqual(page.errors, []);
});

for (const platform of ['mac', 'other']) {
  test(`Set as Draft is gone from the commands, menus, context menus, and keys (${platform})`, async (t) => {
    const page = await open(t, { platform });
    await showNavigator(page);
    await assert.rejects(state(page, 'slide.draft'), /there is no command slide\.draft/);

    await row(page, 0);
    await press(page, platform === 'mac' ? 'Mod+Alt+Shift+D' : 'Ctrl+Shift+D');
    await frames(page);
    await byteExact(page);
    await row(page, 1);
    await press(page, platform === 'mac' ? 'Mod+Alt+Shift+D' : 'Ctrl+Shift+D');
    await frames(page);
    await byteExact(page);

    await page.evaluate(`(() => {
      const b = [...document.querySelectorAll('.beeson-edit-menubar [role=menuitem]')].find((x) => x.textContent.trim() === 'Slide');
      b.click();
    })()`);
    await page.waitFor(`!!document.querySelector('.beeson-edit-menu')`);
    const slideMenu = await menuLabels(page);
    assert.ok(slideMenu.includes('Hide Slide'), slideMenu.join(' | '));
    assert.equal(slideMenu.some((label) => /draft/i.test(label)), false, slideMenu.join(' | '));
    await press(page, 'Escape');
    await page.waitFor(`!document.querySelector('.beeson-edit-menu')`);

    const navAt = await page.evaluate(`(() => {
      const r = document.querySelectorAll('.beeson-edit-nav .row')[1].getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    await click(page, navAt, { button: 'right' });
    await page.waitFor(`!!document.querySelector('.beeson-edit-menu')`);
    const navMenu = await menuLabels(page);
    assert.ok(navMenu.includes('Hide Slide'), navMenu.join(' | '));
    assert.equal(navMenu.some((label) => /draft/i.test(label)), false, navMenu.join(' | '));
    await press(page, 'Escape');
    await page.waitFor(`!document.querySelector('.beeson-edit-menu')`);

    const canvasAt = await page.evaluate(`(() => {
      const r = document.querySelector('.beeson-edit-canvas').getBoundingClientRect();
      return { x: r.right - 20, y: r.bottom - 20 };
    })()`);
    await click(page, canvasAt, { button: 'right' });
    await page.waitFor(`!!document.querySelector('.beeson-edit-menu')`);
    const canvasMenu = await menuLabels(page);
    assert.ok(canvasMenu.includes('Hide Slide'), canvasMenu.join(' | '));
    assert.equal(canvasMenu.some((label) => /draft/i.test(label)), false, canvasMenu.join(' | '));
    await press(page, 'Escape');
    await page.waitFor(`!document.querySelector('.beeson-edit-menu')`);

    await exec(page, 'view.lightTable');
    await page.waitFor(`document.querySelectorAll('.beeson-edit-sorter .tile').length === 4`);
    const tileAt = await page.evaluate(`(() => {
      const r = document.querySelectorAll('.beeson-edit-sorter .tile')[1].getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    await click(page, tileAt, { button: 'right' });
    await page.waitFor(`!!document.querySelector('.beeson-edit-menu')`);
    const sorterMenu = await menuLabels(page);
    assert.ok(sorterMenu.includes('Hide Slide'), sorterMenu.join(' | '));
    assert.equal(sorterMenu.some((label) => /draft/i.test(label)), false, sorterMenu.join(' | '));
    await press(page, 'Escape');
    assert.deepEqual(page.errors, []);
  });
}
