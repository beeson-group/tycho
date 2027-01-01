import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { byteExact, editorPage, frames, press, render, saveAndReopen } from './helpers/editor.mjs';
import { pickLayer, selectedLayers } from './helpers/layers.mjs';
import { PAGE_KEY } from './helpers/page-key.mjs';

const WIDTHS = [1440, 1000, 700, 390];
const REMOVED = ['view.toolbar', 'view.customizeToolbar', 'view.slideOnly', 'view.objects', 'zoom.selection', 'zoom.custom', 'find.useSelection'];

const buttons = (page) => page.evaluate(`[...document.querySelectorAll('.beeson-edit-top button')].map((b) => {
  const r = b.getBoundingClientRect();
  return [b.dataset.command ?? b.getAttribute('aria-label'), b.textContent, r.left, r.top, r.width, r.height].join(' ');
})`);

async function placesAt(page) {
  const out = {};
  for (const width of WIDTHS) {
    await page.send('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: false });
    await frames(page);
    await frames(page);
    out[width] = await buttons(page);
  }
  return out;
}

test('the toolbar, a hidden toolbar, and the Object List that an earlier version stored are ignored', async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const plain = await editorPage(browser, { page: { width: 1440, height: 800 } });
  const expected = await placesAt(plain);
  assert.deepEqual(WIDTHS.map((width) => expected[width].some((b) => b.startsWith('More '))), [false, true, true, true]);
  await plain.evaluate(`(() => {
    localStorage.setItem('beeson-edit-toolbar:' + ${PAGE_KEY}, JSON.stringify({ items: ['toolbar.zoom', 'separator', 'find.open', 'space', 'edit.redo'], show: 'text' }));
    localStorage.setItem('beeson-toolbar-hidden', '1');
    localStorage.setItem('beeson-edit-objects', '1');
  })()`);
  const page = await editorPage(browser, { page: { width: 1440, height: 800 } });
  assert.deepEqual(await placesAt(page), expected);
  assert.equal(await page.evaluate(`!!document.querySelector('.beeson-edit-objects, .beeson-edit-customize')`), false);
  assert.deepEqual(page.errors, []);
});

test('the toolbar has a button for each of its commands, and the same buttons in each state of the editor', async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await editorPage(browser, { page: { width: 1440, height: 800 } });
  await page.evaluate(`window.BeesonEditorShell.define({ id: 'test.app', label: 'App', run: (a) => { window.app = a; } })`);
  await page.evaluate(`window.BeesonEditor.exec('test.app').then(() => true)`);
  const defined = await page.evaluate(`window.app.commands.forToolbar().flatMap((g) => g.commands.filter((c) => !c.toolbar.split || g.commands.find((d) => d.toolbar.split === c.toolbar.split) === c)).map((c) => c.id)`);
  assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('.beeson-edit-top [data-command]')].map((b) => b.dataset.command)`), defined, 'a command of the toolbar is defined after the toolbar, hence its button is missing');
  const first = await buttons(page);
  await page.evaluate(`document.querySelectorAll('.beeson-edit-top button').forEach((b) => (b.kept = true))`);
  const kept = async (why) => {
    await frames(page);
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('.beeson-edit-top button')].filter((b) => !b.kept).length`), 0, `a button is built again after ${why}`);
    assert.deepEqual(await buttons(page), first, `a button is moved after ${why}`);
  };
  await press(page, 'Tab');
  await kept('Tab');
  await press(page, 'Mod+D');
  await kept('a copy of the element');
  await press(page, 'Mod+Z');
  await kept('an undo');
  await page.evaluate(`window.BeesonEditorShell.define({ id: 'test.late', label: 'Late', toolbar: { group: 'test', order: 45, icon: 'square' }, run: () => {} })`);
  await page.evaluate('Reveal.next()');
  await kept('a command that is defined later');
  assert.deepEqual(page.errors, []);
});

test('the removed commands are not defined, and their keys do nothing', async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  for (const platform of ['mac', 'other']) {
    const page = await editorPage(browser, { query: `edit&still&edit-platform=${platform}`, page: { width: 1440, height: 800 } });
    const defined = await page.evaluate(`${JSON.stringify(REMOVED)}.filter((id) => { try { return !!window.BeesonEditor.state(id); } catch { return false; } })`);
    assert.deepEqual(defined, []);
    await press(page, 'Tab');
    const look = () => page.evaluate(`JSON.stringify([...document.querySelectorAll('.beeson-edit-top, .beeson-edit-nav, .beeson-edit-inspector, .reveal, .beeson-find')].map((el) => { const r = el.getBoundingClientRect(); return [el.className.replace(/ .*/, ''), r.left, r.top, r.width, r.height]; }))`);
    const before = await look();
    for (const key of platform === 'mac' ? ['Alt+Mod+T', 'Mod+Shift+L', 'Mod+Shift+0', 'Shift+2', 'Mod+E'] : ['Ctrl+F1', 'Alt+F10', 'Shift+2', 'Mod+E']) {
      await press(page, key);
      await frames(page);
      assert.equal(await look(), before, `${key} changes a part of the editor (${platform})`);
    }
    assert.deepEqual(page.errors, []);
  }
});

test('a locked element under another one keeps its markup over an edit and a save, and can be selected, unlocked, moved, and deleted', async (t) => {
  const browser = await launch({ offline: false });
  const server = await serve('.');
  t.after(async () => {
    await browser.close();
    server.close();
  });
  const DECK = 'test/pages/editor-locked-under.html';
  const page = await editorPage(browser, { deck: `${server.origin}/${DECK}`, text: readFileSync(DECK, 'utf8'), page: { width: 1440, height: 800 } });
  const exec = (id) => page.evaluate(`window.BeesonEditor.exec('${id}').then(() => true)`);
  const line = page.source.split('\n').find((l) => l.includes('data-locked'));
  const heading = ['<h2>A heading</h2>', '<h2 style="translate: 1px 0px">A heading</h2>'];
  await pickLayer(page, 'A heading');
  await press(page, 'ArrowRight');
  await byteExact(page, [heading]);
  const { text } = await saveAndReopen(page);
  assert.equal(text, page.source.replace(...heading));
  await pickLayer(page, 'Under');
  assert.deepEqual(await selectedLayers(page), ['Under & locked']);
  await press(page, 'ArrowRight');
  await press(page, 'Delete');
  await frames(page);
  assert.equal(await render(page), text, 'a locked element is changed');
  await exec('arrange.unlock');
  await press(page, 'ArrowRight');
  await frames(page);
  const moved = (await render(page)).split('\n').find((l) => l.includes('Under'));
  assert.match(moved, /data-own=kept class='shape' .*translate: 901px 500px/);
  assert.doesNotMatch(moved, /data-locked/);
  await press(page, 'Delete');
  await frames(page);
  assert.equal(await render(page), text.replace(`${line}\n`, ''));
  assert.deepEqual(page.errors, []);
});
