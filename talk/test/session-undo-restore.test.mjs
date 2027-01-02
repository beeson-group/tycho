import assert from 'node:assert/strict';
import { test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { caretAtEnd, front } from './helpers/apply.mjs';
import { C, clean, converge, open, sessionUrl, show, talk, TALK, TEXT } from './helpers/client.mjs';
import { press, typeKeys } from './helpers/editor.mjs';
import { action, HELD, named, nameNow, OPEN, openPane, openPoint, restoreAll, tapOn } from './helpers/history.mjs';

const el = (slide, selector) => `document.querySelectorAll('.reveal .slides > section')[${slide}].querySelector('${selector}')`;
const BUBBLES = `[...document.querySelectorAll('.beeson-bubble')].filter((b) => b.getClientRects().length).map((b) => b.textContent)`;
const TYPED = TALK.replace('<li>Alpha</li>', '<li>Alpha gone</li>').replace('<p>First slide</p>', '<p>First slide gone</p>');

async function start(t, names) {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t, { env: HELD });
  const pages = [];
  for (const name of names) pages.push(await open(browser, sessionUrl(server.edit), { name }));
  await converge(server, pages);
  await nameNow(pages[0], 'Start');
  return { server, pages };
}

async function append(page, slide, selector, text) {
  await show(page, slide ? 'Two' : 'One');
  await caretAtEnd(page, el(slide, selector));
  await typeKeys(page, text);
}

async function restore(page, all) {
  await openPane(page);
  await openPoint(page, named('Start'));
  await (all ? restoreAll(page) : tapOn(page, action('Restore Slide')));
  if (all) await page.waitFor(`!${OPEN}`, 20_000);
}

async function typed(t, names) {
  const { server, pages } = await start(t, names);
  await append(pages[0], 0, 'p', ' gone');
  await append(pages[0], 1, 'li', ' gone');
  assert.equal(await converge(server, pages), TYPED);
  return { server, pages };
}

async function leave(page) {
  await page.evaluate(`document.activeElement?.blur(), true`);
  if (await page.evaluate(OPEN)) {
    await press(page, 'Escape');
    await page.waitFor(`!${OPEN}`);
  }
}

for (const [what, all, restored] of [
  ['Restore Slide', false, TYPED.replace('<li>Alpha gone</li>', '<li>Alpha</li>')],
  ['Restore All Slides', true, TALK],
]) {
  test(`one Undo takes back ${what}, one Redo brings it back, and the next Undo takes back the typing before it`, { timeout: 300_000 }, async (t) => {
    const { server, pages: [ann] } = await typed(t, ['Ann']);
    await restore(ann, all);
    await ann.waitFor(`!${TEXT}.includes('Alpha gone')`, 20_000);
    assert.equal(await converge(server, [ann]), restored);
    await leave(ann);
    await press(ann, 'Mod+Z');
    await ann.waitFor(`${TEXT}.includes('Alpha gone') || ${BUBBLES}.length > 0`, 20_000);
    assert.deepEqual(await ann.evaluate(BUBBLES), []);
    assert.equal(await converge(server, [ann]), TYPED);
    await press(ann, 'Mod+Shift+Z');
    await ann.waitFor(`!${TEXT}.includes('Alpha gone')`, 20_000);
    assert.equal(await converge(server, [ann]), restored);
    await press(ann, 'Mod+Z');
    await press(ann, 'Mod+Z');
    await ann.waitFor(`!${TEXT}.includes('Alpha gone') || ${BUBBLES}.length > 0`, 20_000);
    assert.deepEqual(await ann.evaluate(BUBBLES), []);
    await ann.evaluate(`${C}.app.history.idle().then(() => true)`);
    assert.equal(await converge(server, [ann]), TYPED.replace('<li>Alpha gone</li>', '<li>Alpha</li>'));
    clean(ann);
  });
}

test('an Undo of a restore keeps the edit of another person beside it', { timeout: 300_000 }, async (t) => {
  const { server, pages: [ann, ben] } = await typed(t, ['Ann', 'Ben']);
  await restore(ann, true);
  assert.equal(await converge(server, [ann, ben]), TALK);
  await append(ben, 1, 'p', ' of Ben');
  const kept = await converge(server, [ann, ben]);
  await front(ann);
  await leave(ann);
  await press(ann, 'Mod+Z');
  await ann.waitFor(`${TEXT}.includes('Alpha gone')`, 20_000);
  assert.equal(await converge(server, [ann, ben]), TYPED.replace('Second slide', 'Second slide of Ben'));
  await press(ann, 'Mod+Shift+Z');
  await ann.waitFor(`!${TEXT}.includes('Alpha gone')`, 20_000);
  assert.equal(await converge(server, [ann, ben]), kept);
  clean(ann);
  clean(ben);
});

test('an Undo of a restore is refused when another person changed the restored words since', { timeout: 300_000 }, async (t) => {
  const { server, pages: [ann, ben] } = await start(t, ['Ann', 'Ben']);
  await append(ann, 1, 'p', '');
  for (let n = 0; n < 3; n++) await press(ann, 'Backspace');
  assert.equal(await converge(server, [ann, ben]), TALK.replace('Second slide', 'Second sl'));
  await restore(ann, true);
  assert.equal(await converge(server, [ann, ben]), TALK);
  await append(ben, 1, 'p', '');
  await press(ben, 'Backspace');
  await typeKeys(ben, 'ing');
  const over = await converge(server, [ann, ben]);
  assert.equal(over, TALK.replace('Second slide', 'Second sliding'));
  await front(ann);
  await leave(ann);
  await press(ann, 'Mod+Z');
  await ann.waitFor(`${BUBBLES}.length > 0`, 5000);
  assert.match((await ann.evaluate(BUBBLES))[0], /cannot be undone without changing the letters of another person/);
  assert.equal(await converge(server, [ann, ben]), over);
  clean(ann);
  clean(ben);
});
