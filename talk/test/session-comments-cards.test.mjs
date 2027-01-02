import assert from 'node:assert/strict';
import { test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { caretAtEnd, frame, front } from './helpers/apply.mjs';
import { C, clean, converge, open, sessionUrl, show, talk } from './helpers/client.mjs';
import { click, press, type } from './helpers/editor.mjs';
import { until } from './helpers/session.mjs';

const COMMENT_KEY = process.platform === 'darwin' ? 'Mod+Alt+M' : 'Shift+F2';
const PANE = '.beeson-edit-inspector .panel.comments';
const ADD = '.beeson-edit-inspector .title .add';
const DRAFT = `${PANE} .draft textarea`;
const ARTICLE = (id) => `${PANE} article[data-id="${id}"]`;
const CARDS = `[...document.querySelectorAll('${PANE} .group')].map((c) => ({ title: c.querySelector('h3').textContent, texts: [...c.querySelectorAll('article .text')].map((p) => p.textContent) }))`;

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

}


