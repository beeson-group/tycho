import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { click, contrast, editorPage, press } from './helpers/editor.mjs';
import { asksTwice, RED } from './helpers/second-click.mjs';

let browser;
before(async () => (browser = await launch()));
after(() => browser.close());

const WIDTHS = { 1440: { width: 1440, height: 900 }, 390: { width: 390, height: 844, mobile: true } };
const MENU = '.beeson-edit-menu';
const OTHERS = '.beeson-edit-titlebar, .beeson-edit-titlebar *, .beeson-edit-canvas, .reveal .slides, .beeson-edit-bottom';
const OPEN = (label = 'Disconnect', more = {}) => `(() => {
  window.ran ??= [];
  const entry = (label, more) => ({ label, run: () => void window.ran.push(label), ...more });
  window.BeesonEditorShell.openMenu([entry('Open on GitHub'), entry('Edit'), entry(${JSON.stringify(label)}, { danger: true, ...${JSON.stringify(more)} })], { x: 60, y: 120 });
  return true;
})()`;
const COLOR = (value) => `(() => { const s = document.createElement('span'); s.style.color = ${JSON.stringify(value)}; document.body.append(s); const c = getComputedStyle(s).color; s.remove(); return c; })()`;
const theme = (page, value) => page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value }] });

for (const [width, size] of Object.entries(WIDTHS)) {
  test(`a red entry of a menu is run by its second button only, and no other part is moved, at ${width} px`, async () => {
    const page = await editorPage(browser, { page: size });
    await asksTwice(page, { label: 'Disconnect', open: () => page.evaluate(OPEN()), others: OTHERS, touch: !!size.mobile, kept: () => page.evaluate('!window.ran?.length') });
    assert.deepEqual(await page.evaluate('ran'), ['Disconnect']);
    assert.deepEqual(page.errors, []);
    await page.close();
  });
}

test('a click outside, Tab, and a disabled entry do not run the act', async () => {
  const page = await editorPage(browser, { page: WIDTHS[1440] });
  const shut = `!document.querySelector('${MENU}')`;
  for (const close of [() => click(page, { x: 900, y: 500 }), () => press(page, 'Tab')]) {
    await page.evaluate(OPEN());
    await click(page, `${MENU} .danger`);
    await page.waitFor(`!!document.querySelector('${MENU} .cancel.hi')`);
    await press(page, 'ArrowRight');
    await close();
    await page.waitFor(shut);
  }
  await page.evaluate(OPEN('Disconnect', { disabled: true }));
  await click(page, `${MENU} .danger`);
  assert.equal(await page.evaluate(`document.querySelector('${MENU} .cancel')`), null);
  assert.equal(await page.evaluate(`getComputedStyle(${RED}).color`), await page.evaluate(COLOR('var(--ed-faint)')));
  await press(page, 'Escape');
  await page.waitFor(shut);
  await page.evaluate(OPEN());
  await press(page, 'ArrowDown');
  await press(page, 'End');
  await press(page, 'Enter');
  await page.waitFor(`!!document.querySelector('${MENU} .cancel.hi')`);
  await click(page, `${MENU} .item`);
  await page.waitFor(shut);
  assert.deepEqual(await page.evaluate('ran'), ['Open on GitHub'], 'the other entries are run at one click');
  await page.evaluate(OPEN());
  await press(page, 'End');
  for (const key of ['Enter', 'ArrowRight', 'Enter']) await press(page, key);
  await page.waitFor(shut);
  assert.deepEqual(await page.evaluate('ran'), ['Open on GitHub', 'Disconnect'], 'the red button is pressed by Return once the arrow key is on it');
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('the red entry and its two buttons are legible in both themes, also in a wide font', async () => {
  for (const size of Object.values(WIDTHS)) {
    const page = await editorPage(browser, { page: size });
    await page.evaluate(`(() => { const s = document.createElement('style'); s.textContent = '${MENU} { letter-spacing: 1.5px }'; document.head.append(s); return true; })()`);
    for (const value of ['light', 'dark']) {
      await theme(page, value);
      const error = await page.evaluate(COLOR('var(--ed-error)'));
      await page.evaluate(OPEN());
      assert.equal(await page.evaluate(`getComputedStyle(${RED}).color`), error);
      assert.ok(contrast(error, value === 'light' ? 'rgb(255, 255, 255)' : 'rgb(44, 44, 46)') >= 4.5);
      await click(page, `${MENU} .danger`);
      await page.waitFor(`!!document.querySelector('${MENU} .cancel.hi')`);
      await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 600 });
      const read = await page.evaluate(`[...document.querySelectorAll('${MENU} .twice > *')].map((e) => { const s = getComputedStyle(e); return { text: e.textContent, ground: s.backgroundColor, ink: s.color, cut: e.scrollWidth > e.clientWidth || e.scrollHeight > e.clientHeight, width: e.getBoundingClientRect().width }; })`);
      assert.deepEqual(read.map((b) => [b.text, b.cut]), [['Cancel', false], ['Disconnect', false]]);
      assert.deepEqual([read[1].ground, read[1].ink], [error, 'rgb(255, 255, 255)']);
      assert.equal(read[0].width, read[1].width);
      await press(page, 'Escape');
      await press(page, 'Escape');
      await page.waitFor(`!document.querySelector('${MENU}')`);
    }
    await page.close();
  }
});

const ASK = (buttons, focus) => `(() => { window.answer = undefined; void window.BeesonEditorShell.ask({ title: 'A question', text: 'A text', buttons: ${JSON.stringify(buttons)} }, ${JSON.stringify(focus)}).then((v) => (window.answer = v)); return true; })()`;
const SAVE = { label: 'Save', value: 'save', primary: true };
const LOSE = { label: 'Discard changes', value: 'discard', danger: true };
const CANCEL = { label: 'Cancel', value: 'cancel' };

for (const platform of ['mac', 'other']) {
  test(`Return does not press the red button of a dialog (${platform})`, async () => {
    const page = await editorPage(browser, { page: WIDTHS[1440], query: `edit&still&edit-platform=${platform}` });
    const answer = async (buttons, focus, key = 'Enter') => {
      await page.evaluate(ASK(buttons, focus));
      await press(page, key);
      await page.waitFor('window.answer !== undefined');
      return page.evaluate('window.answer');
    };
    for (const focus of ['cancel', 'discard']) assert.equal(await answer([SAVE, LOSE, CANCEL], focus), 'cancel', focus);
    assert.equal(await answer([LOSE, CANCEL], 'discard'), 'cancel');
    for (const focus of ['save', 'discard']) assert.equal(await answer([SAVE, LOSE], focus), 'save', `${focus}, without Cancel`);
    assert.equal(await answer([SAVE, LOSE, CANCEL], 'discard', 'Space'), 'discard');
    assert.equal(await answer([SAVE, CANCEL], 'save'), 'save');
    await page.evaluate(ASK([LOSE, CANCEL], 'cancel'));
    await click(page, 'dialog[open] button.danger');
    await page.waitFor(`window.answer === 'discard'`);
    for (const value of ['light', 'dark']) {
      await theme(page, value);
      await page.evaluate(ASK([SAVE, LOSE, CANCEL], 'cancel'));
      assert.equal(await page.evaluate(`getComputedStyle(document.querySelector('dialog[open] button.danger')).color`), await page.evaluate(COLOR('var(--ed-error)')));
      await press(page, 'Escape');
      await page.waitFor('window.answer === null');
    }
    assert.deepEqual(page.errors, []);
    await page.close();
  });
}
