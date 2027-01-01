import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { deckSettled, deckUrl, launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { press } from './helpers/editor.mjs';

const DECK = 'test/pages/speaker-steps.html';
const CODE = 'test/pages/code-steps.html';
const PASSED = { progress: false, history: false, transition: 'none', autoSlide: 0, backgroundTransition: 'none', scrollActivationWidth: false };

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
const query = (options) => Object.entries(options).map((pair) => pair.join('=')).join('&');
const places = () => [['a server', (search, deck = DECK) => deckUrl(`${server.origin}/${deck}`, search)], ['a file', (search, deck = DECK) => deckUrl(deck, search)]];
const CONFIG = `JSON.parse(JSON.stringify(Reveal.getConfig(), (key, value) => (typeof value === 'function' ? 'function' : key === 'plugins' ? value.length : value)))`;
const SHOWN = `(() => { const r = Reveal.getCurrentSlide().getBoundingClientRect(); return { slide: Reveal.getIndices().h, width: r.width, height: r.height, body: document.body.className, reveal: document.querySelector('.reveal').className }; })()`;

async function open(t, url) {
  const page = await browser.newPage({ width: 1280, height: 720 });
  t.after(() => page.evaluate('(window.__speaker?.close(), true)').catch(() => {}).then(() => page.close()));
  await page.goto(url);
  await page.waitFor(deckSettled);
  return page;
}

const FRAME = (name) => `window.__speaker.document.querySelector('#${name}-slide iframe')`;

async function ask(page, name, method) {
  const key = `${name} ${method}`;
  await page.evaluate(`(delete window.__speaker.__answers[${js(key)}], true)`);
  await page.waitFor(`(() => {
    const speaker = window.__speaker;
    speaker.eval(${js(`document.querySelector('#${name}-slide iframe').contentWindow.postMessage(${js(js({ method, args: [] }))}, '*')`)});
    return ${js(key)} in speaker.__answers;
  })()`, 30000);
  return page.evaluate(`window.__speaker.__answers[${js(key)}]`);
}

async function openSpeaker(page) {
  await page.evaluate(`(() => { const open = window.open; window.open = (...args) => (window.__speaker = open.apply(window, args)); return true; })()`);
  await press(page, 's');
  await page.waitFor(`!!window.__speaker?.document.querySelector('#upcoming-slide iframe')`);
  await page.evaluate(`(() => {
    const speaker = window.__speaker;
    speaker.__answers = {};
    speaker.addEventListener('message', (ev) => {
      const name = ['current', 'upcoming'].find((n) => speaker.document.querySelector('#' + n + '-slide iframe').contentWindow === ev.source);
      const m = name && JSON.parse(ev.data);
      if (m?.eventName === 'callback') speaker.__answers[name + ' ' + m.method] = m.result;
    });
    return true;
  })()`);
}

test('an option of reveal.js in the address of a deck is not set', { timeout: 120000 }, async (t) => {
  for (const [place, at] of places()) {
    const plain = await open(t, at('still'));
    const own = await plain.evaluate(CONFIG);
    const options = { url: '%2Ftheme%2Fbeeson.css', showNotes: 'true', previewLinks: 'true', keyboard: 'false', width: '400', margin: '0.4', hash: 'false', totalTime: '60', parallaxBackgroundImage: 'figures%2Fone.png', toString: 'x', autoAnimateMatcher: 'x', view: 'scroll' };
    const page = await open(t, at(`still&${query(options)}`));
    assert.deepEqual(await page.evaluate(CONFIG), own, place);
    assert.deepEqual(await page.evaluate(SHOWN), await plain.evaluate(SHOWN), place);
    assert.deepEqual(page.errors, [], place);
  }
});

test('the options that the speaker view and the exports pass in the address of a deck are set', { timeout: 60000 }, async (t) => {
  const options = { ...PASSED, controls: true, postMessageEvents: true, pdfPageHeightOffset: 0 };
  const page = await open(t, places()[0][1](`still&${query(options)}`));
  const config = await page.evaluate(CONFIG);
  for (const [key, value] of Object.entries(options)) assert.equal(config[key], value, key);
});

test('a deck starts with odd values in its address', { timeout: 120000 }, async (t) => {
  for (const [place, at] of places()) {
    const plain = await open(t, at('still', CODE));
    const shown = await plain.evaluate(SHOWN), own = await plain.evaluate(CONFIG);
    for (const odd of ['plugins=x', 'plugins=null&dependencies=x', 'embedded=true', 'highlight=x', 'transition=a%20b', 'transition=', 'autoSlideMethod=x&keyboardCondition=x', 'my-plugins=x&constructor=x&print=x']) {
      const page = await open(t, at(`still&${odd}#/0`, CODE));
      assert.deepEqual(await page.evaluate(SHOWN), shown, `${odd} on ${place}`);
      assert.deepEqual(await page.evaluate(CONFIG), own, `${odd} on ${place}`);
      assert.deepEqual(page.errors, [], `${odd} on ${place}`);
    }
  }
});

test('the speaker view opens the deck in its frames and no other address', { timeout: 120000 }, async (t) => {
  for (const [place, at] of places()) {
    const url = at('still&url=%2Ftheme%2Fbeeson.css&showNotes=true');
    const page = await open(t, url);
    assert.equal(await page.evaluate('location.href.split("#")[0]'), url, place);
    assert.equal(await page.evaluate('Reveal.getConfig().url'), undefined, place);
    await openSpeaker(page);
    const configs = { current: await ask(page, 'current', 'getConfig') };
    if (place === 'a server') {
      await page.waitFor(`!!${FRAME('upcoming')}.contentWindow.Reveal?.isReady?.()`, 30000);
      configs.upcoming = await page.evaluate(CONFIG.replace('Reveal.', `${FRAME('upcoming')}.contentWindow.Reveal.`));
    }
    for (const name of ['current', 'upcoming']) assert.ok((await page.evaluate(`${FRAME(name)}.src`)).startsWith(`${url}&receiver&`), `${name} on ${place}`);
    for (const [name, config] of Object.entries(configs)) {
      const passed = { ...PASSED, controls: false, postMessageEvents: name === 'current' };
      assert.deepEqual(Object.fromEntries(Object.keys(passed).map((key) => [key, config[key]])), passed, `${name} on ${place}`);
      assert.deepEqual([config.url, config.showNotes], [undefined, false], `${name} on ${place}`);
    }
    await page.evaluate('(Reveal.slide(1, 0, 2), true)');
    for (let i = {}; i.h !== 1 || i.f !== 2; ) i = await ask(page, 'current', 'getIndices');
    assert.deepEqual(page.errors, [], place);
  }
});
