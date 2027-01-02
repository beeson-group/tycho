import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { caretAtEnd, frame, front } from './helpers/apply.mjs';
import { C, clean, converge, ONLINE, open, sessionUrl, show, talk, TEXT } from './helpers/client.mjs';
import { clickText, type, typeKeys } from './helpers/editor.mjs';
import { closeGate, openGate } from './helpers/gate.mjs';
import { NET } from './helpers/net.mjs';
import { post, until } from './helpers/session.mjs';

const P = 'window.BeesonSession.presence()';
const el = (slide, selector) => `document.querySelectorAll('.reveal .slides > section')[${slide}].querySelector(${JSON.stringify(selector)})`;

async function select(page, ...expressions) {
  await front(page);
  const ok = await page.evaluate(`(() => {
    const els = [${expressions.join(', ')}];
    if (els.some((e) => !e)) return false;
    ${C}.app.selection.set('elements', els);
    return true;
  })()`);
  assert.ok(ok, `${expressions.join(', ')} are on the page`);
}

const DRAWN = `(() => {
  const box = (n) => { const r = n.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; };
  const layer = document.querySelector('.beeson-presence');
  return {
    frames: [...layer.querySelectorAll('.frame')].map(box),
    flags: [...layer.querySelectorAll('.flag')].map((f) => ({ text: f.classList.contains('chip') && !f.parentElement.classList.contains('hover') ? f.querySelector('.short').textContent : f.textContent.replace(f.querySelector('.short')?.textContent ?? '', ''), long: f.querySelector('.long')?.textContent ?? null, client: f.dataset.client ?? null, chip: f.classList.contains('chip') })),
    carets: [...layer.querySelectorAll('.caret')].map(box),
  };
})()`;

const drawn = async (page) => {
  await front(page);
  await frame(page);
  return page.evaluate(DRAWN);
};

const boxOf = (page, expression) => page.evaluate(`(() => { const r = ${expression}.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`);

async function until_(page, holds, what) {
  return until(async () => {
    const d = await drawn(page);
    return holds(d) ? d : null;
  }, what);
}

function around(frameBox, box, label) {
  assert.ok(frameBox.x < box.x && frameBox.y < box.y && frameBox.x + frameBox.w > box.x + box.w && frameBox.y + frameBox.h > box.y + box.h, `${label}: the frame ${JSON.stringify(frameBox)} is around ${JSON.stringify(box)}`);
}

async function session(t, names = ['Ana', 'Ben'], options = {}) {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t);
  const pages = [];
  for (const name of names) pages.push(await open(browser, sessionUrl(server.edit), { name, ...options }));
  await converge(server, pages);
  return { browser, server, pages };
}

test('the selection of another page is framed with a name flag, on its slide only, until it ends', { timeout: 360_000 }, async (t) => {
  const { pages: [ana, ben] } = await session(t);
  await show(ana, 'Two');
  await show(ben, 'Two');
  await select(ana, el(1, 'ul'));
  const seen = await until_(ben, (d) => d.frames.length === 1, 'the frame of the selection of Ana on the page of Ben');
  around(seen.frames[0], await boxOf(ben, el(1, 'ul')), 'the list');
  assert.deepEqual(seen.flags.map((f) => [f.text, f.chip]), [['Ana', false]]);
  const resolved = await ben.evaluate(`${C}.resolved().map((r) => ({ name: r.name, person: r.person, selected: r.selected.map((e) => e.localName), slide: r.slide?.querySelector('h2')?.textContent }))`);
  const person = await ana.evaluate(`${C}.person`);
  assert.deepEqual(resolved, [{ name: 'Ana', person, selected: ['ul'], slide: 'Two' }]);
  assert.deepEqual(await ana.evaluate(`${C}.resolved().length`), 1, 'the page of Ana resolves only Ben');

  const chip = await until_(ben, (d) => d.flags[0]?.chip, 'the flag of Ana to collapse');
  assert.equal(chip.flags[0].text, 'AN');

  await show(ben, 'One');
  assert.deepEqual(await drawn(ben), { frames: [], flags: [], carets: [] });
  await show(ben, 'Two');
  await until_(ben, (d) => d.frames.length === 1, 'the frame on the slide again');

  await front(ana);
  await ana.evaluate(`${C}.app.selection.clear()`);
  await until_(ben, (d) => !d.frames.length && !d.flags.length, 'the frame to go');
  await select(ana, el(1, 'h2'), el(1, 'p'));
  const two = await until_(ben, (d) => d.frames.length === 2, 'the frames of two elements');
  around(two.frames[0], await boxOf(ben, el(1, 'h2')), 'the heading');
  around(two.frames[1], await boxOf(ben, el(1, 'p')), 'the paragraph');

  await ana.close();
  await until_(ben, (d) => !d.frames.length && !d.flags.length, 'the frames of Ana to go when the page closes');
  assert.equal(await ben.evaluate(`${C}.resolved().length`), 0);
  clean(ben);
});

const hold = (page) => page.evaluate(`(() => {
  const c = ${C};
  window.__send = c.sendPresence.bind(c);
  window.__held = [];
  c.sendPresence = (s) => window.__held.push(s);
})()`);
const release = (page, which = 'last') => page.evaluate(`(() => {
  const c = ${C};
  c.sendPresence = window.__send;
  const s = window.__held.${which === 'first' ? 'at(0)' : 'at(-1)'};
  if (s) c.sendPresence(s);
  return s ?? null;
})()`);

test('a selection is read at its element after another person inserts text and a third a slide before it', { timeout: 480_000 }, async (t) => {
  const { server, pages: [ana, ben, cy] } = await session(t, ['Ana', 'Ben', 'Cy']);
  for (const page of [ana, ben, cy]) await show(page, 'Two');
  await hold(ana);
  await select(ana, el(1, 'li:nth-child(2)'));
  await until(() => ana.evaluate('window.__held.length > 0'), 'the state of Ana with the list item');
  await caretAtEnd(ben, el(1, 'p'));
  await typeKeys(ben, ' with more words');
  await ben.evaluate(`(() => { document.activeElement.blur(); getSelection().removeAllRanges(); })()`);
  await show(cy, 'One');
  await cy.evaluate(`${C}.app.commands.run('slide.new')`);
  await converge(server, [ana, ben, cy]);
  for (const page of [ben, cy]) {
    await show(page, 'Two');
    assert.equal(await page.evaluate(`document.querySelectorAll('.reveal .slides > section').length`), 3);
  }
  const sent = await release(ana, 'first');
  const n = (v) => Number(v.split('.')[1]);
  const now = await ana.evaluate(`${C}.base.v`);
  assert.ok(n(now) - n(sent.v) >= 2, `the state of Ana at ${sent.v} is behind the text at ${now}`);
  for (const [page, name] of [[ben, 'Ben'], [cy, 'Cy']]) {
    const read = await until(() => page.evaluate(`(() => { const r = ${C}.resolved()[0]; return r?.selected.length ? { selected: r.selected.map((e) => e.textContent), slide: r.slide?.querySelector('h2')?.textContent ?? null } : null; })()`), `the selection of Ana on the page of ${name}`);
    assert.deepEqual(read.selected, ['Beta'], `on the page of ${name}`);
    assert.ok(read.slide === 'Two' || read.slide === null, `the slide of Ana on the page of ${name} is Two or in doubt, and it is ${read.slide}`);
    const d = await until_(page, (d) => d.frames.length === 1, `the frame on the page of ${name}`);
    around(d.frames[0], await boxOf(page, el(2, 'li:nth-child(2)')), `the item Beta on the page of ${name}`);
  }
  await show(ana, 'Two');
  await ana.evaluate(`${C}.app.selection.set('elements', [${el(2, 'li:nth-child(1)')}])`);
  for (const page of [ben, cy]) {
    const read = await until(() => page.evaluate(`(() => { const r = ${C}.resolved()[0]; return r?.selected[0]?.textContent === 'Alpha' ? r.slide?.querySelector('h2')?.textContent : null; })()`), 'the new selection of Ana');
    assert.equal(read, 'Two');
  }
  for (const page of [ana, ben, cy]) clean(page);
});

const BUBBLE = `document.querySelector('.beeson-bubble')?.textContent ?? null`;
const REFUSED = 'Ana is typing here. You can do this once they leave it or stop for 30 s.';
const HOLDER = (expression) => `${P}.holderOf(${expression})?.name ?? null`;
const unbubble = (page) => page.evaluate(`document.querySelector('.beeson-bubble')?.remove()`);

test('a text element that another page types in takes a caret, a selection, and the typing of a second page, and refuses the commands of its slide', { timeout: 420_000 }, async (t) => {
  const { server, pages: [ana, ben] } = await session(t);
  await show(ana, 'Two');
  await show(ben, 'Two');
  const p = el(1, 'p');
  await caretAtEnd(ana, p);
  await typeKeys(ana, ' typed');
  await until(async () => (await ben.evaluate(HOLDER(p))) === 'Ana', 'the paragraph that Ana types in to be held on the page of Ben');
  assert.equal(await ana.evaluate(HOLDER(p)), null, 'the paragraph is not held on the page that types in it');

  await front(ben);
  await clickText(ben, await (async () => { const b = await boxOf(ben, p); return { x: b.x + b.w / 4, y: b.y + b.h / 2 }; })());
  assert.equal(await ben.evaluate(BUBBLE), null);
  assert.deepEqual(await ben.evaluate(`({ focused: document.activeElement === ${p}, caret: ${p}.contains(getSelection().focusNode) })`), { focused: true, caret: true });
  await ben.evaluate(`(() => { const t = ${p}.firstChild; getSelection().setBaseAndExtent(t, 0, t, 'Second'.length); })()`);
  await frame(ben);
  assert.equal(await ben.evaluate(`getSelection().toString()`), 'Second');
  assert.equal(await ben.evaluate(`${C}.app.selection.kind`), 'text');
  await typeKeys(ben, 'Ben');
  await caretAtEnd(ana, p);
  await typeKeys(ana, ' and more');
  let text = await converge(server, [ana, ben]);
  assert.ok(text.includes('<p>Ben slide typed and more</p>'), `both texts reach index.html: ${text.match(/<p>.*slide.*<\/p>/g)}`);
  assert.equal(await ben.evaluate(HOLDER(p)), 'Ana');

  const moveTo = `{ slides: [Reveal.getCurrentSlide()], gap: 0 }`;
  await front(ben);
  for (const [id, slides, arg] of [['slide.delete', false], ['slide.hide', false], ['slide.draft', false], ['slide.cut', true], ['slide.moveTo', false, moveTo]]) {
    await unbubble(ben);
    await ben.evaluate(slides ? `${C}.app.selection.set('slides', [Reveal.getCurrentSlide()])` : `${C}.app.selection.clear()`);
    assert.ok(await ben.evaluate(`${C}.app.commands.enabled(${JSON.stringify(id)})`), `${id} is enabled`);
    await ben.evaluate(`${C}.app.commands.run(${JSON.stringify(id)}${arg ? `, ${arg}` : ''})`);
    assert.equal(await ben.evaluate(BUBBLE), REFUSED, id);
  }
  await ben.evaluate(`${C}.app.selection.clear()`);
  assert.equal(await ben.evaluate(`document.querySelectorAll('.reveal .slides > section').length`), 2);
  assert.equal(await ben.evaluate(`Reveal.getCurrentSlide().querySelector('h2').textContent`), 'Two');
  await show(ben, 'One');
  await ben.evaluate(`${C}.app.commands.run('slide.hide')`);
  await until(() => ben.evaluate(`document.querySelectorAll('.reveal .slides > section')[0].hasAttribute('data-visibility')`), 'slide One to be hidden');
  await ben.evaluate(`${C}.app.commands.run('slide.draft')`);
  await until(() => ana.evaluate(`document.querySelectorAll('.reveal .slides > section')[0].hasAttribute('data-draft')`), 'slide One to be a draft on the page of Ana');

  await show(ben, 'Two');
  await ben.evaluate(`${C}.app.commands.run('slide.duplicate')`);
  text = await converge(server, [ana, ben]);
  assert.equal(text.split('<p>Ben slide typed and more</p>').length, 3, 'the copy of the slide is in index.html');
  const at = 2;
  await ana.evaluate(`Reveal.slide(${at})`);
  await caretAtEnd(ana, el(at, 'p'));
  const held = el(at, 'p');
  const heldAt = `[...document.querySelectorAll('.reveal .slides > section')].flatMap((s, i) => [...s.querySelectorAll('p')].some((e) => ${P}.holderOf(e)) ? [i] : [])`;
  await until(async () => JSON.stringify(await ben.evaluate(heldAt)) === `[${at}]`, 'only the copy that Ana is in to be held on the page of Ben');
  for (const page of [ana, ben]) assert.equal(await page.evaluate(`document.querySelector('.beeson-held')`), null);
  for (const read of [TEXT, 'window.BeesonEditor.render()', `${C}.app.files.render()`]) assert.ok(!(await ben.evaluate(read)).includes('beeson-held'), read);
  assert.ok(!server.read().includes('beeson-held'));

  let k = 0;
  writeFileSync(server.file, server.read().replace(/<p>Ben slide typed and more<\/p>/g, (m) => (++k === at ? '<p>Second slide, from outside</p>' : m)));
  for (const page of [ana, ben]) await until(() => page.evaluate(`${held}.textContent === 'Second slide, from outside'`), 'the change from outside on each page');

  await front(ana);
  await ana.evaluate(`(() => { document.activeElement.blur(); getSelection().removeAllRanges(); })()`);
  await until(async () => (await ben.evaluate(HOLDER(held))) === null, 'the hold to go when Ana leaves the paragraph');
  clean(ana);
  clean(ben);
});

test('the speaker notes that another page types in are locked, and not framed', { timeout: 300_000 }, async (t) => {
  const { server, pages: [ana, ben] } = await session(t);
  writeFileSync(server.file, server.read().replace('<p>First slide</p>', '<p>First slide</p>\n  <aside class="notes">Notes of one</aside>'));
  await converge(server, [ana, ben]);
  const notes = el(0, 'aside.notes');
  for (const page of [ana, ben]) {
    await show(page, 'One');
    await page.evaluate(`${C}.app.commands.run('view.notes')`);
    await page.waitFor(`document.documentElement.classList.contains('beeson-notes')`);
  }
  await ben.evaluate(`(() => { document.activeElement?.blur(); getSelection().removeAllRanges(); })()`);
  await until(() => ana.evaluate(`${P}.holds.size === 0`), 'the notes to be free on the page of Ana');
  await caretAtEnd(ana, notes);
  await until(async () => (await ben.evaluate(HOLDER(notes))) === 'Ana', 'the notes that Ana is in to be held on the page of Ben');
  assert.deepEqual((await drawn(ben)).frames, [], 'the notes are not framed');
  await caretAtEnd(ben, notes);
  assert.equal(await ben.evaluate(BUBBLE), null);
  clean(ana);
  clean(ben);
});

const later = (page, ms) => page.evaluate(`(() => { ${P}.skew += ${ms}; return true; })()`);

test('a text element is locked while the caret of another person is in it and this person was active in the last 30 s', { timeout: 300_000 }, async (t) => {
  const { pages: [ana, ben] } = await session(t);
  await show(ana, 'Two');
  await show(ben, 'Two');
  const p = el(1, 'p');
  await caretAtEnd(ana, p);
  await typeKeys(ana, ' typed');
  await until(async () => (await ben.evaluate(HOLDER(p))) === 'Ana', 'the hold of Ana on the page of Ben');
  await until(() => ben.evaluate(`${P}.resolved().some((r) => r.name === 'Ana' && r.caret?.at === 'Second slide typed'.length && !r.typing)`), 'Ana to stop typing');
  await later(ben, 29_000);
  assert.equal(await ben.evaluate(HOLDER(p)), 'Ana', 'still held at 29 s');
  await later(ben, 1000);
  assert.equal(await ben.evaluate(HOLDER(p)), null, 'not held after 30 s without typing');
  assert.equal(await ben.evaluate(`${P}.holds.size`), 0);
  await front(ana);
  await caretAtEnd(ana, p);
  await typeKeys(ana, '!');
  await until(async () => (await ben.evaluate(HOLDER(p))) === 'Ana', 'the hold of Ana after she types again');
  await later(ben, 30_000);
  await caretAtEnd(ana, el(1, 'h2'));
  await until(async () => (await ben.evaluate(`(${HOLDER(el(1, 'h2'))}) === 'Ana' && (${HOLDER(p)}) === null`)), 'the hold to move with the caret of Ana');
  await ana.evaluate(`(() => { document.activeElement.blur(); getSelection().removeAllRanges(); })()`);
  await until(() => ben.evaluate(`${P}.holds.size === 0`), 'the hold to go when Ana leaves the heading');
  clean(ana);
  clean(ben);
});


test('in a touch window of 390 px, a second tap puts the caret into a text element that another person types in, and both texts are kept', { timeout: 300_000 }, async (t) => {
  const { browser, server, pages: [ana] } = await session(t, ['Ana']);
  const ben = await open(browser, sessionUrl(server.edit), { name: 'Ben', width: 390, height: 844, mobile: true });
  await converge(server, [ana, ben]);
  await show(ana, 'Two');
  await show(ben, 'Two');
  const p = el(1, 'p');
  await caretAtEnd(ana, p);
  await typeKeys(ana, ' typed');
  await until(async () => (await ben.evaluate(HOLDER(p))) === 'Ana', 'the paragraph that Ana types in to be held on the page of Ben');
  await front(ben);
  const b = await boxOf(ben, p);
  const point = { x: b.x + 2, y: b.y + b.h / 2 };
  const tap = async () => {
    await ben.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
    await ben.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  await tap();
  await until(() => ben.evaluate(`window.BeesonEditor.selection().includes(${p})`), 'the paragraph to be selected on the page of Ben');
  assert.equal(await ben.evaluate(BUBBLE), null);
  await ben.evaluate('new Promise((notDoubleTap) => setTimeout(() => notDoubleTap(true), 600))');
  await tap();
  await until(() => ben.evaluate(`document.activeElement === ${p} && ${p}.contains(getSelection().focusNode)`), 'the caret of Ben in the paragraph');
  assert.equal(await ben.evaluate(BUBBLE), null);
  await ben.evaluate(`getSelection().collapse(${p}.firstChild, 0)`);
  await typeKeys(ben, 'Ben: ');
  await caretAtEnd(ana, p);
  await typeKeys(ana, ' and more');
  const text = await converge(server, [ana, ben]);
  assert.ok(text.includes('<p>Ben: Second slide typed and more</p>'), 'both texts reach index.html');
  clean(ana);
  clean(ben);
});

test('a page that reads its source again keeps a remote edit that waits for its history', { timeout: 300_000 }, async (t) => {
  const { server, pages: [ana, ben] } = await session(t);
  await show(ana, 'Two');
  await show(ben, 'One');
  await ana.evaluate(`(window.MathJax ??= { typesetPromise: async () => {} }, true)`);
  await closeGate(ana);
  await front(ana);
  await ana.evaluate(`void ${C}.app.commands.run('insert.formula')`);
  await until(() => ana.evaluate('window.__held > 0'), 'the typeset of the formula to wait');
  await caretAtEnd(ben, el(0, 'h2'));
  await type(ben, ' x');
  await until(() => ana.evaluate(`${C}.base.text.includes('<h2>One x</h2>') && ${el(0, 'h2')}.textContent === 'One'`), 'the edit of Ben to wait for the history of Ana');
  await openGate(ana);
  await until(() => ana.evaluate(`${C}.app.selection.items[0]?.matches('div.math') ?? false`), 'the formula to be selected');
  const text = await converge(server, [ana, ben]);
  assert.ok(text.includes('<h2>One x</h2>'), 'the edit of Ben is in index.html');
  assert.equal(await ben.evaluate(`${el(0, 'h2')}.textContent`), 'One x', 'the edit of Ben is on his page');
  assert.equal(await ana.evaluate(`${el(0, 'h2')}.textContent`), 'One x', 'the edit of Ben is on the page of Ana');
  clean(ana);
  clean(ben);
});

const gatePolls = (page) => page.evaluate(`(() => {
  const f = window.fetch;
  window.__gate = null;
  window.__waiting = 0;
  window.fetch = function (input, init) {
    const url = typeof input === 'string' ? input : input.url;
    if (!url.includes('/.session/events') || !window.__gate) return f.call(this, input, init);
    window.__waiting++;
    return window.__gate.then(() => (window.__waiting--, f.call(this, input, init)));
  };
  return true;
})()`);
const closePolls = (page) => page.evaluate(`(window.__gate = new Promise((done) => (window.__open = done)), true)`);
const openPolls = (page) => page.evaluate(`(window.__gate = null, window.__open(), true)`);
const posted = (page) => until(() => page.evaluate(`(() => { const c = ${C}; return !c.presenceBusy && !c.presenceDue && ${P}.sent; })()`), 'the state of the page at the edit command');

async function writer(server) {
  const { port, base } = server.edit;
  const hello = (await post(port, `${base}.session/hello`, { name: 'Writer', person: 'writer-1' })).json();
  const w = { v: hello.v, seq: 0 };
  w.write = async (count) => {
    for (let i = 0; i < count; i++) {
      const at = server.read().indexOf('</li>\n  </ul>');
      const a = (await post(port, `${base}.session/op`, { token: hello.token, client: hello.client, seq: ++w.seq, base: w.v, patches: [{ start: at, end: at, text: 'b' }] })).json();
      assert.ok(a.ok, JSON.stringify(a));
      w.v = a.v;
    }
    return w.v;
  };
  return w;
}

const selectedOf = (page, name) => page.evaluate(`(${C}.resolved().find((r) => r.name === ${JSON.stringify(name)})?.selected ?? []).map((e) => e.textContent.trim().replace(/b+$/, ''))`);

test('a state older than a resync with the whole text keeps its elements, and a state of the resync is read after later operations', { timeout: 360_000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t, { env: { TYCHO_TALK_POLL_HOLD_MS: '1000' } });
  const ana = await open(browser, sessionUrl(server.edit), { name: 'Ana' });
  const ben = await open(browser, sessionUrl(server.edit), { name: 'Ben' });
  await converge(server, [ana, ben]);
  await show(ana, 'Two');
  await show(ben, 'Two');
  await gatePolls(ana);
  await gatePolls(ben);
  await select(ana, el(1, 'li:nth-child(2)'));
  await until(async () => (await selectedOf(ben, 'Ana')).join() === 'Beta', 'the selection of Beta on the page of Ben');
  await closePolls(ben);
  await until(() => ben.evaluate('window.__waiting > 0'), 'a poll of Ben to wait');
  const w = await writer(server);
  const first = await w.write(1010);
  await until(async () => (await ana.evaluate(`${C}.base.v`)) === first, 'the operations on the page of Ana');
  await select(ana, el(1, 'li:nth-child(1)'));
  await select(ana, el(1, 'li:nth-child(2)'));
  assert.equal((await posted(ana)).v, first);
  const resync = await w.write(10);
  await until(async () => (await ana.evaluate(`${C}.base.v`)) === resync, 'the last operations on the page of Ana');
  assert.equal((await posted(ana)).v, first);
  await openPolls(ben);
  await until(() => ben.evaluate(`(() => { const o = [...${P}.others.values()].find((o) => o.state.v === ${JSON.stringify(first)}); return ${C}.base.v === ${JSON.stringify(resync)} && !!o && !o.ahead; })()`), 'the state of Ana read again after the resync of Ben');
  assert.deepEqual(await selectedOf(ben, 'Ana'), ['Beta']);
  await closePolls(ana);
  await until(() => ana.evaluate('window.__waiting > 0'), 'a poll of Ana to wait');
  const after = await w.write(1);
  await until(async () => (await ben.evaluate(`${C}.base.v`)) === after, 'the operation on the page of Ben');
  await select(ana, el(1, 'li:nth-child(1)'));
  assert.equal((await posted(ana)).v, resync);
  await until(async () => (await selectedOf(ben, 'Ana')).join() === 'Alpha', 'the selection of Alpha on the page of Ben', 5000);
  await openPolls(ana);
  clean(ana);
  clean(ben);
});

test('unsent edits of the sender are taken out of its offsets', { timeout: 300_000 }, async (t) => {
  const { pages: [ana, ben] } = await session(t);
  await ana.evaluate(`(() => {
    const f = window.fetch;
    const gate = new Promise((done) => (window.__go = done));
    window.fetch = function (input, init) {
      const url = typeof input === 'string' ? input : input.url;
      if (url.includes('/.session/op')) return gate.then(() => f.call(this, input, init));
      return f.call(this, input, init);
    };
    return true;
  })()`);
  await show(ana, 'One');
  await caretAtEnd(ana, el(0, 'p'));
  await typeKeys(ana, ' with many more words');
  await show(ben, 'One');
  await caretAtEnd(ben, el(0, 'h2'));
  await type(ben, ' x');
  await until(() => ana.evaluate(`${el(0, 'h2')}.textContent === 'One x'`), 'the edit of Ben on the page of Ana');
  await until(() => ana.evaluate(`window.BeesonEditor.session.copy().includes('First slide with many more words') && !${C}.acked()`), 'Ana with unsent words');
  await ana.evaluate(`(() => { document.activeElement.blur(); getSelection().removeAllRanges(); })()`);
  await show(ana, 'Two');
  await select(ana, el(1, 'li:nth-child(2)'));
  const id = await ana.evaluate(`${C}.client`);
  await until(async () => {
    const sent = await ana.evaluate(`JSON.stringify(${P}.sent)`);
    const s = JSON.parse(sent);
    if (!s || s.caret || s.selected.length !== 1) return false;
    return (await ben.evaluate(`JSON.stringify(${C}.presence.find((p) => p.client === ${JSON.stringify(id)})?.state)`)) === sent;
  }, 'the state of Ana with one selected element on the page of Ben');
  assert.deepEqual(await selectedOf(ben, 'Ana'), ['Beta']);
  await ana.evaluate('window.__go()');
  clean(ana);
  clean(ben);
});

test('a name with markup is shown as text in the flag', { timeout: 240_000 }, async (t) => {
  const { pages: [ana, ben] } = await session(t, ['<i>Ana</i>', 'Ben']);
  await show(ana, 'Two');
  await show(ben, 'Two');
  await select(ana, el(1, 'ul'));
  const text = await until(async () => {
    await front(ben);
    await frame(ben);
    return ben.evaluate(`document.querySelector('.beeson-presence .flag .long')?.textContent ?? null`);
  }, 'the flag of Ana on the page of Ben');
  assert.equal(text, '<i>Ana</i>');
  clean(ana);
  clean(ben);
});

test('after a restart, a page that rejoins second is read by the other page', { timeout: 420_000 }, async (t) => {
  const { server, pages: [ana, ben] } = await session(t, ['Ana', 'Ben'], { script: NET });
  const { port } = server.edit;
  await show(ana, 'Two');
  await show(ben, 'Two');
  await select(ana, el(1, 'ul'));
  await until(async () => (await selectedOf(ben, 'Ana')).length === 1, 'the selection of Ana on the page of Ben');
  server.edit.child.kill('SIGKILL');
  await server.edit.exited;
  await ana.evaluate(`__net.rule('/.session/hello', 'hold')`);
  await until(() => ana.evaluate(`${C}.connection !== 'online'`), 'Ana offline');
  await until(() => ben.evaluate(`${C}.connection !== 'online'`), 'Ben offline');
  await server.start(['--port', String(port)]);
  await ben.evaluate(`${C}.tryNow(); true`);
  await ben.waitFor(ONLINE, 20_000);
  await until(() => ben.evaluate(`${C}.people.length === 1`), 'Ben alone at the edit command');
  await ana.evaluate(`(__net.clear(), __net.release('/.session/hello'), ${C}.tryNow(), true)`);
  await ana.waitFor(ONLINE, 20_000);
  await until(async () => (await selectedOf(ben, 'Ana')).length === 1, 'the selection of Ana on the page of Ben after the restart', 10_000);
  const refused = [/ERR_CONNECTION_REFUSED|ERR_CONNECTION_RESET|ERR_EMPTY_RESPONSE|ERR_SOCKET_NOT_CONNECTED/, /status of 404 .*\/\.session\/events\?/, /status of 400 .*\/\.session\/hello/];
  clean(ana, refused);
  clean(ben, refused);
});

test('a person with two pages sees neither the caret nor the lock of the other page', { timeout: 300_000 }, async (t) => {
  const { browser, server, pages: [ana, ben] } = await session(t);
  const person = await ana.evaluate(`${C}.person`);
  assert.ok(person, 'the page of Ana has a person id');
  const again = await open(browser, sessionUrl(server.edit), { name: 'Ana', script: `try { localStorage.setItem('beeson-session-person', ${JSON.stringify(person)}); } catch {}` });
  await converge(server, [ana, ben, again]);
  assert.equal(await again.evaluate(`${C}.person`), person, 'the second tab is the same person');
  for (const page of [ana, ben, again]) await show(page, 'Two');
  const p = el(1, 'p');
  await caretAtEnd(ana, p);
  await typeKeys(ana, ' typed');
  await until(async () => (await ben.evaluate(HOLDER(p))) === 'Ana', 'the hold of Ana on the page of Ben');
  await until(() => again.evaluate(`${C}.presence.filter((x) => x.state).length === 3 && ${el(1, 'p')}.textContent.endsWith('typed')`), 'the state of each page and the text of Ana on the second tab');
  assert.deepEqual(await again.evaluate(`${P}.resolved().map((r) => r.name)`), ['Ben'], 'the second tab reads the state of Ben only');
  assert.equal(await again.evaluate(HOLDER(p)), null, 'the text is not held against the person who types in it');
  assert.equal((await drawn(again)).carets.length, 0, 'no caret is drawn on the second tab');
  clean(ana);
  clean(ben);
  clean(again);
});
