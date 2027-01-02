import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { deckUrl, launch } from '../scripts/chrome.mjs';
import { launch as launchDriver, safariSkip, serve } from '../scripts/webdriver.mjs';
import { editorPage, frames, press, render, state, typeKeys, undo } from './helpers/editor.mjs';
import { firefoxSkip } from './helpers/firefox.mjs';

const DECK = 'test/pages/editor-formula-join.html';
const SOURCE = readFileSync(DECK, 'utf8');
const NOTES = 'aside.notes p';
const QUOTE = 'blockquote p';

const CODES = { Backspace: '\ue003', Shift: '\ue008', ArrowLeft: '\ue012', Delete: '\ue017' };
const SKIP = {
  chrome: false,
  firefox: firefoxSkip(),
  safari: safariSkip(),
};

function sendKeys(browser, names) {
  const values = names.split('+').map((key) => CODES[key] ?? key);
  const actions = [...values.map((value) => ({ type: 'keyDown', value })), ...values.toReversed().map((value) => ({ type: 'keyUp', value }))];
  return browser.session('POST', '/actions', { actions: [{ type: 'key', id: 'keys', actions }] });
}

async function caret(page, selector, k, end = false) {
  await page.evaluate(`(() => {
    const p = document.querySelectorAll('.reveal section.present ${selector}')[${k}];
    p.closest('[contenteditable="true"]').focus({ preventScroll: true });
    getSelection().selectAllChildren(p);
    getSelection().${end ? 'collapseToEnd' : 'collapseToStart'}();
    if (${end === 'formula'}) getSelection().collapse(p, [...p.childNodes].findIndex((n) => n.matches?.('mjx-container')) + 1);
    const br = ${JSON.stringify({ 'before br': 0, 'after br': 1 }[end] ?? null)};
    if (br !== null) getSelection().collapse(p, [...p.childNodes].findIndex((n) => n.matches?.('br')) + br);
    const word = ${JSON.stringify(typeof end === 'string' && end !== 'formula' ? end : null)};
    const text = word && [...p.childNodes].find((n) => n.data?.includes(word));
    if (text) getSelection().collapse(text, text.data.indexOf(word));
    return true;
  })()`);
  await frames(page);
}

const tex = (html) => html.match(/\\\(.*?\\\)|\\\[.*?\\\]/gs);

const JOINS = [
  ['Backspace at the start of a paragraph of the notes', NOTES, 1, false, ['Backspace'], ['</p><p>Angle', 'Angle']],
  ['Backspace at the start of a paragraph behind one that ends with a formula', NOTES, 3, false, ['Backspace'], ['</p><p>End', 'End']],
  ['Backspace twice at the start of a paragraph that starts with a formula', NOTES, 5, false, ['Backspace', 'Backspace'], [String.raw`h</p><p>\(r\)`, String.raw`\(r\)`]],
  ['Backspace in an empty paragraph', QUOTE, 3, false, ['Backspace'], ['<p><br></p>', '']],
  ['Backspace at the start of a paragraph behind a line break', NOTES, 7, false, ['Backspace'], ['<br> </p><p>Next', 'Next']],
  ['Delete at the end of a paragraph of the notes', NOTES, 0, true, ['Delete'], ['</p><p>Angle', 'Angle']],
  ['Backspace at the start of a paragraph of a quote', QUOTE, 1, false, ['Backspace'], ['</p>\n    <p>Mass', 'Mass']],
  ['Delete at the end of a paragraph of a quote', QUOTE, 0, true, ['Delete'], ['</p>\n    <p>Mass', 'Mass']],
  ['Backspace of a selection over two paragraphs', NOTES, 1, false, ['Shift+ArrowLeft', 'Backspace']],
  ['a letter typed over a selection of two paragraphs', NOTES, 1, false, ['Shift+ArrowLeft', 'w']],
];

const NEIGHBORS = [
  ['a heading', '#heading', 'h3', 'Head</h3>\n    <p>Angle', 'Head|Angle', String.raw`\(a\) grows</p>`, String.raw`\(a\) grows</h3>`],
  ['loose text', '#loose', null, 'Loose text\n    <p>Angle', 'Loose text|Angle', String.raw`\(b\) grows</p>`, String.raw`\(b\) grows`],
  ['a formula in loose text', '#loose-formula', null, String.raw`Loose \(c\)<p>Angle</p>`, String.raw`Loose \(c\)|Angle`],
  ['an image', '#image', null, 'alt=""><p>Angle', 'alt="">|Angle', String.raw`\(d\) grows</p>`, String.raw`\(d\) grows`],
  ['the last item of a list', '#list', 'li li', 'Two</li></ul></li></ul><p>Angle', 'Two|Angle', String.raw`\(e\) grows</p>`, String.raw`\(e\) grows</li></ul></li></ul>`],
];
const LINES = [
  ['a line that starts with a formula', '#rest p', String.raw`low<br>\(a_1\)`, String.raw`low|\(a_1\)`],
  ['two lines of one formula', '#pair p', String.raw`\(a_2\)<br>\(a_3\)`, String.raw`\(a_2\)|\(a_3\)`],
  ['a line behind a formula that starts with a formula', '#both p', String.raw`\(a_4\)<br>\(a_5\)`, String.raw`\(a_4\)|\(a_5\)`],
  ['a line of an item that starts with a formula', '#point li', String.raw`low<br>\(a_6\)`, String.raw`low|\(a_6\)`],
  ['a line that starts with a formula in bold', '#strong p', String.raw`low<br><strong>\(b_1\)`, String.raw`low|<strong>\(b_1\)`],
  ['a line of text behind a formula', '#words p', String.raw`\(b_2\)<br>next`, String.raw`\(b_2\)|next`],
  ['a formula behind an empty line', '#lead p', String.raw`<p><br>\(b_4\)`, String.raw`<p>|\(b_4\)`],
  ['a line behind a formula and a line break of the source', '#padded p', '\\(b_6\\)\n    <br>next', String.raw`\(b_6\)|next`],
  ['a line that starts with a picture', '#photo p', 'low<br><img', 'low|<img'],
  ['a formula behind a line break of the source', '#wrapped p', `low<br>\n    \\(b_5\\)`, String.raw`low|\(b_5\)`],
];
const EDGES = [
  ...LINES.flatMap(([what, selector, from, to]) => [
    [`Delete at the line break before ${what}`, selector, 'before br', 'Delete', from, to],
    [`Backspace at the start of ${what}`, selector, 'after br', 'Backspace', from, to],
  ]),
  ...NEIGHBORS.map(([what, quote, , from, to, ...rest]) => [`Backspace at the start of a paragraph behind ${what}`, `${quote} p`, false, 'Backspace', from, to, ...rest]),
  ...NEIGHBORS.filter(([, , end]) => end).map(([what, quote, end, from, to, ...rest]) => [`Delete at the end of ${what} before a paragraph`, `${quote} ${end}`, true, 'Delete', from, to, ...rest]),
  ['Delete between the last formula of a paragraph and a line break', '#break p', 'formula', 'Delete', String.raw`\(f\)<br></p><p>Next`, String.raw`\(f\)|Next`],
  ['Backspace behind the line break of the source that starts a paragraph', '#indent p', 'Angle', 'Backspace', 'Top</h3><p>\n    Angle', 'Top|Angle', String.raw`\(i\)</p>`, String.raw`\(i\)</h3>`],
  ['Delete between the last formula of a paragraph and a line break of the source', '#trail p', 'formula', 'Delete', '\\(j\\)\n  </p><p>Next word', String.raw`\(j\)|Next word`],
  ['Backspace at the start of a paragraph behind a list that ends with code', '#code > p', false, 'Backspace', 'code</pre></li></ul><p>Angle', 'code</pre>|Angle', String.raw`\(q\)</p>`, String.raw`\(q\)</li></ul>`],
  ['Delete at the end of the code of a list before a paragraph', '#listing pre', true, 'Delete', 'mass</pre>\n  </li></ul><p>Angle', 'mass</pre>|Angle', String.raw`\(K\)</p>`, String.raw`\(K\)</li></ul>`],
  ['Delete before the last line break of the code of a list', '#newline pre', '\n', 'Delete', 'speed\n</pre></li></ul><p>Angle', 'speed\n</pre>|Angle', String.raw`\(T\)</p>`, String.raw`\(T\)</li></ul>`],
  ['Backspace at the start of a paragraph behind loose text and before loose text', '#tail p', false, 'Backspace', 'Before<p>Angle', 'Before|Angle', String.raw`\(n\)</p>tail`, String.raw`\(n\)<br>tail`],
];

const once = (text, from, to) => {
  assert.equal(text.split(from).length, 2, `${from} is once in the deck`);
  return text.replace(from, () => to);
};

for (const name of Object.keys(SKIP)) {
  describe(`in ${name}`, { skip: SKIP[name], concurrency: false }, () => {
    let browser;
    let site;
    before(async () => {
      browser = await (name === 'chrome' ? launch() : launchDriver(name));
      site = name === 'safari' ? await serve('.') : null;
    });
    after(async () => {
      await browser?.close();
      site?.close();
    });
    const type = (page, letter) => (name === 'chrome' ? typeKeys(page, letter) : sendKeys(browser, letter));

    async function open(t, path) {
      const deck = site ? `${site.origin}/${path}` : path;
      const page = await editorPage(browser, { deck, text: readFileSync(path, 'utf8'), query: 'edit&still&edit-platform=other', page: { width: 1600, height: 1000 } });
      t.after(async () => {
        if (name === 'chrome') return page.close().catch(() => {});
        await page.goto(deckUrl(deck, 'still'));
        await page.evaluate('(localStorage.clear(), true)');
      });
      return page;
    }

    for (const [what, selector, k, end, keys, change] of JOINS) {
      test(`${what} keeps the formulas, and an undo restores the paragraphs`, { timeout: 60_000 }, async (t) => {
        const page = await open(t, DECK);
        if (!(await state(page, 'view.notes')).checked) await page.evaluate(`Promise.resolve(window.BeesonEditor.exec('view.notes')).then(() => true)`);
        await caret(page, selector, k, end);
        for (const key of keys) await (name === 'chrome' ? press(page, key) : sendKeys(browser, key));
        await frames(page);
        const joined = await render(page);
        assert.equal(joined.split('<p>').length, SOURCE.split('<p>').length - 1, `the paragraphs are not joined: ${joined}`);
        assert.deepEqual(tex(joined), tex(SOURCE));
        assert.ok(!joined.includes('mjx-'), joined);
        if (change) assert.equal(joined, SOURCE.replace(...change));
        while ((await page.evaluate('window.BeesonEditor.status()')).undo) await undo(page);
        assert.equal(await render(page), SOURCE);
      });
    }

    for (const [what, selector, end, key, from, to, tail = '', newTail = ''] of EDGES) {
      const still = name === 'safari' && selector === '#lead p' && key === 'Backspace' && 'Safari keeps the caret before the line break';
      test(`${what} joins the two and keeps the formula, and an undo restores the deck`, { timeout: 60_000, skip: still }, async (t) => {
        const page = await open(t, DECK);
        const joined = (letter) => {
          const text = once(SOURCE, from, to.replaceAll('|', letter));
          return tail ? once(text, tail, newTail) : text;
        };
        await caret(page, selector, 0, end);
        await (name === 'chrome' ? press(page, key) : sendKeys(browser, key));
        await frames(page);
        assert.equal(await render(page), joined(''));
        await type(page, 'w');
        await frames(page);
        assert.equal(await render(page), joined('w'), 'the letter typed after the join');
        while ((await page.evaluate('window.BeesonEditor.status()')).undo) await undo(page);
        assert.equal(await render(page), SOURCE);
      });
    }

  });
}
