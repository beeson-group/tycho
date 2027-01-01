import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { click, editorPage, frames, modClick, press } from './helpers/editor.mjs';
import { ROW, rowAt } from './helpers/steps.mjs';

const PLATFORMS = ['mac', 'other'];
const DECK = 'test/pages/editor-r35-2.html';

let browser;
before(async () => { browser = await launch(); });
after(async () => { await browser?.close(); });

let last = null;
const exec = (page, id) => page.evaluate(`window.BeesonEditor.exec(${JSON.stringify(id)}).then(() => true)`);

async function deckPage(platform, slide = 0) {
  await last?.close().catch(() => {});
  const page = await editorPage(browser, { deck: DECK, query: `edit&still&edit-platform=${platform}`, page: { width: 1600, height: 1000 }, clear: true });
  last = page;
  if (slide) await page.evaluate(`Reveal.slide(${slide})`);
  await exec(page, 'view.steps');
  await frames(page);
  return page;
}

const SELECTION = `window.BeesonEditor.selection().map((e) => (e.localName === 'img' ? 'img.' + e.className.split(' ')[0] : e.textContent.trim()) + (!e.isConnected ? ' (detached)' : e.getClientRects().length ? '' : ' (hidden)'))`;
const selection = async (page) => { await frames(page); return page.evaluate(SELECTION); };

const stepRow = async (page) => ({ text: await page.evaluate(`${ROW('A figure')}.title`), ...(await rowAt(page, 'A figure', { x: 0.6 })) });

const MARKED = `({
shown: [...document.querySelectorAll('section.present img')].filter((i) => i.getClientRects().length).map((i) => 'img.' + i.className.split(' ')[0]),
steps: [...document.querySelectorAll('.beeson-edit-side .rows .row.selected')].map((r) => r.title),
badge: [...document.querySelectorAll('.beeson-badge')].map((b) => b.owner?.localName === 'img' ? 'img.' + b.owner.className.split(' ')[0] : null).filter(Boolean),
})`;

async function pairBound(page, twin, alt) {
  await frames(page);
  const at = await stepRow(page);
  assert.ok(at.text.startsWith(alt), `the Steps row reads ${at.text}`);
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y });
  await frames(page);
  assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('.beeson-hover')].map((e) => e.localName + '.' + [...e.classList].find((c) => /^for-/.test(c)))`), [twin], 'the hover on the Steps row marks the hidden twin');
  await click(page, at);
  assert.deepEqual(await selection(page), [twin], 'the Steps row selects the hidden twin');
  const marked = await page.evaluate(MARKED);
  assert.deepEqual(marked.shown, [twin]);
  assert.deepEqual(marked.badge, [twin], 'the number of the step is not drawn at the shown picture');
  assert.equal(marked.steps.length, 1);
  await press(page, 'Escape');
  await click(page, { x: 100, y: 950 });
  await click(page, 'section.present img');
  assert.deepEqual(await selection(page), [twin]);
  const on = await page.evaluate(MARKED);
  assert.equal(on.steps.length, 1, 'a click on the shown picture does not mark its Steps row');
  assert.ok(on.steps[0].startsWith(alt));
}

for (const platform of PLATFORMS) {
  for (const [slide, dark, light] of [[0, 'A figure', 'A figure'], [2, 'A figure, dark', 'A figure, light']]) {
    if (platform === 'other') test(`the rows of the Steps pane follow the twin shown after a flip of the mode, on slide ${slide + 1} (${platform})`, async () => {
      const page = await deckPage(platform, slide);
      await pairBound(page, 'img.for-dark', dark);
      await press(page, 'Escape');
      await click(page, 'section.present img');
      await press(page, 'D');
      await frames(page);
      assert.equal(await page.evaluate('document.documentElement.dataset.theme'), 'light');
      await pairBound(page, 'img.for-light', light);
      await press(page, 'Escape');
      await exec(page, 'view.slideDark');
      await frames(page);
      assert.equal(await page.evaluate('document.documentElement.dataset.theme'), 'dark');
      await pairBound(page, 'img.for-dark', dark);
      assert.equal(await page.evaluate('window.BeesonEditor.render()'), page.source);
    });

    if (platform === 'other') test(`the Steps row of a picture selected on the slide stays marked across a flip of the mode, on slide ${slide + 1} (${platform})`, async () => {
      const page = await deckPage(platform, slide);
      await click(page, { x: 100, y: 950 });
      await click(page, 'section.present img');
      for (const [flip, theme, twin, alt] of [['D', 'light', 'img.for-light', light], ['view.slideDark', 'dark', 'img.for-dark', dark]]) {
        if (flip === 'D') await press(page, 'D');
        else await exec(page, flip);
        await frames(page);
        assert.equal(await page.evaluate('document.documentElement.dataset.theme'), theme);
        assert.equal((await selection(page)).length, 1);
        const marked = await page.evaluate(MARKED);
        assert.deepEqual(marked.shown, [twin]);
        assert.equal(marked.steps.length, 1, `after ${flip}, the Steps row of the selected picture is not marked`);
        assert.ok(marked.steps[0].startsWith(alt));
        assert.equal(await page.evaluate(`document.querySelectorAll('.beeson-badge.on').length`), 1, `after ${flip}, the number of the step is not marked`);
      }
      assert.equal(await page.evaluate('window.BeesonEditor.render()'), page.source);
    });
  }

  for (const slide of [0, 1]) {
    test(`a Mod+click on the marked Steps row of a picture selected across a flip takes it off the selection, on slide ${slide + 1} (${platform})`, async () => {
      const page = await deckPage(platform, slide);
      await click(page, { x: 100, y: 950 });
      await click(page, 'section.present img');
      assert.equal((await selection(page)).length, 1);
      await press(page, 'D');
      await frames(page);
      assert.ok((await selection(page))[0].endsWith('(hidden)'), 'the selection does not hold the hidden twin after D');
      await modClick(page, await stepRow(page));
      assert.deepEqual(await selection(page), [], 'a Mod+click on the marked row keeps the picture selected');
      assert.equal((await page.evaluate(MARKED)).steps.length, 0, 'the row stays marked after the Mod+click');
      await modClick(page, await stepRow(page));
      const now = await selection(page);
      assert.equal(now.length, 1, `a second Mod+click selects ${JSON.stringify(now)}`);
      assert.ok(!now[0].endsWith('(hidden)'), 'a second Mod+click selects the hidden twin');
      assert.equal(await page.evaluate('window.BeesonEditor.render()'), page.source);
    });
  }
}
