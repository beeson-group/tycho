import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { deckSettled, launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { click, clickText, press, typeKeys } from './helpers/editor.mjs';

const PLATFORMS = ['mac', 'other'];
const DECK = 'test/pages/editor-clipboard-keys.html';
const MARK = '<!--beeson-->';
const MOD = { mac: 4, other: 2 };
const LETTER = { copy: 'c', cut: 'x', paste: 'v', selectAll: 'a' };
const INLINE = String.raw`Gamma \(a^2 + b^2\) item.`;
const FORMULA = String.raw`\(a^2 + b^2\)`;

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
const undoLabel = (page) => page.evaluate(`window.BeesonEditor.state('edit.undo').label`);
const selected = (page) => page.evaluate(`window.BeesonEditor.selection().map((el) => el.localName + (el.classList.contains('math') ? '.math' : ''))`);
const plain = (page) => page.evaluate('navigator.clipboard.readText()');
const times = (text, part) => text.split(part).length - 1;

async function load(t, platform) {
  const page = await browser.newPage({ width: 1600, height: 1000 });
  t.after(() => page.close().catch(() => {}));
  const url = `${server.origin}/${DECK}?edit&still&edit-platform=${platform}`;
  await page.goto(url);
  await page.evaluate('localStorage.clear()');
  await page.goto(url);
  await page.waitFor(deckSettled);
  await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
  page.source = readFileSync(DECK, 'utf8');
  page.platform = platform;
  const s = await page.evaluate(`window.BeesonEditor.open(${js(page.source)})`);
  assert.deepEqual(s.problems, []);
  await page.send('Page.bringToFront');
  await page.send('Browser.grantPermissions', { origin: server.origin, permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] });
  await page.waitFor(`!!document.querySelector('.reveal section.present div.math mjx-container')`);
  return page;
}

async function clipKey(page, command) {
  const letter = LETTER[command];
  const base = { key: letter, code: `Key${letter.toUpperCase()}`, windowsVirtualKeyCode: letter.toUpperCase().charCodeAt(0), modifiers: MOD[page.platform] };
  await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base, commands: [command] });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
}

const figurePoint = (page) => page.evaluate(`(() => { const r = Reveal.getCurrentSlide().querySelector('figure img').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.bottom - 20 }; })()`);

async function selectFigure(page) {
  await clickText(page, await figurePoint(page));
  await page.waitFor(`(() => { const s = window.BeesonEditor.selection(); return s.length === 1 && s[0].localName === 'figure'; })()`);
}

for (const platform of PLATFORMS) {
  test(`the clipboard keys cut, copy, and paste a figure after a click on a tab of the Format pane (${platform})`, async (t) => {
    const page = await load(t, platform);
    await selectFigure(page);
    await click(page, '#beeson-edit-tab-format');
    await page.waitFor(`document.activeElement?.id === 'beeson-edit-tab-format'`);
    await clipKey(page, 'copy');
    await page.waitFor(`navigator.clipboard.readText().then((t) => t.startsWith(${js(MARK)}))`);
    await clipKey(page, 'paste');
    await page.waitFor(`Reveal.getCurrentSlide().querySelectorAll('figure').length === 2`);
    assert.equal(await undoLabel(page), 'Undo Paste');
    assert.deepEqual(await selected(page), ['figure'], 'the copy is not selected');
    await click(page, '#beeson-edit-tab-format');
    await page.waitFor(`document.activeElement?.id === 'beeson-edit-tab-format'`);
    await clipKey(page, 'cut');
    await page.waitFor(`Reveal.getCurrentSlide().querySelectorAll('figure').length === 1`);
    assert.equal(await undoLabel(page), 'Undo Cut');
    assert.deepEqual(page.errors, []);
  });

  test(`words copied out of a text with a formula are pasted with the formula, typeset and saved as TeX (${platform})`, async (t) => {
    const page = await load(t, platform);
    const li = `Reveal.getCurrentSlide().querySelector('li')`;
    const p = `Reveal.getCurrentSlide().querySelector('p')`;
    await clickText(page, await page.evaluate(`(() => { const r = ${li}.getBoundingClientRect(); return { x: r.left + 20, y: r.top + r.height / 2 }; })()`));
    await page.waitFor(`document.activeElement === ${li}`);
    await clipKey(page, 'selectAll');
    await clipKey(page, 'copy');
    await page.waitFor(`navigator.clipboard.readText().then((t) => t.includes('Gamma'))`);
    assert.equal(await plain(page), INLINE, 'the plain text of the clipboard is not the words with the TeX of the formula');
    await clickText(page, `.reveal section.present p`);
    await page.waitFor(`document.activeElement === ${p}`);
    await press(page, 'End');
    await clipKey(page, 'paste');
    await page.waitFor(`/item\\.$/.test(${p}.textContent) || ${p}.querySelectorAll('mjx-container').length > 0`);
    await page.waitFor(`${p}.querySelectorAll('mjx-container[contenteditable="false"]').length === 1`);
    assert.equal(await undoLabel(page), 'Undo Paste');
    await typeKeys(page, 'Z');
    await page.waitFor(`/item\\.Z$/.test(${p}.textContent)`);
    const saved = await page.evaluate('window.BeesonEditor.render()');
    assert.equal(times(saved, FORMULA), 2, 'the deck does not have the pasted formula as TeX');
    assert.ok(saved.includes(`slide.Gamma ${FORMULA} item.Z</p>`), 'the paragraph is not saved with the pasted words');
    assert.deepEqual(page.errors, []);
  });

}
