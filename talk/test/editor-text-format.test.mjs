import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { deckSettled, launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { byteExact, clickText, frames, press, render, saveAndReopen, type } from './helpers/editor.mjs';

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
let saves = 0;

async function load(t, platform, n = 4) {
  const page = await browser.newPage({ width: 1600, height: 1000 });
  t.after(() => page.close().catch(() => {}));
  const url = `${server.origin}/test-deck.html?edit&still&edit-platform=${platform}`;
  await page.goto(url);
  await page.evaluate('localStorage.clear()');
  await page.goto(url);
  await page.waitFor(deckSettled);
  await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
  page.source = readFileSync('test-deck.html', 'utf8');
  const s = await page.evaluate(`window.BeesonEditor.open(${js(page.source)})`);
  assert.deepEqual(s.problems, []);
  await page.evaluate(`Reveal.slide(${n})`);
  await frames(page);
  return page;
}

async function roundTrip(page, undos = 1) {
  const edited = await render(page);
  assert.notEqual(edited, page.source, 'the action does not change the file');
  for (let i = 0; i < undos; i++) await page.evaluate('window.BeesonEditor.undo()');
  await byteExact(page);
  for (let i = 0; i < undos; i++) await page.evaluate('window.BeesonEditor.redo()');
  assert.equal(await render(page), edited);
  const { text } = await saveAndReopen(page, `r9-6-${++saves}.html`);
  assert.equal(text, edited);
  assert.deepEqual(page.errors, []);
  page.source = text;
  return edited;
}

const find = (selector, needle = '') => `[...document.querySelectorAll(${js(selector)})].find((el) => el.getBoundingClientRect().width && el.textContent.includes(${js(needle)}))`;

const pointOf = (page, selector, needle, k = 0) => page.evaluate(`(() => {
  const el = ${find(selector, needle)};
  const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let n = w.nextNode(); n; n = w.nextNode()) {
    const i = n.data.indexOf(${js(needle)});
    if (i < 0) continue;
    const r = document.createRange();
    r.setStart(n, i + ${k});
    r.setEnd(n, i + ${k} + 1);
    const b = r.getBoundingClientRect();
    return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
  }
})()`);

const caretAt = (page, selector, needle, k) => page.evaluate(`(() => {
  const el = ${find(selector, needle)};
  const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let n = w.nextNode(); n; n = w.nextNode()) {
    const i = n.data.indexOf(${js(needle)});
    if (i >= 0) return void getSelection().collapse(n, i + ${k});
  }
})()`);


const ITEM = '.reveal section.present ul > li';
const ITEMS = [
  '<li class="fragment" data-fragment-index="1">Dark and light mode: export one file per mode, marked <code>for-dark</code> and <code>for-light</code>.</li>',
  '<li class="fragment" data-fragment-index="2">You might have noticed a toggle on the top right: try clicking it on this slide.</li>',
  '<li class="fragment" data-fragment-index="3">You should give black-on-white plots the class <code>invert</code> to invert them in dark mode.</li>',
];
const caretAtEnd = (page, i) => page.evaluate(`(() => {
  const li = document.querySelectorAll(${js(ITEM)})[${i}];
  const w = document.createTreeWalker(li, NodeFilter.SHOW_TEXT);
  let last = null;
  for (let n = w.nextNode(); n; n = w.nextNode()) if (n.data.trim()) last = n;
  getSelection().collapse(last, last.length);
})()`);
const written = (text, head) => text.split('\n').find((l) => l.includes(`>${head}`) || l.includes(`<strong>${head}`) || l.includes(`<em>${head}`))?.trim();

for (const platform of ['other']) {
  const dragOver = async (page, quick = false) => {
    const from = await pointOf(page, ITEM, 'toggle', 0);
    const to = await pointOf(page, ITEM, 'mode.', 4);
    const [x0, x1] = [from.x - 3, to.x + 8];
    await clickText(page, { x: x0, y: from.y });
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x0, y: from.y });
    await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x0, y: from.y, button: 'left', buttons: 1, clickCount: 1 });
    const sent = [];
    for (let i = 1; i <= 10; i++) {
      sent.push(page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x0 + ((x1 - x0) * i) / 10, y: from.y + ((to.y - from.y) * i) / 10, button: 'left', buttons: 1 }));
      if (!quick) await sent.at(-1);
    }
    sent.push(page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x1, y: to.y, button: 'left', clickCount: 1 }));
    await Promise.all(sent);
    await frames(page);
  };

  test(`a drag from one item into the next selects over both, and Bold acts on both (${platform})`, async (t) => {
    const page = await load(t, platform);
    await dragOver(page);
    await press(page, 'Mod+B');
    const text = await render(page);
    assert.equal(written(text, 'You might'), ITEMS[1].replace('toggle on the top right: try clicking it on this slide.', '<strong>toggle on the top right: try clicking it on this slide.</strong>'));
    assert.equal(written(text, 'You should'), ITEMS[2].replace('>You should', '><strong>You should').replace('mode.</li>', 'mode.</strong></li>'));
    await roundTrip(page);
  });

  test(`Shift with the arrows selects over the border of two items, and Backspace deletes the selection (${platform})`, async (t) => {
    const page = await load(t, platform);
    await clickText(page, await pointOf(page, ITEM, 'toggle', 2));
    await caretAt(page, ITEM, 'slide.', 5);
    for (let i = 0; i < 5; i++) await press(page, 'Shift+ArrowRight');
    await press(page, 'Backspace');
    const text = await render(page);
    assert.equal(written(text, 'You might'), ITEMS[1].replace('slide.</li>', 'slide should give black-on-white plots the class <code>invert</code> to invert them in dark mode.</li>'));
    assert.equal(written(text, 'You should'), undefined);
    await roundTrip(page);
  });

  test(`a typed character replaces a selection over two items (${platform})`, async (t) => {
    const page = await load(t, platform);
    await clickText(page, await pointOf(page, ITEM, 'toggle', 2));
    await caretAt(page, ITEM, 'slide.', 5);
    for (let i = 0; i < 5; i++) await press(page, 'Shift+ArrowRight');
    await type(page, 'Z');
    assert.equal(written(await render(page), 'You might'), ITEMS[1].replace('slide.</li>', 'slideZ should give black-on-white plots the class <code>invert</code> to invert them in dark mode.</li>'));
    await roundTrip(page);
  });
}


const undoLabel = (page) => page.evaluate(`window.BeesonEditor.state('edit.undo').label`);

for (const platform of ['other']) {
  test(`Return on an empty item moves it out one level, then ends the list (${platform})`, async (t) => {
    const page = await load(t, platform);
    await caretAtEnd(page, 2);
    await press(page, 'Enter');
    const added = await render(page);
    assert.notEqual(added, page.source, 'Return at the end of an item does not add one');
    await press(page, 'Tab');
    assert.notEqual(await render(page), added, 'Tab does not indent the empty item');
    await press(page, 'Enter');
    assert.equal(await render(page), added, 'Return on an empty nested item does not move it out one level');
    assert.equal(await undoLabel(page), 'Undo New Paragraph');
    await press(page, 'Enter');
    const ended = await render(page);
    assert.ok(!ended.includes('<li class="fragment" data-fragment-index="3"></li>'), 'Return on an empty item of the first level keeps it');
    await type(page, 'Z');
    const typed = await render(page);
    assert.match(typed, /in dark mode\.<\/li>\s*<\/ul>\s*<p style="translate: 0px 20px">Z<\/p>/, `the list is not ended: ${typed.match(/in dark mode[\s\S]{0,80}/)?.[0]}`);
    await page.evaluate('window.BeesonEditor.undo()');
    await page.evaluate('window.BeesonEditor.undo()');
    assert.equal(await render(page), added, 'the end of the list is not one entry');
    await page.evaluate('window.BeesonEditor.redo()');
    await page.evaluate('window.BeesonEditor.redo()');
    assert.equal(await render(page), typed);
    const { text } = await saveAndReopen(page, `r9-6-${++saves}.html`);
    assert.equal(text, typed);
    assert.deepEqual(page.errors, []);
  });
}
