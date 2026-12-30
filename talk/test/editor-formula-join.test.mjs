import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { deckUrl, launch } from '../scripts/chrome.mjs';
import { launch as launchDriver, serve } from '../scripts/webdriver.mjs';
import { editorPage, frames, press, render, state, typeKeys, undo } from './helpers/editor.mjs';

const DECK = 'test/pages/editor-formula-join.html';
const SOURCE = readFileSync(DECK, 'utf8');
const NOTES = 'aside.notes p';
const QUOTE = 'blockquote p';

const CODES = { Backspace: '\ue003', Shift: '\ue008', ArrowLeft: '\ue012', Delete: '\ue017' };
const geckodriver = !!process.env.GECKOWEBDRIVER || !spawnSync('geckodriver', ['--version']).error;
const SKIP = {
  chrome: false,
  firefox: !geckodriver && 'geckodriver is not installed',
  safari: (process.platform !== 'darwin' || !existsSync('/usr/bin/safaridriver')) && 'Safari runs on macOS only',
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

    for (const [what, selector, formula] of [
      ['a nested list', '#nested li', String.raw`\(g\)`],
      ['a paragraph', '#before', String.raw`\(s\)`],
    ]) {
      test(`a letter typed between a formula and ${what} is behind the formula`, { timeout: 60_000 }, async (t) => {
        const page = await open(t, DECK);
        await caret(page, selector, 0, 'formula');
        await type(page, 'w');
        await frames(page);
        assert.equal(await render(page), once(SOURCE, formula, `${formula}w`));
        while ((await page.evaluate('window.BeesonEditor.status()')).undo) await undo(page);
        assert.equal(await render(page), SOURCE);
      });
    }

    for (const [what, selector, k, end, key, from, to] of [
      ['Backspace at the start of a paragraph', '#line p', 1, false, 'Backspace', 'One</p><br><p>Angle', 'One</p><p>|Angle'],
      ['Delete at the end of a paragraph', '#line p', 0, true, 'Delete', 'One</p><br><p>Angle', 'One|</p><p>Angle'],
      ['Backspace behind a formula and at the start of a paragraph', '#after p', 1, false, 'Backspace', '</p><br><p>Next six', '</p><p>|Next six'],
      ['Backspace behind two breaks and at the start of a paragraph', '#double p', 1, false, 'Backspace', 'Four</p><br><br><p>Angle', 'Four</p><br><p>|Angle'],
    ]) {
      test(`${what} beside an empty line removes the line and keeps both paragraphs`, { timeout: 60_000 }, async (t) => {
        const page = await open(t, DECK);
        await caret(page, selector, k, end);
        await (name === 'chrome' ? press(page, key) : sendKeys(browser, key));
        await frames(page);
        assert.equal(await render(page), once(SOURCE, from, to.replaceAll('|', '')));
        await type(page, 'w');
        await frames(page);
        assert.equal(await render(page), once(SOURCE, from, to.replaceAll('|', 'w')));
      });
    }

    const select = async (page, quote, start, end) => {
      await page.evaluate(`(() => {
        const quote = document.querySelector('.reveal section.present ${quote}');
        quote.closest('[contenteditable="true"]').focus({ preventScroll: true });
        const [first, last] = [quote.firstElementChild, quote.lastElementChild];
        getSelection().setBaseAndExtent(...${start}, ...${end});
        return true;
      })()`);
      await frames(page);
    };

    for (const [what, quote, start, end, from, to] of [
      ['over empty paragraphs', '#empty', '[first, first.childNodes.length]', '[last.firstChild, 0]', String.raw`\(o\)</p><p><br></p><p></p><p>Next one`, String.raw`\(o\)|Next one`],
      ['from a formula before a line break', '#ended', '[first, 2]', '[last.firstChild, 0]', String.raw`\(y\)<br></p><p><br></p><p>Next five`, String.raw`\(y\)|Next five`],
      ['over an empty item of a list', '#item', '[first, first.childNodes.length]', '[last.firstChild, 0]', String.raw`\(v\)</p><ul><li></li></ul><p>Next three`, String.raw`\(v\)|Next three`],
      ['from an empty paragraph', '#blank', '[first.nextElementSibling, 0]', '[last.firstChild, 0]', '<p>Low</p><p><br></p><p><br></p><p>Next', '<p>Low</p><p>|Next'],
      ['over empty paragraphs before a heading', '#heads', '[first, 2]', '[last.firstChild, 0]', String.raw`\(C\)</p><p><br></p><p><br></p><h3>Next seven \(D\)</h3>`, String.raw`\(C\)|Next seven \(D\)</p>`],
      ['from an empty paragraph before a heading', '#heads', '[first.nextElementSibling, 0]', '[last, 0]', '<p><br></p><p><br></p><h3>Next seven \\(D\\)</h3>', '<h3>|Next seven \\(D\\)</h3>'],
      ['over an empty line', '#gap', '[first, 2]', '[last.firstChild, 0]', '</p><br><p>Next eight', '|Next eight'],
      ['over two line breaks', '#breaks', '[first, 2]', '[last.firstChild, 0]', '<br><br></p><p>Next nine', '|Next nine'],
      ['from between two line breaks', '#breaks', '[first, 3]', '[last.firstChild, 0]', '<br><br></p><p>Next nine', '<br>|Next nine'],
      ['over a paragraph of one space', '#space', '[first, 2]', '[last.firstChild, 0]', '</p><p>&nbsp;</p><p>Next ten', '|Next ten'],
      ['over an empty item', '#items', '[first.firstChild, 2]', '[last.lastChild.firstChild, 0]', '</li><li><br></li><li>Next eleven', '|Next eleven'],
      ...(name === 'safari'
        ? []
        : [
            ['of the second of two empty lines', '#rows', '[quote, 2]', '[last.firstChild, 0]', '</p><br><br><p>Next twelve', '</p><br><p>|Next twelve'],
            ['of the second of two line breaks in loose text', '#ends', '[quote, 3]', '[last.firstChild, 0]', '<br><br><p>Next thirteen', '<br><p>|Next thirteen'],
          ]),
      ['to a paragraph with a block in it', '#wide', '[first.firstChild, 4]', '[last.firstChild, 0]', String.raw`Head</h3><p>Next \(U\) <span style="display: block">wide</span></p>`, String.raw`Head|Next \(U\) <span style="display: block">wide</span></h3>`],
      ['from an empty item before a heading', '#bullet', '[first.lastChild, 0]', '[last.firstChild, 0]', String.raw`<li><br></li></ul><h3>Next \(P\)`, String.raw`</ul><h3>|Next \(P\)`],
      ['from the only item of a list before a heading', '#only', '[first.lastChild, 0]', '[last.firstChild, 0]', String.raw`<ul><li><br></li></ul><h3>Next \(Q\)`, String.raw`<h3>|Next \(Q\)`],
      ['from an empty item', '#items', '[first.children[1], 0]', '[last.lastChild.firstChild, 0]', '<li><br></li><li>Next eleven', '<li>|Next eleven'],
    ]) {
      test(`a selection ${what} to the next text is deleted, and a letter is typed in its place`, { timeout: 60_000 }, async (t) => {
        const page = await open(t, DECK);
        await select(page, quote, start, end);
        await (name === 'chrome' ? press(page, 'Backspace') : sendKeys(browser, 'Backspace'));
        await frames(page);
        assert.equal(await render(page), once(SOURCE, from, to.replaceAll('|', '')));
        await type(page, 'w');
        await frames(page);
        assert.equal(await render(page), once(SOURCE, from, to.replaceAll('|', 'w')));
        while ((await page.evaluate('window.BeesonEditor.status()')).undo) await undo(page);
        assert.equal(await render(page), SOURCE);
        await select(page, quote, start, end);
        await type(page, 'w');
        await frames(page);
        assert.equal(await render(page), once(SOURCE, from, to.replaceAll('|', 'w')), 'a letter typed over the selection');
      });
    }

    test('Delete before an empty line of code removes the line and joins no paragraph', { timeout: 60_000 }, async (t) => {
      const page = await open(t, DECK);
      await caret(page, '#lines pre', 0, 'code');
      await page.evaluate(`(getSelection().collapse(document.querySelector('.reveal section.present #lines pre').firstChild, 3), true)`);
      await (name === 'chrome' ? press(page, 'Delete') : sendKeys(browser, 'Delete'));
      await frames(page);
      assert.equal(await render(page), once(SOURCE, 'two\n\n\n</pre>', 'two\n\n</pre>'));
    });

    for (const [what, quote, start, end, from, to] of [
      ['from a paragraph of an item to an item with a list', '#sub', '[first.querySelector("p"), 1]', '[first.lastChild.firstChild, 0]', String.raw`<p>Low</p></li><li>Next \(N\)<ul><li>Sub</li></ul></li>`, String.raw`<p>LowNext \(N\)</p><ul><li>Sub</li></ul></li>`],
      ['from a line break in loose text to a heading', '#above', '[quote, 2]', '[last.firstChild, 0]', String.raw`\(R\)<br><h3>Next</h3>`, String.raw`\(R\)Next`],
    ]) {
      test(`Backspace on a selection ${what} joins the two`, { timeout: 60_000 }, async (t) => {
        const page = await open(t, DECK);
        await select(page, quote, start, end);
        await (name === 'chrome' ? press(page, 'Backspace') : sendKeys(browser, 'Backspace'));
        await frames(page);
        assert.equal(await render(page), once(SOURCE, from, to));
      });
    }

    for (const [what, selector, from, to] of [
      ['on an empty line before a formula', '#second p', String.raw`<br><br>\(a_8\)`, String.raw`<br>\(a_8\)`],
      ['at a line break that ends a bold text before a formula', '#inside strong', String.raw`low<br></strong>\(b_7\)`, String.raw`low</strong>\(b_7\)`],
    ]) {
      test(`Delete ${what} removes only the line break`, { timeout: 60_000 }, async (t) => {
        const page = await open(t, DECK);
        await caret(page, selector, 0, selector === '#second p' ? 'after br' : 'before br');
        await (name === 'chrome' ? press(page, 'Delete') : sendKeys(browser, 'Delete'));
        await frames(page);
        assert.equal(await render(page), once(SOURCE, from, to));
      });
    }

    for (const [what, selector, k, joined, typed] of [
      ['an empty item behind an empty line', '#open li', 1, /\\\(V\\\)<br><br><\/li><\/ul>/, /\\\(V\\\)<br>w<\/li>/],
      ['an empty heading behind an empty line', '#opened h3', 1, /\\\(W\\\)<br><br><\/h3><\/blockquote>/, /\\\(W\\\)<br>w<\/h3>/],
      ['an empty item behind a display formula', '#display li', 2, /<li>Two<\/li><li>\\\[X\\\]/, /<li>Two<\/li><li>\\\[X\\\](<\/li><li>)?w/],
    ]) {
      test(`Backspace on a selection back from ${what} keeps the line, and a letter is typed on it`, { timeout: 60_000 }, async (t) => {
        const page = await open(t, DECK);
        await caret(page, selector, k);
        for (const key of ['Shift+ArrowLeft', 'Backspace']) await (name === 'chrome' ? press(page, key) : sendKeys(browser, key));
        await frames(page);
        assert.match(await render(page), joined);
        await type(page, 'w');
        await frames(page);
        assert.match(await render(page), typed);
      });
    }

    test('Delete at the end of code before an empty paragraph leaves the caret in the code', { timeout: 60_000 }, async (t) => {
      const page = await open(t, DECK);
      await caret(page, '#last pre', 0, true);
      await (name === 'chrome' ? press(page, 'Delete') : sendKeys(browser, 'Delete'));
      await type(page, 'w');
      await frames(page);
      assert.match(await render(page), /<pre>lastw<\/pre>/);
    });

    test('Backspace on a selection that starts between two paragraphs does not join the text to the paragraph before it', { timeout: 60_000 }, async (t) => {
      const page = await open(t, DECK);
      await select(page, '#between', '[quote, 1]', '[last.firstChild, 0]');
      await (name === 'chrome' ? press(page, 'Backspace') : sendKeys(browser, 'Backspace'));
      await frames(page);
      const text = await render(page);
      assert.ok(!text.includes(String.raw`\(x\)Next four`), text);
      assert.deepEqual(tex(text), tex(SOURCE));
    });

    test('Backspace on a selected picture removes the picture and keeps the formulas', { timeout: 60_000 }, async (t) => {
      const page = await open(t, DECK);
      await select(page, '#picture', '[last, 0]', '[last, 1]');
      await (name === 'chrome' ? press(page, 'Backspace') : sendKeys(browser, 'Backspace'));
      await frames(page);
      const text = await render(page);
      assert.ok(!text.includes('<svg'), text);
      assert.deepEqual(tex(text), tex(SOURCE));
    });

    test('an mjx-container of the file is saved as it is written', { timeout: 60_000 }, async (t) => {
      const page = await open(t, 'test/pages/editor-written-container.html');
      assert.equal(await render(page), page.source);
      await caret(page, 'p', 0);
      await type(page, 'w');
      await frames(page);
      assert.equal(await render(page), page.source.replace('Mass', 'wMass'));
    });
  });
}
