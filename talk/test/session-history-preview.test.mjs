import assert from 'node:assert/strict';
import { test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { callIn, caretAtEnd, front, waitIn } from './helpers/apply.mjs';
import { C, clean, converge, ONLINE, open, sessionUrl, show, talk, TALK, TEXT } from './helpers/client.mjs';
import { press, typeKeys } from './helpers/editor.mjs';
import { CLOSE, closePoint, FRAMED, FRAMES, HELD, named, nameNow, OPEN, openPane, openPoint, recordToasts, restoreAll, tapOn, versionsOf, VIEW } from './helpers/history.mjs';
import { BUBBLE, HOLDER, select, session } from './helpers/presence.mjs';
import { post } from './helpers/session.mjs';
import { TIMERS } from './helpers/session-mode.mjs';

const el = (slide, selector) => `document.querySelectorAll('.reveal .slides > section')[${slide}].querySelector('${selector}')`;
const HEADINGS = `${FRAMES}.map((d) => d.querySelector('section.present h2')?.textContent ?? null)`;
const SUB = `document.querySelector('${VIEW} .info .sub').textContent`;

async function start(t, names, { deck = TALK, url = '' } = {}) {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t, { env: HELD, deck });
  const pages = [];
  for (const name of names) pages.push(await open(browser, `${sessionUrl(server.edit)}${url}`, { name }));
  await converge(server, pages);
  return { browser, server, pages };
}

test('Restore All Slides turns the deck of both pages and index.html back, keeps a text typed meanwhile, tells the other page, and says a failure', { timeout: 300_000 }, async (t) => {
  const { server, pages: [ann, ben] } = await start(t, ['Ann', 'Ben']);
  await ben.send('Emulation.setLocaleOverride', { locale: 'en-GB' });
  await nameNow(ann, 'Start');
  await show(ben, 'Two');
  await caretAtEnd(ben, el(1, 'li'));
  await typeKeys(ben, ' gone');
  await converge(server, [ann, ben]);
  await openPane(ann);
  await openPoint(ann, named('Start'));
  await ann.evaluate(`(() => {
    const fetched = window.fetch;
    window.fetch = function (input, init) {
      if (String(input).includes('/restore') && !window.__failed) {
        window.__failed = true;
        return Promise.resolve(new Response(JSON.stringify({ error: 'the disk is full' }), { status: 500 }));
      }
      return fetched.call(this, input, init);
    };
    return true;
  })()`);
  await restoreAll(ann);
  await ann.waitFor(`document.querySelector('dialog[open] p')?.textContent === 'the disk is full'`);
  await press(ann, 'Enter');
  await ann.waitFor(`!document.querySelector('dialog[open]')`);
  assert.equal(await ann.evaluate(OPEN), true);
  await recordToasts(ben);
  await ben.evaluate(`(() => {
    const fetched = window.fetch;
    window.__held = new Promise((done) => (window.__release = done));
    window.fetch = function (input, init) {
      if (String(input).includes('/.session/op') && window.__held) return window.__held.then(() => fetched.call(this, input, init));
      return fetched.call(this, input, init);
    };
    return true;
  })()`);
  await show(ben, 'One');
  await caretAtEnd(ben, el(0, 'p'));
  await typeKeys(ben, ' meanwhile');
  await front(ann);
  await restoreAll(ann);
  await ann.waitFor(`!${OPEN}`, 20_000);
  assert.equal(await ann.evaluate(`${TEXT}.includes('Alpha gone')`), false);
  await ben.evaluate('window.__release(), window.__held = null, true');
  assert.equal(await converge(server, [ann, ben]), TALK.replace('<p>First slide</p>', '<p>First slide meanwhile</p>'));
  await ben.waitFor(`window.__toasts.length > 0`);
  const { time } = (await versionsOf(ben)).find((v) => v.name === 'Start');
  assert.deepEqual(await ben.evaluate('window.__toasts'), [`Ann restored the version of ${await ben.evaluate(`new Date(${time}).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })`)}|status`]);
  assert.equal(await ann.evaluate(`document.querySelector('.beeson-session-toast')?.textContent ?? ''`), '');
  clean(ann, [/status of 500/]);
  clean(ben);
});

test('while a version is open, no key changes the deck, the caret is out of the text, and the person follows nobody', { timeout: 180_000 }, async (t) => {
  const { server, pages: [ann, ben] } = await session(t, ['Ann', 'Ben']);
  await nameNow(ann, 'Start');
  await show(ben, 'One');
  await show(ann, 'One');
  await select(ann, el(0, 'h2'));
  await caretAtEnd(ann, el(0, 'h2'));
  await typeKeys(ann, ' typed');
  await converge(server, [ann, ben]);
  const before = await ann.evaluate(TEXT);
  const file = server.read();
  const ids = { ann: await ann.evaluate(`${C}.person`), ben: await ben.evaluate(`${C}.person`) };
  for (const [page, id] of [[ben, ids.ann], [ann, ids.ben]]) {
    await front(page);
    await waitIn(page, `function (id) { return ${C}.resolved().some((r) => r.person === id); }`, [id]);
    await callIn(page, `function (id) { return window.BeesonSession.follow().start(id); }`, id);
  }
  await openPane(ann);
  await openPoint(ann, named('Start'));
  assert.equal(await ann.evaluate('window.BeesonSession.follow().target'), null);
  for (const key of ['Mod+A', 'Backspace', 'Mod+Z', 'z', 'Shift+F10']) await press(ann, key);
  for (const id of ['slide.new', 'slide.delete']) await ann.evaluate(`window.BeesonEditor.exec('${id}').then(() => true)`);
  await ann.evaluate(`(() => {
    document.activeElement?.blur();
    const data = new DataTransfer();
    data.setData('text/plain', 'a\\tb\\nc\\td');
    document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    return true;
  })()`);
  assert.equal(await ann.evaluate(`document.querySelectorAll('.beeson-edit-menu').length`), 0);
  assert.equal(await ann.evaluate(TEXT), before);
  const of = `${C}.presence.find((p) => p.name === 'Ann')?.state`;
  await front(ben);
  const PILL = `(() => { const box = document.querySelector('.beeson-session-follow'); return !box || box.hidden ? null : box.querySelector('.text').textContent; })()`;
  await ben.waitFor(`${of}?.mode === 'history' && ${PILL} === 'Ann is viewing the version history'`);
  assert.equal(await ben.evaluate(`${of}.caret`), null);
  await ben.evaluate(`window.BeesonSession.follow().stop?.(), true`);
  assert.deepEqual([await ben.evaluate(HOLDER(el(0, 'h2'))), await ben.evaluate(BUBBLE)], [null, null]);
  await front(ann);
  await closePoint(ann);
  await converge(server, [ann, ben]);
  assert.equal(server.read(), file);
  clean(ann);
  clean(ben);
});

const REFUSED = /Executing inline script violates the following Content Security Policy directive/;
const LATER = `${SUB} === 'The deck was changed. It is loaded again when this version is closed.'`;

async function changeStart({ port, base }) {
  const bo = (await post(port, `${base}.session/hello`, { name: 'Bo' })).json();
  const patches = [['<h2>One</h2>', '<h2>One now</h2>'], ['Beeson.start({});', 'Beeson.start({ });']].map(([from, text]) => ({ start: bo.text.indexOf(from), end: bo.text.indexOf(from) + from.length, text }));
  const answer = (await post(port, `${base}.session/op`, { token: bo.token, seq: 1, base: bo.v, patches })).json();
  assert.equal(answer.ok, true);
}

test('a change that needs a load of the page is delayed while a version is open, which its bar says, and the current deck stays in view', { timeout: 300_000 }, async (t) => {
  const { server, pages: [ann] } = await start(t, ['Ann']);
  await nameNow(ann, 'Seen');
  await openPane(ann);
  await openPoint(ann, named('Seen'));
  await ann.evaluate('window.__before = true');
  await ann.evaluate(TIMERS);
  await changeStart(server.edit);
  await ann.waitFor(LATER, 20_000);
  await ann.evaluate('(window.__timers.run(), true)');
  await ann.waitFor(`JSON.stringify(${HEADINGS}) === '["One","One now"]'`);
  assert.deepEqual(await ann.evaluate(`[window.__before, ${OPEN}]`), [true, true]);
  await tapOn(ann, CLOSE);
  await ann.waitFor(`window.__before === undefined && !!window.BeesonEditor && ${ONLINE}`, 20_000);
  await ann.waitFor(`${TEXT}.includes('Beeson.start({ });')`);
  clean(ann, [REFUSED]);
});

const CONFIGS = `[...document.querySelectorAll('${VIEW} iframe')].map((f) => f.contentWindow.Reveal?.getConfig?.().width ?? null)`;

async function storeVersions({ port, base }, versions, deck) {
  const bo = (await post(port, `${base}.session/hello`, { name: 'Bo' })).json();
  let { text, v } = bo;
  let seq = 0;
  for (const [name, next] of [...versions, [null, deck]]) {
    const answer = (await post(port, `${base}.session/op`, { token: bo.token, seq: ++seq, base: v, patches: [{ start: 0, end: text.length, text: next }] })).json();
    assert.equal(answer.ok, true);
    ({ v } = answer);
    text = next;
    if (name) assert.equal((await post(port, `${base}.session/history/current/name`, { token: bo.token, name })).status, 200);
  }
}

const startWith = (script, deck = TALK) => deck.replace('<script>Beeson.start({});</script>', script);

test('a version whose start script differs or is missing is shown with the start script of the loaded page, and is compared and restored byte for byte', { timeout: 300_000 }, async (t) => {
  const old = startWith('<script>Beeson.start({ width: 1600, controls: false });</script>');
  const versions = [
    ['No start script', startWith('')],
    ['Older theme', startWith('<script>Beeson.start({ width: 1440 });</script>', TALK.replace('<p>First slide</p>', '<div class="zone" data-scene="a"><p class="lab">First slide</p></div>'))],
    ['Other options', old],
  ];
  const deck = startWith('<script>Beeson.start({ width: 1280 });</script>', TALK.replace('First slide', 'First slide changed'));
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t, { env: HELD });
  await storeVersions(server.edit, versions, deck);
  const ann = await open(browser, sessionUrl(server.edit), { name: 'Ann' });
  await converge(server, [ann]);
  await openPane(ann);
  for (const [name, text] of versions) {
    await openPoint(ann, named(name));
    await ann.waitFor(`JSON.stringify(${HEADINGS}) === '["One","One"]' && ${FRAMED(0)} > 0 && ${FRAMED(1)} > 0`);
    assert.deepEqual(await ann.evaluate(CONFIGS), [1280, 1280], name);
    assert.match(await ann.evaluate(SUB), /^1 slide /, name);
    const { id } = (await versionsOf(ann)).find((v) => v.name === name);
    assert.equal(await ann.evaluate(`fetch('?version=${id}').then((r) => r.text())`), text, name);
    assert.equal(await ann.evaluate(TEXT), deck, name);
  }
  await ann.evaluate('window.__before = true');
  await restoreAll(ann);
  await ann.waitFor(`window.__before === undefined && ${ONLINE} && ${TEXT}.includes('width: 1600')`, 20_000);
  assert.equal(await converge(server, [ann]), old);
  clean(ann, [REFUSED]);
});

