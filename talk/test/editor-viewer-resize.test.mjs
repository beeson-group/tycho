import assert from 'node:assert/strict';
import { test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { click, editorPage } from './helpers/editor.mjs';

const VIEWER = '.reveal section.present tycho-viewer';

const boxes = `(() => {
  const v = document.querySelector(${JSON.stringify(VIEWER)});
  const s = document.querySelector('.reveal .slides').getBoundingClientRect();
  const k = s.width / 1920;
  const b = (r) => ({ x: (r.left - s.left) / k, y: (r.top - s.top) / k, w: r.width / k, h: r.height / k });
  const c = v.shadowRoot.querySelector('canvas');
  return { viewer: b(v.getBoundingClientRect()), canvas: c ? b(c.getBoundingClientRect()) : null };
})()`;

async function viewerSelected(browser) {
  const page = await editorPage(browser, { deck: 'test-deck-3d.html', clear: true });
  const n = await page.evaluate(`[...document.querySelectorAll('.reveal .slides > section')].findIndex((s) => s.querySelector('tycho-viewer'))`);
  assert.ok(n >= 0, 'the slide with a tycho viewer is not found');
  await page.evaluate(`(() => { Reveal.slide(${n}, 0); return true; })()`);
  await page.waitFor(`(() => { const v = document.querySelector(${JSON.stringify(VIEWER)}); return !!v && (v.state ?? null) !== null && !!v.shadowRoot.querySelector('canvas'); })()`, 60000);
  const at = await page.evaluate(`(() => { const r = document.querySelector(${JSON.stringify(VIEWER)}).getBoundingClientRect(); return { x: r.left - 3, y: r.top + r.height / 2 }; })()`);
  await click(page, at);
  await page.waitFor(`window.BeesonEditor.selection().some((el) => el.localName === 'tycho-viewer')`);
  return page;
}

const styleOf = (page) => page.evaluate(`document.querySelector(${JSON.stringify(VIEWER)}).getAttribute('style') ?? ''`);
const px = (style, name) => Number(new RegExp(`(?:^|;\\s*)${name}: (\\d+)px`).exec(style)?.[1]);

test('the Height field of the Arrange pane resizes a tycho viewer at its aspect, with its width and its height written', { timeout: 180000 }, async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await viewerSelected(browser);
  const before = await page.evaluate(boxes);
  await page.evaluate(`(() => { window.BeesonEditor.exec('arrange.setSize', { h: 900 }); return true; })()`);
  const style = await styleOf(page);
  assert.equal(px(style, 'height'), 900, `the height is not written as typed: ${style}`);
  assert.ok(Math.abs(px(style, 'width') - (900 * before.viewer.w) / before.viewer.h) <= 1, `the width does not follow the aspect: ${style}`);
  assert.deepEqual(page.errors, []);
});
