import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { callIn, caretAtEnd, front, waitIn } from './helpers/apply.mjs';
import { C, clean, converge, HISTORY_KEY, ONLINE, open, sessionUrl, show, talk, TALK, TEXT } from './helpers/client.mjs';
import { drag, PICTURED, press, type, typeKeys } from './helpers/editor.mjs';
import { CLOSE, closePoint, craft, crafted, FRAMED, FRAMES, HELD, LIST, MIN, named, nameNow, OLD, OPEN, openPane, openPoint, recordToasts, restoreAll, SHOWN, tapOn, versionsOf, VIEW } from './helpers/history.mjs';
import { managed } from './helpers/managed.mjs';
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

async function write(server, page, text, mark) {
  writeFileSync(server.file, text);
  await waitIn(page, `function (mark) { return ${TEXT}.includes(mark); }`, [mark], 20_000);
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

test('a restore ends at its time limit when its operation does not reach the deck', { timeout: 180_000 }, async (t) => {
  const { server, pages: [ann] } = await start(t, ['Ann'], { url: '&session-restore-wait=1000' });
  await nameNow(ann, 'Start');
  await show(ann, 'One');
  await caretAtEnd(ann, el(0, 'p'));
  await typeKeys(ann, ' later');
  await converge(server, [ann]);
  await openPane(ann);
  await openPoint(ann, named('Start'));
  await ann.evaluate(`(() => {
    const port = ${C}.port;
    const apply = port.apply.bind(port);
    window.__gate = new Promise((done) => (window.__open = done));
    port.apply = (text) => window.__gate.then(() => apply(text));
    return true;
  })()`);
  await restoreAll(ann);
  await ann.waitFor(`!${OPEN}`);
  assert.equal(await ann.evaluate(`${TEXT}.includes('First slide later')`), true);
  await ann.evaluate('window.__open(), true');
  assert.equal(await converge(server, [ann]), TALK);
  clean(ann);
});

test('a version of another year names its year above the old slide and in the message of a restore', { timeout: 300_000 }, async (t) => {
  const year = new Date().getFullYear() - 1;
  const old = new Date(year, 10, 3, 14, 41).getTime();
  const server = await crafted(t, craft([{ time: old, name: 'Submitted' }, { time: Date.now() - 60 * MIN }]), HELD);
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const ann = await open(browser, sessionUrl(server.edit), { name: 'Ann' });
  const ben = await open(browser, sessionUrl(server.edit), { name: 'Ben' });
  await converge(server, [ann, ben]);
  const when = (await ann.evaluate(`[new Date(${old}).toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' }), new Date(${old}).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })]`)).join(', ');
  assert.ok(when.includes(String(year)), when);
  await recordToasts(ben);
  await openPane(ann);
  await openPoint(ann, named('Submitted'));
  assert.match(await ann.evaluate(`document.querySelector('${VIEW} .label strong').textContent`), new RegExp(`${year}.*2:41`));
  await restoreAll(ann);
  await ann.waitFor(`!${OPEN}`, 20_000);
  await ben.waitFor('window.__toasts.length > 0');
  assert.deepEqual(await ben.evaluate('window.__toasts'), [`Ann restored the version of ${when}|status`]);
  await tapOn(ann, `document.querySelector('.beeson-session-history .fold')`);
  await waitIn(ann, `function (text) { return document.querySelector('.beeson-session-history .point.version .sub')?.textContent === text; }`, [`Restored the version of ${when}`]);
  clean(ann);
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

test('while a version is open, every inert part of the editor but the canvas is dimmed, and the sorter and the grips take no pointer', { timeout: 300_000 }, async (t) => {
  const { server, pages: [ann] } = await start(t, ['Ann']);
  await write(server, ann, TALK.replace('<h2>Two</h2>', '<h2>Two changed</h2>'), 'Two changed');
  await nameNow(ann, 'Changed');
  await ann.evaluate(`window.BeesonEditor.exec('view.notes').then(() => true)`);
  await openPane(ann);
  const DIM = `[...document.body.querySelectorAll('*')].filter((e) => !e.closest('.beeson-session-history') && Number(getComputedStyle(e).opacity) < 1)`;
  await ann.evaluate(`(window.__dim = new Set(${DIM}), true)`);
  const before = await ann.evaluate(TEXT);
  await openPoint(ann, named('Changed'));
  const undimmed = `[...document.querySelectorAll('[inert]')].filter((e) => e.getClientRects().length && !e.closest('.beeson-edit-canvas, .reveal, .beeson-edit-nav-edge, .beeson-overlay, .beeson-line-layer, .beeson-table-bars') && Number(getComputedStyle(e).opacity) === 1).map((e) => e.classList[0])`;
  assert.deepEqual(await ann.evaluate(undimmed), []);
  assert.deepEqual(await ann.evaluate(`${DIM}.filter((e) => !window.__dim.has(e) && !e.inert && !e.closest('.beeson-edit-nav, ${VIEW}')).map((e) => e.parentElement.className + ' > ' + e.tagName + ' ' + e.className)`), []);
  assert.deepEqual(await ann.evaluate(`['.beeson-overlay', '.beeson-line-layer', '.beeson-table-bars'].map((s) => document.querySelector(s).inert)`), [true, true, true]);
  await drag(ann, await ann.evaluate(`(() => { const r = document.querySelector('${VIEW} .box').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`), { dx: 60 });
  await closePoint(ann);
  assert.deepEqual(await ann.evaluate(`${DIM}.filter((e) => !window.__dim.has(e) && !e.closest('${VIEW.split(':')[0]}')).map((e) => e.parentElement.className + ' > ' + e.className)`), []);
  await converge(server, [ann]);
  assert.equal(await ann.evaluate(TEXT), before);
  await ann.evaluate(`window.BeesonEditor.exec('view.lightTable').then(() => true)`);
  await ann.waitFor(`!!document.querySelector('.beeson-edit-sorter:not([hidden])')`);
  await openPoint(ann, named('Changed'));
  assert.deepEqual(await ann.evaluate(`(() => { const s = document.querySelector('.beeson-edit-sorter'); const r = s.getBoundingClientRect(); return [s.inert, s.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))]; })()`), [true, false]);
  await closePoint(ann);
  assert.equal(await ann.evaluate(`document.querySelector('.beeson-edit-sorter').inert`), false);
  clean(ann);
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

test('the current deck is shown beside a version that is still read when a change needs a load of the page', { timeout: 300_000 }, async (t) => {
  const { server, pages: [ann] } = await start(t, ['Ann']);
  await nameNow(ann, 'Old');
  await write(server, ann, TALK.replace('First slide', 'First slide changed'), 'First slide changed');
  await nameNow(ann, 'New');
  await openPane(ann);
  await ann.evaluate(`(() => {
    const fetched = window.fetch;
    const held = new Promise((done) => (window.__release = done));
    window.fetch = async function (input, init) {
      const answer = await fetched.call(this, input, init);
      if (String(input).includes('?version=')) await held;
      return answer;
    };
    return true;
  })()`);
  await tapOn(ann, named('Old'));
  await ann.waitFor(OPEN);
  await changeStart(server.edit);
  await ann.waitFor(LATER, 20_000);
  assert.deepEqual(await ann.evaluate(HEADINGS), []);
  await ann.evaluate('(window.__release(), true)');
  await ann.waitFor(`JSON.stringify(${HEADINGS}) === '["One","One now"]'`);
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

test('in the web app, where each start script runs, a version is shown with its own start script', { timeout: 180_000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await managed(t, TALK);
  const deck = startWith('<script>Beeson.start({ width: 1280 });</script>', TALK.replace('First slide', 'First slide changed'));
  await storeVersions({ port: Number(new URL(server.edit).port), base: '/p/1/' }, [['Old', startWith('<script>Beeson.start({ width: 1600 });</script>')]], deck);
  const ann = await open(browser, server.edit, { name: 'Ann' });
  await ann.waitFor(`${ONLINE} && ${TEXT}.includes('width: 1280')`);
  await openPane(ann);
  await openPoint(ann, named('Old'));
  assert.deepEqual(await ann.evaluate(CONFIGS), [1600, 1280]);
  clean(ann);
});

test('hidden slides, moved slides, and a changed start tag are shown at the slide of the version', { timeout: 300_000 }, async (t) => {
  const third = '\n<section data-visibility="hidden">\n  <h2>Three</h2>\n  <p>Third slide</p>\n</section>\n';
  const end = TALK.lastIndexOf('</section>') + '</section>\n'.length;
  const deck = TALK.slice(0, end) + third + TALK.slice(end);
  const { server, pages: [ann] } = await start(t, ['Ann'], { deck });
  await nameNow(ann, 'First');
  await write(server, ann, deck.replace('Third slide', 'Third slide changed'), 'Third slide changed');
  await openPane(ann);
  await openPoint(ann, named('First'));
  await ann.waitFor(`JSON.stringify(${HEADINGS}) === '["Three","Three"]' && ${FRAMED(0)} === 1 && ${FRAMED(1)} === 1`);
  assert.deepEqual(await ann.evaluate(`${FRAMES}.map((d) => [...d.querySelectorAll('.slide-number, .progress, .controls, .beeson-mode')].filter((e) => e.getClientRects().length && getComputedStyle(e).display !== 'none').map((e) => e.className))`), [[], []]);
  await ann.evaluate(`document.querySelector('${VIEW} iframe').contentWindow.focus(), true`);
  for (const key of ['ArrowLeft', 'PageUp', 'Home', 'n']) await press(ann, key);
  assert.deepEqual(await ann.evaluate(HEADINGS), ['Three', 'Three']);
  await closePoint(ann);
  const second = deck.indexOf('<section>', deck.indexOf('<section>') + 1);
  await write(server, ann, `${deck.slice(0, second)}<section class="two">${deck.slice(second + '<section>'.length)}`, 'class="two"');
  await openPoint(ann, named('First'));
  await ann.waitFor(`JSON.stringify(${HEADINGS}) === '["Two","Two"]' && ${FRAMED(0)} === 1`);
  assert.equal(await ann.evaluate(`(() => { const d = ${FRAMES}[0]; const r = d.querySelector('.beeson-changed-frame').getBoundingClientRect(); return r.width > d.documentElement.clientWidth * 0.95 && r.height > d.documentElement.clientHeight * 0.95; })()`), true, 'the frame is not around the slide');
  await closePoint(ann);
  const one = deck.slice(deck.indexOf('<section>'), deck.indexOf('</section>') + '</section>'.length);
  const moved = deck.replace(one, '').replace('</section>\n\n<section data-visibility', `</section>\n\n${one}\n\n<section data-visibility`);
  await write(server, ann, moved, '<section data-visibility');
  await ann.waitFor(`/Two[^]*One[^]*Three/.test(${TEXT})`);
  await openPoint(ann, named('First'));
  await ann.waitFor(`${HEADINGS}[0] === ${HEADINGS}[1] && /^1 slide /.test(${SUB})`);
  await restoreAll(ann);
  await ann.waitFor(`!${OPEN}`);
  assert.equal(await converge(server, [ann]), deck);
  clean(ann);
});

test('a closed version leaves no document and no text behind, and a live edit is shown beside an open one', { timeout: 300_000 }, async (t) => {
  const { server, pages: [ann, ben] } = await start(t, ['Ann', 'Ben']);
  await nameNow(ann, 'First');
  await write(server, ann, TALK.replace('<p>Second slide</p>', '<p>Second slide changed</p>'), 'Second slide changed');
  await ann.evaluate(`(() => { const make = DOMImplementation.prototype.createHTMLDocument; window.__made = 0; DOMImplementation.prototype.createHTMLDocument = function (...given) { window.__made++; return make.apply(this, given); }; })()`);
  const documents = async () => {
    for (;;) {
      await ann.waitFor(PICTURED, 30_000);
      const made = await ann.evaluate('window.__made');
      for (let i = 0; i < 3; i++) await ann.send('HeapProfiler.collectGarbage');
      const { documents: count } = await ann.send('Memory.getDOMCounters');
      if (await ann.evaluate(`window.__made === ${made} && ${PICTURED}`)) return count;
    }
  };
  await openPane(ann);
  await ann.waitFor(`${LIST}.includes('First')`);
  const before = await documents();
  await openPoint(ann, named('First'));
  assert.equal(await ann.evaluate(`document.activeElement?.closest('.beeson-session-history') !== undefined`), true);
  await show(ben, 'Two');
  await caretAtEnd(ben, el(1, 'p'));
  await type(ben, ' by Ben');
  await front(ann);
  await ann.waitFor(`${FRAMES}[1]?.querySelector('section.present p')?.textContent === 'Second slide changed by Ben' && ${OLD}.querySelector('p').textContent === 'Second slide'`, 20_000);
  await closePoint(ann);
  assert.equal(await documents(), before);
  await press(ann, HISTORY_KEY);
  await ann.waitFor(`!(${SHOWN})`);
  clean(ann);
  clean(ben);
});

test('on a phone, in portrait and in landscape, each button is in view and takes a tap of 32 px, and slides that do not fit are scrolled', { timeout: 300_000 }, async (t) => {
  const { browser, server, pages: [ann] } = await start(t, ['Ann']);
  await nameNow(ann, 'A much longer name of a version for the review of the talk');
  await write(server, ann, TALK.replace('First slide', 'First slide changed'), 'First slide changed');
  for (const [width, height] of [[390, 844], [320, 568], [844, 390]]) {
    const cy = await open(browser, sessionUrl(server.edit), { name: `Cy ${width}`, width, height, mobile: true });
    await openPane(cy);
    const low = `[...document.querySelectorAll('.beeson-session-clock, .beeson-session-history button, ${VIEW} button')].filter((b) => b.getClientRects().length).map((b) => { const a = getComputedStyle(b, '::after'); const more = a.content === 'none' ? 0 : -parseFloat(a.top) - parseFloat(a.bottom); return [b.textContent || b.getAttribute('aria-label'), b.getBoundingClientRect().height + (more || 0)]; }).filter(([, h]) => h < 32)`;
    assert.deepEqual(await cy.evaluate(low), [], `${width} by ${height}`);
    await openPoint(cy, named('A much longer name of a version for the review of the talk'));
    await cy.waitFor(`${FRAMED(0)} === 1`);
    assert.deepEqual(await cy.evaluate(low), [], `${width} by ${height}`);
    const view = `[...document.querySelectorAll('${VIEW} :is(.box, .actions button, .close button)')].map((e) => { const r = e.getBoundingClientRect(); const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return [e.textContent || e.getAttribute('aria-label') || 'slide', r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight && e.contains(hit)]; })`;
    const buttons = [['Restore Slide', true], ['Restore All Slides', true], ['Close', true]];
    const [first, second, ...rest] = await cy.evaluate(view);
    assert.deepEqual([first, second[1] || height < 800, rest], [['slide', true], true, buttons], `${width} by ${height}`);
    await cy.evaluate(`document.querySelector('${VIEW} .stage').scrollTo(0, 9999), true`);
    assert.deepEqual((await cy.evaluate(view)).slice(1), [['slide', true], ...buttons], `${width} by ${height}`);
    assert.ok((await cy.evaluate(`document.querySelector('${VIEW} .box').offsetWidth`)) >= 280);
    assert.equal(await cy.evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
    clean(cy);
    await cy.close();
  }
});
