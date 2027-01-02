import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { startRelay } from '../scripts/relay.mjs';
import { caretAtEnd, front, waitIn } from './helpers/apply.mjs';
import { C, clean, converge, open, sessionUrl, show, talk, TALK, TEXT } from './helpers/client.mjs';
import { press, type, typeKeys } from './helpers/editor.mjs';
import { craft, crafted, FRAMES, GO, HELD, LIST, MESSAGE, MIN, OPEN, openPane, PANE, QUICK, recordToasts, restoreAll, SHOWN, tapOn, timeIn, versionsOf } from './helpers/history.mjs';
import { downloads, goOffline, goOnline, press as pressConflict, tab } from './helpers/offline.mjs';
import { guestKey, post, until } from './helpers/session.mjs';

const el = (slide, selector) => `document.querySelectorAll('.reveal .slides > section')[${slide}].querySelector('${selector}')`;
const DIALOG = 'dialog.beeson-edit-dialog[open]';
const button = (scope, text) => [`${scope} button`, text];
const HOLD = `(() => { const set = window.setTimeout; window.setTimeout = (fn, ms, ...rest) => set(fn, ms === 6000 ? 3_600_000 : ms, ...rest); return true; })()`;
const ASIDE = `[...document.querySelectorAll('${PANE} .point.marked')].find((e) => e.querySelector('.what').textContent === 'Set aside')`;
const INERT = `[...document.querySelectorAll('[inert]')].map((e) => e.className)`;

async function start(t, names, env = HELD) {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t, { env });
  const pages = [];
  for (const name of names) pages.push(await open(browser, sessionUrl(server.edit), { name }));
  await converge(server, pages);
  return { browser, server, pages };
}

async function guest(edit) {
  const { port, base } = edit;
  const bo = (await post(port, `${base}.session/hello`, { name: 'Bo' })).json();
  let v = bo.v;
  let seq = 0;
  return {
    text: bo.text,
    async edit(patch) {
      const answer = (await post(port, `${base}.session/op`, { token: bo.token, seq: ++seq, base: v, patches: [patch] })).json();
      assert.equal(answer.ok, true);
      v = answer.v;
    },
  };
}

test('the versions of a host and a guest are listed live while both edit the deck, and a version is tagged', { timeout: 300_000 }, async (t) => {
  const secret = 'the secret of the group for this test';
  const relay = await startRelay({ host: '127.0.0.1', secret, idleMs: 600, pullMs: 1000, guestMs: 5000 });
  t.after(() => relay.close());
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t, { args: ['--relay', relay.url], env: { TYCHO_TALK_RELAY_SECRET: secret, TYCHO_TALK_POLL_HOLD_MS: '1000', ...QUICK } });
  const ann = await open(browser, sessionUrl(server.edit), { name: 'Ann' });
  const ben = await open(browser, `${relay.url}/${await guestKey(server.edit)}/index.html?edit&session`, { name: 'Ben' });
  assert.deepEqual([await ann.evaluate(`${C}.host`), await ben.evaluate(`${C}.host`)], [true, false]);
  await converge(server, [ann, ben]);
  const inert = await ann.evaluate(INERT);
  await openPane(ann);
  assert.deepEqual(await ann.evaluate(INERT), inert, 'a part is inert while no version is open');
  await show(ben, 'Two');
  await caretAtEnd(ben, el(1, 'p'));
  await typeKeys(ben, ' by Ben');
  await ann.waitFor(`${LIST}.some((x) => /^> /.test(x)) && ${TEXT}.includes('Second slide by Ben')`, 20_000);
  await front(ann);
  await show(ann, 'One');
  await caretAtEnd(ann, el(0, 'p'));
  await typeKeys(ann, ' by Ann');
  assert.equal(await converge(server, [ann, ben]), TALK.replace('Second slide', 'Second slide by Ben').replace('First slide', 'First slide by Ann'));
  await ann.waitFor(`${MESSAGE}.placeholder === 'Slides 1 and 2' && ${GO}.textContent === 'Tag Version'`);
  await tapOn(ann, MESSAGE);
  await type(ann, 'Draft for Ben');
  await press(ann, 'Enter');
  for (const page of [ann, ben]) {
    if (page === ben) await openPane(ben);
    await page.waitFor(`${LIST}[1] === 'Draft for Ben'`);
    await page.waitFor(`${MESSAGE}.placeholder === 'No changes'`);
  }
  assert.deepEqual(await ben.evaluate(LIST), await ann.evaluate(LIST));
  clean(ann);
  clean(ben);
});

test('a fold stays open, the focus stays on its control, and the rows in view stay in place while new versions arrive', { timeout: 300_000 }, async (t) => {
  const now = Date.now();
  const first = Math.max(now - 3 * MIN, new Date(now).setHours(0, 0, 0, 0) + 1000);
  const server = await crafted(t, craft(Array.from({ length: 40 }, (_, i) => ({ time: first + i * 100 }))), QUICK);
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const ann = await open(browser, sessionUrl(server.edit), { name: 'Ann' });
  await converge(server, [ann]);
  await openPane(ann);
  await ann.waitFor(`${LIST}.includes('> 40 versions')`);
  const bo = await guest(server.edit);
  const at = bo.text.indexOf('Second slide') + 'Second slide'.length;
  const FOLD = `document.querySelector('${PANE} .fold')`;
  await tapOn(ann, FOLD);
  await ann.waitFor(`document.querySelectorAll('${PANE} .point.version').length === 40`);
  await ann.evaluate(`${FOLD}.focus(), true`);
  await bo.edit({ start: at, end: at, text: ' a' });
  await ann.waitFor(`${LIST}.includes('> 41 versions')`, 20_000);
  assert.deepEqual(await ann.evaluate(`[${FOLD}.getAttribute('aria-expanded'), document.activeElement === ${FOLD}, document.querySelectorAll('${PANE} .point.version').length]`), ['true', true, 41]);
  const view = `(() => {
    const top = document.querySelector('${PANE} .scroll').getBoundingClientRect().top;
    const row = [...document.querySelectorAll('${PANE} .point.version')].find((r) => r.getBoundingClientRect().bottom > top + 1);
    return { key: row.dataset.key, top: Math.round(row.getBoundingClientRect().top - top), above: ${FOLD}.getBoundingClientRect().top < top };
  })()`;
  await ann.evaluate(`(() => { const s = document.querySelector('${PANE} .scroll'); s.scrollTop = s.scrollHeight - s.clientHeight - 40; return true; })()`);
  const before = await ann.evaluate(view);
  assert.equal(before.above, true, 'the panel is too short to scroll the fold out of view');
  await bo.edit({ start: at, end: at, text: ' b' });
  await ann.waitFor(`${LIST}.includes('> 42 versions')`, 20_000);
  const after = await ann.evaluate(view);
  assert.equal(after.key, before.key);
  assert.ok(Math.abs(after.top - before.top) <= 1, `the first row in view was moved from ${before.top} px to ${after.top} px`);
  clean(ann);
});

test('Keep theirs at a conflict sets the text of the page aside, which Show opens in History', { timeout: 300_000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const first = (page) => page.evaluate(`(() => {
    const p = ${el(0, 'p')};
    p.focus();
    const r = document.createRange();
    r.setStart(p.firstChild, 0);
    r.setEnd(p.firstChild, 5);
    getSelection().removeAllRanges();
    getSelection().addRange(r);
    return true;
  })()`);
  async function conflicted(t) {
    const server = await talk(t);
    const url = sessionUrl(server.edit);
    const ann = await tab(browser, url);
    const ben = await open(browser, url, { name: 'Ben' });
    await converge(server, [ann, ben]);
    await goOffline(ann);
    await show(ann, 'One');
    await first(ann);
    await type(ann, 'Opening');
    await show(ben, 'One');
    await first(ben);
    await type(ben, 'Initial');
    await until(() => server.read().includes('Initial slide'), 'the edit of Ben to reach the file');
    await ann.waitFor(`Date.now() - window.__offAt > 5500`, 15_000);
    await goOnline(ann);
    await front(ann);
    await ann.waitFor(`!!document.querySelector('dialog.beeson-session-conflicts[open]')`);
    return { server, ann, ben };
  }

  await t.test('the text is a version named Set aside, which is opened and restored like every other version', async (t) => {
    const { server, ann, ben } = await conflicted(t);
    await recordToasts(ann);
    await ann.evaluate(HOLD);
    await pressConflict(ann, 'Keep theirs');
    const theirs = await converge(server, [ann, ben]);
    await ann.waitFor('window.__toasts.length > 0', 20_000);
    assert.deepEqual(await ann.evaluate('window.__toasts'), ['Your version of these texts was not sent. It is kept under Set aside in History.|status']);
    await tapOn(ann, button('.beeson-session-toast', 'Show'));
    await ann.waitFor(`${SHOWN} && ${ASIDE}?.getAttribute('aria-current') === 'true'`);
    await ann.waitFor(`${FRAMES}[0]?.querySelector('section.present p')?.textContent === 'Opening slide'`, 30_000);
    const { time } = (await ann.evaluate(`${C}.transport.get('history', { token: ${C}.token })`)).aside[0];
    await recordToasts(ben);
    await restoreAll(ann);
    await ann.waitFor(`!${OPEN}`);
    assert.equal(await converge(server, [ann, ben]), theirs.replace('Initial slide', 'Opening slide'));
    await ben.waitFor('window.__toasts.length > 0');
    assert.deepEqual(await ben.evaluate('window.__toasts'), [`Ann restored the version of ${await timeIn(ben, time)}|status`]);
    assert.equal(await ann.evaluate(`!!${ASIDE}`), true);
    const [, before] = await versionsOf(ann);
    assert.equal(await (await fetch(`${server.edit.url}index.html?version=${before.id}`)).text(), theirs);
    clean(ann);
    clean(ben);
    await ann.close();
    await ben.close();
  });

  await t.test('a text that cannot be set aside is offered as a download', async (t) => {
    const { server, ann, ben } = await conflicted(t);
    await ann.evaluate(`(() => {
      const fetched = window.fetch;
      window.fetch = function (input, init) {
        if (String(input).includes('/.session/aside')) return Promise.resolve(new Response(JSON.stringify({ error: 'the disk is full' }), { status: 500 }));
        return fetched.call(this, input, init);
      };
      return true;
    })()`);
    const mine = await ann.evaluate(TEXT);
    await pressConflict(ann, 'Keep theirs');
    await ann.waitFor(`document.querySelector('${DIALOG} h3')?.textContent === 'Your version could not be set aside'`, 20_000);
    assert.equal(await ann.evaluate(`document.querySelector('${DIALOG} p').textContent`), 'the disk is full');
    await tapOn(ann, button(DIALOG, 'Download my version'));
    const [file] = await downloads(ann);
    assert.equal(file.text, mine);
    assert.ok(file.text.includes('Opening slide'));
    await converge(server, [ann, ben]);
    clean(ann, [/status of 500/]);
    clean(ben);
    await ann.close();
    await ben.close();
  });
});

test('a change of index.html from outside over a text that Ann typed is told on every page in a message as wide as its text allows, whose Show opens History with the text of Ann', { timeout: 600_000 }, async (t) => {
  const OVERWRITTEN = 'index.html was changed outside the editor, and text of this session was replaced. This text is kept in History.';
  const TOAST = `(() => {
    const box = document.querySelector('.beeson-session-toast').getBoundingClientRect();
    const span = document.querySelector('.beeson-session-toast span');
    const r = document.createRange();
    r.selectNodeContents(span);
    return { lines: new Set([...r.getClientRects()].map((x) => Math.round(x.top))).size, inside: box.left >= 0 && box.right <= innerWidth };
  })()`;
  const { browser, server, pages: [ann, ben] } = await start(t, ['Ann', 'Ben']);
  const cy = await open(browser, sessionUrl(server.edit), { name: 'Cy', width: 390, height: 844, mobile: true });
  const read = server.read();
  await show(ann, 'One');
  await ann.evaluate(`(() => { const h = ${el(0, 'h2')}; h.focus(); const r = document.createRange(); r.setStart(h.firstChild, 1); getSelection().removeAllRanges(); getSelection().addRange(r); return true; })()`);
  await typeKeys(ann, ' by Ann ');
  await converge(server, [ann, ben, cy]);
  for (const page of [ann, ben, cy]) {
    await recordToasts(page);
    await page.evaluate(HOLD);
  }
  writeFileSync(server.file, read.replace('<h2>Two</h2>', '<h2>Two by an agent</h2>'));
  await ann.waitFor(`${TEXT}.includes('Two by an agent')`, 20_000);
  writeFileSync(server.file, read.replace('<h2>One</h2>', '<h2>Uno</h2>'));
  await converge(server, [ann, ben, cy]);
  for (const page of [ben, cy]) await waitIn(page, `function (text) { return document.querySelector('.beeson-session-toast span')?.textContent === text; }`, [OVERWRITTEN], 20_000);
  assert.deepEqual(await ben.evaluate(TOAST), { lines: 1, inside: true });
  assert.equal((await cy.evaluate(TOAST)).inside, true);
  for (const page of [ben, cy]) {
    await front(page);
    await tapOn(page, button('.beeson-session-toast', 'Show'));
    await page.waitFor(`${SHOWN} && ${LIST}.length > 1`);
  }
  const [version] = await versionsOf(ben);
  assert.deepEqual(version.authors, [await ann.evaluate(`${C}.person`)]);
  assert.ok((await (await fetch(`${server.edit.url}index.html?version=${version.id}`)).text()).includes('<h2>O by Ann ne</h2>'));
  for (const page of [ann, ben, cy]) assert.deepEqual(await page.evaluate('window.__toasts'), [`${OVERWRITTEN}|status`]);
  for (const page of [ann, ben, cy]) clean(page);
});
