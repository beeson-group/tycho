import assert from 'node:assert/strict';
import { test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { startRelay } from '../scripts/relay.mjs';
import { qr } from '../src/session/qr.ts';
import { caretAtEnd, front } from './helpers/apply.mjs';
import { C, clean, converge, ONLINE, open, sessionUrl, show, talk, TALK } from './helpers/client.mjs';
import { press as key, type, typeKeys } from './helpers/editor.mjs';
import { guestKey, until } from './helpers/session.mjs';
import { avatars, dialogButton, FITS, HIT, hold, item, menu, press, tap } from './helpers/share.mjs';

const SECRET = 'the secret of the group for this test';
const bare = (label) => label?.replace(/, on slide .*$/, '') ?? null;
const SHARE = 'dialog.beeson-session-share-dialog';

async function shown(page, count, timeout) {
  await front(page);
  await page.waitFor(`[...document.querySelectorAll('.beeson-session-people > button')].filter((b) => b.getClientRects().length).length === ${count}`, timeout);
  return avatars(page);
}

test('Change Name is seen on the other page, also for one word and an emoji, and a taken name is asked about', { timeout: 240_000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t);
  const url = sessionUrl(server.edit);
  const ann = await open(browser, url, { name: 'Ann Smith' });
  const ben = await open(browser, url, { name: 'Ben Carter' });
  await shown(ben, 2);

  const rename = async (name) => {
    await press(ann, '.beeson-session-people .me');
    await ann.waitFor(`!!${item('Change Name…')}`);
    assert.deepEqual(await menu(ann), [await ann.evaluate(`${C}.name`), 'Change Name…']);
    await press(ann, item('Change Name…'));
    await ann.waitFor(`document.querySelector('dialog.beeson-session-rename')?.open && document.activeElement === document.querySelector('dialog.beeson-session-rename input')`);
    await ann.evaluate(`document.querySelector('dialog.beeson-session-rename input').select()`);
    await type(ann, name);
    await key(ann, 'Enter');
  };

  for (const [name, initials] of [['Cher', 'CH'], ['👩‍🚀 Ada Byron', '👩‍🚀B'], ['sol-presenter', 'SP'], ['Ann Smith', 'AS']]) {
    await rename(name);
    await ann.waitFor(`!document.querySelector('dialog.beeson-session-rename') && ${C}.name === ${JSON.stringify(name)}`);
    await front(ben);
    const selector = `.beeson-session-people button[title=${JSON.stringify(name)}]`;
    await ben.waitFor(`!!document.querySelector(${JSON.stringify(selector)})`);
    const first = (await avatars(ben))[0];
    assert.deepEqual({ ...first, label: bare(first.label) }, { text: initials, label: name, me: false });
    assert.equal((await avatars(ann)).at(-1).text, initials);
  }

  await t.test('a name taken by another person asks, and Use another name keeps the dialog', async () => {
    await rename('ben carter');
    await ann.waitFor(`[...document.querySelectorAll('dialog[open] h3')].some((h) => h.textContent === 'Ben Carter has joined this deck before. Is this you?')`);
    await press(ann, dialogButton('beeson-edit-dialog', 'Use another name'));
    await ann.waitFor(`document.querySelector('dialog.beeson-session-rename')?.open && document.activeElement === document.querySelector('dialog.beeson-session-rename input')`);
    assert.equal(await ann.evaluate(`${C}.name`), 'Ann Smith');
    await press(ann, dialogButton('beeson-session-rename', 'Cancel'));
    await ann.waitFor(`!document.querySelector('dialog.beeson-session-rename')`);
  });

  await t.test('Yes takes the person over at the next load, with one avatar for the two pages', async () => {
    await rename('ben carter');
    await ann.waitFor(`!!${dialogButton('beeson-edit-dialog', 'Yes, continue')}`);
    await press(ann, dialogButton('beeson-edit-dialog', 'Yes, continue')).catch((e) => {
      if (!/navigated or closed/.test(e.message)) throw e;
    });
    await until(() => ann.evaluate(`document.readyState === 'complete' && ${ONLINE} && ${C}.name === 'Ben Carter'`).catch(() => false), 'the page to join as Ben Carter');
    assert.equal(await ann.evaluate(`${C}.person`), await ben.evaluate(`${C}.person`));
    assert.deepEqual(await shown(ben, 1), [{ text: 'BC', label: 'Ben Carter, you', me: true }]);
  });
  clean(ben);
});

test('the Share dialog connects a host to the relay, and a guest joins through the link, edits, and leaves', { timeout: 300_000 }, async (t) => {
  const relay = await startRelay({ host: '127.0.0.1', secret: SECRET, guestMs: 10_000 });
  t.after(() => relay.close());
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t, { env: { TYCHO_TALK_POLL_HOLD_MS: '1000' } });
  const host = await open(browser, sessionUrl(server.edit), { name: 'Ann Smith' });

  const openShare = async (page) => {
    await press(page, '.beeson-session-share');
    await page.waitFor(`document.querySelector(${JSON.stringify(SHARE)})?.open`);
  };
  const connect = async (address, secret) => {
    await host.evaluate(`(() => {
      const set = (id, v) => { const el = document.getElementById(id); el.value = v; };
      set('beeson-session-relay', ${JSON.stringify(address)});
      set('beeson-session-secret', ${JSON.stringify(secret)});
    })()`);
    await press(host, dialogButton('beeson-session-share-dialog', 'Connect'));
  };
  const error = (id) => host.evaluate(`document.getElementById('beeson-session-${id}-error').textContent`);

  await openShare(host);
  await host.waitFor(`!!document.getElementById('beeson-session-relay')`);
  assert.equal(await host.evaluate(`document.querySelector('${SHARE} p').textContent`), 'Guests join through the relay of your group.');
  assert.equal(await host.evaluate(`document.getElementById('beeson-session-secret').type`), 'password');
  await press(host, `(${dialogButton('beeson-session-share-dialog', 'Show')})`);
  assert.equal(await host.evaluate(`document.getElementById('beeson-session-secret').type`), 'text');

  await connect('http://relay.example.org', SECRET);
  await host.waitFor(`!!document.getElementById('beeson-session-relay-error').textContent`);
  assert.equal(await error('relay'), 'The address of the relay must start with https://');
  await connect(relay.url, 'not the secret of the group');
  await host.waitFor(`!!document.getElementById('beeson-session-secret-error').textContent`);
  assert.match(await error('secret'), /^The relay refused the session with 401/);
  assert.equal(await error('relay'), '');

  await connect(relay.url, SECRET);
  await host.waitFor(`!!document.querySelector('${SHARE} input[readonly]')`);
  const link = `${relay.url}/${await guestKey(server.edit)}/index.html?edit&session`;
  assert.equal(await host.evaluate(`document.querySelector('${SHARE} input[readonly]').value`), link);
  assert.equal(await host.evaluate(`document.querySelector('${SHARE} p').textContent`), 'Anyone with this link can edit the deck while the session runs.');
  assert.deepEqual(await host.evaluate(`[...document.querySelectorAll('${SHARE} .row button')].map((b) => b.textContent)`), ['End session', 'Done']);

  await t.test('the QR code carries the link, black on white with a quiet zone of four modules', async () => {
    const drawn = await host.evaluate(`(() => {
      const svg = document.querySelector('${SHARE} .qr svg');
      const r = svg.getBoundingClientRect();
      return { size: [r.width, r.height], box: svg.getAttribute('viewBox'), ground: svg.querySelector('rect').getAttribute('fill'), ink: svg.querySelector('path').getAttribute('fill'), d: svg.querySelector('path').getAttribute('d') };
    })()`);
    const want = qr(link);
    const n = want.length;
    assert.deepEqual(drawn.size, [160, 160]);
    assert.equal(drawn.box, `0 0 ${n + 8} ${n + 8}`);
    assert.deepEqual([drawn.ground, drawn.ink], ['#fff', '#000']);
    const got = Array.from({ length: n + 8 }, () => Array(n + 8).fill(false));
    for (const [, x, y, w] of drawn.d.matchAll(/M(\d+) (\d+)h(\d+)v1h-\d+z/g)) for (let i = 0; i < Number(w); i++) got[Number(y)][Number(x) + i] = true;
    assert.equal(drawn.d.replace(/M(\d+) (\d+)h(\d+)v1h-\d+z/g, ''), '');
    assert.ok(got.every((row, y) => row.every((dark, x) => !dark || (x >= 4 && y >= 4 && x < n + 4 && y < n + 4))));
    assert.deepEqual(got.slice(4, n + 4).map((row) => row.slice(4, n + 4)), want);
  });

  await t.test('Copy puts the link into the clipboard and reads Copied', async () => {
    await host.send('Browser.grantPermissions', { origin: new URL(server.edit.url).origin, permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] });
    await press(host, `${SHARE} button.copy`);
    await host.waitFor(`document.querySelector('${SHARE} button.copy').textContent === 'Copied'`);
    assert.equal(await host.evaluate('navigator.clipboard.readText()'), link);
    await host.waitFor(`document.querySelector('${SHARE} button.copy').textContent === 'Copy'`, 10_000);
  });

  const guest = await open(browser, link, { name: 'Gus Grant' });
  assert.equal(await guest.evaluate(`${C}.host`), false);

  await t.test('a guest who joins through the link edits, and sees the link and the people in Share', async () => {
    await show(guest, 'One');
    await caretAtEnd(guest, `document.querySelector('.reveal .slides > section h2')`);
    await typeKeys(guest, ' guest');
    assert.equal(await converge(server, [host, guest]), TALK.replace('<h2>One</h2>', '<h2>One guest</h2>'));
    await openShare(guest);
    assert.equal(await guest.evaluate(`document.querySelector('${SHARE} input[readonly]').value`), link);
    assert.equal(await guest.evaluate(`!!document.querySelector('${SHARE} .qr svg')`), true);
    assert.deepEqual(await guest.evaluate(`[...document.querySelectorAll('${SHARE} .row button')].map((b) => b.textContent)`), ['Done']);
    assert.equal(await guest.evaluate(`document.querySelector('${SHARE} h4').textContent`), 'People in this session (2)');
    assert.deepEqual(await guest.evaluate(`[...document.querySelectorAll('${SHARE} ul.people .name')].map((n) => n.textContent)`), ['Ann Smith', 'Gus Grant (you)']);
    await press(guest, dialogButton('beeson-session-share-dialog', 'Done'));
    await guest.waitFor(`!document.querySelector(${JSON.stringify(SHARE)})`);
    await host.waitFor(`document.querySelector('${SHARE} h4').textContent === 'People in this session (2)'`);
  });

  await t.test('Leave Session leaves the session of a guest, who can join again', async () => {
    const lea = await open(browser, link, { name: 'Lea Lane' });
    await until(async () => (await avatars(host)).length === 3, 'Lea Lane on the page of the host');
    await press(lea, '.beeson-session-people .me');
    await lea.waitFor(`!!${item('Leave Session')}`);
    assert.deepEqual(await menu(lea), ['Lea Lane', 'Change Name…', 'Leave Session']);
    await press(lea, item('Leave Session'));
    await lea.waitFor(`document.querySelector('dialog.beeson-session-left')?.open`);
    assert.deepEqual(await lea.evaluate(`({ title: document.querySelector('dialog.beeson-session-left h3').textContent, connection: ${C}.connection, controls: !!document.querySelector('.beeson-session-share, .beeson-session-people, .beeson-session-clock:not([hidden])') })`), { title: 'You left the session', connection: 'ended', controls: false });
    await until(async () => (await avatars(host)).length === 2, 'Lea Lane to leave the page of the host');
    await lea.evaluate(`(${dialogButton('beeson-session-left', 'Join again')}).click()`).catch(() => {});
    await lea.waitFor(`document.readyState === 'complete' && ${ONLINE}`);
    await until(async () => (await avatars(host)).length === 3, 'Lea Lane to join again');
    await lea.close();
  });

  await t.test('End session asks, tells the guest, and the link answers as the relay does without a host', async () => {
    await host.waitFor(`document.querySelectorAll('dialog.beeson-session-share-dialog ul.people li').length === 2`);
    await front(host);
    await press(host, dialogButton('beeson-session-share-dialog', 'End session'));
    await host.waitFor(`[...document.querySelectorAll('dialog[open] p')].some((p) => p.textContent === 'Guests can no longer edit. The deck stays open for you.')`);
    await press(host, `([...document.querySelectorAll('dialog[open]')].pop().querySelector('button.danger'))`);
    await host.waitFor(`!!document.getElementById('beeson-session-relay')`);
    assert.equal(await host.evaluate('document.activeElement?.id'), 'beeson-session-relay', 'the focus after End session');
    await front(guest);
    await guest.waitFor(`[...document.querySelectorAll('dialog[open] h3')].some((h) => h.textContent === 'Ann Smith ended the session')`);
    await until(async () => (await fetch(link)).status === 502, 'the link to answer 502');
    assert.equal(await host.evaluate(ONLINE), true);
  });

  await t.test('the next sharing from the same dialog shows a new link, the earlier link stays closed, and the page of the host stays online', async () => {
    await front(host);
    await host.waitFor(`document.querySelectorAll('${SHARE} ul.people li').length === 1`);
    await connect(relay.url, SECRET);
    await host.waitFor(`!!document.querySelector('${SHARE} input[readonly]')`);
    const next = await host.evaluate(`document.querySelector('${SHARE} input[readonly]').value`);
    assert.equal(next, `${relay.url}/${await guestKey(server.edit)}/index.html?edit&session`);
    assert.notEqual(next, link);
    assert.equal((await fetch(link)).status, 502);
    const answer = await fetch(new URL('.session/hello', link), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Gus Grant' }) });
    assert.deepEqual([answer.status, await answer.json()], [410, { ended: { by: 'Ann Smith' } }]);
    const again = await open(browser, next, { name: 'Nia North' });
    assert.equal(await again.evaluate(`${C}.host`), false);
    assert.equal(await host.evaluate(ONLINE), true);
    clean(again);
  });
  clean(host, [/\.session\/share/]);
  clean(guest, [/502/, /410/]);
});

test('on a phone of 390 px the controls of the session are in view with a hit area of 32 px, and the dialogs fit', { timeout: 300_000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t);
  const url = sessionUrl(server.edit);
  const phone = await open(browser, url, { name: 'Pia Park', width: 390, height: 844, mobile: true });
  for (const name of ['Ben Carter', 'Cleo Diaz', 'Dan Evans']) await open(browser, url, { name });
  const list = await shown(phone, 4);
  assert.deepEqual(list.map((a) => a.text), ['BC', 'CD', '+1', 'PP']);

  const controls = await phone.evaluate(`[...document.querySelectorAll('.beeson-edit-titlebar .right button')].filter((b) => b.getClientRects().length).map((b) => ({ name: b.getAttribute('aria-label') ?? b.textContent, ...${HIT}(b) }))`);
  assert.deepEqual(controls.map((c) => bare(c.name)), ['Ben Carter', 'Cleo Diaz', '1 more person', 'Pia Park, you', 'Share', 'Present']);
  for (const c of controls) {
    assert.ok(c.inside && c.hit, `${c.name} is in view and takes a tap`);
    assert.ok(c.width >= 32 && c.height >= 32, `${c.name} has a hit area of ${c.width} by ${c.height} px`);
  }
  const menus = await phone.evaluate(`[...document.querySelectorAll('.beeson-edit-menubar button')].map((b) => ({ name: b.getAttribute('aria-label'), ...${HIT}(b) }))`);
  assert.equal(menus.length, 1);
  for (const m of menus) assert.ok(m.inside && m.hit, `the menu ${m.name} is in view and not covered`);

  await t.test('a tap and a press of 500 ms open the menu of an avatar', async () => {
    await tap(phone, '.beeson-session-people .me');
    await phone.waitFor(`!!${item('Change Name…')}`);
    await key(phone, 'Escape');
    await phone.waitFor(`!document.querySelector('.beeson-edit-menu')`);
    await hold(phone, '.beeson-session-people button[title="Ben Carter"]', `!!document.querySelector('.beeson-edit-menu')`);
    assert.deepEqual((await menu(phone)).slice(0, 2), ['Ben Carter', 'Follow']);
    await phone.evaluate('new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))');
    assert.deepEqual((await menu(phone)).slice(0, 2), ['Ben Carter', 'Follow']);
    assert.equal(await phone.evaluate('window.BeesonSession.follow().target'), null);
    await key(phone, 'Escape');
    await phone.waitFor(`!document.querySelector('.beeson-edit-menu')`);
  });

  const fits = async (page, selector) => {
    for (const height of [664, 364]) {
      await page.send('Emulation.setDeviceMetricsOverride', { width: 390, height, deviceScaleFactor: 1, mobile: true });
      await page.waitFor(`innerHeight === ${height} && document.documentElement.style.getPropertyValue('--beeson-session-vh') === '${height}px'`);
      await page.evaluate('new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))');
      const fit = await page.evaluate(`${FITS}(document.querySelector(${JSON.stringify(selector)}))`);
      assert.deepEqual(fit, { open: true, inside: true, across: true, page: true }, `${selector} at 390 by ${height} px`);
    }
    await page.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  };

  await t.test('the Share dialog fits', async () => {
    void phone.evaluate(`window.BeesonEditor.exec('file.share').then(() => true)`);
    await phone.waitFor(`!!document.getElementById('beeson-session-relay')`);
    await fits(phone, SHARE);
    await phone.evaluate(`(${dialogButton('beeson-session-share-dialog', 'Done')}).click()`);
    await phone.waitFor(`!document.querySelector(${JSON.stringify(SHARE)})`);
  });

  await t.test('the Change Name dialog fits', async () => {
    await tap(phone, '.beeson-session-people .me');
    await phone.waitFor(`!!${item('Change Name…')}`);
    await tap(phone, item('Change Name…'));
    await phone.waitFor(`document.querySelector('dialog.beeson-session-rename')?.open`);
    await fits(phone, 'dialog.beeson-session-rename');
    await phone.evaluate(`(${dialogButton('beeson-session-rename', 'Cancel')}).click()`);
  });

  await t.test('the join dialog fits', async () => {
    const page = await open(browser, url, { name: '', width: 390, height: 664, mobile: true, wait: false });
    await page.waitFor(`document.querySelector('dialog.beeson-session-join')?.open`);
    await fits(page, 'dialog.beeson-session-join');
    clean(page);
  });
  clean(phone);
});

