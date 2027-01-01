import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { deckSettled, deckUrl, launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';

const DECK = 'test/pages/speaker-steps.html';
const FRAMES = 'receiver&progress=false&history=false&transition=none&autoSlide=0&backgroundTransition=none&scrollActivationWidth=false';
const CURRENT = `${FRAMES}&postMessageEvents=true`;
const UPCOMING = `${FRAMES}&controls=false`;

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

const FRAME = `document.querySelector('iframe.current').contentWindow`;
const at = `(() => { const i = ${FRAME}.Reveal.getIndices(); return i.h + '/' + (i.f ?? -1); })()`;
const send = (message) => `(${FRAME}.postMessage(${JSON.stringify(JSON.stringify(message))}, '*'), true)`;
const setState = (h, f) => send({ method: 'setState', args: [{ indexh: h, indexv: 0, indexf: f, paused: false, overview: false }] });
const KEY_RIGHT = send({ method: 'triggerKey', args: [39] });
const KEY_LEFT = send({ method: 'triggerKey', args: [37] });
const moves = `${FRAME}.__moves`;

async function stepTo(page, key, step) {
  const before = await page.evaluate('window.__heard.length');
  await page.evaluate(key);
  await page.waitFor(`window.__heard.slice(${before}).includes('${step}')`);
}

async function currentFrame(t) {
  const page = await browser.newPage({ width: 1280, height: 800 });
  t.after(() => page.close());
  await page.goto(`${server.origin}/${DECK}?still`);
  await page.waitFor(deckSettled);
  await page.evaluate(`(() => {
    window.__heard = [];
    window.addEventListener('message', (ev) => {
      if (ev.source !== ${FRAME}) return;
      const m = JSON.parse(ev.data);
      if (m.namespace === 'reveal' && ['slidechanged', 'fragmentshown', 'fragmenthidden'].includes(m.eventName)) window.__heard.push(m.state.indexh + '/' + m.state.indexf);
    });
    const frame = document.createElement('iframe');
    frame.className = 'current';
    frame.width = 1280;
    frame.height = 720;
    frame.src = ${JSON.stringify(`/${DECK}?${CURRENT}#/1/0`)};
    document.body.append(frame);
    return true;
  })()`);
  await page.waitFor(`(() => { try { return !!${FRAME}.document.querySelector('.reveal.ready'); } catch { return false; } })()`, 30000);
  await page.evaluate(`(() => { const w = ${FRAME}; w.__moves = []; for (const e of ['slidechanged', 'fragmentshown', 'fragmenthidden']) w.Reveal.on(e, () => w.__moves.push(${at.replaceAll(FRAME, 'w')})); return true; })()`);
  return page;
}

test('the frame of the current slide of the speaker view does not post back a step that the speaker view set on it', { timeout: 60000 }, async (t) => {
  const page = await currentFrame(t);
  await page.evaluate(setState(1, 2));
  await page.waitFor(`${at} === '1/2'`);
  await page.evaluate(KEY_RIGHT);
  await page.waitFor(`window.__heard.includes('1/3')`);
  assert.equal(await page.evaluate(`window.__heard.includes('1/2')`), false, 'the step set by the speaker view is posted back as a step of the speaker');
});

test('the frame of the current slide of the speaker view is not set back by a step that it posted before its last one', { timeout: 60000 }, async (t) => {
  const page = await currentFrame(t);
  for (const step of ['1/0', '1/1', '1/2']) {
    await page.evaluate(KEY_RIGHT);
    await page.waitFor(`window.__heard.includes('${step}')`);
  }
  const before = await page.evaluate('window.__heard.length');
  await page.evaluate(setState(1, 0));
  await page.evaluate(KEY_RIGHT);
  await page.waitFor(`window.__heard.slice(${before}).some((step) => step !== '1/0')`);
  assert.equal(await page.evaluate(at), '1/3', 'the frame is set back to an older step that it posted');
  await page.evaluate(setState(1, 3));
  await page.evaluate(setState(1, 1));
  await page.waitFor(`${at} === '1/1'`);
});

test('the frame of the current slide of the speaker view skips the echoes of a step forward and back taken before the first echo came back', { timeout: 60000 }, async (t) => {
  const page = await currentFrame(t);
  await page.evaluate(setState(1, 0));
  await page.waitFor(`${at} === '1/0'`);
  await stepTo(page, KEY_RIGHT, '1/1');
  await stepTo(page, KEY_RIGHT, '1/2');
  await stepTo(page, KEY_LEFT, '1/1');
  const before = await page.evaluate(`${moves}.length`);
  for (const [h, f] of [[1, 1], [1, 2], [1, 1], [1, 4]]) await page.evaluate(setState(h, f));
  await page.waitFor(`${at} === '1/4'`);
  assert.deepEqual(await page.evaluate(`${moves}.slice(${before})`), ['1/4'], 'the frame is moved by an echo of its own steps');
});

test('the frame of the current slide of the speaker view follows the deck after a step of the speaker that the deck sent no echo of', { timeout: 60000 }, async (t) => {
  const page = await currentFrame(t);
  await page.evaluate(setState(1, 1));
  await page.waitFor(`${at} === '1/1'`);
  await stepTo(page, KEY_RIGHT, '1/2');
  await page.evaluate(setState(1, 3));
  await page.waitFor(`${at} === '1/3'`);
  await page.evaluate(setState(1, 2));
  await page.waitFor(`${at} === '1/2'`);
});

test('the frame of the current slide of the speaker view does not post the step that it opens at', { timeout: 60000 }, async (t) => {
  const page = await currentFrame(t);
  await page.evaluate(KEY_RIGHT);
  await page.waitFor(`window.__heard.length > 0`);
  assert.deepEqual(await page.evaluate('window.__heard'), ['1/0'], 'the frame posts its opening step, which the speaker view sends to the deck');
});

test('the frame of the current slide of the speaker view is not set back by a state that the deck sent before the step of the speaker reached it', { timeout: 60000 }, async (t) => {
  const page = await currentFrame(t);
  await page.evaluate(setState(1, 0));
  await page.waitFor(`${at} === '1/0'`);
  await stepTo(page, KEY_RIGHT, '1/1');
  const before = await page.evaluate(`${moves}.length`);
  for (const [h, f] of [[1, 0], [1, 1], [1, 3]]) await page.evaluate(setState(h, f));
  await page.waitFor(`${at} === '1/3'`);
  assert.deepEqual(await page.evaluate(`${moves}.slice(${before})`), ['1/3'], 'the frame is set back by a state of the deck that is older than its step');
});

test('a key pressed in the frame of the upcoming slide of the speaker view reaches the speaker view and not the frame', { timeout: 60000 }, async (t) => {
  const page = await browser.newPage({ width: 1280, height: 800 });
  t.after(() => page.close());
  await page.goto(`${server.origin}/${DECK}?still`);
  await page.waitFor(deckSettled);
  await page.evaluate(`(() => {
    window.__keys = [];
    document.addEventListener('keydown', (ev) => window.__keys.push(ev.keyCode));
    const frame = document.createElement('iframe');
    frame.className = 'upcoming';
    frame.width = 1280;
    frame.height = 720;
    frame.src = ${JSON.stringify(`/${DECK}?${UPCOMING}#/1/0`)};
    document.body.append(frame);
    return true;
  })()`);
  const UP = `document.querySelector('iframe.upcoming').contentWindow`;
  await page.waitFor(`(() => { try { return !!${UP}.document.querySelector('.reveal.ready'); } catch { return false; } })()`, 30000);
  await page.evaluate(`(${UP}.focus(), true)`);
  await page.waitFor(`document.activeElement === document.querySelector('iframe.upcoming')`);
  const start = await page.evaluate(`${UP}.Reveal.getIndices().f ?? -1`);
  await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 });
  await page.waitFor(`window.__keys.includes(39)`);
  assert.equal(await page.evaluate(`${UP}.Reveal.getIndices().f ?? -1`), start, 'the key steps the preview of the upcoming slide');
});

test('the page of the speaker view finishes loading, so that Firefox does not delay the messages of the deck to it', { timeout: 60000 }, async (t) => {
  const page = await browser.newPage({ width: 1280, height: 800 });
  t.after(() => page.evaluate('(window.__speaker?.close(), true)').catch(() => {}).then(() => page.close()));
  await page.goto(`${server.origin}/${DECK}?still`);
  await page.waitFor(deckSettled);
  await page.evaluate(`(() => { const open = window.open; window.open = (...args) => (window.__speaker = open.apply(window, args)); return true; })()`);
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 's', code: 'KeyS', windowsVirtualKeyCode: 83, text: 's', unmodifiedText: 's' });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 's', code: 'KeyS', windowsVirtualKeyCode: 83 });
  await page.waitFor(`!!window.__speaker?.document.querySelector('#current-slide iframe')`, 30000);
  await page.waitFor(`window.__speaker.document.readyState === 'complete'`);
});

test('the formulas in the notes are drawn in the speaker view, also those of a formula that is typeset after it was opened', { timeout: 60000 }, async (t) => {
  const page = await browser.newPage({ width: 1280, height: 800 });
  t.after(() => page.evaluate('(window.__speaker?.close(), true)').catch(() => {}).then(() => page.close()));
  await page.goto(`${server.origin}/test/pages/speaker-formulas.html?still`);
  await page.waitFor(deckSettled);
  await page.evaluate(`(() => { const open = window.open; window.open = (...args) => (window.__speaker = open.apply(window, args)); return true; })()`);
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 's', code: 'KeyS', windowsVirtualKeyCode: 83, text: 's', unmodifiedText: 's' });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 's', code: 'KeyS', windowsVirtualKeyCode: 83 });
  const drawn = (words, formulas) => `(() => {
    const notes = window.__speaker?.document.querySelector('.speaker-controls-notes .value');
    const glyphs = [...(notes?.querySelectorAll('mjx-container use') ?? [])];
    return !!notes?.textContent.includes('${words}') && notes.querySelectorAll('mjx-container').length === ${formulas} && glyphs.every((glyph) => glyph.getBBox().width > 0);
  })()`;
  await page.waitFor(drawn('Before', 3), 10000);
  const display = `window.__speaker.getComputedStyle(window.__speaker.document.querySelector('.speaker-controls-notes mjx-container[display]')).display`;
  assert.equal(await page.evaluate(display), 'block', 'a displayed formula is not on a line of its own');
  await page.evaluate(`(async () => {
    const notes = Reveal.getSlide(1).querySelector('aside.notes');
    notes.append(' \\\\(\\\\Xi\\\\)');
    await MathJax.typesetPromise([notes]);
    Reveal.slide(1);
    return true;
  })()`);
  await page.waitFor(drawn('A later slide', 2), 10000);
});

test('a page of another origin neither moves a deck in a frame through the API of Reveal nor is sent its notes', { timeout: 60000 }, async (t) => {
  const other = await serve('.');
  t.after(() => other.close());
  const page = await browser.newPage({ width: 1280, height: 800 });
  t.after(() => page.close());
  await page.goto(`${other.origin}/theme/beeson.css`);
  await page.evaluate(`(() => {
    window.__heard = [];
    window.addEventListener('message', (ev) => { if (typeof ev.data === 'string') window.__heard.push(JSON.parse(ev.data)); });
    const frame = document.createElement('iframe');
    frame.width = 1280;
    frame.height = 720;
    frame.src = ${JSON.stringify(`${server.origin}/${DECK}?postMessageEvents=true&transition=none#/0`)};
    document.body.append(frame);
    return true;
  })()`);
  await page.waitFor(`window.__heard.some((m) => m.eventName === 'ready')`, 30000);
  const before = await page.evaluate('window.__heard.length');
  await page.evaluate(`(() => {
    const w = document.querySelector('iframe').contentWindow;
    for (const m of [{ method: 'slide', args: [2] }, { method: 'setState', args: [{ indexh: 1, indexv: 0, indexf: 2 }] }, { method: 'triggerKey', args: [39] }, { namespace: 'reveal-notes', type: 'heartbeat' }]) w.postMessage(JSON.stringify(m), '*');
    return true;
  })()`);
  await new Promise((done) => setTimeout(done, 1500));
  const heard = await page.evaluate(`window.__heard.slice(${before})`);
  assert.deepEqual(heard.filter((m) => m.namespace === 'reveal-notes' || m.eventName !== 'callback'), [], 'the deck answers a page of another origin');
});

async function downloadedWith(t, guest, query) {
  const folder = mkdtempSync(join(tmpdir(), 'slides-guest-'));
  const file = join(folder, 'talk.html');
  const frame = `<iframe sandbox="allow-scripts" src="data:text/html,${encodeURIComponent(`<script>${guest}</${'script'}>`)}"></iframe>`;
  writeFileSync(file, readFileSync(DECK, 'utf8')
    .replaceAll('../../theme/', `${pathToFileURL(resolve('theme')).href}/`)
    .replace('<section>', `<section data-notes="mine">${frame}`));
  const page = await browser.newPage({ width: 1280, height: 800 });
  t.after(async () => {
    await page.evaluate('(window.__speaker?.close(), true)').catch(() => {});
    await page.close();
    rmSync(folder, { recursive: true, force: true });
  });
  await page.goto(deckUrl(file, query));
  await page.waitFor(deckSettled);
  await page.evaluate(`(window.__said = 0, window.addEventListener('message', (ev) => { if (ev.data?.said) window.__said += 1; }), true)`);
  return page;
}

test('a page of another origin on a slide of a downloaded talk writes nothing into the notes of the speaker view', { timeout: 60000 }, async (t) => {
  const state = JSON.stringify(JSON.stringify({ namespace: 'reveal-notes', type: 'state', notes: 'guest', whitespace: 'normal', state: {} }));
  const page = await downloadedWith(t, `setInterval(() => { top.postMessage(${state}, '*'); top.opener?.postMessage({ said: true }, '*'); }, 400)`, 'still');
  await page.evaluate(`(() => { const open = window.open; window.open = (...args) => (window.__speaker = open.apply(window, args)); return true; })()`);
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 's', code: 'KeyS', windowsVirtualKeyCode: 83, text: 's', unmodifiedText: 's' });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 's', code: 'KeyS', windowsVirtualKeyCode: 83 });
  const notes = `window.__speaker.document.querySelector('.speaker-controls-notes .value').innerHTML`;
  await page.waitFor('window.__said >= 6', 30000);
  assert.equal(await page.evaluate(notes), 'mine', 'the page on the slide writes into the notes');
  await page.evaluate(`(Reveal.getSlide(1).setAttribute('data-notes', 'second'), Reveal.slide(1), true)`);
  await page.waitFor(`${notes} === 'second'`);
});

test('a page of another origin on a slide of a downloaded talk does not move the deck through the API of Reveal', { timeout: 60000 }, async (t) => {
  const call = JSON.stringify(JSON.stringify({ method: 'slide', args: [2] }));
  for (const query of ['still', 'edit']) {
    const page = await downloadedWith(t, `setInterval(() => { parent.postMessage(${call}, '*'); parent.postMessage({ said: true }, '*'); }, 100)`, query);
    await page.waitFor('window.__said >= 5', 30000);
    assert.equal(await page.evaluate('Reveal.getIndices().h'), 0, `the page on the slide moves the deck opened with ?${query}`);
  }
});
