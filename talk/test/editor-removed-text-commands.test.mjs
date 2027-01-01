import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { deckSettled, deckUrl, launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { byteExact, click, editorPage, frames, press, render, saveAndReopen, state, typeKeys, undo } from './helpers/editor.mjs';

const DECK = 'test/pages/editor-removed-text-commands.html';
const SOURCE = readFileSync(DECK, 'utf8');
const REMOVED = {
  'text.superscript': 'Superscript',
  'text.subscript': 'Subscript',
  'text.bigger': 'Bigger',
  'text.smaller': 'Smaller',
  'text.list.dots': 'Dots',
  'text.list.dashes': 'Dashes',
  'text.strike': 'Strikethrough',
  'text.boxed': 'Boxed',
  'text.case.cycle': 'Change Case',
  'text.case.sentence': 'Sentence case.',
  'text.case.lower': 'lowercase',
  'text.case.upper': 'UPPERCASE',
  'text.case.title': 'Capitalize Each Word',
  'text.case.toggle': 'tOGGLE cASE',
  'text.copyStyle': 'Copy Style',
  'text.pasteStyle': 'Paste Style',
  'text.formatPainter': 'Format Painter',
  'edit.startSpeaking': 'Start Speaking',
  'edit.stopSpeaking': 'Stop Speaking',
};
const KEYS = {
  mac: ['Ctrl+Mod++', 'Ctrl+Mod+=', 'Ctrl+Mod+-', 'Mod+Shift+>', 'Mod+Shift+<', 'Mod+Shift+X', 'Shift+F3', 'Mod+Alt+C', 'Mod+Alt+V'],
  other: ['Mod+.', 'Mod+,', 'Mod+Shift+>', 'Mod+Shift+<', 'Shift+F3', 'Mod+Shift+C', 'Mod+Shift+V'],
};
const [SCRIPTS, SIZES, WORDS, DOTS, OLD] = SOURCE.split('<section').slice(1).keys();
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
  ['Strikethrough', OLD, ':is(s, del)', ['textDecorationLine'], [['line-through'], ['line-through']]],
  ['Boxed', OLD, '.boxed', ['borderTopWidth', 'borderTopLeftRadius', 'paddingLeft'], [['1px', '5px', '8px']]],
  ['Dashes', OLD, 'ul.dashes > li', ['mark'], [['28px 0px'], ['28px 0px'], ['28px 0px']]],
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

for (const [name, id] of [['struck words', 'struck'], ['words in a box', 'boxed'], ['the items of a list with dashes', 'dashed']]) {
  test(`${name} of a deck are written back byte for byte after another text is edited and saved, and are selected, moved, and deleted`, async (t) => {
    const page = await editor(t, { slide: OLD });
    const edit = ['Another text', 'Another texts'];
    await select(page, '#beside');
    await typeKeys(page, 's');
    await page.waitFor(`window.BeesonEditor.render().includes('Another texts')`);
    await saveAndReopen(page);
    await byteExact(page, [edit]);
    const [markup] = new RegExp(`  <(\\w+) id="${id}"[^]*?\\n(?=  <\\w)`).exec(SOURCE);
    await click(page, `.reveal section.present #${id}`);
    await frames(page);
    assert.deepEqual(await page.evaluate('window.BeesonEditor.selection().map((el) => el.id)'), [id]);
    await press(page, 'ArrowRight');
    await byteExact(page, [edit, [markup, markup.replace(/^([^>]*)>/, '$1 style="translate: 1px 0px">')]]);
    await undo(page);
    await byteExact(page, [edit]);
    await press(page, 'Backspace');
    await byteExact(page, [edit, [markup, '']]);
    assert.deepEqual(page.errors, []);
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

test('the removed commands are not commands of the editor, and the menus and the Format column do not have them', async (t) => {
  const page = await editor(t);
  for (const id of Object.keys(REMOVED)) await assert.rejects(state(page, id), new RegExp(`there is no command ${id.replaceAll('.', '\\.')}`));
  await select(page, '#plain');
  await openFormat(page);
  const menu = await page.evaluate(`(() => {
    const walk = (items) => items.flatMap((i) => i.rule ? [] : i.command ? [window.BeesonEditor.state(i.command).label] : [i.label, ...(i.items ? walk(typeof i.items === 'function' ? i.items() : i.items) : [])]);
    return ['Edit', 'Format'].flatMap((bar) => walk(window.BeesonEditorShell.menuItems(bar)));
  })()`);
  assert.ok(menu.includes('Paste') && menu.includes('Bold') && menu.includes('Small') && menu.includes('Arrows'), menu.join(' | '));
  const controls = await page.evaluate(`[...document.querySelectorAll('${PANEL} [data-command], ${PANEL} [role="group"]')].map((e) => e.dataset.command ?? e.getAttribute('aria-label'))`);
  assert.ok(controls.includes('text.bold') && controls.includes('text.list.ul'), controls.join(' | '));
  assert.deepEqual(menu.filter((label) => [...Object.values(REMOVED), 'Baseline', 'Speech'].includes(label)), []);
  assert.deepEqual(controls.filter((id) => id in REMOVED || ['Size', 'Bullet'].includes(id)), []);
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

for (const [mark, slide, inner] of [['dots', DOTS, '<ul class="dots">\n        <li>Inner dot'], ['dashes', OLD, '<ul class="dashes">\n        <li>Inner dash']]) {
  test(`no kind is marked in the Format column for a list with ${mark}, and each kind replaces the ${mark}`, async (t) => {
    const page = await editor(t, { slide });
    const pressed = () => page.evaluate(`[...document.querySelectorAll('${PANEL} [aria-label="List"] button')].filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.getAttribute('aria-label'))`);
    const nested = `ul.${mark} ul.${mark} > li`;
    await select(page, nested);
    await openFormat(page);
    await frames(page);
    assert.deepEqual(await pressed(), []);
    await exec(page, 'text.list.ul');
    await frames(page);
    await byteExact(page, [[inner, inner.replace(` class="${mark}"`, '')]]);
    assert.deepEqual(await pressed(), ['Bullets']);
    await undo(page);
    await select(page, nested);
    await exec(page, 'text.list.ol');
    await frames(page);
    const list = `${inner}</li>\n      </ul>`;
    await byteExact(page, [[list, list.replace(`<ul class="${mark}">`, '<ol>').replace('</ul>', '</ol>')]]);
    assert.deepEqual(await pressed(), ['Numbers']);
    assert.deepEqual(page.errors, []);
  });
}

test('Arrows on a selected list with dashes replaces the dashes at both levels', async (t) => {
  const page = await editor(t, { slide: OLD });
  await click(page, '.reveal section.present #dashed');
  await exec(page, 'text.list.ul');
  await frames(page);
  await byteExact(page, [['<ul id="dashed" class="dashes">', '<ul id="dashed">'], ['<ul class="dashes">\n        <li>Inner dash', '<ul>\n        <li>Inner dash']]);
  assert.deepEqual(page.errors, []);
});

test('Clear Formatting still removes a raised number, a lowered number, small words, struck words, and a box', async (t) => {
  const page = await editor(t);
  const edits = [];
  for (const [slide, selector, was, now] of [
    [SCRIPTS, '#sup sup', '<sup>2,3</sup>', '2,3'],
    [SCRIPTS, '#sub sub', '<sub>2</sub>', '2'],
    [WORDS, 'td .small', '<span class="small">north</span>', 'north'],
    [OLD, '#struck s', '<s>old</s>', 'old'],
    [OLD, '#boxed .boxed', '<span class="tone-accent"><span class="boxed">framed</span></span>', 'framed'],
  ]) {
    await slideTo(page, slide);
    await select(page, selector, 0, null);
    await exec(page, 'text.clear');
    edits.push([was, now]);
    await byteExact(page, edits);
  }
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
  test(`the parts of the Text pane stay in place while a number is raised, and those that a paragraph has stay in place in every kind of list, on ${screen}`, async (t) => {
    const page = await editor(t, { size });
    const places = () => page.evaluate(`[...document.querySelectorAll('${PANEL} :is(button, input, h5, .ed-label)')].filter((e) => e.getClientRects().length).map((e) => { const r = e.getBoundingClientRect(); return [e.dataset.command ?? e.getAttribute('aria-label') ?? e.textContent, r.x, r.y, r.width, r.height]; })`);
    await select(page, '#plain');
    await openFormat(page);
    await frames(page);
    const start = await places();
    assert.ok(start.length > 15, `${start.length} parts`);
    const above = start.slice(0, start.findIndex(([name]) => name === 'Step of the color'));
    const kept = async () => (await places()).filter(([name]) => above.some(([of]) => of === name));
    for (const key of '^12 a') {
      await typeKeys(page, key);
      await frames(page);
      assert.deepEqual(await places(), start, `after ${key}`);
    }
    await page.waitFor(`window.BeesonEditor.render().includes('A plain text<sup>12</sup> a')`);
    for (const id of ['text.list.ul', 'text.list.ol', 'text.list.none']) {
      await exec(page, id);
      await frames(page);
      assert.deepEqual(await kept(), above, `after ${id}`);
    }
    for (const [slide, mark] of [[DOTS, 'dots'], [OLD, 'dashes']]) {
      await slideTo(page, slide);
      await select(page, `ul.${mark} ul.${mark} > li`);
      assert.deepEqual(await kept(), above, `in a list with ${mark}`);
    }
    assert.deepEqual(page.errors, []);
  });
}
