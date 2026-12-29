import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { editorPage, frames, press, render, undo } from './helpers/editor.mjs';

const DECK = 'test/pages/editor-emptied-text.html';
const SOURCE = readFileSync(DECK, 'utf8');
const HOSTS = [
  ['a paragraph', '#plain'],
  ['an item', '#list li:nth-child(2)'],
  ['a paragraph in a quote', '#quote p:nth-child(2)'],
  ['an item in a quote', '#quoted li:nth-child(2)'],
];

describe('an emptied text can be edited after a save', { concurrency: false }, () => {
  let browser;
  before(async () => {
    browser = await launch();
  });
  after(() => browser?.close());

  const save = (page) =>
    page.evaluate(`(async () => {
      window.saved ??= ${JSON.stringify(SOURCE)};
      window.BeesonEditor.attach({
        name: 'emptied.html',
        getFile: async () => ({ lastModified: 1, text: async () => window.saved }),
        createWritable: async () => ({ write: async (text) => void (window.saved = text), close: async () => {} }),
      });
      await window.BeesonEditor.save();
      return { text: window.saved, problems: window.BeesonEditor.status().problems };
    })()`);

  for (const [what, selector] of HOSTS) {
    for (const breaks of [1, 2, 3]) {
      test(`${what} with ${breaks} line break${breaks > 1 ? 's' : ''}`, { timeout: 60_000 }, async (t) => {
        const page = await editorPage(browser, { deck: DECK, text: SOURCE, query: 'edit&still&edit-platform=other', page: { width: 1200, height: 760 } });
        t.after(() => page.close().catch(() => {}));
        const live = `document.querySelector('.reveal ${selector}')`;
        await page.evaluate(`(() => {
          const el = ${live};
          el.closest('[contenteditable="true"]').focus({ preventScroll: true });
          getSelection().selectAllChildren(el);
          return true;
        })()`);
        await frames(page);
        await press(page, 'Delete');
        for (let n = 1; n < breaks; n++) await press(page, 'Shift+Enter');
        await frames(page);
        assert.equal(await page.evaluate(`${live}.innerHTML`), '<br>'.repeat(breaks));
        const { text, problems } = await save(page);
        assert.deepEqual(problems, []);
        assert.equal(text, SOURCE.replace(/first words/g, (words, at) => (at === SOURCE.indexOf(words, SOURCE.indexOf(`id="${selector.match(/\w+/)[0]}"`)) ? '' : words)));
        await press(page, 'q');
        await frames(page);
        const inner = await page.evaluate(`${live}.innerHTML`);
        assert.match(inner, /^(<br>)*q(<br>)?$/);
        const typed = await save(page);
        assert.deepEqual(typed.problems, []);
        assert.ok(typed.text.includes(`>${inner}</`), inner);
        for (let n = 0; n < 6 && (await render(page)) !== SOURCE; n++) await undo(page);
        assert.equal(await render(page), SOURCE);
        assert.deepEqual((await save(page)).problems, []);
      });
    }
  }
});
