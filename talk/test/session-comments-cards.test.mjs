import assert from 'node:assert/strict';
import { test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { caretAtEnd, frame, front } from './helpers/apply.mjs';
import { C, clean, converge, open, sessionUrl, show, talk, TALK } from './helpers/client.mjs';
import { click, LIVE_THUMBS, PICTURED, press, type } from './helpers/editor.mjs';
import { until } from './helpers/session.mjs';

const COMMENT_KEY = process.platform === 'darwin' ? 'Mod+Alt+M' : 'Shift+F2';
const PANE = '.beeson-edit-inspector .panel.comments';
const ADD = '.beeson-edit-inspector .title .add';
const DRAFT = `${PANE} .draft textarea`;
const ARTICLE = (id) => `${PANE} article[data-id="${id}"]`;
const CARDS = `[...document.querySelectorAll('${PANE} .group')].map((c) => ({ title: c.querySelector('h3').textContent, texts: [...c.querySelectorAll('article .text')].map((p) => p.textContent) }))`;

const BACKDROP = TALK.replace('<section>\n  <h2>One</h2>', `<section>
  <div class="backdrop" data-backdrop="tubes" data-cx="0.42" data-cy="0" data-half="0.6"></div>
  <h2>One</h2>`);

async function sees(page, expression, want, what = expression) {
  await front(page);
  let got;
  try {
    await until(async () => {
      got = await page.evaluate(expression);
      return JSON.stringify(got) === JSON.stringify(want);
    }, what, 15_000);
  } catch {
    assert.deepEqual(got, want, what);
  }
}

async function session(t, names = ['Ann', 'Ben'], deck = undefined, options = {}) {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t, { deck });
  const pages = [];
  for (const name of names) pages.push(await open(browser, sessionUrl(server.edit), { name, ...options }));
  await converge(server, pages);
  return { browser, server, pages };
}

async function openPane(page) {
  await front(page);
  if (!(await page.evaluate(`window.BeesonEditor.state('view.comments').checked`))) await page.evaluate(`window.BeesonEditor.exec('view.comments')`);
  await page.waitFor(`!!document.querySelector('${PANE}:not([hidden])')`);
}

async function inPage(page, functionDeclaration, ...values) {
  const { result: root } = await page.send('Runtime.evaluate', { expression: 'window' });
  const { result, exceptionDetails } = await page.send('Runtime.callFunctionOn', { objectId: root.objectId, functionDeclaration, arguments: values.map((value) => ({ value })), awaitPromise: true, returnByValue: true });
  assert.equal(exceptionDetails, undefined);
  return result.value;
}

const POST = `async (slide, text) => {
  const c = ${C};
  const t = c.base.text;
  let at = -1;
  for (let k = 0; k <= slide; k++) at = t.indexOf('<section', at + 1);
  return (await c.transport.post('comments', { token: c.token, anchor: null, slide: { start: at, end: t.indexOf('>', at) + 1 }, base: c.base.v, text, mentions: [] })).id;
}`;
const ACT = `async (id, route, body) => {
  const c = ${C};
  await c.transport.post('comments/' + id + '/' + route, { token: c.token, mentions: [], ...body });
}`;
const post = (page, slide, text) => inPage(page, POST, slide, text);
const act = (page, id, route, body = {}) => inPage(page, ACT, id, route, body);

const pressAt = async (page, expression, options) => click(page, await page.evaluate(`(() => { ${expression}.scrollIntoView?.({ block: 'nearest' }); const r = ${expression}.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`), options);
const COMMENT_ITEM = `[...document.querySelectorAll('.beeson-edit-menu [role^="menuitem"]')].find((i) => (i.querySelector('.label') ?? i).textContent === 'Comment')`;

const PARAGRAPH = '.reveal .slides > section:nth-child(1) p';
const WAYS = {
  'the Insert menu': async (page) => {
    await pressAt(page, `[...document.querySelectorAll('.beeson-edit-menubar [role=menuitem]')].find((b) => b.textContent.trim() === 'Insert')`);
    await page.waitFor(`!!${COMMENT_ITEM}`);
    await pressAt(page, COMMENT_ITEM);
  },
  'a right click': async (page) => {
    const at = await page.evaluate(`!!${C}.app.selection.elements()[0]`);
    if (at) await click(page, PARAGRAPH, { button: 'right' });
    else await pressAt(page, `({ getBoundingClientRect: () => { const r = document.querySelector('.reveal .slides > section:nth-child(1)').getBoundingClientRect(); return { left: r.left, width: r.width, top: r.top + r.height * 0.8, height: r.height * 0.1 }; } })`, { button: 'right' });
    await page.waitFor(`!!${COMMENT_ITEM}`);
    await pressAt(page, COMMENT_ITEM);
  },
  'the shortcut': (page) => press(page, COMMENT_KEY),
  'the "+" of the panel': (page) => click(page, `${ADD}`),
};

test('a comment is started from the Insert menu, with a right click, with the shortcut, and with "+", on the selected element or else on the slide', { timeout: 300_000 }, async (t) => {
  const { pages: [a] } = await session(t, ['Ann']);
  await show(a, 'One');
  await openPane(a);
  const drafts = `[...document.querySelectorAll('${PANE} .draft')].map((d) => [d.querySelector('.anchor').textContent, d.querySelector('.anchor').getClientRects().length, d.closest('.group').querySelector('h3').textContent, d === d.closest('.threads').firstElementChild, document.activeElement === d.querySelector('textarea')])`;
  for (const [name, start] of Object.entries(WAYS)) {
    await click(a, PARAGRAPH);
    await press(a, 'Escape');
    await a.evaluate(`${C}.app.selection.set('elements', [document.querySelector('${PARAGRAPH}')])`);
    await start(a);
    await sees(a, drafts, [['On Paragraph: First slide', 0, 'Slide 1', true, true]], `the draft from ${name} on the selected element`);
    await press(a, 'Escape');
    await sees(a, drafts, []);
    await a.evaluate(`${C}.app.selection.clear()`);
    await start(a);
    await sees(a, drafts, [['On Slide 1', 0, 'Slide 1', true, true]], `the draft from ${name} on the slide`);
    await press(a, 'Escape');
    await sees(a, drafts, []);
  }

  await caretAtEnd(a, `document.querySelector('${PARAGRAPH}')`);
  await click(a, `${ADD}`);
  await sees(a, drafts, [['On Paragraph: First slide', 0, 'Slide 1', true, true]], 'the draft from "+" on the text element of the caret');
  await type(a, 'From the panel');
  await click(a, `${PANE} .draft .actions .primary`);
  await sees(a, CARDS, [{ title: 'Slide 1', texts: ['From the panel'] }]);
  await click(a, `${ADD}`);
  await a.waitFor(`document.activeElement?.matches('${DRAFT}')`);
  await click(a, `${PANE} article .text`);
  await sees(a, drafts, [], 'an empty draft that lost the focus');
  clean(a);
});

test('the threads are on one card for each slide, with the replies folded and the controls only on the thread that was clicked', { timeout: 300_000 }, async (t) => {
  const { pages: [a, b] } = await session(t);
  await post(b, 1, 'On two');
  const first = await post(b, 0, 'On one');
  const second = await post(a, 0, 'Also on one');
  for (const [id, n] of [[first, 1], [second, 2]]) for (let k = 1; k <= n; k++) await act(k % 2 ? a : b, id, 'reply', { text: `Reply ${k}` });
  await openPane(a);
  await sees(a, CARDS, [{ title: 'Slide 1', texts: ['On one', 'Also on one'] }, { title: 'Slide 2', texts: ['On two'] }]);
  const state = `[...document.querySelectorAll('${PANE} article')].map((n) => [n.querySelector('.replies')?.textContent ?? null, n.querySelectorAll('.item').length, [...n.querySelectorAll('button')].filter((b) => b.getClientRects().length).map((b) => b.title), !!n.querySelector('.reply textarea')])`;
  await sees(a, state, [['1 reply', 1, [], false], ['2 replies', 1, [], false], [null, 1, [], false]]);
  await click(a, `${ARTICLE(second)} .replies`);
  await sees(a, state, [['1 reply', 1, [], false], [null, 3, ['Resolve', 'Thread actions', 'Reply actions'], true], [null, 1, [], false]]);
  await click(a, `${ARTICLE(first)} .text`);
  await sees(a, state, [[null, 2, ['Resolve', 'Reply actions'], true], ['2 replies', 1, [], false], [null, 1, [], false]]);
  assert.deepEqual(await a.evaluate(`[document.querySelectorAll('${PANE} [role="tab"], ${PANE} .filters').length, [...document.querySelectorAll('${PANE} .anchor')].some((n) => n.getClientRects().length)]`), [0, false]);
  await press(a, 'U');
  await sees(a, state, [['1 reply', 1, [], false], ['2 replies', 1, [], false], [null, 1, [], false]]);
  clean(a);
  clean(b);
});

const PLACES = `(() => {
  const out = {};
  const put = (name, el) => {
    const r = el?.getBoundingClientRect();
    if (r?.width) out[name] = [r.left, r.top, r.width, r.height].map((v) => Math.round(v * 10) / 10);
  };
  put('+', document.querySelector('${ADD}'));
  for (const [k, card] of [...document.querySelectorAll('${PANE} .group')].entries()) {
    put(k + ' picture', card.querySelector('.picture'));
    put(k + ' title', card.querySelector('h3 > span:last-child'));
    for (const n of card.querySelectorAll('article')) {
      for (const part of ['avatar', 'who', 'time', 'text']) put(n.querySelector('.text').textContent + ' ' + part, n.querySelector('.' + part));
    }
  }
  put('fold', document.querySelector('${PANE} .fold > span'));
  return out;
})()`;

const kept = (was, now, names) => assert.deepEqual(Object.fromEntries(names.map((n) => [n, now[n]])), Object.fromEntries(names.map((n) => [n, was[n]])));

const line = (page, id) => page.evaluate(`(() => {
  const [who, time, count, tools] = ['.who', '.time', '.replies', '.tools'].map((s) => document.querySelector('${ARTICLE(id)}').querySelector(s));
  const r = (e) => e.getBoundingClientRect();
  return {
    name: who.scrollWidth > who.clientWidth,
    time: time.scrollWidth > time.clientWidth,
    count: count.scrollWidth > count.clientWidth || r(count).height > 1.5 * r(time).height,
    overlap: r(time).right > r(count).left || r(count).right > (tools ? r(tools).left : r(count.parentElement).right),
    level: r(count).top === r(time).top,
  };
})()`);

const WIDE = '"DejaVu Sans", Verdana';
async function setFont(page, font) {
  await page.evaluate(`document.documentElement.style.setProperty('--ed-font', ${JSON.stringify(font)})`);
  await frame(page);
}

for (const [name, options] of [['at 1280 px', {}], ['on a phone of 390 px', { width: 390, height: 844, mobile: true }]]) {
  test(`${name}, the headers, the threads above, and the thread itself stay in place when a thread is opened or read, and when the resolved threads are unfolded`, { timeout: 300_000 }, async (t) => {
    const { pages: [a, b] } = await session(t, ['Ann', 'Ben'], undefined, options);
    const above = await post(b, 0, 'Above');
    const clicked = await post(a, 0, 'Clicked');
    await post(b, 0, 'Below');
    for (const id of [above, clicked]) await act(b, id, 'reply', { text: 'A reply' });
    for (let k = 0; k < 9; k++) await act(b, await post(b, 1, `Done ${k}`), 'resolve');
    await a.send('Emulation.setFocusEmulationEnabled', { enabled: true });
    await openPane(a);
    const count = `document.querySelector('${PANE} .fold')?.textContent ?? null`;
    await sees(a, count, '9 resolved');
    await sees(a, `document.querySelectorAll('${PANE} article.unread').length`, 3);
    const at = () => frame(a).then(() => a.evaluate(PLACES));
    const all = (places) => Object.keys(places);
    const upTo = (places) => all(places).filter((n) => !/^(Below|fold)/.test(n));

    let was = await at();
    assert.equal(all(was).length, 1 + 2 + 3 * 4 + 1);
    await a.evaluate(`document.querySelector('${ARTICLE(clicked)}').focus()`);
    await sees(a, `document.querySelectorAll('${PANE} article.unread').length`, 2);
    kept(was, await at(), all(was));

    await click(a, `${ARTICLE(clicked)} .text`);
    await a.waitFor(`!!document.querySelector('${ARTICLE(clicked)} .resolve')`);
    kept(was, await at(), upTo(was));

    await press(a, 'U');
    await a.waitFor(`!document.querySelector('${ARTICLE(clicked)} .resolve')`);
    kept(was, await at(), all(was));

    await act(b, above, 'reply', { text: 'Another reply' });
    await sees(a, `document.querySelector('${ARTICLE(above)} .replies').textContent`, '2 replies');
    kept(was, await at(), all(was));

    await act(b, await post(b, 1, 'Done 9'), 'resolve');
    await sees(a, count, '10 resolved');
    await sees(a, `document.querySelectorAll('${PANE} .group').length`, 1);
    const now = await at();
    kept(was, now, all(was).filter((n) => n !== 'fold'));
    assert.deepEqual(now.fold.slice(0, 2), was.fold.slice(0, 2));

    was = now;
    await a.evaluate(`document.querySelector('${PANE} .fold').click()`);
    await sees(a, `document.querySelectorAll('${PANE} .fold ~ .group article').length`, 10);
    kept(was, await at(), all(was));
    await a.evaluate(`document.querySelector('${PANE} .fold').click()`);
    await sees(a, `document.querySelectorAll('${PANE} .fold ~ .group').length`, 0);
    kept(was, await at(), all(was));
    clean(a);
    clean(b);
  });
}

for (const [name, options] of [['at 1280 px', {}], ['on a phone of 390 px', { width: 390, height: 844, mobile: true }]]) {
  test(`${name}, every thread and the Reply field stay in place when replies of another person arrive, which are counted beside the time until the thread is pressed`, { timeout: 300_000 }, async (t) => {
    const { pages: [a, b] } = await session(t, ['Ann', 'Maximiliane Alexandra Schwarzenberger'], undefined, options);
    const closed = await post(b, 0, 'Closed');
    const opened = await post(b, 0, 'Opened');
    const mine = await post(a, 0, 'Of Ann');
    await act(b, opened, 'reply', { text: 'Before' });
    await post(b, 0, 'Below');
    await act(b, await post(b, 1, 'Done'), 'resolve');
    await openPane(a);
    await sees(a, `document.querySelectorAll('${PANE} article').length`, 4);
    const count = (id) => `document.querySelector('${ARTICLE(id)} .replies')?.textContent ?? null`;
    await sees(a, count(opened), '1 reply');
    await sees(a, `document.querySelector('${PANE} .fold')?.textContent ?? null`, '1 resolved');
    await click(a, `${ARTICLE(opened)} .text`);
    await a.waitFor(`!!document.querySelector('${ARTICLE(opened)} .reply')`);
    const at = async () => {
      await frame(a);
      const reply = await a.evaluate(`(() => { const r = document.querySelector('${ARTICLE(opened)} .reply').getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; })()`);
      return { ...(await a.evaluate(PLACES)), reply };
    };
    const unread = (id) => a.evaluate(`(() => { const n = document.querySelector('${ARTICLE(id)}'); return [getComputedStyle(n.querySelector('.avatar'), '::before').width, n.getAttribute('aria-label').endsWith(', unread')]; })()`);
    const texts = `[...document.querySelectorAll('${ARTICLE(opened)} .text')].map((p) => p.textContent)`;
    const was = await at();
    assert.deepEqual(await unread(opened), ['auto', false]);

    for (const [k, text] of [[1, '1 reply'], [2, '2 replies']]) {
      for (const id of [opened, mine, closed]) await act(b, id, 'reply', { text: `After ${k}` });
      await sees(a, count(closed), text);
      assert.deepEqual(await at(), was);
      assert.deepEqual([await a.evaluate(count(opened)), await a.evaluate(count(mine))], [text, text]);
    }
    assert.deepEqual(await unread(opened), ['6px', true]);
    for (const font of [WIDE, '']) {
      await setFont(a, font);
      for (const id of [opened, closed]) assert.deepEqual(await line(a, id), { name: true, time: false, count: false, overlap: false, level: true }, font);
      assert.deepEqual(await line(a, mine), { name: false, time: false, count: false, overlap: false, level: true }, font);
    }

    await click(a, `${ARTICLE(opened)} .reply textarea`);
    await a.waitFor(`document.activeElement?.matches('${ARTICLE(opened)} .reply textarea')`);
    assert.deepEqual(await unread(opened), ['6px', true], 'a reply that is only counted is read by a press in the field');
    await click(a, `${ARTICLE(opened)} .text`);
    await sees(a, texts, ['Opened', 'Before', 'After 1', 'After 2']);
    assert.equal(await a.evaluate(count(opened)), null);
    assert.deepEqual(await unread(opened), ['auto', false]);

    await act(b, opened, 'reply', { text: 'After 3' });
    await sees(a, count(opened), '1 reply');
    await click(a, `${ARTICLE(opened)} .reply textarea`);
    await a.waitFor(`document.activeElement?.matches('${ARTICLE(opened)} .reply textarea')`);
    await type(a, 'Mine');
    await pressAt(a, `document.querySelector('${ARTICLE(opened)} .reply .primary')`);
    await sees(a, texts, ['Opened', 'Before', 'After 1', 'After 2', 'After 3', 'Mine']);
    assert.equal(await a.evaluate(count(opened)), null);
    clean(a);
    clean(b);
  });

  test(`${name}, a short name is whole beside a date that is cut`, { timeout: 300_000 }, async (t) => {
    const { pages: [a, b] } = await session(t, ['Ann', 'Ben'], undefined, options);
    const ids = [await post(a, 0, 'Of Ann'), await post(b, 0, 'Of Ben')];
    for (const id of ids) await act(b, id, 'reply', { text: 'A reply' });
    await a.evaluate(`{ const D = Date; window.Date = class extends D { constructor(...of) { super(...(of.length ? of : [D.now() + 40 * 864e5])); } }; }`);
    await openPane(a);
    await sees(a, `[...document.querySelectorAll('${PANE} .replies')].map((n) => n.textContent)`, ['1 reply', '1 reply']);
    for (const font of [WIDE, '']) {
      await setFont(a, font);
      for (const id of ids) {
        const { time, ...rest } = await line(a, id);
        assert.deepEqual(rest, { name: false, count: false, overlap: false, level: true }, font);
        if (!options.mobile) assert.equal(time, true, 'the date is cut');
      }
    }
    clean(a);
    clean(b);
  });

  test(`${name}, a press on a long thread displays the reply that arrived inside the panel`, { timeout: 300_000 }, async (t) => {
    const { pages: [a, b] } = await session(t, ['Ann', 'Ben'], undefined, options);
    const id = await post(b, 0, 'Long');
    for (let k = 0; k < 20; k++) await act(b, id, 'reply', { text: `Reply ${k}` });
    await openPane(a);
    await sees(a, `document.querySelector('${ARTICLE(id)} .replies')?.textContent ?? null`, '20 replies');
    await click(a, `${ARTICLE(id)} .text`);
    await sees(a, `document.querySelectorAll('${ARTICLE(id)} .item').length`, 21);
    for (const block of ['start', 'end']) {
      await act(b, id, 'reply', { text: `New from ${block}` });
      await sees(a, `document.querySelector('${ARTICLE(id)} .replies')?.textContent ?? null`, '1 reply');
      await a.evaluate(`document.querySelector('${ARTICLE(id)}').scrollIntoView({ block: '${block}' })`);
      await frame(a);
      const press = await a.evaluate(`(() => { const list = document.querySelector('${PANE} .list').getBoundingClientRect(); return [...document.querySelectorAll('${ARTICLE(id)} .text')].map((p) => p.getBoundingClientRect()).filter((r) => r.top > list.top && r.bottom < list.bottom).map((r) => ({ x: r.left + 4, y: r.top + r.height / 2 }))[0]; })()`);
      await click(a, press);
      const shown = `(() => { const list = document.querySelector('${PANE} .list').getBoundingClientRect(); const p = [...document.querySelectorAll('${ARTICLE(id)} .text')].find((n) => n.textContent === 'New from ${block}')?.getBoundingClientRect(); return p ? p.top > list.top - 1 && p.bottom < list.bottom + 1 : null; })()`;
      await sees(a, shown, true, `the reply after a press from the ${block} of the thread`);
    }
    clean(a);
    clean(b);
  });
}

for (const [name, options] of [['at 1280 px', {}], ['on a phone of 390 px', { width: 390, height: 844, mobile: true }]]) {
  test(`${name}, the title bar, the toolbar, and the status row are not changed by the styles of the panel`, { timeout: 300_000 }, async (t) => {
    const { pages: [a, b] } = await session(t, ['Ann', 'Ben'], undefined, options);
    await post(b, 0, 'A comment');
    await openPane(a);
    await a.waitFor(`document.querySelectorAll('${PANE} article').length === 1`);
    const parts = `[...document.querySelectorAll('.beeson-edit-titlebar *, .beeson-edit-menubar *, .beeson-edit-top, .beeson-edit-top *, .beeson-edit-bottom *')].filter((n) => !n.closest('svg')).map((n) => { const r = n.getBoundingClientRect(); return [n.className, r.left, r.top, r.width, r.height].join(' '); })`;
    await frame(a);
    const was = await a.evaluate(parts);
    assert.ok(was.length > 20);
    await a.evaluate(`[...document.querySelectorAll('style')].filter((s) => s.textContent.includes('.beeson-comments-pane article')).forEach((s) => { s.disabled = true; })`);
    await frame(a);
    assert.equal(await a.evaluate(`getComputedStyle(document.querySelector('${PANE} article')).paddingLeft`), '0px');
    assert.deepEqual(await a.evaluate(parts), was);
    clean(a);
  });
}

test('a thread below an opened thread stays under the pointer when it is clicked in a long list', { timeout: 300_000 }, async (t) => {
  const { pages: [a] } = await session(t, ['Ann']);
  const ids = [];
  for (let k = 0; k < 20; k++) ids.push(await post(a, 0, `Thread ${k}`));
  for (let k = 0; k < 4; k++) await act(a, ids[5], 'reply', { text: `Reply ${k}` });
  await openPane(a);
  await sees(a, `document.querySelectorAll('${PANE} article').length`, 20);
  await sees(a, `document.querySelector('${ARTICLE(ids[5])} .replies')?.textContent ?? null`, '4 replies');
  await a.evaluate(`document.querySelector('${ARTICLE(ids[5])}').scrollIntoView({ block: 'start' })`);
  await click(a, `${ARTICLE(ids[5])} .text`);
  await a.waitFor(`!!document.querySelector('${ARTICLE(ids[5])} .reply')`);
  const top = `document.querySelector('${ARTICLE(ids[7])} .text').getBoundingClientRect().top`;
  const was = await a.evaluate(top);
  await click(a, `${ARTICLE(ids[7])} .text`);
  await a.waitFor(`!!document.querySelector('${ARTICLE(ids[7])} .reply')`);
  await frame(a);
  const now = await a.evaluate(top);
  assert.ok(Math.abs(now - was) < 1, `the text of the thread moved from ${was} to ${now}`);
  clean(a);
});

const PICTURE = (k) => `document.querySelectorAll('${PANE} .picture')[${k}]`;
const INKED = `((root) => {
  const canvas = root?.querySelector('.beeson-thumb .backdrop canvas');
  if (!canvas?.width || !canvas.height) return 0;
  const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
  let n = 0;
  for (let i = 3; i < data.length; i += 4) n += data[i] > 0;
  return n;
})`;

test('the picture of a card is the picture of the Navigator, with its backdrop, and follows an edit of the slide', { timeout: 300_000 }, async (t) => {
  const { pages: [a] } = await session(t, ['Ann'], BACKDROP, { script: LIVE_THUMBS });
  await post(a, 0, 'On one');
  await post(a, 1, 'On two');
  await openPane(a);
  const heading = (k) => `${PICTURE(k)}?.shadowRoot?.querySelector('h2')?.textContent ?? null`;
  await sees(a, `[${heading(0)}, ${heading(1)}]`, ['One', 'Two']);
  await a.waitFor(`${INKED}(${PICTURE(0)}.shadowRoot) > 0`, 30_000);
  const drawn = `[...document.querySelectorAll('${PANE} .picture')].map((p) => p.dataset.drawn ?? null)`;
  assert.deepEqual(await a.evaluate(drawn), [null, null], 'the slides are not drawn a second time');
  const size = await a.evaluate(`(() => { const p = ${PICTURE(0)}; const s = p.shadowRoot.querySelector('.slides').getBoundingClientRect(); const r = p.getBoundingClientRect(); return [Math.abs(s.width - r.width) < 1, Math.abs(s.height - r.height) < 1, r.width]; })()`);
  assert.deepEqual(size, [true, true, 42]);
  const colors = (el) => `['bg', 'text', 'subtle', 'muted', 'line', 'violet', 'accent'].map((c) => getComputedStyle(${el}).getPropertyValue('--' + c)).join()`;
  for (const theme of ['light', 'dark']) {
    const deck = await a.evaluate(`(document.documentElement.dataset.theme = '${theme}', ${colors('document.documentElement')})`);
    assert.equal(await a.evaluate(colors(`${PICTURE(0)}.shadowRoot.querySelector('.beeson-thumb')`)), deck, `the colors of the picture are not those of the ${theme} talk`);
  }
  await caretAtEnd(a, `document.querySelector('.reveal .slides > section:nth-child(1) h2')`);
  await type(a, ' more');
  await sees(a, heading(0), 'One more');
  assert.deepEqual(await a.evaluate(drawn), [null, null]);
  clean(a);
});

test('a card is never blank when it comes into view after the Navigator has its pictures', { timeout: 300_000 }, async (t) => {
  const { pages: [a] } = await session(t, ['Ann'], BACKDROP);
  for (const k of [0, 1]) await post(a, k, `On ${k}`);
  await front(a);
  await a.waitFor(PICTURED, 30_000);
  await a.evaluate(`(window.held = [], scheduler.postTask = (step) => new Promise((done) => window.held.push(() => done(step()))), true)`);
  await openPane(a);
  const filled = (inside) => `[0, 1].map((k) => !!document.querySelectorAll('${PANE} .picture')[k]?.shadowRoot?.querySelector('${inside}'))`;
  await sees(a, filled('.beeson-thumb, .beeson-picture'), [true, true], 'the cards with a picture before their slides are drawn again');
  await a.evaluate(`(delete scheduler.postTask, window.held.splice(0).forEach((step) => step()), true)`);
  await sees(a, filled('img.beeson-picture'), [true, true], 'the cards with a picture of their own');
  clean(a);
});

test('on a phone, where the Navigator is not displayed, the picture of a card is drawn', { timeout: 300_000 }, async (t) => {
  const { pages: [a] } = await session(t, ['Ann'], BACKDROP, { width: 390, height: 844, mobile: true, script: LIVE_THUMBS });
  await post(a, 0, 'On one');
  await openPane(a);
  await sees(a, `${PICTURE(0)}?.shadowRoot?.querySelector('h2')?.textContent ?? null`, 'One');
  await a.waitFor(`${INKED}(${PICTURE(0)}.shadowRoot) > 0`, 30_000);
  clean(a);
});
