import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { applyOn, E } from './helpers/apply.mjs';
import { TALK } from './helpers/client.mjs';
import { clickText, frames, press, render, typeKeys, undo } from './helpers/editor.mjs';
import { managed } from './helpers/managed.mjs';
import { until } from './helpers/session.mjs';

const LIST = String.raw`  <ul>
    <li>\(x\) is small</li>
    <li>\(y\)</li>
    <li>Moons
      <ul>
        <li>\(z\) is nested</li>
      </ul>
    </li>
  </ul>
`;
const HEAD = '<script src="theme/mathjax-config.js"></script>\n<script src="theme/vendor/mathjax/tex-svg.js"></script>\n</head>';
const deckOf = (first) => TALK.replace('</head>', HEAD).replace(first ? '  <p>First slide</p>\n' : /  <ul>[^]*<\/ul>\n/, () => LIST);
const once = (text, from, to) => {
  assert.equal(text.split(from).length, 2, `${from} is once in ${text}`);
  return text.replace(from, () => to);
};

let browser;
before(async () => {
  browser = await launch({ offline: false });
});
after(() => browser?.close());

const js = (v) => JSON.stringify(v);
const item = (i) => `Reveal.getCurrentSlide().querySelectorAll('li')[${i}]`;
const math = (i) => `${item(i)}.querySelector(':scope > mjx-container')`;
const typeset = `[...Reveal.getCurrentSlide().querySelectorAll('li')].filter((li) => li.querySelector(':scope > mjx-container')).length`;

const late = (page) => page.waitFor(`${typeset} === 3`, 30_000).then(() => frames(page));

async function open(t, { first = false, before, wait = true } = {}) {
  const site = await managed(t, deckOf(first), { before });
  const page = await browser.newPage({ width: 1600, height: 1000 });
  t.after(() => page.close().catch(() => {}));
  await page.goto(site.edit);
  await page.waitFor(`!!window.BeesonEditor && window.BeesonEditor.ready.then(() => window.BeesonEditor.status().state === 'loaded')`, 30_000);
  if (!first) await page.evaluate('(Reveal.slide(1), true)');
  if (wait) await late(page);
  page.source = deckOf(first);
  assert.equal(await render(page), page.source);
  return { page, site };
}

const caretIn = (i) => `document.activeElement.contains(${item(i)}) && ${item(i)}.contains(getSelection().focusNode) && getSelection().isCollapsed`;
const wordsOf = (page, i) => page.evaluate(`(() => { const r = document.createRange(); r.selectNodeContents(${item(i)}.firstChild); const b = r.getBoundingClientRect(); return { x: b.left + 20, y: b.top + b.height / 2 }; })()`);

async function caretBehind(page, i) {
  await clickText(page, await page.evaluate(`(() => { const r = ${math(i)}.getBoundingClientRect(); return { x: r.right + 30, y: r.top + r.height / 2 }; })()`));
  await page.waitFor(caretIn(i));
}

async function caretBefore(page, i) {
  await caretBehind(page, i);
  await press(page, 'Home');
}

async function saves(page, html) {
  await page.waitFor(`${E}.render().includes(${js(html)})`, 5_000).catch(() => {});
  const saved = await render(page);
  assert.ok(saved.includes(html), `${html} is not in ${saved.match(/<ul>[^]*<\/ul>/)[0]}`);
  return saved;
}

const PLACES = [
  [0, String.raw`<li>\(x\) is small</li>`],
  [1, String.raw`<li>\(y\)</li>`],
  [3, String.raw`<li>\(z\) is nested</li>`],
];

const undoAll = async (page) => {
  while (await page.evaluate(`${E}.status().undo`)) await undo(page);
  assert.equal(await render(page), page.source);
};

async function typeBefore(page, as = (html) => html) {
  for (const [i, was] of PLACES) {
    const html = as(was);
    await caretBefore(page, i);
    await typeKeys(page, 'ab');
    const saved = await saves(page, html.replace('<li>', '<li>ab'));
    assert.equal(saved, once(page.source, html, html.replace('<li>', '<li>ab')));
    await undo(page);
    assert.equal(await render(page), page.source);
  }
}

test('a letter typed before a formula of the first load stays before it', async (t) => {
  const { page } = await open(t, { first: true });
  await typeBefore(page);
  assert.deepEqual(page.errors, []);
});

test('a letter typed before a formula that is typeset after the load stays before it, in the saved file too', async (t) => {
  const { page, site } = await open(t);
  await typeBefore(page);
  await caretBefore(page, 0);
  await typeKeys(page, 'ab');
  const saved = await saves(page, String.raw`<li>ab\(x\) is small</li>`);
  await until(() => readFileSync(site.file, 'utf8') === saved, 'the letters to be saved');
  assert.equal(saved, once(page.source, String.raw`<li>\(x\) is small</li>`, String.raw`<li>ab\(x\) is small</li>`));
  assert.deepEqual(page.errors, []);
});

test('a letter typed before a formula that is typeset after a change of the slide, with the caret in the list, stays before it', async (t) => {
  let release;
  const released = new Promise((done) => (release = done));
  t.after(() => release());
  const { page } = await open(t, { before: (path) => (path.endsWith('tex-svg.js') ? released : null), wait: false });
  await clickText(page, await wordsOf(page, 2));
  await page.waitFor(caretIn(2));
  assert.equal(await page.evaluate(typeset), 0);
  release();
  await late(page);
  await typeBefore(page);
  assert.deepEqual(page.errors, []);
});

test('a letter typed before a formula that was just typed, changed, or put back by an undo stays before it', async (t) => {
  const { page } = await open(t);
  await clickText(page, await wordsOf(page, 2));
  await page.waitFor(caretIn(2));
  await press(page, 'Home');
  await typeKeys(page, '$w$ ');
  await saves(page, String.raw`<li>\(w\) Moons`);
  await press(page, 'Home');
  await typeKeys(page, 'ab');
  await saves(page, String.raw`<li>ab\(w\) Moons`);
  await page.evaluate(`${E}.setMath(${math(1)}, 'y^2').then(() => true)`);
  await caretBefore(page, 1);
  await typeKeys(page, 'cd');
  await saves(page, String.raw`<li>cd\(y^2\)</li>`);
  await undoAll(page);
  await typeBefore(page);
  assert.deepEqual(page.errors, []);
});

test('a letter typed before a formula of an update stays before it, in a changed text and on a new slide', async (t) => {
  const { page } = await open(t);
  const next = once(page.source, LIST, LIST.replaceAll(/\\\((.)\\\)/g, '\\($1_1\\)')).replace('</section>\n\n</div>', () => `</section>\n\n<section>\n  <h2>Three</h2>\n${LIST}</section>\n\n</div>`);
  assert.equal((await applyOn(page, next)).reload, false);
  page.source = next;
  assert.equal(await render(page), next);
  await late(page);
  await typeBefore(page, (html) => html.replace(/\\\((.)/, '\\($1_1'));
  await page.evaluate('(Reveal.slide(2), true)');
  await late(page);
  await typeBefore(page);
  assert.deepEqual(page.errors, []);
});

test('typing and Backspace after a formula that is typeset after the load, and a click on it, act on the whole formula', async (t) => {
  const { page } = await open(t);
  await caretBehind(page, 1);
  await typeKeys(page, 'ab');
  await saves(page, String.raw`<li>\(y\)ab</li>`);
  await press(page, 'Backspace');
  await saves(page, String.raw`<li>\(y\)a</li>`);
  await undoAll(page);
  await caretBehind(page, 1);
  await press(page, 'Backspace');
  await saves(page, '<li></li>');
  await undoAll(page);
  await late(page);
  await clickText(page, await page.evaluate(`(() => { const r = ${math(0)}.getBoundingClientRect(); return { x: r.right - 1, y: r.top + r.height / 2 }; })()`));
  await page.waitFor(`getSelection().toString() === ${js(String.raw`\(x\)`)}`);
  await typeKeys(page, '$x^2$');
  await late(page);
  await saves(page, String.raw`<li>\(x^2\) is small</li>`);
  await undoAll(page);
  assert.deepEqual(page.errors, []);
});
