import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { editorPage } from './helpers/editor.mjs';
import { freshDeck } from './helpers/fresh.mjs';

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

test('a still is taken from a slide that is not laid out, taken again after a seek of the scene, and the viewer renders at its own resolution once shown', { timeout: 300000 }, async (t) => {
  const page = await open(t, 'light');
  assert.equal(await page.evaluate(`${VIEWER}.offsetWidth`), 0, 'the slide with the viewer is laid out, and the case is not checked');
  await page.waitFor(`(() => { const s = ${STILL}; return !!s && s.drawn > 0.5; })()`, 60000);
  for (const at of [0.37, 0.71]) {
    const { hash } = await page.evaluate(STILL);
    await page.evaluate(`(() => { const v = ${VIEWER}; v.seek(1e9); v.seek(v.time * ${at}); return true; })()`);
    await page.waitFor(`(() => { const s = ${STILL}; return !!s && s.drawn > 0.5 && s.hash !== ${hash}; })()`, 60000);
  }
  await page.evaluate(`(() => { Reveal.slide(${SLIDE}); return true; })()`);
  const sharp = `(() => {
    const v = ${VIEWER};
    const area = v.shadowRoot.querySelector('.panel-area');
    const canvas = v.shadowRoot.querySelector('canvas');
    return area.clientWidth > 0 && Math.abs(canvas.width - area.clientWidth * Math.min(2, devicePixelRatio || 1)) <= 1;
  })()`;
  await page.waitFor(sharp, 60000);
  assert.deepEqual(page.errors, []);
});

test('a still is taken from a viewer whose WebGL context was released, on a deck with more viewers than live contexts', { timeout: 300000 }, async (t) => {
  const source = readFileSync('test-deck-3d.html', 'utf8');
  const at = source.indexOf('<tycho-viewer');
  const [from, to] = [source.lastIndexOf('<section', at), source.indexOf('</section>', at) + '</section>'.length];
  const text = source.slice(0, to) + `\n${source.slice(from, to)}`.repeat(8) + source.slice(to);
  const deck = freshDeck(t, text);
  const page = await editorPage(browser, { deck, text, query: 'edit&still&theme=dark', clear: true });
  t.after(() => page.close().catch(() => {}));
  const viewers = `[...document.querySelectorAll('.reveal .slides > section tycho-viewer')]`;
  assert.equal(await page.evaluate(`${viewers}.length`), 9, 'the deck does not have nine viewers');
  await page.waitFor(`${viewers}.every((v) => (v.state ?? null) !== null && !!v.renderer)`, 120000);
  await page.waitFor(`(() => { const s = ${STILL}; return !!s && s.drawn > 0.5; })()`, 60000);
  await page.waitFor(`${viewers}.filter((v) => v.renderer.connected).length > 0 && !${VIEWER}.renderer.connected`, 120000);
  const { hash } = await page.evaluate(STILL);
  await page.evaluate(`(() => { const v = ${VIEWER}; v.seek(1e9); v.seek(v.time * 0.37); return true; })()`);
  await page.waitFor(`(() => { const s = ${STILL}; return !!s && s.hash !== ${hash}; })()`, 60000);
  const still = await page.evaluate(STILL);
  assert.ok(still.drawn > 0.5, `the still of the viewer whose context was released is blank, with ${still.drawn} of its pixels drawn`);
  assert.deepEqual(page.errors, []);
});

function olderDeck(t) {
  const runtime = 'theme/vendor/tycho/tycho.js';
  const older = readFileSync(runtime, 'utf8').replaceAll('panelAreaSize', 'stageSize').replaceAll('measurePanelArea', 'measureStage').replaceAll('this.panelArea', 'this.stage');
  const text = readFileSync('test-deck-3d.html', 'utf8').replace(runtime, 'older-tycho.js');
  const deck = freshDeck(t, text);
  writeFileSync(join(dirname(deck), 'older-tycho.js'), older);
  return { deck, text };
}

test('a still is taken from a viewer of an older runtime, which names its panel area the stage, on a slide that is not laid out and on the current slide', { timeout: 300000 }, async (t) => {
  const page = await editorPage(browser, { ...olderDeck(t), query: 'edit&still&theme=dark', clear: true });
  t.after(() => page.close().catch(() => {}));
  await page.waitFor(loaded, 60000);
  assert.deepEqual(await page.evaluate(`[${VIEWER}.panelAreaSize ?? null, typeof ${VIEWER}.stageSize]`), [null, 'object'], 'the viewer does not have the names of the older runtime');
  const shown = `(() => { const s = ${STILL}; return !!s && s.drawn > 0.5; })()`;
  assert.equal(await page.evaluate(`${VIEWER}.offsetWidth`), 0, 'the slide with the viewer is laid out, and the case is not checked');
  assert.ok(await page.waitFor(shown, 20000).then(() => true, () => false), 'the scene of a slide that is not laid out is missing in its thumbnail');
  const { hash } = await page.evaluate(STILL);
  await page.evaluate(`(() => { Reveal.slide(${SLIDE}); const v = ${VIEWER}; v.seek(1e9); v.seek(v.time * 0.37); return true; })()`);
  await page.waitFor(`(() => { const s = ${STILL}; return !!s && s.drawn > 0.5 && s.hash !== ${hash}; })()`, 20000);
  assert.deepEqual(page.errors, []);
});

for (const runtime of ['current', 'older']) {
  for (const mode of ['dark', 'light']) {
    test(`the still of a scene of the ${runtime} runtime has about the same contrast after its slide was shown as before, in the ${mode} mode, and the scene on the slide keeps its resolution`, { timeout: 300000 }, async (t) => {
      const deck = runtime === 'older' ? olderDeck(t) : { deck: 'test-deck-3d.html' };
      const page = await editorPage(browser, { ...deck, query: `edit&still&theme=${mode}`, clear: true, page: { scale: 2 } });
      t.after(() => page.close().catch(() => {}));
      await page.waitFor(loaded, 60000);
      const drawn = `Number(${PIC}.dataset.drawn ?? 0)`;
      await page.waitFor(`(() => { const s = ${STILL}; return !!s && s.drawn > 0.5; })()`, 60000);
      const far = await page.evaluate(STILL);
      const count = await page.evaluate(drawn);
      await page.evaluate(`(() => { Reveal.slide(${SLIDE}); return true; })()`);
      await page.waitFor(`${drawn} > ${count}`, 60000);
      const shown = await page.evaluate(STILL);
      const ratio = shown.contrast / far.contrast;
      assert.ok(ratio > 0.8 && ratio < 1.25, `the contrast of the still is ${shown.contrast} after its slide was shown, and ${far.contrast} before`);
      const [canvas, width] = await page.evaluate(`(() => { const root = ${VIEWER}.shadowRoot; return [root.querySelector('canvas').width, 2 * root.querySelector('canvas').clientWidth]; })()`);
      assert.ok(width > 0 && Math.abs(canvas - width) <= 1, `the scene on the slide has ${canvas} columns of pixels in place of ${width}`);
      assert.deepEqual(page.errors, []);
    });
  }
}
