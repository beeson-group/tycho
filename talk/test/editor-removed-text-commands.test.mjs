import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { deckSettled, deckUrl, launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { byteExact, editorPage, frames, press, render, state, typeKeys, undo } from './helpers/editor.mjs';

const DECK = 'test/pages/editor-removed-text-commands.html';
const SOURCE = readFileSync(DECK, 'utf8');
const REMOVED = { 'text.superscript': 'Superscript', 'text.subscript': 'Subscript', 'text.bigger': 'Bigger', 'text.smaller': 'Smaller', 'text.list.dots': 'Dots' };
const KEYS = {
  mac: ['Ctrl+Mod++', 'Ctrl+Mod+=', 'Ctrl+Mod+-', 'Mod+Shift+>', 'Mod+Shift+<'],
  other: ['Mod+.', 'Mod+,', 'Mod+Shift+>', 'Mod+Shift+<'],
};
const [SCRIPTS, SIZES, WORDS, DOTS] = SOURCE.split('<section').slice(1).keys();
const PANEL = '#beeson-edit-panel-format';
const DESKTOP = { width: 1600, height: 1000 };
const PHONE = { width: 390, height: 844, mobile: true };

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
const exec = (page, id) => page.evaluate(`Promise.resolve(window.BeesonEditor.exec(${js(id)})).then(() => true)`);
const slideTo = async (page, n) => {
  await page.evaluate(`Reveal.slide(${n})`);
  await frames(page);
};

const editor = async (t, { platform = 'other', size = DESKTOP, slide = 0 } = {}) => {
  const page = await editorPage(browser, { deck: `${server.origin}/${DECK}`, text: SOURCE, query: `edit&still&edit-platform=${platform}`, page: size, clear: true });
  t.after(() => page.close().catch(() => {}));
  await slideTo(page, slide);
  return page;
};

const show = async (t, { slide }) => {
  const page = await browser.newPage(DESKTOP);
  t.after(() => page.close().catch(() => {}));
  await page.goto(deckUrl(DECK, 'still'));
  await page.waitFor(deckSettled);
  await slideTo(page, slide);
  return page;
};

async function select(page, selector, start = null, end = start) {
  await page.evaluate(`(() => {
    const el = document.querySelector(${js(`.reveal section.present ${selector}`)});
    (el.closest('[contenteditable="true"]') ?? el).focus({ preventScroll: true });
    const text = el.firstChild;
    const at = (n) => n ?? text.data.trimEnd().length;
    getSelection().setBaseAndExtent(text, at(${start}), text, at(${end}));
    return true;
  })()`);
  await frames(page);
}

const openFormat = async (page) => {
  if (!(await state(page, 'shell.format')).checked) await exec(page, 'shell.format');
  await page.waitFor(`document.querySelector('${PANEL} [data-command="text.bold"]')?.getBoundingClientRect().height > 0`);
};

const looks = (page, selector, names) =>
  page.evaluate(`[...document.querySelectorAll(${js(`.reveal section.present ${selector}`)})].map((el) => {
    const s = getComputedStyle(el);
    const mark = getComputedStyle(el, '::before');
    return ${js(names)}.map((n) => n === 'mark' ? [mark.width, mark.borderTopLeftRadius].join(' ') : s[n]);
  })`);

const DISPLAYED = [
  ['Superscript', SCRIPTS, 'sup', ['verticalAlign', 'fontSize'], [['super', '33.6px']]],
  ['Subscript', SCRIPTS, 'sub', ['verticalAlign', 'fontSize'], [['sub', '33.6px']]],
  ['Smaller and Bigger on paragraphs', SIZES, ':is(p, h3, .foot)', ['fontSize'], [['48px'], ['36px'], ['48px'], ['28px']]],
  ['Smaller on a list item', SIZES, 'li', ['fontSize'], [['36px'], ['48px']]],
  ['Smaller on the words of a cell', WORDS, 'td .small', ['fontSize'], [['26px']]],
  ['Smaller on a code box', WORDS, 'pre', ['fontSize'], [['18px']]],
  ['Dots', DOTS, 'ul.dots > li', ['mark'], [['14px 50%'], ['14px 50%'], ['14px 50%']]],
];

for (const [name, slide, selector, names, expected] of DISPLAYED) {
  test(`a deck written with ${name} is displayed as before in the show and in the editor, and is written back byte for byte`, async (t) => {
    for (const open of [show, editor]) {
      const page = await open(t, { slide });
      assert.deepEqual(await looks(page, selector, names), expected);
      assert.deepEqual(page.errors, []);
      if (page.source) await byteExact(page);
    }
  });
}

test('a text typed beside a number, a size, or a list with dots that a deck has leaves each of them as written', async (t) => {
  const page = await editor(t);
  const edits = [];
  for (const [slide, selector, was] of [
    [SCRIPTS, '#sup', '<p id="sup">Orion'],
    [SCRIPTS, '#sub', '<p id="sub">Water is H'],
    [SIZES, 'p.small', '<p class="small">Small paragraph'],
    [SIZES, 'li.small', '<li class="small">Small item'],
    [SIZES, 'h3', '<h3>Subheading'],
    [SIZES, '.foot', '<div class="foot">Footnote'],
    [DOTS, 'ul.dots ul.dots > li', '<li>Inner dot'],
  ]) {
    await slideTo(page, slide);
    await select(page, selector);
    await typeKeys(page, 's');
    edits.push([was, `${was}s`]);
    await page.waitFor(`window.BeesonEditor.render().includes(${js(`${was}s`)})`);
    await byteExact(page, edits);
  }
  assert.deepEqual(page.errors, []);
});

test('Superscript, Subscript, Bigger, Smaller, and Dots are not commands of the editor, and the menus and the Format column do not have them', async (t) => {
  const page = await editor(t);
  for (const id of Object.keys(REMOVED)) await assert.rejects(state(page, id), new RegExp(`there is no command ${id.replaceAll('.', '\\.')}`));
  await select(page, '#plain');
  await openFormat(page);
  const menu = await page.evaluate(`(() => {
    const walk = (items) => items.flatMap((i) => i.rule ? [] : i.command ? [window.BeesonEditor.state(i.command).label] : [i.label, ...(i.items ? walk(typeof i.items === 'function' ? i.items() : i.items) : [])]);
    return walk(window.BeesonEditorShell.menuItems('Format'));
  })()`);
  assert.ok(menu.includes('Bold') && menu.includes('Small') && menu.includes('Dashes'), menu.join(' | '));
  const controls = await page.evaluate(`[...document.querySelectorAll('${PANEL} [data-command], ${PANEL} [role="group"]')].map((e) => e.dataset.command ?? e.getAttribute('aria-label'))`);
  assert.ok(controls.includes('text.bold') && controls.includes('text.list.dashes'), controls.join(' | '));
  assert.deepEqual(menu.filter((label) => [...Object.values(REMOVED), 'Baseline'].includes(label)), []);
  assert.deepEqual(controls.filter((id) => id in REMOVED || id === 'Size'), []);
  assert.deepEqual(page.errors, []);
});

for (const platform of Object.keys(KEYS)) {
  test(`the keys of the removed commands do not change a selected word (${platform})`, async (t) => {
    const page = await editor(t, { platform });
    for (const keys of KEYS[platform]) {
      await select(page, '#plain', 2, 7);
      await press(page, keys);
      await frames(page);
      assert.equal(await render(page), SOURCE, keys);
      assert.equal((await state(page, 'edit.undo')).enabled, false, keys);
    }
    assert.deepEqual(page.errors, []);
  });
}

test('a list with dots is a bulleted list in the Format column, and Arrows and Dashes replace its dots', async (t) => {
  const page = await editor(t, { slide: DOTS });
  const pressed = () => page.evaluate(`[...document.querySelectorAll('${PANEL} :is([aria-label="List"], [aria-label="Bullet"]) button')].map((b) => [b.textContent, b.getAttribute('aria-pressed'), b.disabled])`);
  const list = (bullets, arrows, dashes) => [['Paragraphs', 'false', true], ['Bullets', bullets, false], ['Numbers', 'false', false], ['Arrows', arrows, false], ['Dashes', dashes, false]];
  await select(page, 'ul.dots ul.dots > li');
  await openFormat(page);
  await frames(page);
  assert.deepEqual(await pressed(), list('true', 'false', 'false'));
  const inner = '<ul class="dots">\n        <li>Inner';
  for (const [id, tag, state] of [['text.list.dashes', '<ul class="dashes">', ['false', 'true']], ['text.list.ul', '<ul>', ['true', 'false']]]) {
    await exec(page, id);
    await frames(page);
    await byteExact(page, [[inner, inner.replace('<ul class="dots">', tag)]]);
    assert.deepEqual(await pressed(), list('true', ...state));
  }
  assert.deepEqual(page.errors, []);
});

test('Copy Style and Clear Formatting still set and remove a raised number, a lowered number, and small words', async (t) => {
  const page = await editor(t);
  const plain = '<p id="plain">A plain text</p>';
  const lowered = '<p id="sub">Water is H<sub>2</sub>O</p>';
  await select(page, '#sup sup', 0, 1);
  await exec(page, 'text.copyStyle');
  await select(page, '#plain', 2, 7);
  await exec(page, 'text.pasteStyle');
  await byteExact(page, [[plain, plain.replace('plain text', '<sup>plain</sup> text')]]);
  await select(page, '#sub sub', 0, 1);
  await exec(page, 'text.pasteStyle');
  await byteExact(page, [[plain, plain.replace('plain text', '<sup>plain</sup> text')], [lowered, lowered.replaceAll('sub>', 'sup>')]]);
  await select(page, '#plain sup', 0, 5);
  await exec(page, 'text.clear');
  await byteExact(page, [[lowered, lowered.replaceAll('sub>', 'sup>')]]);
  await slideTo(page, WORDS);
  await select(page, 'td .small', 0, 5);
  await exec(page, 'text.clear');
  await byteExact(page, [[lowered, lowered.replaceAll('sub>', 'sup>')], ['<span class="small">north</span>', 'north']]);
  assert.deepEqual(page.errors, []);
});

test('a raised number is copied and pasted with its paragraph, and Backspace removes it', async (t) => {
  const page = await editor(t);
  await page.send('Page.bringToFront');
  await page.send('Browser.grantPermissions', { origin: server.origin, permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] });
  await select(page, '#sup');
  await press(page, 'Escape');
  await frames(page);
  await press(page, 'Mod+C', { command: 'copy' });
  await page.waitFor(`navigator.clipboard.readText().then((text) => text.includes('Orion'))`);
  await press(page, 'Mod+V', { command: 'paste' });
  await page.waitFor(`document.querySelectorAll('.reveal section.present p sup').length === 2`);
  assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('.reveal section.present p:has(sup)')].map((p) => p.innerHTML)`), Array(2).fill('Orion<sup>2,3</sup> flies'));
  assert.equal((await render(page)).split('Orion<sup>2,3</sup> flies').length, 3);
  await undo(page);
  await byteExact(page);
  await select(page, '#sup sup');
  await press(page, 'Backspace', { count: 3 });
  await page.waitFor(`window.BeesonEditor.render().includes('<p id="sup">Orion flies')`);
  await byteExact(page, [['Orion<sup>2,3</sup> flies', 'Orion flies']]);
  assert.deepEqual(page.errors, []);
});

for (const [screen, size] of [['a phone of 390 px', PHONE], ['a desktop', DESKTOP]]) {
  test(`the parts of the Text tab stay in place while a number is raised, and in every kind of list, on ${screen}`, async (t) => {
    const page = await editor(t, { size });
    const places = () => page.evaluate(`[...document.querySelectorAll('${PANEL} :is(button, input, h5, .ed-label)')].filter((e) => e.getClientRects().length).map((e) => { const r = e.getBoundingClientRect(); return [e.dataset.command ?? e.getAttribute('aria-label') ?? e.textContent, r.x, r.y, r.width, r.height]; })`);
    await select(page, '#plain');
    await openFormat(page);
    await frames(page);
    const start = await places();
    assert.ok(start.length > 20, `${start.length} parts`);
    for (const key of '^12 a') {
      await typeKeys(page, key);
      await frames(page);
      assert.deepEqual(await places(), start, `after ${key}`);
    }
    await page.waitFor(`window.BeesonEditor.render().includes('A plain text<sup>12</sup> a')`);
    for (const id of ['text.list.ul', 'text.list.dashes', 'text.list.ol', 'text.list.none']) {
      await exec(page, id);
      await frames(page);
      assert.deepEqual(await places(), start, `after ${id}`);
    }
    await slideTo(page, DOTS);
    await select(page, 'ul.dots ul.dots > li');
    assert.deepEqual(await places(), start, 'in a list with dots');
    assert.deepEqual(page.errors, []);
  });
}
