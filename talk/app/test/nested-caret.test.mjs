import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { launch } from '../../scripts/chrome.mjs';
import { TALK } from '../../test/helpers/client.mjs';
import { frames, press, typeKeys } from '../../test/helpers/editor.mjs';
import { loadConfig } from '../server/config.ts';
import { startAppServer } from '../server/http.ts';

const ROOT = resolve(import.meta.dirname, '..', '..');
const DECK = TALK.replace(
  /<ul>[^]*<\/ul>/,
  `<ul>
    <li>Alpha
      <ul>
        <li>Nested one</li>
        <li>Nested two
          <ol>
            <li>Third one</li>
            <li><strong>Third</strong> two</li>
            <li></li>
          </ol>
        </li>
        <li>Copper</li>
        <li>Silver</li>
        <li>Gold</li>
        <li>Iron</li> <li>Lead</li> <li>Zinc</li>
      </ul>
    </li>
    <li>Beta</li>
    <li>Gamma</li>
  </ul>`,
);

const PLACES = {
  'the first item of a nested list': '<li>|Nested one</li>',
  'the second item of a nested list': '<li>|Nested two',
  'the first item of a list two levels down': '<li>|Third one</li>',
  'the second item of a list two levels down, in bold': '<li><strong>|Third</strong> two</li>',
  'an empty nested item': '<li>|</li>',
  'a nested item after a space on the same line': '<li>|Lead</li>',
  'the middle of a nested item': '<li>Nes|ted one</li>',
  'the end of a nested item': '<li>Third one|</li>',
  'the end of an item above a nested list': '<li>Alpha|\n',
  'the first item of the list': '<li>|Alpha\n',
  'an item after a nested list': '<li>|Beta</li>',
  'the last item of the list': '<li>|Gamma</li>',
};

const undo = [];
after(async () => {
  for (const step of undo.reverse()) await step();
});
const folder = mkdtempSync(join(tmpdir(), 'tycho-talk-nested-'));
undo.push(() => rmSync(folder, { recursive: true, force: true }));
const browser = await launch({ offline: false });
undo.push(() => browser.close());

async function appUrl() {
  const config = loadConfig(
    {},
    { port: 0, host: '127.0.0.1', repoRoot: ROOT, dataDir: join(folder, 'data'), devAuth: true, secureCookies: false, idleEvictMs: 0 },
  );
  const running = await startAppServer(config, { log: () => {} });
  undo.push(() => running.close());
  const call = (path, body, cookie = '') =>
    fetch(`${running.url}${path}`, {
      method: 'POST',
      headers: { origin: running.url, 'x-slides-app': '1', 'content-type': 'application/json', cookie },
      body: JSON.stringify(body),
    });
  const cookie = (await call('/api/auth/dev-login', { login: 'ann', name: 'Ann', isOrgMember: true })).headers
    .getSetCookie()
    .find((c) => c.startsWith('slides_session='))
    .split(';')[0];
  const { project } = await (await call('/api/projects', { title: 'Nested lists' }, cookie)).json();
  writeFileSync(join(running.pool.projectDir(project.id), 'index.html'), DECK);
  const page = await browser.newPage({ width: 16, height: 16 });
  await page.send('Network.setCookie', { name: 'slides_session', value: cookie.slice(cookie.indexOf('=') + 1), url: running.url });
  await page.close();
  return `${running.url}/project/${project.id}`;
}

function offlineUrl() {
  for (const dir of ['theme', 'brand']) symlinkSync(join(ROOT, dir), join(folder, dir), 'junction');
  writeFileSync(join(folder, 'index.html'), DECK);
  return `${pathToFileURL(join(folder, 'index.html')).href}?edit`;
}

const F = `(document.querySelector('iframe')?.contentWindow ?? window)`;
const READY = `(async () => {
  const deck = ${F};
  if (!(await deck.BeesonEditor?.ready.then(() => true))) return false;
  if (deck !== window && deck.BeesonSession?.client?.()?.connection !== 'online') return false;
  if (!deck.document.querySelector('.beeson-edit-nav .row')) return false;
  deck.Reveal.slide(1);
  return true;
})()`;
const text = (page) => page.evaluate(`${F}.BeesonEditor.render()`);
const listOf = (source) => source.match(/<ul>[^]*<\/ul>/)[0].replace(/\s+(?=<[uo]l>)/g, '');

async function opened(t, url) {
  const page = await browser.newPage({ width: 1440, height: 900 });
  t.after(() => page.close());
  await page.goto(url);
  await page.waitFor(READY, 60_000);
  if (url.endsWith('?edit')) assert.deepEqual((await page.evaluate(`window.BeesonEditor.open(${JSON.stringify(DECK)})`)).problems, []);
  await frames(page);
  return page;
}

const pointAt = (place) => `(() => {
  const item = ${F}.document.querySelectorAll('.reveal .slides > section.present li')[${DECK.split(place.replace('|', ''))[0].split('<li>').length - 1}];
  const first = item.firstElementChild?.localName === 'strong' ? item.firstElementChild.firstChild : item.firstChild;
  item.closest('[contenteditable="true"]').focus();
  return [first?.nodeType === 3 ? first : item, ${place.replace(/<[^>]*>/g, '').indexOf('|')}];
})()`;
const select = (page, from, to = from) => page.evaluate(`${F}.getSelection().setBaseAndExtent(...${pointAt(from)}, ...${pointAt(to)})`);

async function key(page, keys, expected, what) {
  if (keys.length === 1) await typeKeys(page, keys);
  else await press(page, keys);
  await page.waitFor(`${F}.BeesonEditor.render() !== ${JSON.stringify(page.shown)}`);
  await frames(page);
  page.shown = await text(page);
  assert.equal(listOf(page.shown), listOf(expected), what);
}

for (const [editor, url] of [
  ['the app', await appUrl()],
  ['the offline editor', offlineUrl()],
]) {
  test(`in ${editor}, text typed after an undo or a redo is written where the caret was`, { timeout: 180_000 }, async (t) => {
    const page = await opened(t, url);
    page.shown = await text(page);
    const source = page.shown;
    const undoAll = async (name) => {
      for (let i = 0; i < 6 && (await text(page)) !== source; i++) await press(page, 'Mod+Z').then(() => frames(page));
      page.shown = await text(page);
      assert.equal(page.shown, source, `the talk after every undo in ${name}`);
    };
    for (const [name, place] of Object.entries(PLACES)) {
      assert.equal(source.split(place.replace('|', '')).length, 2, `${place} is not in the talk once`);
      const typed = (letters) => source.replace(place.replace('|', ''), place.replace('|', letters));
      await t.test(name, async () => {
        await select(page, place);
        await key(page, 'y', typed('y'), 'the first key');
        await key(page, 'Mod+Z', source, 'the undo');
        await key(page, 'q', typed('q'), 'a key after the undo');
        await key(page, 'Mod+Z', source, 'the undo of this key');
        await key(page, 'Mod+Shift+Z', typed('q'), 'the redo');
        await key(page, 'z', typed('qz'), 'a key after the redo');
      });
      await undoAll(name);
    }
    await t.test('Return at the end of a nested item', async () => {
      const split = source.replace('<li>Nested one</li>', '<li>Nested one</li>\n        <li></li>');
      await select(page, '<li>Nested one|</li>');
      await key(page, 'Enter', split, 'the new item');
      await key(page, 'y', split.replace('<li></li>', '<li>y</li>'), 'the first key');
      await key(page, 'Mod+Z', split, 'the undo of the key');
      await key(page, 'q', split.replace('<li></li>', '<li>q</li>'), 'a key in the empty item');
      await key(page, 'Mod+Z', split, 'the undo of this key');
      await key(page, 'Mod+Z', source, 'the undo of Return');
      await key(page, 'z', source.replace('<li>Nested one</li>', '<li>Nested onez</li>'), 'a key after the undo of Return');
    });
    await undoAll('Return');
    await t.test('a word and a space at the start of a nested item', async () => {
      await select(page, '<li>|Nested two');
      await typeKeys(page, 'new ');
      await frames(page);
      page.shown = await text(page);
      assert.ok(page.shown.includes('<li>new Nested two'));
      await key(page, 'Mod+Z', source, 'the undo');
      await key(page, 'q', source.replace('<li>Nested two', '<li>qNested two'), 'a key after the undo');
    });
    await undoAll('a word');
    for (const [first, second, where] of [
      ['Copper', 'Silver', 'on lines of their own'],
      ['Iron', 'Lead', 'on one line'],
    ]) {
      const removed = source.replace(new RegExp(`\\s*<li>${second}</li>`), '');
      const remove = async () => {
        await select(page, `<li>${first}|</li>`, `<li>${second}|</li>`);
        await key(page, 'Backspace', removed, 'the removal');
        await key(page, 'Mod+Z', source, 'the undo');
      };
      await t.test(`a nested item removed, and the undo, ${where}`, async () => {
        await remove();
        await key(page, 'q', source.replace(second, `${second}q`), 'a key after the undo');
      });
      await undoAll('a removed item');
      await t.test(`a nested item removed, the undo, and the redo, ${where}`, async () => {
        await remove();
        await key(page, 'Mod+Shift+Z', removed, 'the redo');
        await key(page, 'q', removed.replace(first, `${first}q`), 'a key after the redo');
      });
      await undoAll('a removed item and a redo');
      await t.test(`two nested items joined by Delete, and the undo, ${where}`, async () => {
        await select(page, `<li>${first}|</li>`);
        await key(page, 'Delete', source.replace(new RegExp(`${first}</li>\\s*<li>`), first), 'the join');
        await key(page, 'Mod+Z', source, 'the undo');
        await key(page, 'q', source.replace(first, `${first}q`), 'a key after the undo');
      });
      await undoAll('two joined items');
    }
    assert.deepEqual(page.errors, []);
  });
}
