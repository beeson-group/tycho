import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { A, B, FILES, FIRST_B, QUERY, copySlide, errors, openDeck, pasteSlides, pasted, render, status } from './helpers/cross-deck.mjs';
import { center, click, press } from './helpers/editor.mjs';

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

const deck = (file) => openDeck(browser, `${server.origin}/${file}?${QUERY}`, file);
const DIALOG = 'dialog.beeson-edit-dialog.paste-macros';
const SHOWN = `!!document.querySelector('${DIALOG}:not([hidden])')`;
const read = (page) => page.evaluate(`(() => { const d = document.querySelector('${DIALOG}'); return { text: d.querySelector('p').textContent, lines: d.querySelector('pre').textContent, hint: d.querySelector('.hint')?.hidden === false ? d.querySelector('.hint').textContent : '' }; })()`);

const OWN = String.raw`({ half: '\\tfrac{1}{2}', orb: ['\\mathcal{O}_{#1}', 1] })`;
const define = (page, macros) => page.evaluate(`(() => { window.beesonTex = { macros: ${macros} }; if (window.MathJax?.config?.tex) MathJax.config.tex.macros = window.beesonTex.macros; return true; })()`);
const LINES = String.raw`\newcommand{\dash}{\text{a--b}}
\renewcommand{\orb}[1]{\mathcal{O}_{\half #1}}`;

test('a paste names the macros that this deck lacks or defines otherwise, and copies their lines', async (t) => {
  const a = await deck(A);
  t.after(() => a.close());
  const text = await copySlide(a, FILES);
  const b = await deck(B);
  t.after(() => b.close());
  await define(b, OWN);
  await b.evaluate(`navigator.clipboard.writeText = async (t) => { window.__written = t; }; true`);
  await pasteSlides(b, FIRST_B, text);
  await b.waitFor(SHOWN, 30000);
  await pasted(b, 5000);
  const shown = await read(b);
  assert.equal(shown.lines, LINES);
  assert.match(shown.text, /^Choose “File > Preamble…” and paste the lines below at the end of the preamble of this deck\./);
  assert.match(shown.text, /displayed in red/);
  assert.match(shown.text, /\\orb.*definition of this deck/);
  assert.ok(!shown.text.includes('\\half'), 'half is defined the same in both decks');
  await click(b, await center(b, `${DIALOG} button.primary`));
  await b.waitFor('window.__written !== undefined', 5000);
  assert.equal(await b.evaluate('window.__written'), LINES);
  assert.equal(await b.evaluate(SHOWN), true, 'Copy closed the dialog');
  await press(b, 'Escape');
  await b.waitFor(`!${SHOWN}`, 5000);
  const once = await render(b);
  await b.evaluate('window.BeesonEditor.undo()');
  assert.equal(await render(b), b.source);
  await b.evaluate('window.BeesonEditor.redo()');
  assert.equal(await render(b), once);

  await pasteSlides(b, FIRST_B, text);
  await pasted(b);
  assert.equal(await b.evaluate(SHOWN), false);
  assert.match((await status(b)).message, /\\dash and \\orb are still not defined in this deck as in the deck they were copied from/);
  assert.deepEqual(errors(b), []);
});


