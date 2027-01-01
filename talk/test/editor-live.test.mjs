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
