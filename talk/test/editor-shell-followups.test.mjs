import assert from 'node:assert/strict';
import { test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { click, clickText, editorPage, press } from './helpers/editor.mjs';

const PLATFORMS = ['mac', 'other'];

const frames = (page) => page.evaluate('new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))');
const define = (page, command) => page.evaluate(`window.BeesonEditorShell.define(${command})`);
const centerOf = (page, selector) => page.evaluate(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => e.getBoundingClientRect().width > 0); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
const showSlideWith = async (page, selector) => {
  await page.evaluate(`Reveal.slide([...document.querySelectorAll('.reveal .slides > section')].findIndex((s) => s.querySelector(${JSON.stringify(selector)})))`);
  await frames(page);
};
const contextItem = (page, label) => page.evaluate(`(() => { const i = [...document.querySelectorAll('.beeson-edit-menu.context .item')].find((i) => i.querySelector('.label').textContent === ${JSON.stringify(label)}); return i ? i.getAttribute('aria-disabled') !== 'true' : null; })()`);
const editText = async (page) => (await page.evaluate(`window.BeesonEditor.state('selection.editText')`)).enabled;

test('Edit Text is enabled on an element with a block and not on a figure without text', async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await editorPage(browser);
  await showSlideWith(page, '.figure-box video');
  await click(page, await centerOf(page, '.reveal section.present .figure-box video'), { button: 'right' });
  assert.notEqual(await contextItem(page, 'Edit Text'), true, 'Edit Text is enabled on a figure of videos');
  await press(page, 'Escape');
  assert.equal(await editText(page), false);
  assert.equal((await page.evaluate(`window.BeesonEditor.state('selection.selectMedia')`)).enabled, true);
  await showSlideWith(page, '.qr');
  await click(page, await centerOf(page, '.reveal section.present .qr'), { button: 'right' });
  assert.notEqual(await contextItem(page, 'Edit Text'), true, 'Edit Text is enabled on a QR code');
  await press(page, 'Escape');
  await showSlideWith(page, 'figure.figure-box');
  await click(page, await centerOf(page, '.reveal section.present figure.figure-box img'), { button: 'right' });
  assert.notEqual(await contextItem(page, 'Edit Text'), true, 'Edit Text is offered on the image of a figure');
  await press(page, 'Escape');
  assert.equal(await editText(page), true, 'Edit Text is disabled on a figure with a caption');
  await clickText(page, await centerOf(page, '.reveal section.present h2'));
  await press(page, 'Escape');
  assert.equal(await editText(page), true, 'Edit Text is disabled on a heading');
  await press(page, 'Enter');
  assert.equal(await page.evaluate(`document.activeElement.matches('.reveal section.present h2')`), true, 'Return does not put the caret into the heading');
  assert.deepEqual(page.errors, []);
});

for (const platform of PLATFORMS) {
  test(`F6 reaches the inspector and a command of the inspector runs there on ${platform}`, async (t) => {
    const browser = await launch();
    t.after(() => browser.close());
    const page = await editorPage(browser, { query: `edit&still&edit-platform=${platform}` });
    await define(page, `{ id: 'test.inspector', label: 'Test Inspector Key', keys: { mac: ['F9'], other: ['F9'] }, in: ['inspector'], run: () => { window.ran = (window.ran ?? 0) + 1; } }`);
    if (!(await page.evaluate(`window.BeesonEditor.state('shell.format').checked`))) await page.evaluate(`window.BeesonEditor.exec('shell.format')`);
    await frames(page);
    await page.evaluate(`document.activeElement?.blur()`);
    await press(page, 'F9');
    assert.equal(await page.evaluate('window.ran ?? 0'), 0);
    let reached = false;
    for (let i = 0; i < 8 && !reached; i++) {
      await press(page, 'F6');
      reached = await page.evaluate(`!!document.activeElement?.closest('.beeson-edit-inspector')`);
    }
    assert.equal(reached, true, 'F6 does not reach the inspector with its Format tab shown');
    await press(page, 'F9');
    assert.equal(await page.evaluate('window.ran ?? 0'), 1, 'the command of the inspector does not run on its tab');
    assert.deepEqual(page.errors, []);
  });
}

test('a toolbar button takes its label and its split from the toolbar place of its command', async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await editorPage(browser);
  await clickText(page, await centerOf(page, '.reveal section.present h1'));
  await page.send('Input.insertText', { text: 'x' });
  await page.waitFor(`window.BeesonEditor.state('edit.undo').label === 'Undo Typing'`);
  const undo = await page.evaluate(`(() => { const b = document.querySelector('.beeson-edit-top [data-command="edit.undo"]'); return { text: b.textContent, title: b.title }; })()`);
  assert.equal(undo.text, 'Undo');
  assert.match(undo.title, /^Undo Typing/);
  await define(page, `{ id: 'test.lead', label: 'Long Menu Label', toolbar: { group: 'test', order: 45, icon: 'square', label: 'Short', split: 'Test Choices' }, menu: { bar: 'Insert', group: 'test', order: 90 }, run: () => {} }`);
  await define(page, `{ id: 'test.choice', label: 'Test Choice', menu: { bar: 'Insert', group: 'test', order: 91, submenu: 'Test Choices' }, run: () => { window.chose = true; } }`);
  await frames(page);
  assert.equal(await page.evaluate(`document.querySelector('.beeson-edit-top [data-command="test.lead"]').textContent`), 'Short');
  await click(page, await centerOf(page, '.beeson-edit-top .beeson-edit-split:has([data-command="test.lead"]) .more'));
  assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('.beeson-edit-menu .item .label')].map((l) => l.textContent)`), ['Test Choice']);
  await press(page, 'Escape');
  assert.deepEqual(page.errors, []);
});

test('the gear menu of the find panel is a menu of the chrome', async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await editorPage(browser);
  await page.evaluate(`window.BeesonEditor.exec('find.open', 'orbit')`);
  await clickText(page, await centerOf(page, '.beeson-find .gear'));
  const menu = () => page.evaluate(`[...document.querySelectorAll('.beeson-edit-menu.find-options .item')].map((i) => [i.querySelector('.label').textContent, i.getAttribute('aria-checked')])`);
  assert.deepEqual(await menu(), [['Find', 'true'], ['Find & Replace', 'false'], ['Whole Words', 'false'], ['Match Case', 'false'], ['Slides and Notes', 'true'], ['Notes Only', 'false'], ['Alt Texts', 'false'], ['Search TeX of Formulas', 'false']]);
  assert.equal(await page.evaluate(`document.querySelector('.beeson-find .gear').getAttribute('aria-expanded')`), 'true');
  await press(page, 'Escape');
  assert.deepEqual(await menu(), []);
  assert.equal(await page.evaluate(`!document.querySelector('.beeson-find').hidden`), true, 'Esc in the menu closes the panel');
  assert.equal(await page.evaluate(`document.activeElement.getAttribute('aria-label')`), 'Find');
  await clickText(page, await centerOf(page, '.beeson-find .gear'));
  await page.evaluate(`[...document.querySelectorAll('.beeson-edit-menu.find-options .item')].find((i) => i.textContent.includes('Find & Replace')).click()`);
  assert.equal(await page.evaluate(`document.querySelector('.beeson-find').classList.contains('replacing')`), true);
  assert.deepEqual(page.errors, []);
});
