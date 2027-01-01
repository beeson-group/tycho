import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { deckUrl, launch } from '../scripts/chrome.mjs';
import { launch as launchDriver, serve } from '../scripts/webdriver.mjs';
import { click, drag, editorPage, frames, press, render, undo } from './helpers/editor.mjs';
import { js } from './helpers/steps.mjs';

const DECK = 'test/pages/editor-steps-column.html';
const SOURCE = readFileSync(DECK, 'utf8');
const geckodriver = !!process.env.GECKOWEBDRIVER || !spawnSync('geckodriver', ['--version']).error;
const SKIP = {
  chrome: false,
  firefox: !geckodriver && 'geckodriver is not installed',
  safari: !process.env.SAFARI && 'Safari opens a window, hence it is tested only with SAFARI=1',
};
const COLUMN = '.beeson-edit-side';
const ROW = (text) => `[...document.querySelectorAll('${COLUMN} .row')].find((r) => r.querySelector('.text').textContent.trim().startsWith(${js(text)}))`;
const STEP = (n) => `[...document.querySelectorAll('${COLUMN} .step')].find((s) => s.querySelector('.handle').textContent === ${js(String(n))})`;
const HANDLE = (n) => `${STEP(n)}.querySelector('.handle')`;
const MORE = (text) => `${ROW(text)}.querySelector('.more')`;
const GHOST = `!!document.querySelector('.beeson-steps-ghost')`;
const MENU = `document.querySelector('.beeson-edit-menu')`;
const MENUS = `[...document.querySelectorAll('.beeson-edit-menu')]`;

const KEYS = { Enter: '\ue007', Tab: '\ue004', Escape: '\ue00c', Delete: '\ue017', F10: '\ue03a', ContextMenu: null, Space: ' ', ArrowUp: '\ue013', ArrowDown: '\ue015', ArrowLeft: '\ue012', ArrowRight: '\ue014', Home: '\ue011', End: '\ue010', Shift: '\ue008', Alt: '\ue00a', Ctrl: '\ue009' };

const spaced = (from, to, n) => Array.from({ length: n }, (_, k) => ({ x: from.x + ((to.x - from.x) * (k + 1)) / n, y: from.y + ((to.y - from.y) * (k + 1)) / n }));

function inputOf(name, browser, page) {
  if (name === 'chrome') {
    const touch = (type, at) => page.send('Input.dispatchTouchEvent', { type, touchPoints: at ? [{ ...at, radiusX: 4, radiusY: 4, force: 1, id: 1 }] : [] });
    return {
      press: (keys) => press(page, keys),
      click: (at, options) => click(page, at, options),
      async drag(from, to, during) {
        await drag(page, from, { dx: to.x - from.x, dy: to.y - from.y, hold: true });
        await during?.();
        await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...to, button: 'left', clickCount: 1 });
      },
      async touch(from, to, lifted) {
        await touch('touchStart', from);
        await lifted();
        for (const at of spaced(from, to, 8)) await touch('touchMove', at);
        await frames(page);
        await touch('touchEnd');
      },
      async tap(at) {
        await touch('touchStart', at);
        await touch('touchEnd');
      },
    };
  }
  const perform = (actions) => browser.session('POST', '/actions', { actions });
  const move = ({ x, y }, duration = 0) => ({ type: 'pointerMove', x: Math.round(x), y: Math.round(y), origin: 'viewport', duration });
  const pointer = (pointerType, actions) => perform([{ type: 'pointer', id: pointerType, parameters: { pointerType }, actions }]);
  return {
    press(keys) {
      const values = keys.split('+').map((key) => KEYS[key]);
      return perform([{ type: 'key', id: 'keys', actions: [...values.map((value) => ({ type: 'keyDown', value })), ...values.toReversed().map((value) => ({ type: 'keyUp', value }))] }]);
    },
    click(at, { button = 'left', modifiers = '' } = {}) {
      const n = button === 'right' ? 2 : 0;
      const actions = [move(at), { type: 'pointerDown', button: n }, { type: 'pointerUp', button: n }];
      if (!modifiers) return pointer('mouse', actions);
      const idle = (k) => Array.from({ length: k }, () => ({ type: 'pause' }));
      return perform([
        { type: 'key', id: 'keys', actions: [{ type: 'keyDown', value: KEYS[modifiers] }, ...idle(3), { type: 'keyUp', value: KEYS[modifiers] }] },
        { type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions: [...idle(1), ...actions] },
      ]);
    },
    async drag(from, to, during) {
      await pointer('mouse', [move(from), { type: 'pointerDown', button: 0 }, ...spaced(from, to, 6).map((at) => move(at, 16))]);
      await frames(page);
      await during?.();
      await pointer('mouse', [{ type: 'pointerUp', button: 0 }]);
    },
    async touch(from, to, lifted) {
      await pointer('touch', [move(from), { type: 'pointerDown', button: 0 }]);
      await lifted();
      await pointer('touch', spaced(from, to, 8).map((at) => move(at, 16)));
      await frames(page);
      await pointer('touch', [{ type: 'pointerUp', button: 0 }]);
    },
    tap: (at) => pointer('touch', [move(at), { type: 'pointerDown', button: 0 }, { type: 'pointerUp', button: 0 }]),
  };
}

const retag = (line, index) => {
  const bare = line.replace(/ data-fragment-index="\d+"/, '').replace(/ data-final/, '').replace(/ class="fragment"/, '').replace(/(class="[^"]*?) fragment/, '$1');
  if (index === null) return bare;
  const tag = / class="/.test(bare) ? bare.replace(/(class="[^"]*)"/, '$1 fragment"') : bare.replace(/<(\w+)/, '<$1 class="fragment"');
  return tag.replace(/(class="[^"]*")/, index === 'last' ? '$1 data-final' : `$1 data-fragment-index="${index}"`);
};

const LOCKED = (text, source = SOURCE) => {
  const lines = source.split('\n').map((l) => (l.includes(text) ? l.replace(/^(\s*<[^>]*)>/, '$1 data-locked>') : l));
  assert.equal(lines.join('\n').length, source.length + ' data-locked'.length, `${text} is on one line of the deck`);
  return lines.join('\n');
};

const SHAPE = 'shape rounded';
function stepped(steps, source = SOURCE) {
  const lines = source.split('\n');
  for (const [text, index] of Object.entries(steps)) {
    const at = lines.flatMap((l, i) => (l.includes(text) ? [i] : []));
    assert.equal(at.length, 1, `${text} is on one line of the deck`);
    lines[at[0]] = retag(lines[at[0]], index);
  }
  return lines.join('\n');
}

const ROWS = `[...document.querySelectorAll('${COLUMN} .step')].map((s) => [s.querySelector('.handle').textContent, ...[...s.querySelectorAll('.row')].map((r) => {
  const glyph = r.querySelector(':scope > .beeson-icon, :scope > img') ? '▣ ' : '';
  const mark = r.querySelector('.more:not(.quiet)')?.title;
  return glyph + r.querySelector('.text').textContent.replace(/\\s+/g, ' ').trim() + (mark ? ' · ' + mark : '');
})])`;

for (const name of Object.keys(SKIP)) {
  describe(`in ${name}`, { skip: SKIP[name], concurrency: false }, () => {
    let browser;
    let site;
    before(async () => {
      browser = await (name === 'chrome' ? launch() : launchDriver(name));
      site = name === 'safari' ? await serve('.') : null;
    });
    after(async () => {
      await browser?.close();
      site?.close();
    });

    async function open(t, slide = 0, { text = SOURCE, width = 1600, height = 1000, mobile = false } = {}) {
      const deck = site ? `${site.origin}/${DECK}` : DECK;
      if (name === 'firefox') await browser.session('POST', '/window/rect', { width, height });
      const page = await editorPage(browser, { deck, text, query: 'edit&still&edit-platform=other', page: { width, height, mobile } });
      t.after(async () => {
        if (name === 'chrome') return page.close().catch(() => {});
        await page.goto(deckUrl(deck, 'still'));
        await page.evaluate('(localStorage.clear(), true)');
      });
      page.input = inputOf(name, browser, page);
      await page.evaluate(`(() => { const e = window.BeesonEditor; if (!e.state('view.steps').checked) e.exec('view.steps'); return true; })()`);
      await to(page, slide);
      return page;
    }

    async function to(page, slide) {
      await page.evaluate(`(Reveal.slide(${slide}), true)`);
      const first = await page.evaluate(`document.querySelectorAll('.reveal .slides > section')[${slide}].querySelector('h2').textContent`);
      await page.waitFor(`${ROW(first)} !== undefined`);
      await frames(page);
    }

    async function openLocked(t, row, slide = 0) {
      const page = await open(t, slide);
      await page.input.click(await at(page, ROW(row), { x: 0.3 }));
      await page.evaluate(`window.BeesonEditor.exec('arrange.lock')`);
      page.source = await render(page);
      await page.evaluate(`window.BeesonEditor.open(${js(page.source)})`);
      await to(page, slide);
      return page;
    }

    const at = (page, expression, { x = 0.5, y = 0.5 } = {}) => page.evaluate(`(() => {
      const el = ${expression};
      el.scrollIntoView({ block: 'nearest' });
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.left + r.width * ${x}), y: Math.round(r.top + r.height * ${y}) };
    })()`);
    const settle = async (page) => {
      await frames(page);
      await page.evaluate('window.BeesonEditor.status()');
      await frames(page);
    };
    const list = (page) => page.evaluate(ROWS);

    async function pick(page, ...labels) {
      await page.waitFor(`!!${MENU}`);
      for (const [depth, label] of labels.entries()) {
        const item = `[...(${MENUS}[${depth}]?.querySelectorAll('.item') ?? [])].find((i) => i.querySelector('.label').textContent === ${js(label)})`;
        await page.waitFor(`!!${item}`);
        assert.notEqual(await page.evaluate(`${item}.getAttribute('aria-disabled')`), 'true', `${label} is enabled`);
        if (name === 'chrome') await page.input.click(await at(page, item));
        else await page.evaluate(`(${item}.click(), true)`);
      }
      await page.waitFor(`!${MENU}`);
      await settle(page);
    }

    async function menu(page, text, ...labels) {
      const plus = await page.evaluate(`${MORE(text)}.title === 'Add Step'`);
      await page.input.click(await at(page, ROW(text), { x: 0.3 }), plus ? { button: 'right' } : {});
      await frames(page);
      if (!plus) await page.input.click(await at(page, MORE(text)));
      await pick(page, ...labels);
    }

    async function done(page, want, what, { entries = 1 } = {}) {
      assert.equal(await render(page), want, what);
      for (let k = 0; k < entries; k++) await undo(page);
      await settle(page);
      assert.equal(await render(page), page.source, `Undo after ${what}`);
      assert.equal((await page.evaluate('window.BeesonEditor.status()')).undo, false, `${what} is one entry of the history`);
    }

    const LIST = [
      ['0', 'Heading words', 'Foot words'],
      ['1', 'Alpha words'],
      ['2', 'First item'],
      ['3', 'Second item'],
      ['4', 'Third item'],
      ['5', 'Omega words', '▣ Shape'],
    ];

    test('the column is a numbered list: 0 for With the Slide, one grip per step, a picture before a shape, a table, and a figure, and an icon for Fade Out, Play, and Show Last', { timeout: 60_000 }, async (t) => {
      const page = await open(t);
      assert.deepEqual(await list(page), LIST);
      assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('${COLUMN} .more')].map((b) => [b.title, b.getAttribute('aria-label')].join())`), ['Add Step,Add Step', 'Add Step,Add Step', ...Array(6).fill('Fade In,Fade In')]);
      assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('${COLUMN} .step')].map((s) => [s.querySelector('.handle').title, s.querySelectorAll('.handle svg').length, s.querySelectorAll('.row .handle').length])`),
        [['With the Slide', 0, 0], ...[1, 2, 3, 4, 5].map((k) => [`Step ${k}`, 1, 0])]);
      await to(page, 2);
      assert.deepEqual(await list(page), [['0', 'Without steps', 'Plain one', 'Plain two', '▣ Row one saddle Row two center', '▣ Figure']]);
      await to(page, 3);
      assert.deepEqual(await list(page), [['0', 'Kinds of steps', '▣ a = 1 b = 2'], ['1', '▣ Point saddle Other center · Fade Out'], ['2', '▣ Video · Play'], ['3', '▣ b = 2'], ['4', 'Closing words · Show Last']]);
      assert.deepEqual(page.errors, []);
    });

    const DRAGS = [
      ['a drag of the number 1 behind the last step', () => HANDLE(1), () => [STEP(5), 1.2], { 'Alpha words': 5, 'First item': 1, 'Second item': 2, 'Third item': 3, 'Omega words': 4, [SHAPE]: 4 }],
      ['a drag of the number of a step with two rows before the first step', () => HANDLE(5), () => [STEP(1), -0.1], { 'Alpha words': 2, 'First item': 3, 'Second item': 4, 'Third item': 5, 'Omega words': 1, [SHAPE]: 1 }],
      ['a drag of a number onto another step', () => HANDLE(3), () => [STEP(1), 0.5], { 'Second item': 1, 'Third item': 3, 'Omega words': 4, [SHAPE]: 4 }],
      ['a drag of a row onto a step', () => ROW('First item'), () => [STEP(1), 0.5], { 'First item': 1, 'Second item': 2, 'Third item': 3, 'Omega words': 4, [SHAPE]: 4 }],
      ['a drag of a row between two steps', () => ROW('Omega words'), () => [STEP(2), -0.15], { 'First item': 3, 'Second item': 4, 'Third item': 5, 'Omega words': 2, [SHAPE]: 6 }],
      ['a drag of a row onto 0', () => ROW('Second item'), () => [STEP(0), 0.5], { 'Second item': null, 'Third item': 3, 'Omega words': 4, [SHAPE]: 4 }],
      ['a drag of a row of 0 onto a step', () => ROW('Foot words'), () => [STEP(3), 0.5], { 'Foot words': 3 }],
      ['a drag of a number onto 0', () => HANDLE(5), () => [STEP(0), 0.5], { 'Omega words': null, [SHAPE]: null }],
    ];

    for (const [what, from, onto, want] of DRAGS) {
      test(`${what} moves its rows, and Undo gives the deck before`, { timeout: 60_000 }, async (t) => {
        const page = await open(t);
        const before = await list(page);
        const a = await at(page, from());
        const [target, y] = onto();
        const b = await at(page, target, { y });
        await page.input.drag(a, { x: a.x, y: b.y }, async () => {
          assert.equal(await page.evaluate(GHOST), true, 'the row is carried by the pointer');
          assert.equal(await render(page), SOURCE, 'the deck is not changed before the drop');
        });
        await settle(page);
        assert.equal(await page.evaluate(GHOST), false);
        await done(page, stepped(want), what);
        assert.deepEqual(await list(page), before);
        assert.deepEqual(page.errors, []);
      });
    }

    test('a drag of one of several selected rows moves all of them, and Escape or a drop at the same place leaves the deck', { timeout: 60_000 }, async (t) => {
      const page = await open(t);
      const row = async (text) => at(page, ROW(text), { x: 0.3 });
      const own = await row('Second item');
      await page.input.drag(own, { x: own.x, y: own.y + 8 });
      await settle(page);
      assert.equal(await render(page), SOURCE, 'a drop at the same place');
      await page.input.click(await row('First item'));
      await page.input.click(await row('Third item'), { modifiers: 'Shift' });
      await settle(page);
      assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('${COLUMN} .row.selected .text')].map((x) => x.textContent)`), ['First item', 'Third item']);
      const a = await row('First item');
      const b = await at(page, STEP(1));
      await page.input.drag(a, { x: a.x, y: b.y }, async () => page.input.press('Escape'));
      await settle(page);
      assert.equal(await page.evaluate(GHOST), false, 'Escape ends the drag');
      assert.equal(await render(page), SOURCE);
      await page.input.click(await row('First item'));
      await page.input.click(await row('Third item'), { modifiers: 'Shift' });
      await settle(page);
      await page.input.drag(a, { x: a.x, y: b.y });
      await settle(page);
      await done(page, stepped({ 'First item': 1, 'Third item': 1, 'Second item': 2, 'Omega words': 3, [SHAPE]: 3 }), 'the drag of two rows onto a step');
      assert.deepEqual(page.errors, []);
    });

    test('the plus of a row of 0 adds a step for it, and for all items of a list one step each', { timeout: 60_000 }, async (t) => {
      const page = await open(t, 2);
      await page.input.click(await at(page, MORE('Plain two')));
      await settle(page);
      await done(page, stepped({ 'Plain two': 1 }), 'the plus of an item');
      await page.input.click(await at(page, ROW('Plain one'), { x: 0.3 }));
      await page.input.click(await at(page, ROW('Plain two'), { x: 0.3 }), { modifiers: 'Shift' });
      await settle(page);
      await page.input.click(await at(page, MORE('Plain one')));
      await settle(page);
      await done(page, stepped({ 'Plain one': 1, 'Plain two': 2 }), 'the plus of a whole list');
      assert.deepEqual(page.errors, []);
    });

    const LABELS = `${MENUS}.at(-1) && [...${MENUS}.at(-1).children].map((i) => (i.matches('.rule') ? '—' : (i.getAttribute('aria-checked') === 'true' ? '✓ ' : '') + i.querySelector('.label').textContent + (i.querySelector('.keys').textContent ? ' ' + i.querySelector('.keys').textContent : '')))`;

    test('the menu of a row is the same from its dots and from a right-click, and names only what applies', { timeout: 60_000 }, async (t) => {
      const page = await open(t);
      const labels = async (text, by) => {
        await page.input.click(await at(page, ROW(text), { x: 0.3 }), by === 'right' ? { button: 'right' } : {});
        if (by !== 'right') await page.input.click(await at(page, MORE(text)));
        await page.waitFor(`!!${MENU}`);
        const out = await page.evaluate(LABELS);
        await page.input.press('Escape');
        await page.waitFor(`!${MENU}`);
        return out;
      };
      const item = ['✓ Fade In', 'Fade Out', '—', 'Step 2', 'Show Last', '—', 'List All at Once', '✓ List Item by Item'];
      assert.deepEqual(await labels('First item'), item);
      assert.deepEqual(await labels('First item', 'right'), item);
      assert.deepEqual(await labels('Alpha words', 'right'), ['✓ Fade In', 'Fade Out', '—', 'Step 1', 'Show Last']);
      assert.deepEqual(await labels('Heading words', 'right'), ['Step']);
      await page.input.click(await at(page, ROW('Third item'), { x: 0.3 }), { button: 'right' });
      await page.waitFor(`!!${MENU}`);
      await page.input.press('ArrowDown');
      await page.input.press('ArrowDown');
      await page.input.press('ArrowDown');
      await page.input.press('ArrowRight');
      await page.waitFor(`${MENUS}.length === 2`);
      assert.deepEqual(await page.evaluate(LABELS), ['With the Slide', 'Step 1', 'Step 2', 'Step 3', '✓ Step 4', 'Step 5', 'New Step']);
      await page.input.press('Escape');
      await page.input.press('Escape');
      await to(page, 2);
      assert.deepEqual(await labels('Row one', 'right'), ['Step', '—', 'Table All at Once', 'Table Row by Row']);
      await to(page, 3);
      assert.deepEqual(await labels('Video', 'right'), ['Fade In', '✓ Play', 'Fade Out', '—', 'Step 2', 'Show Last']);
      await page.input.click(await at(page, ROW('b = 2'), { x: 0.3 }), { button: 'right' });
      await settle(page);
      assert.equal(await page.evaluate(`!!${MENU}`), false, 'the lines of code do not have a menu');
      assert.deepEqual(page.errors, []);
    });

    const TABLE = '  <table>\n    <tbody>\n      <tr><td>Row one</td><td>saddle</td></tr>\n      <tr><td>Row two</td>';
    const ENTRIES = [
      [0, 'Alpha words', ['Fade Out'], () => SOURCE.replace('class="fragment" data-fragment-index="1">Alpha', 'class="fragment fade-out" data-fragment-index="1">Alpha')],
      [3, 'Point', ['Fade In'], () => SOURCE.replace('<table class="fragment fade-out"', '<table class="fragment"')],
      [3, 'Video', ['Fade In'], () => SOURCE.replace('<video class="fragment play"', '<video class="fragment"')],
      [3, 'Video', ['Fade Out'], () => SOURCE.replace('<video class="fragment play"', '<video class="fragment fade-out"')],
      [0, 'Third item', ['Step', 'With the Slide'], () => stepped({ 'Third item': null, 'Omega words': 4, [SHAPE]: 4 })],
      [0, 'Third item', ['Step', 'Step 1'], () => stepped({ 'Third item': 1, 'Omega words': 4, [SHAPE]: 4 })],
      [0, 'First item', ['Step', 'Step 5'], () => stepped({ 'First item': 4, 'Second item': 2, 'Third item': 3, 'Omega words': 4, [SHAPE]: 4 })],
      [0, 'Omega words', ['Step', 'New Step'], () => stepped({ 'Omega words': 6 })],
      [0, 'Omega words', ['Show Last'], () => stepped({ 'Omega words': 'last' })],
      [3, 'Closing words', ['Show Last'], () => stepped({ 'Closing words': 4 }).replace('data-line-numbers="1|2"', 'data-line-numbers="1|2" data-fragment-index="3"')],
      [0, 'First item', ['List All at Once'], () => stepped({ 'First item': null, 'Second item': null, 'Third item': null, 'Omega words': 3, [SHAPE]: 3 }).replace('<ul>\n    <li>First', '<ul class="fragment" data-fragment-index="2">\n    <li>First')],
      [1, 'One item', ['List Item by Item'], () => stepped({ 'Two item': 3, 'Three item': 4, 'After the list': 5 })],
      [2, 'Row one', ['Table All at Once'], () => SOURCE.replace(TABLE, TABLE.replace('<table>', '<table class="fragment" data-fragment-index="1">'))],
      [2, 'Row one', ['Table Row by Row'], () => stepped({ '<tr><td>Row one': 1, '<tr><td>Row two': 2 })],
    ];
    for (const [slide, row, labels, want] of ENTRIES) {
      test(`${labels.join(' › ')} on ${row} gives its state, and Undo gives the deck before`, { timeout: 60_000 }, async (t) => {
        const page = await open(t, slide);
        await menu(page, row, ...labels);
        await done(page, want(), labels.join(' › '));
        assert.deepEqual(page.errors, []);
      });
    }

    test('Play on a video with Fade In gives its state, and Undo gives the deck before', { timeout: 60_000 }, async (t) => {
      const text = SOURCE.replace('<video class="fragment play"', '<video class="fragment"');
      const page = await open(t, 3, { text });
      await menu(page, 'Video', 'Play');
      await done(page, SOURCE, 'Play');
      assert.deepEqual(page.errors, []);
    });

    test('List Item by Item and List All at Once are opposites: one after the other gives the state before byte for byte, with one check mark, and Undo after each gives the state before', { timeout: 90_000 }, async (t) => {
      const page = await open(t, 1);
      const marked = () => page.evaluate(`(${LABELS}).filter((l) => l.startsWith('✓') && l.includes('List'))`);
      const checks = async () => {
        await page.input.click(await at(page, ROW('One item'), { x: 0.3 }), { button: 'right' });
        await page.waitFor(`!!${MENU}`);
        const out = await marked();
        await page.input.press('Escape');
        await page.waitFor(`!${MENU}`);
        return out;
      };
      const once = SOURCE;
      const each = stepped({ 'Two item': 3, 'Three item': 4, 'After the list': 5 });
      assert.deepEqual(await checks(), ['✓ List All at Once'], 'items at one step are shown all at once');
      await menu(page, 'One item', 'List Item by Item');
      assert.equal(await render(page), each, 'the second state');
      assert.deepEqual(await checks(), ['✓ List Item by Item']);
      await menu(page, 'One item', 'List All at Once');
      assert.equal(await render(page), once, 'the third state is the first state');
      assert.deepEqual(await checks(), ['✓ List All at Once']);
      await menu(page, 'One item', 'List All at Once');
      assert.equal(await render(page), once, 'the entry with the check mark changes nothing');
      await undo(page);
      await settle(page);
      assert.equal(await render(page), each, 'Undo after List All at Once');
      await undo(page);
      await settle(page);
      assert.equal(await render(page), once, 'Undo after List Item by Item');
      assert.deepEqual(page.errors, []);
    });

    test('items that were moved to one step one by one have the check mark at List All at Once', { timeout: 60_000 }, async (t) => {
      const page = await open(t);
      for (const item of ['Second item', 'Third item']) await menu(page, item, 'Step', 'Step 2');
      assert.equal(await render(page), stepped({ 'Second item': 2, 'Third item': 2, 'Omega words': 3, [SHAPE]: 3 }));
      await page.input.click(await at(page, ROW('First item'), { x: 0.3 }), { button: 'right' });
      await page.waitFor(`!!${MENU}`);
      assert.deepEqual((await page.evaluate(LABELS)).slice(-2), ['✓ List All at Once', 'List Item by Item']);
      await page.input.press('Escape');
      await page.waitFor(`!${MENU}`);
      const before = await render(page);
      await menu(page, 'First item', 'List Item by Item');
      assert.equal(await render(page), SOURCE);
      await menu(page, 'First item', 'List All at Once');
      assert.equal(await render(page), before);
      assert.deepEqual(page.errors, []);
    });

    const moved = (from, onto, y) => async (page) => {
      const a = await at(page, from());
      const b = await at(page, onto(), { y });
      await page.input.drag(a, { x: a.x, y: b.y });
    };
    const entry = (row, ...labels) => (page) => menu(page, row, ...labels);
    const keys = (row, id) => async (page) => {
      await page.input.click(await at(page, ROW(row), { x: 0.3 }));
      await page.evaluate(`window.BeesonEditor.exec(${js(id)})`);
    };
    const together = (rows, then) => async (page) => {
      await page.input.click(await at(page, ROW(rows[0]), { x: 0.3 }));
      for (const row of rows.slice(1)) await page.input.click(await at(page, ROW(row), { x: 0.3 }), { modifiers: 'Shift' });
      await settle(page);
      await then(page);
    };
    const AROUND = [
      ['Second item', 0, [
        ['With the Slide of the row before it', entry('First item', 'Step', 'With the Slide'), { 'First item': null }],
        ['New Step of a row before it', entry('Alpha words', 'Step', 'New Step'), { 'Alpha words': 6, 'First item': 1 }],
        ['its step chosen for another row', entry('First item', 'Step', 'Step 3'), { 'First item': 3 }],
        ['a later row chosen for the first step', entry('Third item', 'Step', 'Step 1'), { 'Third item': 1, 'Omega words': 4, [SHAPE]: 4 }],
        ['Show Last of the row before it', entry('First item', 'Show Last'), { 'First item': 'last' }],
        ['List All at Once', entry('First item', 'List All at Once'), () => stepped({ 'First item': null, 'Third item': null, 'Omega words': 4, [SHAPE]: 4 }, LOCKED('Second item')).replace('<ul>\n    <li>First', '<ul class="fragment" data-fragment-index="2">\n    <li>First')],
        ['a drag of a later step to the front', moved(() => HANDLE(5), () => STEP(1), -0.1), { 'Omega words': 1, [SHAPE]: 1, 'Alpha words': 2, 'First item': 4, 'Third item': 5 }],
        ['a drag of a row onto it', moved(() => ROW('Third item'), () => STEP(3), 0.5), { 'Third item': 3, 'Omega words': 4, [SHAPE]: 4 }],
        ['a drag of a row to the place before it, where there is no number left', moved(() => ROW('Third item'), () => STEP(3), -0.15), {}],
        ['a drag of its own row', moved(() => ROW('Second item'), () => STEP(1), 0.5), {}],
        ['a drag of its own number', moved(() => HANDLE(3), () => STEP(1), 0.5), {}],
        ['Move Step Earlier of the row after it', keys('Third item', 'steps.earlier'), { 'First item': 4, 'Third item': 2 }],
        ['Move Step Later of the row before it', keys('First item', 'steps.later'), { 'First item': 4, 'Third item': 2 }],
        ['Move Step Earlier of its own row', keys('Second item', 'steps.earlier'), {}],
        ['Delete on its own row', async (page) => {
          await page.input.click(await at(page, ROW('Second item'), { x: 0.3 }));
          await page.input.press('Delete');
        }, {}],
        ['Delete on it and another row', together(['Second item', 'Third item'], (page) => page.input.press('Delete')), { 'Third item': null, 'Omega words': 4, [SHAPE]: 4 }],
        ['Fade Out on it and two other rows', together(['Alpha words', 'Second item', 'Third item'], async (page) => {
          await page.input.click(await at(page, MORE('Third item')));
          await pick(page, 'Fade Out');
        }), () => LOCKED('Second item').replace('class="fragment" data-fragment-index="1">Alpha', 'class="fragment fade-out" data-fragment-index="1">Alpha').replace('class="fragment" data-fragment-index="4">Third', 'class="fragment fade-out" data-fragment-index="4">Third')],
      ]],
      ['Omega words', 0, [
        ['a drag of the number of its step to the front, which moves the other row', moved(() => HANDLE(5), () => STEP(1), -0.1), { [SHAPE]: 1, 'Alpha words': 2, 'First item': 3, 'Second item': 4, 'Third item': 6 }],
        ['a drag of the number of its step onto another step', moved(() => HANDLE(5), () => STEP(2), 0.5), { [SHAPE]: 2 }],
        ['a drag of the number of its step onto 0', moved(() => HANDLE(5), () => STEP(0), 0.5), { [SHAPE]: null }],
      ]],
      ['Two item', 1, [
        ['List Item by Item', entry('One item', 'List Item by Item'), { 'Three item': 3, 'After the list': 4 }],
        ['List All at Once', entry('One item', 'List All at Once'), {}],
      ]],
      ['Plain one', 2, [
        ['List Item by Item of an item without a step', entry('Plain two', 'List Item by Item'), { 'Plain two': 1 }],
        ['the plus of all items', together(['Plain one', 'Plain two'], async (page) => page.input.click(await at(page, MORE('Plain two')))), { 'Plain two': 1 }],
      ]],
      ['Video', 3, [
        ['With the Slide of the row before it', entry('Point', 'Step', 'With the Slide'), () => LOCKED('<video').replace('<table class="fragment fade-out" data-fragment-index="1">', '<table>')],
      ]],
      ['a = 1', 3, [
        ['With the Slide of a row before its line', entry('Point', 'Step', 'With the Slide'), () => LOCKED('<pre>').replace('data-fragment-index="2" src=', 'data-fragment-index="1" src=').replace('<table class="fragment fade-out" data-fragment-index="1">', '<table>')],
        ['a drag of a row behind its line, which does not have a number', moved(() => ROW('Video'), () => STEP(4), -0.15), {}],
      ]],
    ];
    for (const [locked, slide, cases] of AROUND) {
      test(`a locked row keeps its number and its markup, and the others go around it (${locked} on slide ${slide + 1})`, { timeout: 120_000 }, async (t) => {
        const text = LOCKED({ Video: '<video', 'a = 1': '<pre>' }[locked] ?? locked);
        const page = await openLocked(t, locked, slide);
        assert.equal(page.source, text);
        for (const [what, act, want] of cases) {
          await act(page);
          await settle(page);
          const to = typeof want === 'function' ? want() : stepped(want, text);
          if (to === text) {
            assert.equal(await render(page), text, what);
            assert.equal((await page.evaluate('window.BeesonEditor.status()')).undo, false, what);
          } else await done(page, to, what);
          assert.equal(await page.evaluate(`!!${MENU}`), false, `the menu is closed after ${what}`);
        }
        assert.deepEqual(page.errors, []);
      });
    }

    test('a locked row has no button and no menu, and Unlock gives them back', { timeout: 60_000 }, async (t) => {
      const page = await openLocked(t, 'Second item');
      const buttons = () => page.evaluate(`[...document.querySelectorAll('${COLUMN} .row')].filter((r) => !r.querySelector('.more')).map((r) => r.querySelector('.text').textContent.trim())`);
      assert.deepEqual(await list(page), LIST);
      assert.deepEqual(await buttons(), ['Second item']);
      await page.input.click(await at(page, ROW('Second item'), { x: 0.3 }), { button: 'right' });
      await settle(page);
      assert.equal(await page.evaluate(`!!${MENU}`), false, 'a right-click');
      await page.input.click(await at(page, ROW('Second item'), { x: 0.3 }));
      await page.input.press('Enter');
      await settle(page);
      assert.equal(await page.evaluate(`!!${MENU}`), false, 'Enter');
      assert.deepEqual(await page.evaluate(`['steps.earlier', 'steps.later', 'steps.add', 'steps.remove'].map((id) => window.BeesonEditor.state(id).enabled)`), [false, false, false, false]);
      await page.evaluate(`window.BeesonEditor.exec('arrange.unlock')`);
      await settle(page);
      assert.deepEqual(await buttons(), []);
      assert.equal(await render(page), SOURCE);
      await page.evaluate(`window.BeesonEditor.exec('arrange.lock')`);
      await settle(page);
      assert.deepEqual(await buttons(), ['Second item']);
      assert.deepEqual(page.errors, []);
    });

    test('a delay on a locked row stays as it is when another row is moved', { timeout: 60_000 }, async (t) => {
      const page = await open(t);
      await page.evaluate(`window.BeesonEditor.exec('steps.start', { el: document.querySelector('.reveal section.present li'), start: 'after' })`);
      await page.input.click(await at(page, ROW('Alpha words'), { x: 0.3 }));
      await page.evaluate(`window.BeesonEditor.exec('arrange.lock')`);
      const delayed = (steps) => stepped(steps).replace('"1">Alpha', '"1" data-autoslide="500" data-locked>Alpha');
      assert.equal(await render(page), delayed({}));
      await menu(page, 'First item', 'Step', 'New Step');
      assert.equal(await render(page), delayed({ 'First item': 5, 'Second item': 2, 'Third item': 3, 'Omega words': 4, [SHAPE]: 4 }));
      assert.deepEqual(page.errors, []);
    });

    test('the step of a locked line of code without a number cannot be chosen for another row', { timeout: 60_000 }, async (t) => {
      const page = await openLocked(t, 'a = 1', 3);
      await page.input.click(await at(page, ROW('Video'), { x: 0.3 }));
      await page.input.click(await at(page, MORE('Video')));
      await page.waitFor(`!!${MENU}`);
      const step = `[...${MENU}.querySelectorAll('.item')].find((i) => i.querySelector('.label').textContent === 'Step')`;
      if (name === 'chrome') await page.input.click(await at(page, step));
      else await page.evaluate(`(${step}.click(), true)`);
      await page.waitFor(`${MENUS}.length === 2`);
      assert.deepEqual(await page.evaluate(`[...${MENUS}[1].querySelectorAll('.item')].filter((i) => i.getAttribute('aria-disabled') === 'true').map((i) => i.querySelector('.label').textContent)`), ['Step 3']);
      assert.deepEqual(page.errors, []);
    });

    const FOCUS = `document.activeElement?.closest('${COLUMN} .row')?.querySelector('.text').textContent ?? null`;

    test('every row is reached by Tab, its menu opens with the keyboard, and it is moved to another step without the mouse', { timeout: 60_000 }, async (t) => {
      const page = await open(t);
      await page.evaluate(`(document.querySelector('${COLUMN} .play').focus(), true)`);
      const reached = [];
      for (let k = 0; k < 8; k++) {
        await page.input.press('Tab');
        reached.push(await page.evaluate(FOCUS));
      }
      assert.deepEqual(reached, ['Heading words', 'Foot words', 'Alpha words', 'First item', 'Second item', 'Third item', 'Omega words', 'Shape']);
      for (let k = 0; k < 4; k++) await page.input.press('Shift+Tab');
      assert.equal(await page.evaluate(FOCUS), 'First item');
      await settle(page);
      const move = (keys, id) => (name === 'safari' ? page.evaluate(`window.BeesonEditor.exec('${id}')`) : page.input.press(keys));
      await move('Alt+ArrowDown', 'steps.later');
      await settle(page);
      assert.equal(await render(page), stepped({ 'First item': 3, 'Second item': 2 }), 'Alt+ArrowDown moves the row that Tab reached');
      assert.equal(await page.evaluate(FOCUS), 'First item', 'the focus stays at the moved row');
      await move('Alt+ArrowUp', 'steps.earlier');
      await settle(page);
      assert.equal(await render(page), SOURCE);
      for (const keys of ['Enter', 'Space', ...(name === 'safari' ? [] : ['Shift+F10'])]) {
        await page.input.press(keys);
        await page.waitFor(`!!${MENU}`);
        await page.input.press('Escape');
        await page.waitFor(`!${MENU}`);
        assert.equal(await page.evaluate(FOCUS), 'First item', `the focus is back after ${keys} and Escape`);
      }
      await page.input.press('Enter');
      await page.waitFor(`!!${MENU}`);
      for (const k of ['ArrowDown', 'ArrowDown', 'Enter', 'ArrowDown', 'Enter']) await page.input.press(k);
      await page.waitFor(`!${MENU}`);
      await settle(page);
      assert.equal(await render(page), stepped({ 'First item': 1, 'Second item': 2, 'Third item': 3, 'Omega words': 4, [SHAPE]: 4 }), 'Step › Step 1 by keys');
      assert.equal(await page.evaluate(FOCUS), 'First item');
      await page.input.press('Delete');
      await settle(page);
      assert.equal(await render(page), stepped({ 'First item': null, 'Second item': 2, 'Third item': 3, 'Omega words': 4, [SHAPE]: 4 }), 'Delete shows the row with the slide');
      assert.deepEqual(page.errors, []);
    });

    test('a click on a row selects its element on the slide, and a click on the element selects its row', { timeout: 60_000 }, async (t) => {
      const page = await open(t);
      await page.input.click(await at(page, ROW('Second item'), { x: 0.3 }));
      await settle(page);
      assert.deepEqual(await page.evaluate('window.BeesonEditor.selection().map((e) => e.textContent)'), ['Second item']);
      assert.equal(await page.evaluate(`getComputedStyle(${ROW('Second item')}).boxShadow`), 'none', 'a selected row has no ring');
      await page.input.click(await at(page, `document.querySelector('.reveal section.present > p:last-of-type')`, { x: 0.05 }));
      await settle(page);
      assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('${COLUMN} .row.selected .text')].map((x) => x.textContent)`), ['Omega words']);
      await page.input.click(await at(page, HANDLE(5)));
      await settle(page);
      assert.equal(await page.evaluate('window.BeesonEditor.selection().length'), 2, 'the number selects all rows of its step');
      assert.equal(await render(page), SOURCE);
      assert.deepEqual(page.errors, []);
    });

    const LIFTED = `${GHOST} && !!document.querySelector('${COLUMN} .row.away')`;

    for (const [what, from] of [['number', () => HANDLE(2)], ['row', () => ROW('First item')]]) {
      test(`on a phone, a drag of a ${what} by touch moves it onto a step`, { timeout: 60_000, skip: name === 'safari' && 'safaridriver does not send touches on macOS' }, async (t) => {
        const page = await open(t, 0, { width: 390, height: 844, mobile: true });
        const a = await at(page, from(), { x: 0.3 });
        const b = await at(page, STEP(1));
        await page.input.touch(a, { x: a.x, y: b.y }, () => (what === 'row' ? page.waitFor(LIFTED) : null));
        await settle(page);
        await done(page, stepped({ 'First item': 1, 'Second item': 2, 'Third item': 3, 'Omega words': 4, [SHAPE]: 4 }), `the drag of a ${what} by touch`);
        assert.deepEqual(page.errors, []);
      });
    }

    test('on a phone, a tap selects a row, its dots open the menu, and a swipe over the rows scrolls the list', { timeout: 60_000, skip: name === 'safari' && 'safaridriver does not send touches on macOS' }, async (t) => {
      const page = await open(t, 0, { width: 390, height: 844, mobile: true });
      await page.input.tap(await at(page, ROW('First item'), { x: 0.3 }));
      await page.waitFor(`${ROW('First item')}.classList.contains('selected')`);
      await page.input.tap(await at(page, MORE('First item')));
      await page.waitFor(`!!${MENU}`);
      await page.input.tap(await at(page, `[...${MENU}.querySelectorAll('.item')].find((i) => i.textContent.startsWith('Fade Out'))`));
      await page.waitFor(`!${MENU}`);
      await settle(page);
      await done(page, SOURCE.replace('class="fragment" data-fragment-index="2">First', 'class="fragment fade-out" data-fragment-index="2">First'), 'Fade Out by taps');
      if (name === 'chrome') {
        const a = await at(page, ROW('Third item'), { x: 0.3 });
        const scrolled = `document.querySelector('${COLUMN} .rows').scrollTop`;
        const top = await page.evaluate(scrolled);
        await page.input.touch(a, { x: a.x, y: a.y - 120 }, () => null);
        await page.waitFor(`${scrolled} > ${top}`);
        assert.equal(await render(page), SOURCE);
      }
      assert.deepEqual(page.errors, []);
    });

    const PLACES = `(() => {
      const box = (el) => { const r = el.getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; };
      const out = {};
      for (const [what, selector] of [['tabs', '.beeson-edit-inspector .tabs'], ['format', '.beeson-edit-inspector .tabs button:first-child'], ['steps', '.beeson-edit-inspector .tabs button:last-child'], ['play', '${COLUMN} .play'], ['list', '${COLUMN} .rows'], ['inspector', '.beeson-edit-inspector'], ['slide', '.reveal .slides'], ['toolbar', '.beeson-edit-header']]) out[what] = box(document.querySelector(selector));
      for (const r of document.querySelectorAll('${COLUMN} .row')) out['row ' + r.querySelector('.text').textContent.trim()] = [box(r), box(r.querySelector('.text')), r.querySelector('.more') ? box(r.querySelector('.more')) : null];
      document.querySelectorAll('${COLUMN} .handle').forEach((h, k) => { out['number ' + k] = [box(h), box(h.lastElementChild)]; });
      return out;
    })()`;

    test('the other parts stay in place when an effect, Show Last, or the number of a step changes, while the steps play, and when Format is opened', { timeout: 90_000 }, async (t) => {
      const page = await open(t, 1);
      await page.input.click(await at(page, ROW('After the list'), { x: 0.3 }));
      await settle(page);
      const before = await page.evaluate(PLACES);
      const run = async (id, arg) => {
        await page.evaluate(`window.BeesonEditor.exec(${js(id)}, { els: [document.querySelector('.reveal section.present > p:last-of-type')], ...${js(arg)} })`);
        await settle(page);
      };
      await run('steps.effect', { effect: 'out' });
      assert.deepEqual(await page.evaluate(PLACES), before, 'after Fade Out');
      await run('steps.final', { on: true });
      assert.deepEqual(await page.evaluate(PLACES), before, 'after Show Last');
      await run('steps.set', { to: 1 });
      const joined = await page.evaluate(PLACES);
      for (const part of ['tabs', 'format', 'steps', 'play', 'list', 'inspector', 'slide', 'toolbar', 'row Shown at once', 'row Before the list', 'row One item', 'row Two item', 'row Three item', 'number 0', 'number 1', 'number 2']) assert.deepEqual(joined[part], before[part], `${part} after another step number`);
      assert.deepEqual(joined['row After the list'][0][2], before['row After the list'][0][2], 'the width of the row');
      await page.evaluate(`window.BeesonEditor.undo()`);
      await settle(page);
      await page.evaluate(`(window.BeesonEditor.exec('steps.preview'), true)`);
      await page.waitFor(`!!document.querySelector('${COLUMN} .step.now')`);
      const playing = await page.evaluate(PLACES);
      assert.deepEqual(playing, before, 'while the steps play');
      await page.evaluate(`window.BeesonEditor.exec('steps.preview')`);
      await page.evaluate(`window.BeesonEditor.exec('shell.format')`);
      await settle(page);
      const tabs = await page.evaluate(`['first', 'last'].map((k) => { const r = document.querySelector('.beeson-edit-inspector .tabs button:' + k + '-child').getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; })`);
      assert.deepEqual(tabs, [before.format, before.steps], 'the tabs when Format is opened');
      assert.deepEqual(page.errors, []);
    });

    test('a drag without a change of the steps does not restyle the slides and does not draw the numbers on the slide again', { timeout: 60_000 }, async (t) => {
      const page = await open(t);
      const a = await at(page, ROW('Second item'), { x: 0.3 });
      await page.input.click(a);
      await settle(page);
      await page.evaluate(`(() => {
        window.__work = [];
        new MutationObserver((records) => window.__work.push(...records.filter((r) => r.oldValue !== document.documentElement.getAttribute(r.attributeName)).map((r) => r.attributeName))).observe(document.documentElement, { attributes: true, attributeOldValue: true });
        new MutationObserver(() => window.__work.push('numbers')).observe(document.querySelector('.beeson-badges'), { childList: true });
        return true;
      })()`);
      await page.input.drag(a, { x: a.x, y: a.y + 8 }, async () => assert.equal(await page.evaluate(GHOST), true));
      await settle(page);
      assert.deepEqual(await page.evaluate('window.__work'), []);
      assert.equal(await render(page), SOURCE);
      assert.deepEqual(page.errors, []);
    });

    test('the list is built again only when the steps change', { timeout: 60_000 }, async (t) => {
      const page = await open(t);
      await page.evaluate(`(() => {
        window.__built = 0;
        new MutationObserver((records) => { window.__built += records.length; }).observe(document.querySelector('${COLUMN} .rows'), { childList: true });
        return true;
      })()`);
      for (const text of ['Alpha words', 'Third item', 'Omega words']) await page.input.click(await at(page, ROW(text), { x: 0.3 }));
      await page.evaluate(`window.BeesonEditor.exec('arrange.nudge.right')`);
      await page.evaluate(`(window.dispatchEvent(new Event('resize')), true)`);
      await settle(page);
      assert.notEqual(await render(page), SOURCE, 'the element is moved on the slide');
      assert.equal(await page.evaluate('window.__built'), 0, 'a selection, a move on the slide, and a layout do not build the list');
      await page.evaluate(`window.BeesonEditor.exec('steps.remove')`);
      await settle(page);
      assert.equal(await page.evaluate('window.__built'), 1, 'a change of the steps builds it once');
      assert.deepEqual(page.errors, []);
    });

    test('the play icon is the only control above the list, and its tooltip says what it does', { timeout: 60_000 }, async (t) => {
      const page = await open(t);
      const play = `document.querySelector('${COLUMN} .play')`;
      const title = () => page.evaluate(`[${play}.title, ${play}.getAttribute('aria-label'), ${play}.textContent]`);
      assert.deepEqual(await page.evaluate(`[...document.querySelector('${COLUMN}').children].map((c) => c.className)`), ['play', 'rows']);
      assert.deepEqual(await title(), ['Preview Steps', 'Preview Steps', '']);
      await page.input.click(await at(page, ROW('Second item'), { x: 0.3 }));
      await settle(page);
      assert.deepEqual(await title(), ['Play From Step 3', 'Play From Step 3', '']);
      await page.evaluate(`(() => {
        window.__now = [];
        new MutationObserver(() => window.__now.push(document.querySelector('${COLUMN} .step.now .handle')?.textContent ?? null)).observe(document.documentElement, { attributes: true, attributeFilter: ['data-preview-step'] });
        return true;
      })()`);
      await page.input.click(await at(page, play));
      await page.waitFor(`document.documentElement.classList.contains('beeson-previewing')`);
      assert.deepEqual(await title(), ['Stop', 'Stop', '']);
      await page.waitFor(`!document.documentElement.classList.contains('beeson-previewing')`);
      assert.deepEqual([...new Set(await page.evaluate('window.__now'))], ['2', '3', '4', '5', null], 'the number of the step that plays is marked');
      assert.deepEqual(await title(), ['Play From Step 3', 'Play From Step 3', '']);
      await to(page, 2);
      assert.equal(await page.evaluate(`${play}.disabled`), true, 'a slide without steps cannot be played');
      assert.deepEqual(page.errors, []);
    });
  });
}
