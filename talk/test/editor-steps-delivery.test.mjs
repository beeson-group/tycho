import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { deckSettled, launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { textProblems, themeClasses } from '../src/editor/model/scope.ts';
import { click, clickText, press, saveAndReopen } from './helpers/editor.mjs';
import { clickRow, menuLabels, pickStep, ROW, rowAt, rowMenu, stepRows } from './helpers/steps.mjs';

const PLATFORMS = ['mac', 'other'];
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const THEME = new Set(themeClasses(readFileSync('theme/beeson.css', 'utf8')));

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

async function open(t, platform, { deck = 'test-deck.html', text = readFileSync(deck, 'utf8'), width = 1920, height = 1080 } = {}) {
  const page = await browser.newPage({ width, height });
  t.after(() => page.close());
  await page.goto(`${server.origin}/${deck}?edit&still&edit-platform=${platform}`);
  await page.waitFor(deckSettled);
  await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
  page.source = text;
  await page.evaluate('localStorage.clear()');
  assert.deepEqual((await page.evaluate(`window.BeesonEditor.open(${JSON.stringify(text)})`)).problems, []);
  await page.evaluate(`window.BeesonEditor.exec('view.steps')`);
  return page;
}

async function slideOf(page, selector) {
  await page.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); Reveal.slide(Reveal.getIndices(el.closest('section')).h); })()`);
  await sleep(150);
}

const rowBox = async (page, text) => {
  await rowAt(page, text);
  return page.evaluate(`(() => {
    const box = (el) => { const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; };
    return { row: box(${ROW(text)}), more: box(${ROW(text)}.querySelector('.more')) };
  })()`);
};

const menuBox = (page) => page.evaluate(`(() => { const r = document.querySelector('.beeson-edit-menu').getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; })()`);
const overlap = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

for (const platform of ['other']) {
  test(`the menu of a row leaves its row visible on ${platform}`, async (t) => {
    for (const [width, height, at] of [[1920, 1080, 'Each step'], [1440, 520, 'Two elements']]) {
      const page = await open(t, platform, { width, height });
      await slideOf(page, 'li.fragment');
      const box = await rowBox(page, at);
      await clickText(page, { x: (box.more.left + box.more.right) / 2, y: (box.more.top + box.more.bottom) / 2 });
      await page.waitFor(`!!document.querySelector('.beeson-edit-menu')`);
      const menu = await menuBox(page);
      assert.ok(!overlap(menu, box.row), `at ${width} by ${height} the menu ${JSON.stringify(menu)} covers its row ${JSON.stringify(box.row)}`);
      assert.ok(menu.top >= 0 && menu.bottom <= height && menu.left >= 0 && menu.right <= width, 'the menu leaves the window');
      assert.ok(menu.left <= box.more.left && Math.min(Math.abs(menu.top - box.more.bottom), Math.abs(box.more.top - menu.bottom)) < 12, 'the menu is not at the button of its row');
      assert.deepEqual(page.errors, []);
    }
  });
}

const LI1 = '<li class="fragment" data-fragment-index="1">Each step';
const LI2 = '<li class="fragment" data-fragment-index="2">Two elements';
const LI3 = '<li class="fragment" data-fragment-index="3">When exporting';
const REDO = { mac: 'Mod+Shift+Z', other: 'Mod+Y' };
const rendered = (page) => page.evaluate('window.BeesonEditor.render()');

const steps = async (page) => (await stepRows(page)).filter((r) => r.step !== '0').map((r) => `${r.step} ${r.text.slice(0, 12)}`);
const LI = (i) => `document.querySelectorAll('.reveal section.present ul > li')[${i}]`;
const exec = (page, id, arg) => page.evaluate(`Promise.resolve(window.BeesonEditor.exec('${id}', ${arg})).then(() => true)`);

async function choose(page, label) {
  const item = await page.evaluate(`(() => {
    const item = [...document.querySelectorAll('.beeson-edit-menu .item')].find((i) => i.querySelector('.label').textContent === ${JSON.stringify(label)});
    if (!item || item.getAttribute('aria-disabled') === 'true') return null;
    const r = item.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  assert.ok(item, `the open menu does not have an enabled item ${label}`);
  await clickText(page, item);
  await page.evaluate('window.BeesonEditor.status()');
}

async function undoRedo(page, platform, before, after) {
  await press(page, 'Mod+Z');
  assert.equal(await rendered(page), before, 'an undo does not give the file before the edit');
  await press(page, REDO[platform]);
  assert.equal(await rendered(page), after, 'a redo does not give the edit again');
}

const newProblems = (page, text) => {
  const before = new Set(textProblems(page.source, THEME));
  return textProblems(text, THEME).filter((p) => !before.has(p));
};

for (const platform of PLATFORMS) {
  if (platform === 'other') test(`After Previous writes its delay as data-autoslide on the step before, on ${platform}`, async (t) => {
    const page = await open(t, platform);
    await slideOf(page, 'li.fragment');
    const source = page.source;
    await assert.rejects(exec(page, 'steps.start', `{ el: ${LI(0)}, start: 'after' }`), /the first step of a slide is shown at a click/);
    assert.equal(await rendered(page), source);

    await exec(page, 'steps.start', `{ el: ${LI(1)}, start: 'after' }`);
    const after = source.replace(LI1, '<li class="fragment" data-fragment-index="1" data-autoslide="500">Each step');
    assert.equal(await rendered(page), after);
    assert.equal(await page.evaluate(`window.BeesonEditor.state('edit.undo').label`), 'Undo Set Start of Step');
    await undoRedo(page, platform, source, after);

    await exec(page, 'steps.delay', `{ el: ${LI(1)}, delay: 1.5 }`);
    const slow = source.replace(LI1, '<li class="fragment" data-fragment-index="1" data-autoslide="1500">Each step');
    assert.equal(await rendered(page), slow);
    await undoRedo(page, platform, after, slow);

    await exec(page, 'steps.move', `{ el: ${LI(2)}, gap: 0 }`);
    const moved = source
      .replace(LI1, '<li class="fragment" data-fragment-index="2" data-autoslide="1500">Each step')
      .replace(LI2, '<li class="fragment" data-fragment-index="3">Two elements')
      .replace(LI3, '<li class="fragment" data-fragment-index="1">When exporting');
    assert.equal(await rendered(page), moved);
    assert.deepEqual(await steps(page), ['1 When exporti', '2 Each step is', '3 Two elements']);
    await clickRow(page, 'Each step');
    await pickStep(page, 'Each step', 'Step', 'Step 1');
    assert.deepEqual((await rendered(page)).match(/<li class="fragment"[^>]*>(?=Each step|Two elements|When exporting)/g), ['<li class="fragment" data-fragment-index="1" data-autoslide="1500">', '<li class="fragment" data-fragment-index="2">', '<li class="fragment" data-fragment-index="1">']);
    await exec(page, 'steps.start', `{ el: ${LI(1)}, start: 'click' }`);
    assert.doesNotMatch(await rendered(page), /data-autoslide/);
    await press(page, 'Mod+Z');
    const text = await rendered(page);
    assert.match(text, /data-autoslide="1500"/);
    assert.deepEqual(newProblems(page, text), []);
    await saveAndReopen(page);
    assert.deepEqual(page.errors, []);
  });
}

test('a step After Previous is shown by itself after its delay in the deck', async (t) => {
  const text = readFileSync('test-deck.html', 'utf8').replace(LI1, '<li class="fragment" data-fragment-index="1" data-autoslide="600">Each step');
  const file = `.after-previous-${process.pid}.html`;
  writeFileSync(file, text);
  t.after(() => rmSync(file, { force: true }));
  const page = await browser.newPage({ width: 1280, height: 720 });
  t.after(() => page.close());
  await page.goto(`${server.origin}/${file}?still`);
  await page.waitFor(deckSettled);
  await slideOf(page, 'li.fragment');
  const shown = () => page.evaluate(`[...document.querySelectorAll('.reveal section.present li.fragment')].map((li) => li.classList.contains('visible'))`);
  assert.deepEqual(await shown(), [false, false, false]);
  await page.evaluate(`(() => {
    const slide = document.querySelector('.reveal section.present');
    const items = [...slide.querySelectorAll('li.fragment')];
    window.__shownAt = items.map(() => null);
    addEventListener('keydown', () => { window.__key = performance.now(); }, { capture: true, once: true });
    new MutationObserver(() => items.forEach((li, i) => {
      if (window.__shownAt[i] === null && li.classList.contains('visible')) window.__shownAt[i] = performance.now() - window.__key;
    })).observe(slide, { subtree: true, attributeFilter: ['class'] });
    return true;
  })()`);
  await press(page, 'ArrowRight');
  await page.waitFor('window.__shownAt[1] !== null');
  await page.waitFor('performance.now() - window.__key > window.__shownAt[1] + 900');
  const [first, second, third] = await page.evaluate('window.__shownAt');
  assert.ok(second - first >= 590, `the second step is shown ${Math.round(second - first)} ms after the first, before its delay of 600 ms`);
  assert.equal(third, null, 'the step after the delayed step is shown without a click');
  assert.deepEqual(page.errors, []);
});

const UL = '<ul>\n    <li class="fragment" data-fragment-index="1">Each step';
const ALL = '<ul class="fragment" data-fragment-index="1">\n    <li>Each step';

for (const platform of PLATFORMS) {
  test(`a list is delivered all at once or item by item from its row and its context menu on ${platform}`, async (t) => {
    const page = await open(t, platform);
    await slideOf(page, 'li.fragment');
    const source = page.source;
    assert.deepEqual(await steps(page), ['1 Each step is', '2 Two elements', '3 When exporti']);
    assert.deepEqual((await rowMenu(page, 'Each step')).slice(-2), ['List All at Once', '✓ List Item by Item']);
    await choose(page, 'List All at Once');
    const all = source
      .replace(UL, ALL)
      .replace(LI2, '<li>Two elements')
      .replace(LI3, '<li>When exporting');
    assert.equal(await rendered(page), all);
    assert.deepEqual(await steps(page), ['1 Each step is']);
    assert.equal((await stepRows(page)).at(-1).kind, 'List');
    await undoRedo(page, platform, source, all);
    assert.deepEqual(newProblems(page, all), []);

    await click(page, await page.evaluate(`(() => { const r = document.querySelector('.reveal section.present ul li').getBoundingClientRect(); return { x: r.left + 40, y: r.top + r.height / 2 }; })()`), { button: 'right' });
    await page.waitFor(`!!document.querySelector('.beeson-edit-menu')`);
    assert.ok((await menuLabels(page)).includes('Show List Item by Item'));
    await choose(page, 'Show List Item by Item');
    assert.equal(await rendered(page), source);
    await press(page, REDO[platform]);
    assert.equal(await rendered(page), source);
    assert.deepEqual((await rowMenu(page, 'Two elements')).slice(-2), ['List All at Once', '✓ List Item by Item']);
    await press(page, 'Escape');
    await saveAndReopen(page);
    assert.deepEqual(page.errors, []);
  });
}

test('a list delivered all at once moves the later steps up, and item by item moves them down', async (t) => {
  const deck = 'test/pages/editor-layouts.html';
  const page = await open(t, 'mac', { deck });
  await slideOf(page, 'p.small.fragment');
  const source = page.source;
  const P = '<p class="small fragment" data-fragment-index="3">';
  assert.deepEqual(await steps(page), ['1 A first item', '2 A second ite', '3 A small para']);
  await page.evaluate(`window.BeesonEditor.exec('steps.deliver', { el: document.querySelector('.reveal section.present ul'), by: 'all' })`);
  const all = source
    .replace('<ul>\n    <li class="fragment" data-fragment-index="1">A first item', '<ul class="fragment" data-fragment-index="1">\n    <li>A first item')
    .replace('<li class="fragment" data-fragment-index="2">A second item', '<li>A second item')
    .replace(P, '<p class="small fragment" data-fragment-index="2">');
  assert.equal(await rendered(page), all);
  assert.deepEqual(await steps(page), ['1 A first item', '2 A small para']);
  await page.evaluate(`window.BeesonEditor.exec('steps.effect', { el: document.querySelector('.reveal section.present ul'), effect: 'only' })`);
  await page.evaluate(`window.BeesonEditor.exec('steps.deliver', { el: document.querySelector('.reveal section.present ul li'), by: 'item' })`);
  assert.equal(await rendered(page), source
    .replace('<li class="fragment" data-fragment-index="1">A first item', '<li class="fragment current-visible" data-fragment-index="1">A first item')
    .replace('<li class="fragment" data-fragment-index="2">A second item', '<li class="fragment current-visible" data-fragment-index="2">A second item'));
  await page.evaluate(`window.BeesonEditor.exec('steps.deliver', { el: document.querySelector('.reveal section.present ul'), by: null })`);
  assert.deepEqual(await steps(page), ['1 A small para']);
  await page.evaluate(`window.BeesonEditor.exec('steps.deliver', { el: document.querySelector('.reveal section.present ul'), by: 'item' })`);
  assert.deepEqual(await steps(page), ['1 A small para', '2 A first item', '3 A second ite']);
  assert.deepEqual(newProblems(page, await rendered(page)), []);
  assert.deepEqual(page.errors, []);
});

test('a list keeps the delay of its step through a change of its delivery', async (t) => {
  const text = readFileSync('test-deck.html', 'utf8').replace('<p>Design the complete slide first', '<p class="fragment" data-fragment-index="1" data-autoslide="700">Design the complete slide first')
    .replace(LI1, '<li class="fragment" data-fragment-index="2">Each step')
    .replace(LI2, '<li class="fragment" data-fragment-index="3">Two elements')
    .replace(LI3, '<li class="fragment" data-fragment-index="4">When exporting');
  const page = await open(t, 'other', { text });
  await slideOf(page, 'li.fragment');
  await page.evaluate(`window.BeesonEditor.exec('steps.deliver', { el: document.querySelector('.reveal section.present ul'), by: 'all' })`);
  const all = await rendered(page);
  assert.match(all, /<p class="fragment" data-fragment-index="1" data-autoslide="700">Design/);
  assert.match(all, /<ul class="fragment" data-fragment-index="2">/);
  assert.deepEqual(await steps(page), ['1 Design the c', '2 Each step is']);
  await page.evaluate(`window.BeesonEditor.exec('steps.deliver', { el: document.querySelector('.reveal section.present ul'), by: 'item' })`);
  assert.equal(await rendered(page), text);
});

for (const platform of PLATFORMS) {
  if (platform === 'other') test(`an undo of Show with Slide writes the class and the index of the step in their order on ${platform}`, async (t) => {
    const page = await open(t, platform);
    await slideOf(page, 'li.fragment');
    const p = `document.querySelector('.reveal section.present > p')`;
    await page.evaluate(`window.BeesonEditor.exec('steps.set', { el: ${p}, to: 'last' })`);
    const stepped = await rendered(page);
    assert.match(stepped, /<p class="fragment" data-fragment-index="4">Design/);
    await page.evaluate(`window.BeesonEditor.exec('steps.set', { el: ${p}, to: null })`);
    const unstepped = await rendered(page);
    await press(page, 'Mod+Z');
    assert.equal(await rendered(page), stepped);
    await press(page, REDO[platform]);
    assert.equal(await rendered(page), unstepped);
    await press(page, 'Mod+Z');
    assert.equal(await rendered(page), stepped);
  });
}

