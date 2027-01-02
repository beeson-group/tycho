import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { deckSettled, launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { byteExact, frames, press,  } from './helpers/editor.mjs';

describe('the end of Present past its last slide', () => {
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
  const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

  async function load(t, platform, n = 0, deck = 'test-deck.html') {
    const text = readFileSync(deck, 'utf8');
    const page = await browser.newPage({ width: 1600, height: 1000 });
    t.after(() => page.close().catch(() => {}));
    const url = `${server.origin}/${deck}?edit&still&theme=light&edit-platform=${platform}`;
    await page.send('Storage.clearDataForOrigin', { origin: server.origin, storageTypes: 'local_storage' });
    await page.goto(url);
    await page.waitFor(deckSettled);
    await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
    page.source = text;
    const s = await page.evaluate(`window.BeesonEditor.open(${js(text)})`);
    assert.deepEqual(s.problems, []);
    if (n) await page.evaluate(`Reveal.slide(${n})`);
    await frames(page);
    return page;
  }

  const SHOW = `document.querySelector('.beeson-edit-show iframe.finished')?.contentWindow`;
  const showReady = `(() => { try { const w = ${SHOW}; return !!w?.Reveal?.isReady() && (!w.MathJax || (w.MathJax.startup?.promise?.then(() => true) ?? false)); } catch { return false; } })()`;
  async function present(t, platform, n) {
    const page = await load(t, platform, n);
    await press(page, 'Mod+Enter');
    await page.waitFor(showReady, 20000);
    await frames(page);
    return page;
  }

  for (const platform of ['other']) {
    test(`the show played by Present returns to the editor at a move forward past its last slide (${platform})`, async (t) => {
      const page = await load(t, platform, 12);
      for (const key of ['ArrowRight', 'Enter', 'Space', 'PageDown', 'n']) {
        await press(page, 'Mod+Enter');
        await page.waitFor(showReady, 20000);
        await frames(page);
        assert.equal(await page.evaluate(`${SHOW}.Reveal.isLastSlide()`), true);
        await press(page, key);
        await page.waitFor(`!document.querySelector('.beeson-edit-show')`, 5000).catch(() => {});
        assert.equal(await page.evaluate(`!!document.querySelector('.beeson-edit-show')`), false, `${js(key)} at the last slide does not end the show`);
        assert.equal(await page.evaluate('Reveal.getIndices().h'), 12);
      }
      await byteExact(page);
      assert.deepEqual(page.errors, []);
    });

    if (platform === 'other') test(`the show played by Present goes through the steps of its last slides before it ends (${platform})`, async (t) => {
      const page = await present(t, platform, 11);
      const steps = await page.evaluate(`${SHOW}.Reveal.availableFragments().next`);
      await press(page, 'ArrowRight');
      await sleep(200);
      if (steps) assert.equal(await page.evaluate(`${SHOW}.Reveal.getIndices().h`), 11, 'a step of slide 12 is skipped');
      for (let i = 0; i < 10 && (await page.evaluate(`${SHOW}.Reveal.getIndices().h`)) < 12; i++) {
        await press(page, 'ArrowRight');
        await sleep(200);
      }
      assert.equal(await page.evaluate(`${SHOW}.Reveal.getIndices().h`), 12);
      assert.equal(await page.evaluate(`!!document.querySelector('.beeson-edit-show')`), true, 'the show ends at the arrival on its last slide');
      await press(page, 'Escape');
      await page.waitFor(`!document.querySelector('.beeson-edit-show')`);
      assert.deepEqual(page.errors, []);
    });
  }


});

