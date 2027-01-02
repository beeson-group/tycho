import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { click, editorPage, frames } from './helpers/editor.mjs';

const LEFT_OUT = 'Scripts, frames, and event handlers of the paste were left out, since they could run code in this deck.';
const PASTE = '<!--beeson-->\n<p class="crafted" onmouseover="window.__ran = 1">Words</p>';

let browser;
before(async () => {
  browser = await launch();
});
after(() => browser?.close());

const PARTS = `(() => {
  const shown = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'; };
  const selector = '.beeson-edit-titlebar .file, button, [role=tab], [role=menuitem], input, select, .beeson-handle, .beeson-grip, .beeson-edit-nav .row';
  return [...document.querySelectorAll(selector)].filter((el) => !el.closest('.beeson-edit-note') && shown(el)).map((el) => {
    const r = el.getBoundingClientRect();
    return { name: (el.getAttribute('aria-label') || el.textContent || el.className).trim().slice(0, 40), tab: el.matches('[role=tab], .beeson-edit-top button, .beeson-edit-inspector button'), box: [r.left, r.top, r.right, r.bottom].map((v) => Math.round(v * 10) / 10) };
  });
})()`;
const NOTE = `(() => { const n = document.querySelector('.beeson-edit-note'); if (!n || n.hidden) return null; const r = n.getBoundingClientRect(); return { text: n.textContent, box: [r.left, r.top, r.right, r.bottom] }; })()`;
const COVERED = `(() => { const slide = document.querySelector('.reveal:not(.beeson-peek)').getBoundingClientRect(); return Math.max(0, slide.bottom - document.querySelector('.beeson-edit-note').getBoundingClientRect().top) / slide.height; })()`;
const meets = (a, b) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];

for (const [name, width, height] of [
  ['phone', 390, 844],
  ['desktop', 1280, 800],
]) {
  for (const theme of ['light', 'dark']) {
    test(
      `the status note at the ${name} width in the ${theme} theme covers no control and little of the slide, and the other parts stay in place when it is shown`,
      { timeout: 120000 },
      async (t) => {
        const page = await editorPage(browser, {
          deck: 'test-deck.html',
          clear: true,
          page: { width, height, mobile: width < 600 },
        });
        t.after(() => page.close());
        await page.send('Emulation.setEmulatedMedia', {
          features: [{ name: 'prefers-color-scheme', value: theme }],
        });
        await page.evaluate(`window.BeesonEditor.state('shell.format').checked || window.BeesonEditor.exec('shell.format')`);
        await frames(page);
        await page.evaluate(
          `(() => { document.activeElement?.blur(); window.__pasted = false; Promise.resolve(window.BeesonEditor.exec('edit.paste', ${JSON.stringify(PASTE)})).then(() => { window.__pasted = true; }, (e) => { window.__pasted = String(e); }); return true; })()`,
        );
        await page.waitFor('window.__pasted !== false', 20000);
        assert.equal(await page.evaluate('window.__pasted'), true);
        await page.waitFor(`!!(${NOTE})`, 20000);
        await frames(page);
        const note = await page.evaluate(NOTE);
        assert.ok(note.text.includes(LEFT_OUT), note.text);
        assert.ok(note.box[0] >= 0 && note.box[1] >= 0 && note.box[2] <= width && note.box[3] <= height, `the note at ${note.box} is outside the window`);
        const shown = await page.evaluate(PARTS);
        assert.ok(
          shown.some((p) => p.tab),
          'no tab was found',
        );
        for (const part of shown) assert.ok(!meets(note.box, part.box), `the note at ${note.box} covers ${part.name} at ${part.box}`);
        assert.ok((await page.evaluate(COVERED)) < 0.15, 'the note covers more than the lower edge of the slide');
        await click(page, '.beeson-edit-note button.close');
        await frames(page);
        assert.equal(await page.evaluate(NOTE), null, '× closes the note');
        assert.deepEqual(await page.evaluate(PARTS), shown);
        assert.deepEqual(page.errors, []);
      },
    );
  }
}
