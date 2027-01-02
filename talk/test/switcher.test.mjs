import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { deckSettled, deckUrl, launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { byteExact, press } from './helpers/editor.mjs';

const flips = {
  key: `(() => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', keyCode: 68, which: 68, bubbles: true }));
    return document.documentElement.matches('.to-dark, .to-light');
  })()`,
  click: `(() => {
    const button = document.querySelector('.theme-switch'), b = button.getBoundingClientRect();
    button.dispatchEvent(new MouseEvent('click', { detail: 1, clientX: b.left + b.width / 2, clientY: b.top + b.height / 2, bubbles: true }));
    return document.documentElement.matches('.to-dark, .to-light');
  })()`,
};

const layersLeft = `(() => ({
  theme: Beeson.theme.get(),
  named: [...document.body.querySelectorAll('*')].map((el) => getComputedStyle(el).viewTransitionName).filter((name) => name && name !== 'none'),
}))()`;

test('two presses of d before the update of the first flip flip the mode twice, and leave no layer of a flip behind', { timeout: 120000 }, async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ motion: true });
  await page.goto(deckUrl('test-deck.html', 'theme=dark'));
  await page.waitFor(deckSettled);
  await page.evaluate('Reveal.slide(1), Reveal.slide(0), true');
  await page.waitFor(`Beeson.backdrops.some((o) => o.tracing && Reveal.getCurrentSlide().contains(o.el))`, 10000);
  const lifted = await page.evaluate(`(() => {
    ${flips.key};
    const deck = document.querySelector('.reveal').style.viewTransitionName;
    ${flips.key};
    return deck;
  })()`);
  assert.equal(lifted, 'flip-deck', 'the first flip is not drawn over the traced backdrop of the title slide');
  await page.waitFor(`!document.documentElement.matches('.to-dark, .to-light')`, 60000);
  assert.deepEqual(await page.evaluate(layersLeft), { theme: 'dark', named: [] });
  await page.evaluate(flips.key);
  await page.waitFor(`Beeson.theme.get() === 'light' && !document.documentElement.matches('.to-dark, .to-light')`, 60000);
  assert.deepEqual(await page.evaluate(layersLeft), { theme: 'light', named: [] });
  await page.evaluate(`(() => { ${flips.key}; document.activeViewTransition.skipTransition(); return true; })()`);
  await page.waitFor(`Beeson.theme.get() === 'dark' && !document.documentElement.matches('.to-dark, .to-light')`, 60000);
  assert.deepEqual(await page.evaluate(layersLeft), { theme: 'dark', named: [] }, 'a skipped flip leaves a layer behind');
  assert.deepEqual(page.errors, []);
});

test('a flip with the key d in the show of Presenter View is followed by the editor and by the previews of Presenter View', { timeout: 120000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await serve('.');
  t.after(() => server.close());
  const page = await browser.newPage({ width: 1600, height: 1000 });
  await page.goto(`${server.origin}/test-deck.html?edit&still`);
  await page.waitFor(deckSettled);
  await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
  page.source = readFileSync('test-deck.html', 'utf8');
  assert.deepEqual((await page.evaluate(`window.BeesonEditor.open(${JSON.stringify(page.source)})`)).problems, []);
  await page.evaluate(`(() => { const real = window.open; window.open = function (...a) { return (window.__show = real.apply(window, a)); }; return true; })()`);
  await press(page, 'Alt+Enter');
  await page.waitFor(`!!document.querySelector('dialog.beeson-edit-presenter[open]') && !!window.__show?.Reveal?.isReady()`, 20000);
  const modes = `(() => ({
    show: window.__show.Beeson.theme.get(),
    editor: Beeson.theme.get(),
    previews: [...document.querySelectorAll('dialog.beeson-edit-presenter .pic')].map((pic) => pic.shadowRoot?.querySelector('.beeson-thumb')?.dataset.theme),
  }))()`;
  assert.deepEqual(await page.evaluate(modes), { show: 'dark', editor: 'dark', previews: ['dark', 'dark'] });
  await page.evaluate(`window.__show.document.dispatchEvent(new window.__show.KeyboardEvent('keydown', { key: 'd', keyCode: 68, which: 68, bubbles: true })), true`);
  await page.waitFor(`window.__show.Beeson.theme.get() === 'light'`, 10000);
  await page.waitFor(`Beeson.theme.get() === 'light'`, 10000).catch(() => {});
  assert.deepEqual(await page.evaluate(modes), { show: 'light', editor: 'light', previews: ['light', 'light'] });
  assert.equal((await page.evaluate('window.BeesonEditor.status()')).dirty, false);
  await byteExact(page);
  assert.deepEqual(page.errors, []);
});

