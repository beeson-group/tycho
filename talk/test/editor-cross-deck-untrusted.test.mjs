import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { click } from './helpers/editor.mjs';
import { A, B, BACKDROP, FILES, FIRST_B, MARK, QUERY, copySlide, openDeck, pasteElements, pasteSlides, pasted, render, sectionOf, status, withOrigin } from './helpers/cross-deck.mjs';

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

test('a crafted name, number of arguments, body, or default is not listed', async (t) => {
  const a = await deck(A);
  t.after(() => a.close());
  const text = withOrigin(await copySlide(a, FILES), (o) => ({
    ...o,
    macros: [
      { name: 'x}\\input{secret}\\newcommand{\\y', body: 'x', args: 0 },
      { name: 'count', body: 'x', args: '1]{}\\input{secret}[' },
      { name: 'cr', body: 'a\rb\u2028c', args: 0 },
      { name: 'out', body: 'x}\\input{secret}{', args: 0 },
      { name: 'rem', body: 'x%', args: 0 },
      { name: 'last', body: 'x\\', args: 0 },
      { name: 'opt', body: '#1', args: 1, default: 'a]{}\\input{secret}[' },
      { name: 'open', body: '#1', args: 1, default: '{' },
      { name: 'hat', body: 'x^^7d\\input{secret}^^7b', args: 0 },
      { name: 'pct', body: '10\\%', args: 0 },
      { name: 'set', body: '\\{#1\\}', args: 1, default: '{[a]}' },
      { name: 'dash', body: '\\text{a--b}', args: 0 },
    ],
  }));
  const b = await deck(B);
  t.after(() => b.close());
  await pasteSlides(b, FIRST_B, text);
  await b.waitFor(`!!document.querySelector('${DIALOG}:not([hidden])')`, 30000);
  await pasted(b);
  const lines = await b.evaluate(`document.querySelector('${DIALOG} pre').textContent`);
  assert.equal(lines, [String.raw`\newcommand{\dash}{\text{a--b}}`, String.raw`\newcommand{\pct}{10\%}`, String.raw`\newcommand{\set}[1][{[a]}]{\{#1\}}`].join('\n'));
});

for (const [what, other] of [['an address of http, https, or file', () => 'javascript:alert(1)'], ['a string', (o) => [o.deck]]]) test(`an origin whose deck is not ${what} is pasted as a text without origin`, async (t) => {
  const a = await deck(A);
  t.after(() => a.close());
  const text = withOrigin(await copySlide(a, FILES), (o) => ({ ...o, deck: other(o) }));
  const b = await deck(B);
  t.after(() => b.close());
  await pasteSlides(b, FIRST_B, text);
  await pasted(b);
  const first = sectionOf(b.source, FIRST_B);
  assert.equal(await render(b), b.source.replace(first, `${first}\n    ${sectionOf(a.source, FILES)}`));
  const asked = await b.evaluate(`performance.getEntriesByType('resource').map((e) => e.name).filter((n) => n.includes('/cross-deck/a/'))`);
  assert.deepEqual(asked, []);
  assert.equal(await b.evaluate(`!!document.querySelector('${DIALOG}')`), false);
});

test('an entry of the macros that is not a macro is skipped, and the note of the files is shown', async (t) => {
  const a = await deck(A);
  t.after(() => a.close());
  const text = withOrigin((await copySlide(a, BACKDROP)).replace('data/path.js', 'data/extra.js'), (o) => ({ ...o, macros: [null, { name: 'num', body: 7, args: 0 }] }));
  const b = await deck(B);
  t.after(() => b.close());
  await pasteSlides(b, FIRST_B, text);
  await pasted(b);
  assert.match((await status(b)).message, /data\/extra\.js was not copied, since a trajectory file is copied only when its whole content is one call of Beeson\.trajectories with JSON data\./);
  assert.equal(await b.evaluate(`!!document.querySelector('${DIALOG}')`), false);
});

const CRAFTED = `<section>
      <h2>Crafted</h2>
      <p onclick="window.__ran = 1">Text <img src="media/none.png" onerror="window.__ran = 2"></p>
      <p><a href="javascript&colon;window.__ran = 3">one</a> <a href=" jav&#x09;ascript:window.__ran = 4">two</a> <a href="https://example.org/">kept</a></p>
      <svg viewBox="0 0 10 10"><a xlink:href="javascript:window.__ran = 5"><text>t</text></a><set attributeName="href" to="javascript:window.__ran = 6"/></svg>
      <form><button formaction="JaVaScRiPt:window.__ran = 7">b</button></form>
      <script>window.__ran = 8</script>
      <iframe srcdoc="&lt;script&gt;parent.__ran = 9&lt;/script&gt;"></iframe>
      <object data="x.html"></object><embed src="x.js"><base href="https://example.org/"><meta http-equiv="refresh" content="0;url=x.html"><link rel="stylesheet" href="x.css">
      <noscript><p title="</noscript><img src=x onerror=window.__ran=10>"></p></noscript>
      <div data-background-iframe="https://example.org/"></div>
      <script type="application/json" class="plot-data">{"a":1}</script>
      <script type="application/octet-stream" class="scene">AAAA</script>
    </section>`;
const LEFT_OUT = 'Scripts, frames, and event handlers of the paste were left out, since they could run code in this deck.';

for (const [what, text] of [['with an origin of another deck', async (a) => withOrigin(await copySlide(a, FILES), (o) => o).replace(/<section[\s\S]*<\/section>/, CRAFTED)], ['without an origin', async () => `${MARK}\n${CRAFTED}`]]) test(`a pasted slide ${what} keeps its data scripts and loses every part that runs code`, async (t) => {
  const a = await deck(A);
  t.after(() => a.close());
  const b = await deck(B);
  t.after(() => b.close());
  await pasteSlides(b, FIRST_B, await text(a));
  await pasted(b);
  const slide = sectionOf(await render(b), 'Crafted');
  assert.doesNotMatch(slide, /onclick|onerror|ascript|srcdoc|<iframe|<object|<embed|<base|<meta|<link|<noscript|__ran|data-background-iframe/i);
  assert.match(slide, /<a href="https:\/\/example.org\/">kept<\/a>/);
  assert.match(slide, /<script type="application\/json" class="plot-data">\{"a":1\}<\/script>/);
  assert.match(slide, /<script type="application\/octet-stream" class="scene">AAAA<\/script>/);
  assert.ok((await status(b)).message.includes(LEFT_OUT));
  await new Promise((done) => setTimeout(done, 500));
  assert.equal(await b.evaluate('window.__ran ?? null'), null);
});

test('pasted elements without an origin lose their event handlers', async (t) => {
  const b = await deck(B);
  t.after(() => b.close());
  await pasteElements(b, FIRST_B, `${MARK}\n<p class="crafted" onmouseover="window.__ran = 1">Words <img src="media/none.png" onerror="window.__ran = 2"></p>`);
  await pasted(b);
  const text = await render(b);
  assert.match(text, /<p class="crafted">Words <img src="media\/none.png"><\/p>/);
  assert.ok((await status(b)).message.includes(LEFT_OUT));
  assert.equal(await b.evaluate('window.__ran ?? null'), null);
});

test('a file of the paste outside the folder of the deck that it names is not read from the server', async (t) => {
  const a = await deck(A);
  t.after(() => a.close());
  const text = withOrigin((await copySlide(a, FILES)).replace('src="figs/orbit.png"', 'src="../figs/orbit.png"'), (o) => ({ ...o, deck: o.deck.replace('/a/index.html', '/a/data/index.html') }));
  const b = await deck(B);
  t.after(() => b.close());
  await pasteSlides(b, FIRST_B, text);
  const dialog = 'dialog.beeson-edit-dialog.deck-folder';
  await b.waitFor(`!!document.querySelector('${dialog}[open]')`, 20000);
  const at = await b.evaluate(`(() => { const r = [...document.querySelectorAll('${dialog} button')].find((b) => b.textContent === 'Paste Without Files').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await click(b, at);
  await pasted(b);
  assert.deepEqual(await b.evaluate(`performance.getEntriesByType('resource').map((e) => e.name).filter((n) => n.endsWith('/cross-deck/a/figs/orbit.png'))`), []);
  assert.match((await status(b)).message, /\.\.\/figs\/orbit\.png/);
});
