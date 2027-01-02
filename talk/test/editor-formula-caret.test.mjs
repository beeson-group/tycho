import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { deckUrl, launch } from '../scripts/chrome.mjs';
import { launch as launchDriver, safariSkip, serve } from '../scripts/webdriver.mjs';
import { click, editorPage, frames, press, render, typeKeys, undo } from './helpers/editor.mjs';
import { firefoxSkip } from './helpers/firefox.mjs';

const DECK = 'test/pages/editor-formula-caret.html';
const SOURCE = readFileSync(DECK, 'utf8');
const mac = process.platform === 'darwin';
const SKIP = {
  chrome: false,
  firefox: firefoxSkip(),
  safari: safariSkip(),
};

const CODES = { Backspace: '\ue003', Shift: '\ue008', Enter: '\ue007', End: '\ue010', Home: '\ue011', ArrowLeft: '\ue012', ArrowRight: '\ue014', Delete: '\ue017', Meta: '\ue03d' };
const down = (value) => ({ type: 'keyDown', value });
const up = (value) => ({ type: 'keyUp', value });

function inputOf(name, browser, page) {
  if (name === 'chrome') return { press: (keys) => press(page, keys), type: (text) => typeKeys(page, text), click: (at) => click(page, at) };
  const perform = (source) => browser.session('POST', '/actions', { actions: [source] });
  const keys = (actions) => perform({ type: 'key', id: 'keys', actions });
  return {
    press(names) {
      const values = names.split('+').map((key) => CODES[key]);
      return keys([...values.map(down), ...values.toReversed().map(up)]);
    },
    type: (text) => keys([...text].flatMap((c) => [down(c), up(c)])),
    click: ({ x, y }) => perform({ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions: [{ type: 'pointerMove', x: Math.round(x), y: Math.round(y), origin: 'viewport' }, { type: 'pointerDown', button: 0 }, { type: 'pointerUp', button: 0 }] }),
  };
}

const once = (text, from, to) => {
  assert.equal(text.split(from).length, 2, `${from} is once in the deck`);
  return text.replace(from, () => to);
};

const [END, START, MIDDLE, ALONE] = [String.raw`Mass \(m\)`, String.raw`\(x\) is small`, String.raw`The \(y\) axis`, String.raw`\(z\)`, String.raw`\(a\)\(b\)`].map((tex, i) => [`li:nth-child(${i + 1})`, `${tex}</li>`]);
const CELL = ['td:first-child', String.raw`\(u\)</td>`];

for (const name of Object.keys(SKIP)) {
  describe(`in ${name}`, { skip: SKIP[name], concurrency: false }, () => {
    const [lineStart, lineEnd] = mac && name !== 'chrome' ? ['Meta+ArrowLeft', 'Meta+ArrowRight'] : ['Home', 'End'];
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

    async function open(t, slide = 0) {
      const deck = site ? `${site.origin}/${DECK}` : DECK;
      const page = await editorPage(browser, { deck, text: SOURCE, query: 'edit&still&edit-platform=other', page: { width: 1600, height: 1000 } });
      t.after(async () => {
        if (name === 'chrome') return page.close().catch(() => {});
        await page.goto(deckUrl(deck, 'still'));
        await page.evaluate('(localStorage.clear(), true)');
      });
      const input = inputOf(name, browser, page);
      await page.evaluate(`(Reveal.slide(${slide}), true)`);
      await frames(page);

      const caretIn = async ([selector]) => {
        const el = `document.querySelector('.reveal section.present ${selector}')`;
        const inside = `!!document.activeElement?.contains(${el}) && ${el}.contains(getSelection().focusNode) && getSelection().isCollapsed`;
        const at = await page.evaluate(`(() => { const r = [...${el}.querySelectorAll('mjx-container')].at(-1).getBoundingClientRect(); return { x: r.right + 30, y: r.top + r.height / 2 }; })()`);
        await input.click(at);
        await frames(page);
        if (!(await page.evaluate(inside))) await input.click(at);
        await page.waitFor(inside, 5000);
      };
      const renders = async (next, what) => {
        await page.waitFor(`window.BeesonEditor.render() === ${JSON.stringify(next)}`, 15000).catch(() => {});
        assert.equal(await render(page), next, what);
        await frames(page);
      };
      const saves = (place, content, what = `the text of ${place[0]}`) => renders(once(SOURCE, place[1], content + place[1].slice(place[1].lastIndexOf('</'))), what);
      const run = (id) => page.evaluate(`Promise.resolve(window.BeesonEditor.exec(${JSON.stringify(id)})).then(() => true)`);
      return {
        page,
        input,
        caretIn,
        renders,
        saves,
        run,
        async select(selector, from, to = from) {
          await page.evaluate(`(() => {
            const el = document.querySelector('.reveal section.present ${selector}');
            const at = (words) => {
              if (!words) return [el, 0];
              const node = [...el.childNodes].find((n) => n.data?.includes(words));
              return [node, node.data.indexOf(words) + words.length];
            };
            el.closest('[contenteditable="true"]').focus({ preventScroll: true });
            getSelection().setBaseAndExtent(...at(${JSON.stringify(from)}), ...at(${JSON.stringify(to)}));
            return true;
          })()`);
          await frames(page);
        },
        async caretBefore(place, letters = 0) {
          await caretIn(place);
          await input.press(lineStart);
          for (let i = 0; i < letters; i++) await input.press('ArrowRight');
        },
        async undoAll() {
          while (await page.evaluate('window.BeesonEditor.status().undo')) await undo(page);
          assert.equal(await render(page), SOURCE, 'the deck after the undo');
        },
      };
    }

    test('an item is its formula alone after the letter before it is deleted', { timeout: 120_000 }, async (t) => {
      const { input, caretBefore, saves, undoAll } = await open(t);
      for (const keys of [['Backspace'], ['ArrowLeft', 'Delete']]) {
        await caretBefore(ALONE);
        await input.type('k');
        await saves(ALONE, String.raw`k\(z\)`);
        for (const key of keys) await input.press(key);
        await saves(ALONE, String.raw`\(z\)`, `after ${keys.join(', ')}`);
        await undoAll();
      }
    });

    test('a line break of the file is kept when a letter of the same text is typed and deleted', { timeout: 120_000 }, async (t) => {
      const { input, select, renders } = await open(t, 1);
      for (const [selector, words] of [['p', 'is weak'], ['td', 'is large'], ['h4', 'Text'], ['h3', 'Some'], ['h3', ' last']]) {
        await select(selector, words);
        await input.type('w');
        await renders(once(SOURCE, words, `${words}w`), `a letter behind ${words}`);
        await input.press('Backspace');
        await renders(SOURCE, `the letter behind ${words} is deleted`);
      }
    });

    test('End moves the caret behind the formula of an item that is only a formula', { timeout: 120_000 }, async (t) => {
      const { input, caretBefore, saves, undoAll } = await open(t);
      for (const place of [ALONE, CELL]) {
        for (const key of new Set(['End', lineEnd])) {
          const tex = place[1].split('<')[0];
          await caretBefore(place);
          await input.press(key);
          await input.type('w');
          await saves(place, `${tex}w`, `a letter in ${place[0]} after ${key}`);
          await undoAll();
          await caretBefore(place);
          await input.press(key);
          await input.press(lineStart);
          await input.type('w');
          await saves(place, `w${tex}`, `a letter in ${place[0]} after ${key} and ${lineStart}`);
          await undoAll();
        }
      }
    });

  });
}
