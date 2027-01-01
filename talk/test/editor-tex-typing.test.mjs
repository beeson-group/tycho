import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { texDisplay, texSpan } from '../src/editor/text/substitute.ts';
import { editorPage, render } from './helpers/editor.mjs';

const DECK = 'test/pages/editor-tex-typing.html';

let browser;
before(async () => {
  browser = await launch();
});
after(async () => {
  await browser?.close();
});

const js = (v) => JSON.stringify(v);
const undoLabel = (page) => page.evaluate(`window.BeesonEditor.state('edit.undo').label`);
const para = (i) => `document.querySelectorAll('.reveal section.present > p')[${i}]`;

async function load(t, i = 0, inCode = false) {
  const page = await editorPage(browser, { deck: DECK, page: { width: 1600, height: 1000 } });
  t.after(() => page.close().catch(() => {}));
  await page.evaluate(`(() => {
    const p = ${para(i)};
    p.focus();
    const r = document.createRange();
    if (${inCode}) r.setStart(p.querySelector('code').firstChild, 2);
    else r.selectNodeContents(p);
    r.collapse(false);
    getSelection().removeAllRanges();
    getSelection().addRange(r);
    return true;
  })()`);
  return page;
}

async function typeKeys(page, text) {
  const sent = [];
  for (const c of text) sent.push(page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: c, text: c, unmodifiedText: c }), page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: c }));
  await Promise.all(sent);
}

async function saved(page, i, n) {
  await page.waitFor(`${para(i)}.querySelectorAll('mjx-container').length === ${n}`);
  return (await render(page)).match(/<p style="width: 900px">.*<\/p>/g)[i];
}

test('the formula that a closing sign typed last closes is found, and a dollar of money is left', () => {
  assert.deepEqual(texSpan('a $x^2$'), { start: 2, tex: 'x^2' });
  assert.deepEqual(texSpan(String.raw`a \(x^2\)`), { start: 2, tex: 'x^2' });
  assert.deepEqual(texSpan("$f'(x)$"), { start: 0, tex: "f'(x)" });
  assert.deepEqual(texSpan('a $x$ and $y$'), { start: 10, tex: 'y' });
  for (const text of ['$5 and $10$', 'a $ x$', 'a $x $', '$$x$', '$$x$$', String.raw`a \$x$`, String.raw`a \(\)`]) assert.equal(texSpan(text), null, text);
  assert.equal(texDisplay('$$E = mc^2$$'), 'E = mc^2');
  assert.equal(texDisplay(String.raw` \[x\] `), 'x');
  assert.equal(texDisplay('a $$x$$'), null);
  for (const text of [String.raw`\(\text{$x$`, String.raw`\[\text{case $x$`]) assert.equal(texSpan(text), null, text);
});

test('a formula that starts with a digit is found when it has a backslash, ^, _, or {, and is money otherwise', () => {
  assert.deepEqual(texSpan(String.raw`a $2\pi$`), { start: 2, tex: String.raw`2\pi` });
  assert.deepEqual(texSpan('$10^3$'), { start: 0, tex: '10^3' });
  assert.deepEqual(texSpan('$3_a$'), { start: 0, tex: '3_a' });
  assert.deepEqual(texSpan('$1{,}5$'), { start: 0, tex: '1{,}5' });
  assert.deepEqual(texSpan('$5 and $10^3$'), { start: 7, tex: '10^3' });
  for (const text of ['$5$', '$5-$10$', '$5.50$', '$5 and $', '$5 m^2 $', '$5 x+y$', String.raw`\$5^2$`]) assert.equal(texSpan(text), null, text);
});

test('$tex$ typed is an inline formula, the typing after it is outside, and one undo gives back the dollars', async (t) => {
  const page = await load(t);
  await typeKeys(page, ' $\\theta^2$');
  assert.equal(await saved(page, 0, 1), String.raw`<p style="width: 900px">The orbit \(\theta^2\)</p>`);
  assert.equal(await undoLabel(page), 'Undo TeX Formula');
  await typeKeys(page, ' x');
  assert.equal(await saved(page, 0, 1), String.raw`<p style="width: 900px">The orbit \(\theta^2\) x</p>`);
  await page.evaluate('window.BeesonEditor.undo()');
  assert.equal(await saved(page, 0, 1), String.raw`<p style="width: 900px">The orbit \(\theta^2\)</p>`);
  await page.evaluate('window.BeesonEditor.undo()');
  assert.equal(await saved(page, 0, 0), String.raw`<p style="width: 900px">The orbit $\theta^2$</p>`);
  assert.deepEqual(page.errors, []);
});

test('a formula that starts with a digit is typeset, and one undo gives back its dollars', async (t) => {
  const page = await load(t);
  await typeKeys(page, ' $2\\pi$');
  assert.equal(await saved(page, 0, 1), String.raw`<p style="width: 900px">The orbit \(2\pi\)</p>`);
  await typeKeys(page, ' of $5 and $10^3$');
  const both = String.raw`<p style="width: 900px">The orbit \(2\pi\) of $5 and \(10^3\)</p>`;
  assert.equal(await saved(page, 0, 2), both);
  await page.evaluate('window.BeesonEditor.undo()');
  assert.equal(await saved(page, 0, 1), both.replace(String.raw`\(10^3\)`, '$10^3$'));
  await typeKeys(page, ` $2\\pi f'(x)$`);
  assert.equal(await saved(page, 0, 2), both.replace(String.raw`\(10^3\)`, String.raw`$10^3$ \(2\pi f'(x)\)`));
  assert.deepEqual(page.errors, []);
});

test('money between two dollars is left as typed, and a quote after it is curly', async (t) => {
  const page = await load(t);
  await typeKeys(page, ` $5$, $5-$10$, and $5 and $10$ isn't`);
  await page.waitFor(`/isn.t$/.test(${para(0)}.textContent)`);
  assert.equal(await saved(page, 0, 0), '<p style="width: 900px">The orbit $5$, $5-$10$, and $5 and $10$ isn’t</p>');
  assert.deepEqual(page.errors, []);
});

test('a formula typed in the middle of a text leaves the caret after it, with nothing selected', async (t) => {
  const page = await load(t);
  await page.evaluate(`(getSelection().collapse(${para(0)}.firstChild, 3), true)`);
  await typeKeys(page, ' $x$');
  await page.waitFor(`${para(0)}.querySelectorAll('mjx-container').length === 1`);
  await page.waitFor(`getSelection().isCollapsed`);
  await typeKeys(page, 'Z');
  assert.equal(await saved(page, 0, 1), String.raw`<p style="width: 900px">The \(x\)Z orbit</p>`);
});

test('\\(tex\\) typed is typeset', async (t) => {
  const page = await load(t);
  await typeKeys(page, ' \\(a_1\\)');
  assert.equal(await saved(page, 0, 1), String.raw`<p style="width: 900px">The orbit \(a_1\)</p>`);
  assert.equal(await page.evaluate(`${para(0)}.querySelector('mjx-container').getAttribute('contenteditable')`), 'false');
});

test('$$tex$$ and \\[tex\\] typed as a whole paragraph are a display, and one undo gives back the paragraph as typed', async (t) => {
  const page = await load(t, 1);
  await page.evaluate(`(getSelection().selectAllChildren(${para(1)}), true)`);
  await typeKeys(page, '$$E = mc^2$$');
  await page.waitFor(`!!document.querySelector('.reveal section.present div.math mjx-container')`);
  assert.ok((await render(page)).includes(String.raw`<div class="math" style="width: 900px">\[E = mc^2\]</div>`), 'the display is not written as Insert > Formula writes it');
  assert.equal(await undoLabel(page), 'Undo TeX Formula');
  await page.evaluate('window.BeesonEditor.undo()');
  await page.waitFor(`!document.querySelector('.reveal section.present div.math')`);
  assert.ok((await render(page)).includes('<p style="width: 900px">$$E = mc^2$$</p>'));
  await page.evaluate(`(() => { const p = ${para(1)}; p.focus(); getSelection().selectAllChildren(p); return true; })()`);
  await typeKeys(page, '\\[x\\]');
  await page.waitFor(`!!document.querySelector('.reveal section.present div.math mjx-container')`);
  assert.ok((await render(page)).includes(String.raw`<div class="math" style="width: 900px">\[x\]</div>`));
});

test('a display keeps the dollars of its TeX', async (t) => {
  const page = await load(t, 1);
  await page.evaluate(`(getSelection().selectAllChildren(${para(1)}), true)`);
  await typeKeys(page, String.raw`\[\text{case $1$}\]`);
  await page.waitFor(`!!document.querySelector('.reveal section.present div.math mjx-container')`);
  assert.ok((await render(page)).includes(String.raw`<div class="math" style="width: 900px">\[\text{case $1$}\]</div>`), 'the TeX of the display is not written as typed');
});

test('after the undo of a display, only a closing sign makes the paragraph a display again', async (t) => {
  const page = await load(t, 1);
  await page.evaluate(`(getSelection().selectAllChildren(${para(1)}), true)`);
  await typeKeys(page, '$$E = mc^2$$');
  await page.waitFor(`!!document.querySelector('.reveal section.present div.math mjx-container')`);
  await page.evaluate('window.BeesonEditor.undo()');
  await page.waitFor(`!document.querySelector('.reveal section.present div.math')`);
  await page.evaluate(`(() => { const p = ${para(1)}; p.focus(); getSelection().selectAllChildren(p); getSelection().collapseToEnd(); return true; })()`);
  await page.evaluate(`(() => { const mj = window.MathJax; const read = mj.tex2svgPromise.bind(mj); window.__texReads = 0; mj.tex2svgPromise = (...args) => (window.__texReads++, read(...args)); return true; })()`);
  await typeKeys(page, ' ');
  await page.waitFor(`/\\s$/.test(${para(1)}.textContent) || !!document.querySelector('.reveal section.present div.math')`);
  assert.equal(await page.evaluate('window.__texReads'), 0, 'a space typed after the undo was read as TeX');
  assert.equal(await page.evaluate(`!!document.querySelector('.reveal section.present div.math')`), false, 'a space typed after the undo made the paragraph a display again');
});

test('with TeX Formulas off, a dollar does not open TeX, and a quote typed after it is curly', async (t) => {
  const off = await load(t);
  await off.evaluate(`Promise.resolve(window.BeesonEditor.exec('text.smart.tex')).then(() => true)`);
  try {
    await typeKeys(off, " $HOME, it's");
    await off.waitFor(`/it.s$/.test(${para(0)}.textContent)`);
    assert.equal(await saved(off, 0, 0), '<p style="width: 900px">The orbit $HOME, it’s</p>');
  } finally {
    await off.evaluate(`(localStorage.removeItem('beeson-edit-smart-tex'), true)`);
  }
});

test('money, TeX that MathJax cannot typeset, code, and typing with TeX Formulas off are left as typed', async (t) => {
  const page = await load(t);
  await typeKeys(page, ' $5 and $10 $x^$');
  await page.evaluate('window.MathJax.tex2svgPromise("x").then(() => true)');
  assert.equal(await saved(page, 0, 0), '<p style="width: 900px">The orbit $5 and $10 $x^$</p>');
  const code = await load(t, 2, true);
  await typeKeys(code, '$x$');
  await code.evaluate('window.MathJax.tex2svgPromise("x").then(() => true)');
  assert.equal(await saved(code, 2, 0), '<p style="width: 900px">Run <code>co$x$st</code> now</p>');
  const off = await load(t);
  t.after(() => off.evaluate(`localStorage.removeItem('beeson-edit-smart-tex')`).catch(() => {}));
  await off.evaluate(`Promise.resolve(window.BeesonEditor.exec('text.smart.tex')).then(() => true)`);
  assert.equal(await off.evaluate(`window.BeesonEditor.state('text.smart.tex').checked`), false);
  assert.equal(await off.evaluate(`localStorage.getItem('beeson-edit-smart-tex')`), 'off');
  await typeKeys(off, ' $y$');
  await off.evaluate('window.MathJax.tex2svgPromise("x").then(() => true)');
  assert.equal(await saved(off, 0, 0), '<p style="width: 900px">The orbit $y$</p>');
  assert.equal(js(await off.evaluate(`window.BeesonEditor.state('text.smart.tex').label`)), js('TeX Formulas'));
});
