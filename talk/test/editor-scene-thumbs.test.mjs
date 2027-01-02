import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { editorPage } from './helpers/editor.mjs';

let browser;
before(async () => {
  browser = await launch({ timeout: 180000 });
});
after(async () => {
  await browser?.close();
});

const SLIDE = `[...document.querySelectorAll('.reveal .slides > section')].findIndex((s) => s.querySelector('tycho-viewer'))`;
const VIEWER = `document.querySelectorAll('.reveal .slides > section')[${SLIDE}].querySelector('tycho-viewer')`;
const PIC = `document.querySelectorAll('.beeson-edit-nav .row .pic')[${SLIDE}]`;

const STILL = `(() => {
  const still = ${PIC}?.shadowRoot?.querySelector('.beeson-thumb .viewer-still > canvas');
  if (!still) return null;
  const { data } = still.getContext('2d').getImageData(0, 0, still.width, still.height);
  let drawn = 0;
  let light = 0;
  let hash = 0;
  const tones = new Array(256).fill(0);
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3]) drawn++;
    const tone = ((data[i] + data[i + 1] + data[i + 2]) / 3) * (data[i + 3] / 255);
    light += tone;
    tones[Math.round(tone)]++;
    hash = (Math.imul(hash, 31) + data[i] + 7 * data[i + 1] + 13 * data[i + 2] + 17 * data[i + 3]) >>> 0;
  }
  const n = data.length / 4;
  const ground = tones.indexOf(Math.max(...tones));
  return { drawn: drawn / n, light: light / n / 255, contrast: tones.reduce((sum, count, tone) => sum + count * Math.abs(tone - ground), 0) / n / 255, hash };
})()`;

const loaded = `(() => { const v = ${VIEWER}; return !!v && (v.state ?? null) !== null && !!v.shadowRoot.querySelector('canvas'); })()`;

async function open(t, mode) {
  const page = await editorPage(browser, { deck: 'test-deck-3d.html', query: `edit&still&theme=${mode}`, clear: true });
  t.after(() => page.close().catch(() => {}));
  assert.ok((await page.evaluate(SLIDE)) > 0, 'the slide with a tycho viewer is not found');
  await page.waitFor(loaded, 60000);
  await page.evaluate(`(() => { ${PIC}.scrollIntoView({ block: 'center' }); return true; })()`);
  return page;
}

test('the thumbnail of the current slide shows a still of its tycho scene in both modes, placed as the scene, without a clone of the viewer', { timeout: 300000 }, async (t) => {
  const page = await open(t, 'dark');
  await page.evaluate(`(() => { Reveal.slide(${SLIDE}); return true; })()`);
  await page.waitFor(`(() => { const s = ${STILL}; return !!s && s.drawn > 0.5; })()`, 60000);
  const at = await page.evaluate(`(() => {
    const v = ${VIEWER};
    const k = v.getBoundingClientRect().width / v.offsetWidth;
    const from = v.getBoundingClientRect();
    const c = v.shadowRoot.querySelector('canvas').getBoundingClientRect();
    const box = ${PIC}.shadowRoot.querySelector('.beeson-thumb .viewer-still');
    const still = box.querySelector('canvas');
    return {
      viewers: document.querySelectorAll('tycho-viewer').length,
      cloned: ${PIC}.shadowRoot.querySelectorAll('tycho-viewer').length,
      viewer: [v.offsetWidth, v.offsetHeight],
      box: [box.offsetWidth, box.offsetHeight],
      canvas: [(c.left - from.left) / k, (c.top - from.top) / k, c.width / k, c.height / k],
      still: [still.offsetLeft, still.offsetTop, still.offsetWidth, still.offsetHeight],
    };
  })()`);
  assert.equal(at.viewers, 1, 'a tycho viewer is added to the page');
  assert.equal(at.cloned, 0, 'the thumbnail holds a clone of the viewer');
  assert.ok(at.box.every((x, i) => Math.abs(x - at.viewer[i]) <= 1), `the box ${JSON.stringify(at.box)} is not of the size of the viewer ${JSON.stringify(at.viewer)}`);
  assert.ok(at.still.every((x, i) => Math.abs(x - at.canvas[i]) <= 1), `the still ${JSON.stringify(at.still)} is not where the scene is drawn, ${JSON.stringify(at.canvas)}`);
  const dark = await page.evaluate(STILL);
  await page.evaluate(`(() => { window.BeesonEditor.exec('view.slideDark'); return true; })()`);
  await page.waitFor(`document.documentElement.dataset.theme === 'light'`, 60000);
  await page.waitFor(`(() => { const s = ${STILL}; return !!s && s.drawn > 0.5 && s.light > ${dark.light} + 0.3; })()`, 60000);
  assert.deepEqual(page.errors, []);
});

