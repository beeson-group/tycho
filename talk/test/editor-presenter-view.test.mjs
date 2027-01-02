import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { deckSettled, launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { byteExact, click, frames, press, render } from './helpers/editor.mjs';
import { PAGE_KEY } from './helpers/page-key.mjs';

describe('the keys of PowerPoint in the show', () => {
  const PLATFORMS = ['mac', 'other'];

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

  async function load(t, platform, n = 0) {
    const page = await browser.newPage({ width: 1600, height: 1000 });
    t.after(() => page.close().catch(() => {}));
    const url = `${server.origin}/test-deck.html?edit&still&theme=light&edit-platform=${platform}`;
    await page.send('Storage.clearDataForOrigin', { origin: server.origin, storageTypes: 'local_storage' });
    await page.goto(url);
    await page.waitFor(deckSettled);
    await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
    page.source = readFileSync('test-deck.html', 'utf8');
    const s = await page.evaluate(`window.BeesonEditor.open(${js(page.source)})`);
    assert.deepEqual(s.problems, []);
    if (n) await page.evaluate(`Reveal.slide(${n})`);
    await page.evaluate(`(() => { const real = window.open; window.__shows = []; window.open = function (...a) { const w = real.apply(window, a); window.__shows.push(w); return w; }; return true; })()`);
    await frames(page);
    return page;
  }

  const DISPLAY = 'dialog.beeson-edit-presenter[open]';
  const TAB = 'window.__shows.at(-1)';
  const tabClosed = `(() => { try { return ${TAB}.closed; } catch { return true; } })()`;

  for (const platform of PLATFORMS) {
    if (platform === 'other') test(`d in Presenter View flips the mode of the editor, of its previews, and of the show in its tab (${platform})`, async (t) => {
      const page = await browser.newPage({ width: 1600, height: 1000 });
      t.after(() => page.close().catch(() => {}));
      const url = `${server.origin}/test-deck.html?edit&still&edit-platform=${platform}`;
      await page.send('Storage.clearDataForOrigin', { origin: server.origin, storageTypes: 'local_storage' });
      await page.goto(url);
      await page.waitFor(deckSettled);
      await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
      page.source = readFileSync('test-deck.html', 'utf8');
      assert.deepEqual((await page.evaluate(`window.BeesonEditor.open(${js(page.source)})`)).problems, []);
      await page.evaluate(`(() => { const real = window.open; window.__shows = []; window.open = function (...a) { const w = real.apply(window, a); window.__shows.push(w); return w; }; return true; })()`);
      await press(page, 'Alt+Enter');
      await page.waitFor(`!!document.querySelector(${js(DISPLAY)}) && !!${TAB}?.Reveal?.isReady()`, 20000);
      const modes = `(() => ({
        show: ${TAB}.Beeson.theme.get(),
        editor: Beeson.theme.get(),
        previews: [...document.querySelectorAll('dialog.beeson-edit-presenter .pic')].map((pic) => pic.shadowRoot?.querySelector('.beeson-thumb')?.dataset.theme),
      }))()`;
      assert.deepEqual(await page.evaluate(modes), { show: 'dark', editor: 'dark', previews: ['dark', 'dark'] });
      await press(page, 'd');
      await page.waitFor(`${TAB}.Beeson.theme.get() === 'light' && Beeson.theme.get() === 'light'`, 10000).catch(() => {});
      assert.deepEqual(await page.evaluate(modes), { show: 'light', editor: 'light', previews: ['light', 'light'] }, 'd in Presenter View does not flip the mode');
      assert.ok(await page.evaluate(`!!document.querySelector(${js(DISPLAY)})`), 'd ends Presenter View');
      await press(page, 'd');
      await page.waitFor(`${TAB}.Beeson.theme.get() === 'dark' && Beeson.theme.get() === 'dark'`, 10000).catch(() => {});
      assert.deepEqual(await page.evaluate(modes), { show: 'dark', editor: 'dark', previews: ['dark', 'dark'] }, 'a second d does not flip the mode back');
      await press(page, 'Escape');
      await page.waitFor(`!document.querySelector(${js(DISPLAY)})`);
      assert.equal((await page.evaluate('window.BeesonEditor.status()')).dirty, false);
      await byteExact(page);
      assert.deepEqual(page.errors, []);
    });
  }

  for (const platform of ['other']) {
    test(`Presenter View says that the browser blocked the show tab, and Return on Open Show opens it at the slide shown (${platform})`, async (t) => {
      const page = await load(t, platform, 1);
      await page.evaluate(`(() => { const real = window.open; window.__blocked = 1; window.open = function (...a) { if (window.__blocked-- > 0) return null; const w = real.apply(window, a); window.__shows.push(w); return w; }; return true; })()`);
      await press(page, 'Alt+Enter');
      await page.waitFor(`!!document.querySelector(${js(DISPLAY)})`);
      const said = `(() => { const b = document.querySelector('${DISPLAY} .blocked'); return { audience: document.querySelector('${DISPLAY} .audience').textContent, text: b.getClientRects().length ? b.textContent : '', button: !!b.querySelector('button.open-show')?.getClientRects().length }; })()`;
      await page.waitFor(`${said}.button`, 5000).catch(() => {});
      const blocked = await page.evaluate(said);
      assert.match(blocked.text, /blocked/, 'Presenter View does not say that the show tab is blocked');
      assert.match(blocked.text, /pop-ups/, 'Presenter View does not say how to open the show');
      assert.equal(blocked.button, true, 'Presenter View has no button to open the show');
      await press(page, 'ArrowRight');
      await page.evaluate(`document.querySelector('${DISPLAY} button.open-show').focus()`);
      await press(page, 'Enter');
      await page.waitFor(`!!${TAB}?.Reveal?.isReady()`, 20000);
      await page.waitFor(`${TAB}.Reveal.getIndices().h === 2`, 5000);
      await page.waitFor(`${said}.audience === 'The show is open in a separate tab' && !${said}.text`, 5000);
      await press(page, 'Escape');
      await page.waitFor(`!document.querySelector(${js(DISPLAY)})`);
      assert.equal(await page.evaluate(tabClosed), true, 'Esc leaves the show tab open');
      await byteExact(page);
      assert.deepEqual(page.errors, []);
    });
  }

  const SHOW = `document.querySelector('.beeson-edit-show iframe.finished')?.contentWindow`;
  const showReady = `(() => { try { const w = ${SHOW}; return !!w?.Reveal?.isReady() && (!w.MathJax || (w.MathJax.startup?.promise?.then(() => true) ?? false)); } catch { return false; } })()`;
  const at = (page) => page.evaluate(`(() => { const i = ${SHOW}.Reveal.getIndices(); return [i.h, i.f ?? -1]; })()`);
  async function present(t, platform, n) {
    const page = await load(t, platform, n);
    await press(page, 'Mod+Enter');
    await page.waitFor(showReady, 20000);
    await sleep(300);
    return page;
  }

  for (const platform of ['other']) {
    test(`in the show played by Present, Return goes forward and Backspace goes back, and p stays the pointer (${platform})`, async (t) => {
      const page = await present(t, platform, 2);
      assert.deepEqual(await at(page), [2, -1]);
      await press(page, 'ArrowRight');
      await press(page, 'Enter');
      await sleep(200);
      assert.deepEqual(await at(page), [2, 1], 'Return does not go forward');
      await press(page, 'Backspace');
      await sleep(200);
      assert.deepEqual(await at(page), [2, 0], 'Backspace does not go back');
      await press(page, 'p');
      await page.waitFor(`!!${SHOW}.document.querySelector('.pointer-dot')`, 3000);
      await press(page, 'p');
      await page.waitFor(`!${SHOW}.document.querySelector('.pointer-dot')`, 3000);
      assert.deepEqual(await at(page), [2, 0], 'p moves the show');
      await press(page, 'o');
      await page.waitFor(`${SHOW}.Reveal.isOverview()`, 3000);
      await press(page, 'Enter');
      await page.waitFor(`!${SHOW}.Reveal.isOverview()`, 3000);
      assert.equal(await page.evaluate(`${SHOW}.Reveal.getIndices().h`), 2, 'Return in the overview moves the show');
      await press(page, 'Escape');
      await page.waitFor(`!document.querySelector('.beeson-edit-show')`);
      await byteExact(page);
      assert.deepEqual(page.errors, []);
    });
  }

});

describe('the parts of the presenter display', () => {
  const OUTLINE = 'test/pages/editor-outline.html';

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

  const exec = (page, id, arg) => page.evaluate(`window.BeesonEditor.exec(${JSON.stringify(id)}${arg !== undefined ? `, ${JSON.stringify(arg)}` : ''})`);

  async function load(t, platform, { deck = OUTLINE, n = 0, size = { width: 1600, height: 1000 } } = {}) {
    const page = await browser.newPage(size);
    t.after(() => page.close().catch(() => {}));
    await page.send('Storage.clearDataForOrigin', { origin: server.origin, storageTypes: 'local_storage' });
    await page.goto(`${server.origin}/${deck}?edit&still&edit-platform=${platform}`);
    await page.waitFor(deckSettled);
    await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
    page.source = readFileSync(deck, 'utf8');
    const s = await page.evaluate(`window.BeesonEditor.open(${JSON.stringify(page.source)})`);
    assert.deepEqual(s.problems, []);
    await page.evaluate(`Reveal.slide(${n})`);
    await frames(page);
    return page;
  }

  const OPEN = 'dialog.beeson-edit-presenter[open]';
  const PLACES = `(() => {
    const d = document.querySelector('${OPEN}');
    const place = (selector) => { const e = d.querySelector(selector); const r = e.getBoundingClientRect(); return r.width && getComputedStyle(e).visibility === 'visible' ? [r.left, r.top, r.width, r.height].map(Math.round) : null; };
    return Object.fromEntries(['.end', '.title', '.pause', '.elapsed', '.clock', '.shot.current', '.shot.next', '.notes', '.count'].map((s) => [s, place(s)]));
  })()`;

  for (const size of [{ width: 1600, height: 1000 }, { width: 390, height: 844, mobile: true }]) {
    test(`the presenter view displays each part in its place, also with a layout and hidden parts stored by an earlier version, and its timer and the size of its notes are set, at ${size.width} px`, async (t) => {
      const page = await load(t, 'other', { n: 1, size });
      await page.evaluate(`(() => { Date.prototype.toLocaleTimeString = () => '9:41 AM'; return true; })()`);
      const open = async () => {
        await exec(page, 'play.rehearse');
        await page.waitFor(`!!document.querySelector('${OPEN}')`);
        await frames(page);
      };
      const close = async () => {
        await press(page, 'Escape');
        await press(page, 'Escape');
        await page.waitFor(`!document.querySelector('${OPEN}')`);
      };
      await open();
      const places = await page.evaluate(PLACES);
      assert.deepEqual(Object.entries(places).filter(([, place]) => !place), [], 'a part is not displayed');
      await close();
      await page.evaluate(`(() => {
        localStorage.setItem('beeson-presenter-layout:' + ${PAGE_KEY}, '{"notes":{"x":0.05,"y":0.6,"w":0.4,"h":0.3}}');
        localStorage.setItem('beeson-presenter-parts:' + ${PAGE_KEY}, '["current","next","notes","clock","timer"]');
        return true;
      })()`);
      await open();
      assert.deepEqual(await page.evaluate(PLACES), places);

      const button = (text) => `[...document.querySelectorAll('${OPEN} button')].find((b) => b.textContent === '${text}')`;
      const push = async (text) => {
        await click(page, await page.evaluate(`(() => { const b = ${button(text)}; b.scrollIntoView({ block: 'nearest' }); const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`));
        await frames(page);
      };
      const noteSize = () => page.evaluate(`getComputedStyle(document.querySelector('${OPEN} .notes .text')).fontSize`);
      assert.equal(await noteSize(), '18px');
      await push('A+');
      assert.equal(await noteSize(), '21px');
      await page.waitFor(`document.querySelector('${OPEN} .elapsed').textContent !== '0:00:00'`);
      await push('Pause');
      await push('Reset');
      assert.equal(await page.evaluate(`document.querySelector('${OPEN} .elapsed').textContent`), '0:00:00');
      await push('Resume');
      await page.waitFor(`document.querySelector('${OPEN} .elapsed').textContent !== '0:00:00'`);
      await close();
      await open();
      assert.equal(await noteSize(), '21px');
      await close();
      assert.equal(await render(page), page.source);
      assert.deepEqual(page.errors, []);
    });
  }


});
