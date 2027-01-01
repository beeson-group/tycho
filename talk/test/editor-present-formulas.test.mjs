import assert from 'node:assert/strict';
import { test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { clean, ONLINE, TALK } from './helpers/client.mjs';
import { press } from './helpers/editor.mjs';
import { managed } from './helpers/managed.mjs';
import { until } from './helpers/session.mjs';

const HEAD = '<script src="theme/mathjax-config.js"></script>\n<script src="theme/vendor/mathjax/tex-svg.js"></script>\n</head>';
const slide = (title, body) => `<section>\n  <h2>${title}</h2>\n  ${body}\n</section>\n\n`;
const SLIDES = {
  steps: slide('Steps', String.raw`<p class="sum">The sum \(\color{red}{\mu} + \class{first}{x^2}\)</p>
  <p class="fragment" data-highlight="first">A step</p>
  <aside class="notes">Say \(\vec{w}\)</aside>`),
  heading: slide(String.raw`The square \(x^2\)`, String.raw`<p>And \(y^2\)</p>`),
  command: slide('A command', String.raw`<p>\(\newcommand{\own}{z^2}\own\)</p>`),
  uses: slide('Its use', String.raw`<p>\(\own + 1\)</p>`),
  label: slide('A label', String.raw`<div class="math">\[E = m c^2 \label{energy} \tag{1}\]</div>`),
};
const AT = Object.fromEntries(Object.keys(SLIDES).map((name, i) => [name, i + 2]));
const SPEAKER = '<script src="theme/vendor/reveal/notes.js"></script>\n<script src="theme/beeson.js"></script>';
const DECK = TALK.replace('</head>', HEAD).replace('<script src="theme/beeson.js"></script>', SPEAKER).replace('</section>\n\n</div>', `</section>\n\n${Object.values(SLIDES).join('')}</div>`);

const FRAME = `document.querySelector('.beeson-edit-show iframe')`;
const SHOW = `${FRAME}.contentWindow`;
const FORMULAS = `[...${SHOW}.Reveal.getCurrentSlide().querySelectorAll('mjx-container')]`;
const FAULTS = `${SHOW}.document.querySelectorAll('.slides [data-mjx-error], .slides [data-mml-node="merror"]').length`;
const LOOKS = `${FORMULAS}.map((formula) => [formula.innerHTML.replace(/ data-latex="[^"]*"/g, ''), formula.getBoundingClientRect().toJSON()])`;
const GLYPHS = (root) => `[...${root}?.querySelectorAll('mjx-container:not(.notes *) use') ?? []].map((use) => use.getBBox().width > 0)`;
const LOADED = `!!${SHOW}?.MathJax?.startup?.document && !!${SHOW}.Beeson && !${SHOW}.document.querySelector('[data-loading]')`;

async function edit(t, size = { width: 1280, height: 800 }) {
  const site = await managed(t, DECK);
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const page = await browser.newPage(size);
  await page.goto(site.edit);
  await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)', 60_000);
  await page.waitFor(ONLINE, 60_000);
  await page.waitFor(`!!window.MathJax?.startup?.document && document.querySelectorAll('.reveal:not(.beeson-peek) .slides > section mjx-container').length >= 6`, 60_000);
  return { page, site };
}

const play = async (page, at) => {
  await page.evaluate(`(Reveal.slide(${at}), true)`);
  return page.evaluate(`new Promise((done) => {
    addEventListener('message', function finished(ev) {
      if (typeof ev.data !== 'string' || !ev.data.includes('"finished"')) return;
      removeEventListener('message', finished);
      done({ formulas: ${FORMULAS}.length, loaded: !!${SHOW}.MathJax });
    });
    void window.BeesonEditor.exec('file.present');
  })`);
};

const end = async (page) => {
  await press(page, 'Escape');
  await page.waitFor(`!document.querySelector('.beeson-edit-show')`);
};

const withoutEditor = (page, on) => page.evaluate(`(window.__typeset ??= MathJax.typeset, MathJax.typeset = ${on ? 'undefined' : 'window.__typeset'}, true)`);

for (const [name, size] of [
  ['a desktop', { width: 1280, height: 800 }],
  ['a phone', { width: 390, height: 844, mobile: true }],
]) {
  test(`a show on ${name} starts with the formulas typeset by the editor, before MathJax is loaded, and they look like those typeset by the show`, { timeout: 120_000 }, async (t) => {
    const { page, site } = await edit(t, size);
    const count = await page.evaluate('[...MathJax.startup.document.math].length');
    assert.deepEqual(await play(page, AT.steps), { formulas: 2, loaded: false });
    assert.equal(await page.evaluate('[...MathJax.startup.document.math].length'), count, 'the editor keeps the formulas of the show');
    await page.waitFor(LOADED, 30_000);
    const borrowed = await page.evaluate(LOOKS);
    assert.deepEqual(await page.evaluate(GLYPHS(`${SHOW}.Reveal.getCurrentSlide()`)), [true, true, true, true]);
    await page.evaluate(`(${SHOW}.Reveal.next(), true)`);
    await page.waitFor(`!!${SHOW}.Reveal.getCurrentSlide().querySelector('mjx-container .first.hl-target')`);
    await end(page);
    await withoutEditor(page, true);
    assert.deepEqual(await play(page, AT.steps), { formulas: 2, loaded: true });
    await page.waitFor(LOADED, 30_000);
    assert.deepEqual(borrowed, await page.evaluate(LOOKS));
    await end(page);
    assert.equal(site.read(), DECK);
    clean(page);
  });
}

test('a slide that is entered at a step before MathJax is loaded has its formulas, with the part of the step highlighted', { timeout: 120_000 }, async (t) => {
  const { page } = await edit(t);
  await page.evaluate(`(addEventListener('message', function entered(ev) {
    if (typeof ev.data !== 'string' || !ev.data.includes('"finished"')) return;
    removeEventListener('message', entered);
    ${SHOW}.Reveal.slide(${AT.steps}, 0, 0);
    window.__entered = [${FORMULAS}.length, !!${SHOW}.MathJax];
  }), true)`);
  assert.deepEqual(await play(page, 0), { formulas: 2, loaded: false });
  assert.deepEqual(await page.evaluate('window.__entered'), [2, false]);
  await page.waitFor(LOADED, 30_000);
  assert.equal(await page.evaluate(`!!${SHOW}.Reveal.getCurrentSlide().querySelector('mjx-container .first.hl-target')`), true);
  clean(page);
});

test('a show typesets the formulas itself if one is in a heading, defines a command, or has a label', { timeout: 120_000 }, async (t) => {
  const { page } = await edit(t);
  for (const [name, formulas] of [['heading', 2], ['command', 1], ['label', 1]]) {
    assert.deepEqual(await play(page, AT[name]), { formulas, loaded: true }, name);
    await page.waitFor(LOADED, 30_000);
    await page.evaluate(`(${SHOW}.Reveal.slide(${AT.uses}), true)`);
    await page.waitFor(`${FORMULAS}.length === 1`, 30_000);
    assert.equal(await page.evaluate(FAULTS), 0, name);
    await end(page);
  }
  clean(page);
});

test('a show starts with the new form of a formula that was edited directly before, and index.html has no typeset formula', { timeout: 120_000 }, async (t) => {
  const { page, site } = await edit(t);
  await page.evaluate(`(Reveal.slide(${AT.steps}), true)`);
  await page.evaluate(`window.BeesonEditor.doc.setContent(Reveal.getCurrentSlide().querySelector('p.sum'), String.raw\`The sum \\(\\frac{a}{b}\\)\`).then(() => true)`);
  assert.deepEqual(await play(page, AT.steps), { formulas: 2, loaded: false });
  assert.equal(await page.evaluate(`!!${SHOW}.Reveal.getCurrentSlide().querySelector('mjx-container [data-mml-node="mfrac"]')`), true);
  await end(page);
  await until(() => site.read().includes(String.raw`The sum \(\frac{a}{b}\)`), 'the formula to be in the file');
  assert.doesNotMatch(site.read(), /mjx-|<svg|beeson-editor-glyphs/);
  clean(page);
});

test('the speaker window of a show shows a formula of the notes that was typeset by the editor', { timeout: 120_000 }, async (t) => {
  const { page } = await edit(t);
  assert.deepEqual(await play(page, AT.steps), { formulas: 2, loaded: false });
  await page.evaluate(`((w, real) => (w.open = (...args) => (window.__speaker = real.apply(w, args)), true))(${SHOW}, ${SHOW}.open)`);
  await press(page, 's');
  const notes = `window.__speaker?.document.querySelector('.speaker-controls-notes')`;
  await page.waitFor(`((seen) => seen.length === 2 && seen.every(Boolean))(${GLYPHS(notes)})`, 30_000);
  clean(page);
});
