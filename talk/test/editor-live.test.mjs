import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { center, click, editorPage, render, undo } from './helpers/editor.mjs';

const DECK = 'test/pages/editor-r20-2.html';
const PARTS = ['.beeson-edit-nav', '.beeson-edit-top', '.beeson-edit-menubar'];
const SHAPES = '.reveal .slides section.present .shape';
const FRAMES = '.beeson-overlay > .beeson-frame.selected';

let browser;
before(async () => {
  browser = await launch();
});
after(() => browser?.close());

const mouse = (page, type, { x, y }, extra = {}) => page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1, ...extra });

const count = (page) => page.evaluate(`(() => {
  window.written = {};
  for (const part of ${JSON.stringify(PARTS)}) {
    window.written[part] = 0;
    new MutationObserver((records) => (window.written[part] += records.length)).observe(document.querySelector(part), { attributes: true, childList: true, characterData: true, subtree: true });
  }
  window.refreshed = async () => {
    for (let n = 0; n < 8; n++) await null;
    return { ...window.written };
  };
  return true;
})()`);
const written = (page) => page.evaluate('({ ...window.written })');
const all = (page, than) => page.waitFor(`${JSON.stringify(PARTS)}.every((part) => window.written[part] > ${JSON.stringify(than)}[part])`);

const moveBy = (page, { x, y }, moves) => page.evaluate(`(async () => {
  const els = window.BeesonEditor.selection();
  const before = await window.refreshed();
  const out = [];
  for (const [dx, dy] of ${JSON.stringify(moves)}) {
    document.elementFromPoint(${x}, ${y}).dispatchEvent(new PointerEvent('pointermove', { bubbles: true, cancelable: true, composed: true, pointerId: 1, pointerType: 'mouse', isPrimary: true, buttons: 1, clientX: ${x} + dx, clientY: ${y} + dy }));
    const now = await window.refreshed();
    const frames = [...document.querySelectorAll('${FRAMES}')];
    const middle = (r) => [r.left + r.width / 2, r.top + r.height / 2];
    const apart = els.map((el, i) => (frames[i].hidden ? 0 : Math.hypot(...middle(el.getBoundingClientRect()).map((v, k) => v - middle(frames[i].getBoundingClientRect())[k]))));
    out.push({
      place: els.map((el) => [el.style.translate, el.style.width, el.style.height, el.style.rotate].join(' ')).join(', '),
      readout: document.querySelector('.beeson-offset:not([hidden])')?.textContent,
      apart: Math.max(...apart),
      parts: Object.keys(now).filter((part) => now[part] !== before[part]),
    });
  }
  return out;
})()`);

const ACTIONS = [
  { name: 'moved', els: [0], at: (page) => center(page, FRAMES) },
  { name: 'resized', els: [0], at: (page) => center(page, '.beeson-grip[data-handle=se]') },
  { name: 'turned', els: [0], at: (page) => center(page, '.beeson-rotor') },
  { name: 'resized together', els: [0, 1], at: (page) => center(page, '.beeson-grip[data-handle=se]') },
];

for (const { name, els, at } of ACTIONS) {
  test(`while ${els.length > 1 ? 'elements are' : 'an element is'} ${name}, only the parts on the slide are refreshed, and the others at a pause`, async () => {
    const page = await editorPage(browser, { deck: DECK });
    await page.evaluate('Reveal.slide(1)');
    await page.waitFor(`document.querySelectorAll('${SHAPES}').length === 9`);
    const source = await render(page);
    for (const n of els) await click(page, await page.evaluate(`(() => { const r = document.querySelectorAll('${SHAPES}')[${n}].getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + 6 }; })()`), { modifiers: n ? 'Shift' : '' });
    await page.waitFor(`window.BeesonEditor.selection().length === ${els.length} && document.querySelectorAll('${FRAMES}').length === ${els.length}`);
    const from = await at(page);
    await count(page);
    await mouse(page, 'mouseMoved', from, { button: 'none' });
    await mouse(page, 'mousePressed', from, { buttons: 1 });
    const moves = [[20, 12], [34, 31], [47, 38], [61, 55]];
    const seen = await moveBy(page, from, moves);
    for (const part of ['place', 'readout']) assert.equal(new Set(seen.map((s) => s[part])).size, moves.length, JSON.stringify(seen));
    for (const s of seen) {
      assert.ok(s.apart < 1, `the frame is ${s.apart} px from the element`);
      assert.deepEqual(s.parts, []);
    }
    await all(page, await written(page));
    const held = await written(page);
    await mouse(page, 'mouseReleased', { x: from.x + 61, y: from.y + 55 });
    await all(page, held);
    await page.waitFor('window.BeesonEditor.state("edit.undo").enabled');
    await undo(page);
    assert.equal(await render(page), source);
    assert.deepEqual(page.errors, []);
    await page.close();
  });
}

const TITLE = `document.querySelector('.beeson-edit-nav .row[aria-current="true"]').title`;
const UNDO = `!document.querySelector('.beeson-edit-top [data-command="edit.undo"]').disabled`;
const BOLD = `document.querySelector('#beeson-edit-panel-format [data-command="text.bold"]').getAttribute('aria-pressed')`;
const FOUND = `Number(/\\d+(?= found)|(?<=of )\\d+/.exec(document.querySelector('.beeson-find .count').textContent)?.[0] ?? 0)`;
const caretIn = (page, selector) => page.evaluate(`(() => {
  const el = document.querySelector('.reveal .slides section.present ${selector}');
  (el.closest('[contenteditable="true"]')).focus();
  getSelection().selectAllChildren(el);
  getSelection().collapseToEnd();
  return true;
})()`);
const letters = (text) => `for (const letter of ${JSON.stringify(text)}) { document.execCommand('insertText', false, letter); await window.refreshed(); }`;
const typing = async (selector = 'h2') => {
  const page = await editorPage(browser, { deck: 'test/pages/editor-hidden.html' });
  await count(page);
  await caretIn(page, selector);
  await page.waitFor(`document.activeElement?.matches('[contenteditable="true"]')`);
  return page;
};

test('the first letter refreshes the whole editor, and each letter after it only the parts on the slide', async () => {
  const page = await typing();
  const source = await render(page);
  const seen = await page.evaluate(`(async () => {
    const at = () => ({ title: ${TITLE}, undo: ${UNDO} });
    const out = [at()];
    ${letters('a')}
    out.push(at());
    const before = await window.refreshed();
    ${letters('bcdefgh')}
    const now = await window.refreshed();
    return { out, text: document.querySelector('.reveal section.present h2').textContent, parts: Object.keys(now).filter((part) => now[part] !== before[part]) };
  })()`);
  assert.deepEqual(seen, { out: [{ title: 'Slide 1: Shown', undo: false }, { title: 'Slide 1: Showna', undo: true }], text: 'Shownabcdefgh', parts: [] });
  await page.waitFor(`${TITLE} === 'Slide 1: Shownabcdefgh'`);
  assert.match(await render(page), /<h2>Shownabcdefgh<\/h2>/);
  await undo(page);
  await page.waitFor(`${TITLE} === 'Slide 1: Shown' && !(${UNDO})`);
  assert.equal(await render(page), source);
  assert.deepEqual(page.errors, []);
  await page.close();
});

const READS = {
  'a press': `document.querySelector('.beeson-edit-menubar [role="menuitem"]').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))`,
  'an arrow key': `document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }))`,
  'a shortcut': `document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: '9', code: 'Digit9', ctrlKey: true, bubbles: true, cancelable: true }))`,
};
for (const [name, read] of Object.entries(READS)) {
  test(`${name} while a person types refreshes the whole editor at once`, async () => {
    const page = await typing();
    const seen = await page.evaluate(`(async () => {
      ${letters('abc')}
      const out = [${TITLE}];
      ${read};
      out.push(${TITLE});
      return out;
    })()`);
    assert.deepEqual(seen, ['Slide 1: Showna', 'Slide 1: Shownabc']);
    assert.deepEqual(page.errors, []);
    await page.close();
  });
}

test('another refresh while a person types refreshes every part that waits', async () => {
  const page = await typing();
  await page.evaluate(`window.BeesonEditor.exec('find.open').then(() => true)`);
  await page.waitFor(`document.activeElement?.matches('.beeson-find input')`);
  await page.send('Input.insertText', { text: 'zq' });
  await page.waitFor(`document.querySelector('.beeson-find .count').textContent === 'Not found'`);
  for (const [n, id] of ['view.steps', 'view.objects', 'shell.format'].entries()) {
    await caretIn(page, 'h2');
    const seen = await page.evaluate(`(async () => {
      ${letters('zqzq')}
      const before = ${FOUND};
      await window.BeesonEditor.exec(${JSON.stringify(id)});
      await window.refreshed();
      return { before, after: ${FOUND} };
    })()`);
    assert.deepEqual(seen, { before: 2 * n, after: 2 * n + 2 }, `the matches after ${id}`);
  }
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('the state of Bold follows the caret out of a bold word at once, also when neither a key nor a press moves it', async () => {
  const page = await typing('p');
  await page.evaluate(`(() => { const t = document.querySelector('.reveal section.present p').firstChild; getSelection().setBaseAndExtent(t, 4, t, 9); return true; })()`);
  await page.evaluate(`window.BeesonEditor.exec('text.bold').then(() => true)`);
  if (!(await page.evaluate(`window.BeesonEditor.state('shell.format').checked`))) await page.evaluate(`window.BeesonEditor.exec('shell.format').then(() => true)`);
  await caretIn(page, 'p strong');
  await page.waitFor(`${BOLD} === 'true'`);
  const seen = await page.evaluate(`(async () => {
    const strong = document.querySelector('.reveal section.present p strong');
    const frames = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    ${letters('ly')}
    const moved = new Promise((done) => document.addEventListener('selectionchange', () => frames().then(done), { once: true }));
    getSelection().collapse(strong.nextSibling, 2);
    await moved;
    return { text: strong.textContent, bold: ${BOLD} };
  })()`);
  assert.deepEqual(seen, { text: 'firstly', bold: 'false' });
  assert.deepEqual(page.errors, []);
  await page.close();
});
