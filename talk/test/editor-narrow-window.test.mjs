import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { editorPage,  } from './helpers/editor.mjs';

describe('the editor on a phone', () => {
  let browser;
  before(async () => {
    browser = await launch();
  });
  after(async () => {
    await browser?.close();
  });

  const layout = (page) => page.evaluate(`(() => {
    const box = (s) => { const r = document.querySelector(s).getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; };
    const shown = (s) => getComputedStyle(document.querySelector(s)).display !== 'none';
    return { format: window.BeesonEditor.state('shell.format').checked, inspector: shown('.beeson-edit-inspector') ? box('.beeson-edit-inspector') : null, slide: box('.reveal .slides'), scale: Reveal.getScale(), width: innerWidth };
  })()`);

  test('on a phone, the slide is displayed at the width of the screen, and the Format pane opens below it only when asked (#326)', { timeout: 120000 }, async (t) => {
    const page = await editorPage(browser, { deck: 'test-deck.html', clear: true, page: { width: 390, height: 844, mobile: true, scale: 2 } });
    t.after(() => page.close().catch(() => {}));
    await page.evaluate('new Promise((d) => requestAnimationFrame(() => requestAnimationFrame(() => d(true))))');
    const start = await layout(page);
    assert.equal(start.format, false, 'the Format pane is open from the start');
    assert.equal(start.inspector, null, 'the inspector is drawn from the start');
    assert.ok(start.slide.width > 0.85 * start.width, `the slide is ${Math.round(start.slide.width)} px wide on a screen of ${start.width} px`);
    await page.evaluate(`window.BeesonEditor.exec('shell.format')`);
    await page.waitFor(`document.querySelector('.beeson-edit-inspector').getBoundingClientRect().height > 100`);
    await page.evaluate('new Promise((d) => requestAnimationFrame(() => requestAnimationFrame(() => d(true))))');
    const open = await layout(page);
    assert.ok(open.inspector, 'Format does not draw the inspector');
    assert.ok(open.inspector.width >= open.width - 1, `the inspector is ${Math.round(open.inspector.width)} px wide on a screen of ${open.width} px`);
    assert.ok(open.inspector.top >= open.slide.bottom - 1, `the inspector at ${Math.round(open.inspector.top)} px is not below the slide, which ends at ${Math.round(open.slide.bottom)} px`);
    assert.ok(open.slide.width > 0.85 * open.width, `the slide is ${Math.round(open.slide.width)} px wide beside an open inspector, on a screen of ${open.width} px`);
    assert.deepEqual(page.errors, []);
  });

  test('on a phone, Notes of a tall saved height and Format leave the slide on the screen above the status bar (#326)', { timeout: 120000 }, async (t) => {
    const page = await editorPage(browser, { deck: 'test-deck.html', clear: true, client: `localStorage.setItem('beeson-pane', '550')`, page: { width: 599, height: 844, mobile: true } });
    t.after(() => page.close().catch(() => {}));
    await page.evaluate(`window.BeesonEditor.exec('view.notes')`);
    await page.evaluate(`window.BeesonEditor.exec('shell.format')`);
    await page.waitFor(`document.querySelector('.beeson-edit-inspector').getBoundingClientRect().height > 0`);
    await page.evaluate('new Promise((d) => requestAnimationFrame(() => requestAnimationFrame(() => d(true))))');
    const boxes = await page.evaluate(`Object.fromEntries(['.beeson-edit-canvas', '.beeson-edit-pane', '.beeson-edit-inspector', '.beeson-edit-bottom', '.beeson-edit-resize'].map((s) => { const r = document.querySelector(s).getBoundingClientRect(); return [s, { top: Math.round(r.top), bottom: Math.round(r.bottom), height: Math.round(r.height) }]; }))`);
    assert.ok(boxes['.beeson-edit-canvas'].height >= 150, `the slide canvas is ${boxes['.beeson-edit-canvas'].height} px tall: ${JSON.stringify(boxes)}`);
    assert.ok(boxes['.beeson-edit-pane'].height > 0 && boxes['.beeson-edit-inspector'].height > 0, JSON.stringify(boxes));
    assert.ok(boxes['.beeson-edit-bottom'].bottom <= 844, `the status bar ends at ${boxes['.beeson-edit-bottom'].bottom} px`);
    const divider = (boxes['.beeson-edit-resize'].top + boxes['.beeson-edit-resize'].bottom) / 2;
    assert.ok(Math.abs(divider - boxes['.beeson-edit-pane'].top) <= 1, `the notes divider is at ${divider} px, not on the top of the notes: ${JSON.stringify(boxes)}`);
    await page.evaluate(`document.querySelector('.beeson-edit-resize').focus()`);
    await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 });
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 });
    await page.evaluate('new Promise((d) => requestAnimationFrame(() => requestAnimationFrame(() => d(true))))');
    const lower = await page.evaluate(`document.querySelector('.beeson-edit-pane').getBoundingClientRect().height`);
    assert.ok(Math.abs(lower - (boxes['.beeson-edit-pane'].height - 20)) <= 1, `the down arrow on the notes divider leaves the notes ${lower} px tall, from ${boxes['.beeson-edit-pane'].height} px`);
    await page.evaluate(`window.BeesonEditor.exec('shell.format')`);
    await page.evaluate('new Promise((d) => requestAnimationFrame(() => requestAnimationFrame(() => d(true))))');
    const again = await page.evaluate(`[document.querySelector('.beeson-edit-resize'), document.querySelector('.beeson-edit-pane')].map((e) => e.getBoundingClientRect()).map((r, i) => i ? r.top : (r.top + r.bottom) / 2)`);
    assert.ok(Math.abs(again[0] - again[1]) <= 1, `with Format closed, the notes divider is at ${again[0]} px and the notes start at ${again[1]} px`);
    assert.deepEqual(page.errors, []);
  });

});
