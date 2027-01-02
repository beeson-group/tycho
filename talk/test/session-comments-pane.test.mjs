import assert from 'node:assert/strict';
import { cpSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { caretAtEnd, front } from './helpers/apply.mjs';
import { C, clean, converge, loads, ONLINE, open, sessionUrl, show, STATE, talk, TALK } from './helpers/client.mjs';
import { center, click, clickText, press, type, typeKeys } from './helpers/editor.mjs';
import { startEdit, stopEdit, talkFolder, until } from './helpers/session.mjs';

const el = (slide, selector) => `document.querySelectorAll('.reveal .slides > section')[${slide}].querySelector(${JSON.stringify(selector)})`;
const COMMENT_KEY = process.platform === 'darwin' ? 'Mod+Alt+M' : 'Shift+F2';
const PANE = '.beeson-edit-inspector .panel.comments';
const OFFLINE = 'Comments can be sent once you are back online';
const REFUSED = [/ERR_CONNECTION_REFUSED|ERR_CONNECTION_RESET|ERR_EMPTY_RESPONSE|ERR_SOCKET_NOT_CONNECTED/, /status of 502/, /status of 404 .*\/\.session\/events\?/];
const THREADS = `[...document.querySelectorAll('${PANE} article')].map((a) => ({
  anchor: a.querySelector('.anchor')?.textContent ?? null,
  texts: [...a.querySelectorAll('.item .text')].map((p) => p.textContent),
}))`;
const TOASTS = `[...document.querySelectorAll('.beeson-session-toast > span')].map((s) => s.textContent)`;
const HOLDER = (expression) => `(window.BeesonSession.presence().holderOf(${expression})?.name ?? null)`;
const DRAFT = `${PANE} .draft textarea`;
const ARTICLE = (id) => `${PANE} article[data-id="${id}"]`;

const HITS = (selector) => `[...document.querySelectorAll(${JSON.stringify(selector)})].filter((b) => b.getClientRects().length).map((b) => {
  const r = b.getBoundingClientRect();
  const a = getComputedStyle(b, '::after');
  const out = (v) => (a.content !== 'none' && a.position === 'absolute' ? Math.max(0, -parseFloat(v) || 0) : 0);
  return { name: b.getAttribute('aria-label') || b.textContent.trim() || b.localName, w: Math.round(r.width + out(a.left) + out(a.right)), h: Math.round(r.height + out(a.top) + out(a.bottom)), inside: r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight };
}).filter((b) => b.w < 32 || b.h < 32 || !b.inside)`;

async function sees(page, expression, want, what = expression, timeout = 15_000) {
  await front(page);
  let got;
  try {
    await until(async () => {
      got = await page.evaluate(expression);
      return JSON.stringify(got) === JSON.stringify(want);
    }, what, timeout);
  } catch {
    assert.deepEqual(got, want, what);
  }
}

async function openPane(page) {
  await front(page);
  if (!(await page.evaluate(`window.BeesonEditor.state('view.comments').checked`))) await page.evaluate(`window.BeesonEditor.exec('view.comments')`);
  await page.waitFor(`!!document.querySelector('${PANE}:not([hidden])')`);
}

async function pressFold(page) {
  await page.waitFor(`!!document.querySelector('${PANE} .fold:not([hidden])')`);
  await page.evaluate(`document.querySelector('${PANE} .fold').click()`);
}

async function openThread(page, id) {
  await page.waitFor(`!!document.querySelector('${ARTICLE(id)} .text')?.getClientRects().length`);
  await click(page, `${ARTICLE(id)} .text`);
  await page.waitFor(`!!document.querySelector('${ARTICLE(id)} :is(.reply textarea, .text-button)')`);
}

async function touch(page, selector) {
  await front(page);
  const { x, y } = await center(page, selector);
  for (const [type, touchPoints] of [['touchStart', [{ x, y }]], ['touchEnd', []]]) {
    let timer;
    const late = new Promise((_, fail) => (timer = setTimeout(() => fail(new Error(`the page did not take the ${type} on ${selector}`)), 10_000)));
    await Promise.race([page.send('Input.dispatchTouchEvent', { type, touchPoints }), late]).finally(() => clearTimeout(timer));
  }
}

async function comment(page, text) {
  await front(page);
  await press(page, COMMENT_KEY);
  await page.waitFor(`document.activeElement?.matches('${DRAFT}')`);
  await type(page, text);
  const label = await page.evaluate(`document.querySelector('${PANE} .draft .anchor').textContent`);
  await click(page, `${PANE} .draft .actions .primary`);
  await page.waitFor(`!document.querySelector('${PANE} .draft')`);
  return label;
}

const post = (page, slide, text) => page.evaluate(`(async () => {
  const c = ${C};
  const t = c.base.text;
  let at = -1;
  for (let k = 0; k <= ${slide}; k++) at = t.indexOf('<section', at + 1);
  const mentions = [];
  const text = ${JSON.stringify(text)}.replace(/@([A-Za-z]+)/g, (m, name) => {
    const k = c.known.find((k) => k.name === name);
    if (!k) return m;
    mentions.push(k.person);
    return '@{' + k.person + '}';
  });
  const thread = await c.transport.post('comments', { token: c.token, anchor: null, slide: { start: at, end: t.indexOf('>', at) + 1 }, base: c.base.v, text, mentions });
  return thread.id;
})()`);

const act = (page, id, route, body = {}) => page.evaluate(`${C}.transport.post('comments/${id}/${route}', { token: ${C}.token, ...${JSON.stringify(body)} }).then(() => true)`);

const stored = (page) => page.evaluate(`${C}.transport.comments(${C}.token).then((a) => a.comments.map((t) => ({ text: t.text, mentions: t.mentions, replies: t.replies.map((r) => r.text) })))`);

async function pair(t, names = ['Ann', 'Ben']) {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t);
  const pages = [];
  for (const name of names) pages.push(await open(browser, sessionUrl(server.edit), { name }));
  await converge(server, pages);
  return { browser, server, pages };
}

async function talkWith(t, slides, tex = null) {
  const deck = TALK.replace(/<section>[\s\S]*<\/section>\n/, slides);
  const folder = talkFolder(t, tex === null ? deck : deck.replace('<script src="theme/beeson.js">', '<script src="tex.js"></script>\n<script src="theme/beeson.js">'));
  if (tex !== null) writeFileSync(join(folder.talk, 'tex.js'), tex);
  for (const dir of ['theme', 'brand']) cpSync(resolve(dir), join(folder.talk, dir), { recursive: true });
  const file = join(folder.talk, 'index.html');
  const server = { ...folder, file, read: () => readFileSync(file, 'utf8'), edit: await startEdit(folder.talk, { env: { XDG_CONFIG_HOME: folder.config, APPDATA: folder.config } }) };
  t.after(async () => {
    await stopEdit(server.edit);
    rmSync(folder.root, { recursive: true, force: true });
  });
  return server;
}

const recordToasts = (page) => page.evaluate(`(() => {
  window.__toasts = [];
  let last = '';
  const read = () => {
    const span = document.querySelector('.beeson-session-toast > span');
    const now = span ? span.textContent : '';
    if (now && now !== last) window.__toasts.push(now);
    last = now;
  };
  new MutationObserver(read).observe(document.body, { childList: true, subtree: true, characterData: true });
  return true;
})()`);

const toastTime = (page, ms) => page.evaluate(`(() => { const o = window.BeesonSession.toasts; if (o) o.shown = ${ms}; return o ? o.shown : 6000; })()`);

test('while the comments are read only, a draft and a reply stay in their fields, the reason is toasted, and only a press sends again', { timeout: 300_000 }, async (t) => {
  const { pages: [a] } = await pair(t, ['Ann']);
  await show(a, 'One');
  await click(a, '.reveal .slides > section:nth-child(1) p');
  await comment(a, 'Before');
  const id = await a.evaluate(`document.querySelector('${PANE} article').dataset.id`);
  const reason = 'the comments could not be read at the start, hence they are read only until the edit command is started again';
  const told = `Not sent. ${reason[0].toUpperCase()}${reason.slice(1)}.`;
  await a.evaluate(`(() => {
    window.__posts = 0;
    const fetched = window.fetch;
    window.fetch = function (input, init) {
      const url = typeof input === 'string' ? input : input.url;
      if (init?.method === 'POST' && /\\/\\.session\\/comments(\\/[^/]+\\/reply)?$/.test(url)) {
        window.__posts++;
        return Promise.resolve(new Response(JSON.stringify({ error: ${JSON.stringify(reason)} }), { status: 503, headers: { 'Content-Type': 'application/json' } }));
      }
      return fetched.call(this, input, init);
    };
  })()`);
  await recordToasts(a);
  const field = (box) => `(() => { const b = document.querySelector(${JSON.stringify(box)}); return b && { value: b.querySelector('textarea').value, error: b.querySelector('.error:not([hidden])')?.textContent ?? null, sending: b.querySelector('.actions .primary').disabled }; })()`;

  await press(a, COMMENT_KEY);
  await a.waitFor(`document.activeElement?.matches('${DRAFT}')`);
  await type(a, 'A kept draft');
  await click(a, `${PANE} .draft .actions .primary`);
  await sees(a, field(`${PANE} .draft`), { value: 'A kept draft', error: told, sending: false });
  await sees(a, 'window.__toasts', [told]);

  await openThread(a, id);
  await click(a, `${ARTICLE(id)} .reply textarea`);
  await type(a, 'A kept reply');
  await click(a, `${ARTICLE(id)} .reply .actions .primary`);
  await sees(a, field(`${ARTICLE(id)} .reply`), { value: 'A kept reply', error: told, sending: false });
  await sees(a, 'window.__posts', 2, 'one request for each press');

  await click(a, `${PANE} .draft .actions .primary`);
  await sees(a, 'window.__posts', 3, 'one request for the second press');
  await sees(a, field(`${PANE} .draft`), { value: 'A kept draft', error: told, sending: false });
  assert.deepEqual(await stored(a), [{ text: 'Before', mentions: [], replies: [] }]);
  assert.equal(await a.evaluate('window.__posts'), 3);
  clean(a, [/status of 503/]);
});

test('the pane groups the threads by their slide, and two slides with one number in the status bar have a heading each', { timeout: 300_000 }, async (t) => {
  const server = await talkWith(t, `<section>
  <h2>One</h2>
  <p>First slide</p>
</section>

<section>
  <section>
    <h2>Up</h2>
    <p>Upper slide</p>
  </section>
  <section>
    <h2>Down</h2>
    <p>Lower slide</p>
  </section>
</section>

<section>
  <h2>Three</h2>
  <p>Third slide</p>
</section>
`);
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const a = await open(browser, sessionUrl(server.edit), { name: 'Ann' });
  for (const heading of ['Down', 'Three']) {
    await a.evaluate(`(() => {
      const s = [...document.querySelectorAll('.reveal .slides section')].find((s) => s.querySelector(':scope > h2')?.textContent === ${JSON.stringify(heading)});
      const { h, v } = Reveal.getIndices(s);
      Reveal.slide(h, v);
      window.__shown = s;
    })()`);
    await a.waitFor('Reveal.getCurrentSlide() === window.__shown');
    await click(a, '.reveal section.present > p');
    await comment(a, `On ${heading}`);
  }
  await sees(a, `[...document.querySelectorAll('${PANE} :is(h3, article .text)')].map((n) => n.localName === 'h3' ? 'heading ' + n.textContent : n.textContent)`, ['heading Slide 3', 'On Down', 'heading Slide 3', 'On Three']);
  clean(a);
});

test('a reply being typed when its thread is deleted by another person becomes the draft of a new comment on the same element', { timeout: 300_000 }, async (t) => {
  const { pages: [a, b] } = await pair(t);
  await show(a, 'One');
  await click(a, '.reveal .slides > section:nth-child(1) p');
  await comment(a, 'To be deleted');
  const id = await a.evaluate(`document.querySelector('${PANE} article').dataset.id`);
  await openPane(b);
  await sees(b, `!!document.querySelector('${ARTICLE(id)}')`, true);
  await openThread(b, id);
  await click(b, `${ARTICLE(id)} .reply textarea`);
  await type(b, 'A long reply typed by Ben');
  await act(a, id, 'delete');
  await sees(b, `(() => { const d = document.querySelector('${DRAFT}'); return d && [d.value, document.querySelector('${PANE} .draft .anchor').textContent, document.activeElement === d]; })()`, ['A long reply typed by Ben', 'On Paragraph: First slide', true]);
  await sees(b, TOASTS, ['Ann deleted this thread. Your reply is kept as a new comment.']);
  await click(b, `${PANE} .draft .actions .primary`);
  await sees(a, THREADS, [{ anchor: 'On Paragraph: First slide', texts: ['A long reply typed by Ben'] }]);
  clean(a);
  clean(b);
});

test('a reply being typed when its thread is resolved by another person stays, and sending it reopens the thread', { timeout: 300_000 }, async (t) => {
  const { pages: [a, b] } = await pair(t);
  await show(a, 'One');
  await click(a, '.reveal .slides > section:nth-child(1) p');
  await comment(a, 'Thread to resolve');
  const id = await a.evaluate(`document.querySelector('${PANE} article').dataset.id`);
  await openPane(b);
  await sees(b, `!!document.querySelector('${ARTICLE(id)}')`, true);
  await openThread(b, id);
  await click(b, `${ARTICLE(id)} .reply textarea`);
  await type(b, 'Reply before resolve');
  await act(a, id, 'resolve');
  await sees(b, `!!document.querySelector('${ARTICLE(id)} .resolved-by')`, true);
  assert.deepEqual(await b.evaluate(`(() => {
    const area = document.querySelector('${ARTICLE(id)} .reply textarea');
    return { by: document.querySelector('${ARTICLE(id)} .resolved-by').textContent.replace(/, .*/, ''), value: area?.value, focused: document.activeElement === area };
  })()`), { by: 'Resolved by Ann', value: 'Reply before resolve', focused: true });
  await click(b, `${ARTICLE(id)} .reply .actions .primary`);
  await sees(a, `document.querySelector('${ARTICLE(id)} .replies')?.textContent ?? null`, '1 reply');
  await openThread(a, id);
  await sees(a, `(() => { const t = document.querySelector('${ARTICLE(id)}'); return t && [!!t.querySelector('.resolved-by'), [...t.querySelectorAll('.text')].map((p) => p.textContent)]; })()`, [false, ['Thread to resolve', 'Reply before resolve']]);
  clean(a);
  clean(b);
});

test('a live update that moves the thread of a reply being typed keeps its node, the focus, and the caret', { timeout: 300_000 }, async (t) => {
  const { server, pages: [a, b] } = await pair(t);
  await show(a, 'One');
  await click(a, '.reveal .slides > section:nth-child(1) p');
  await comment(a, 'On One');
  await show(a, 'Two');
  await click(a, '.reveal .slides > section:nth-child(2) > p');
  await comment(a, 'On Two');
  const id = await a.evaluate(`[...document.querySelectorAll('${PANE} article')].find((n) => n.querySelector('.text').textContent === 'On Two').dataset.id`);
  await openThread(a, id);
  await click(a, `${ARTICLE(id)} .reply textarea`);
  await type(a, 'typing a reply');
  await a.evaluate(`document.querySelector('${ARTICLE(id)}').__mark = 1`);
  await a.evaluate(`Object.defineProperty(document, 'hidden', { configurable: true, get: () => undefined })`);
  await front(b);
  await click(b, '.beeson-edit-nav .row:nth-of-type(2)');
  await b.evaluate(`window.BeesonEditor.exec('slide.moveUp')`);
  await converge(server, [a, b]);
  await sees(a, `[...document.querySelectorAll('${PANE} article .item:first-child .text')].map((p) => p.textContent)`, ['On Two', 'On One']);
  assert.deepEqual(await a.evaluate(`(() => {
    const area = document.querySelector('${ARTICLE(id)} .reply textarea');
    return { same: document.querySelector('${ARTICLE(id)}').__mark === 1, focused: document.activeElement === area, caret: area.selectionStart, value: area.value };
  })()`), { same: true, focused: true, caret: 14, value: 'typing a reply' });
  await typeKeys(a, 'xyz');
  await sees(a, `document.querySelector('${ARTICLE(id)} .reply textarea').value`, 'typing a replyxyz');
  clean(a);
  clean(b);
});

test('offline, Resolve, Reopen, Edit, Delete, and the send buttons are disabled, and a failed action does not promise a later send', { timeout: 300_000 }, async (t) => {
  const { server, pages: [a] } = await pair(t, ['Ann']);
  const { port } = server.edit;
  await show(a, 'One');
  await click(a, '.reveal .slides > section:nth-child(1) p');
  await comment(a, 'Before the stop');
  const id = await a.evaluate(`document.querySelector('${PANE} article').dataset.id`);
  const one = await post(a, 1, 'Resolved before the stop');
  await sees(a, `!!document.querySelector('${ARTICLE(one)}')`, true);
  await act(a, one, 'resolve');
  await sees(a, `!!document.querySelector('${ARTICLE(one)}')`, false);
  await openThread(a, id);
  await click(a, `${ARTICLE(id)} .reply textarea`);
  await type(a, 'Typed before the stop');
  await until(() => readFileSync(join(server.talk, '.session', 'comments.json'), 'utf8').includes('"resolved"'), 'the edit command to write the comments');

  server.edit.child.kill('SIGKILL');
  await server.edit.exited;
  await a.waitFor(`/^Offline/.test(${STATE})`);
  const CONTROLS = (thread) => `[...document.querySelectorAll('${ARTICLE(thread)} :is(.resolve, .text-button, .more, .reply .actions .primary)')].map((b) => [b.getAttribute('aria-label') || b.textContent, b.disabled, b.title])`;
  await sees(a, CONTROLS(id), [['Resolve', true, OFFLINE], ['Thread actions', true, OFFLINE], ['Reply', true, OFFLINE]]);
  await pressFold(a);
  await openThread(a, one);
  await sees(a, CONTROLS(one), [['Thread actions', true, OFFLINE], ['Reopen', true, OFFLINE]]);
  await pressFold(a);
  await openThread(a, id);
  await a.evaluate(`document.querySelector('${ARTICLE(id)}').focus()`);
  await recordToasts(a);
  await press(a, 'E');
  assert.equal(await a.evaluate(`document.querySelector('${ARTICLE(id)} .reply textarea').value`), 'Typed before the stop');

  await server.start(['--port', String(port)]);
  assert.deepEqual(await a.evaluate('window.__toasts'), [], 'the toasts after the key E');
  await front(a);
  await a.evaluate(`document.querySelector('.beeson-session-action:not([hidden])')?.click()`);
  await a.waitFor(ONLINE);
  await sees(a, CONTROLS(id), [['Resolve', false, 'Resolve'], ['Thread actions', false, 'Thread actions'], ['Reply', false, '']]);
  await a.evaluate(`(() => {
    const fetched = window.fetch;
    window.fetch = function (input, init) {
      const url = typeof input === 'string' ? input : input.url;
      return url.includes('/resolve') ? Promise.reject(new TypeError('Failed to fetch')) : fetched.call(this, input, init);
    };
  })()`);
  await click(a, `${ARTICLE(id)} .resolve`);
  await sees(a, `${TOASTS}.length`, 1);
  assert.notEqual((await a.evaluate(TOASTS))[0], OFFLINE);
  assert.equal(await converge(server, [a]), TALK);
  clean(a, REFUSED);
});

test('a draft and a reply being typed are kept through a reload of the page, and removed when sent or discarded', { timeout: 300_000 }, async (t) => {
  const { server, pages: [a] } = await pair(t, ['Ann']);
  await show(a, 'One');
  await click(a, '.reveal .slides > section:nth-child(1) p');
  await comment(a, 'A thread');
  const id = await a.evaluate(`document.querySelector('${PANE} article').dataset.id`);
  await a.evaluate(`(() => {
    window.__writes = [];
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k, v) {
      if (this === sessionStorage && /comment/.test(k) && /Half/.test(v)) window.__writes.push(performance.now());
      return set.call(this, k, v);
    };
  })()`);
  await openThread(a, id);
  await click(a, `${ARTICLE(id)} .reply textarea`);
  await typeKeys(a, 'Half a reply');
  await caretAtEnd(a, el(0, 'h2'));
  await press(a, COMMENT_KEY);
  await a.waitFor(`document.activeElement?.matches('${DRAFT}')`);
  await typeKeys(a, 'Half a draft');
  await a.waitFor(`Object.keys(sessionStorage).some((k) => /comment/.test(k) && /Half a draft/.test(sessionStorage.getItem(k)) && /Half a reply/.test(sessionStorage.getItem(k)))`);
  const writes = await a.evaluate('window.__writes');
  assert.ok(writes.every((w, i) => i === 0 || w - writes[i - 1] >= 900), `the writes are a second apart or more: ${JSON.stringify(writes)}`);

  const count = await loads(a);
  await a.evaluate('location.reload()').catch(() => {});
  await until(async () => (await loads(a).catch(() => 0)) > count, 'the page to load again');
  await a.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
  await a.waitFor(ONLINE);
  await sees(a, `(() => { const d = document.querySelector('${DRAFT}'); return d && [d.value, document.querySelector('${PANE} .draft .anchor').textContent]; })()`, ['Half a draft', 'On Heading: One']);
  await openThread(a, id);
  await sees(a, `document.querySelector('${ARTICLE(id)} .reply textarea')?.value ?? null`, 'Half a reply');

  await click(a, `${ARTICLE(id)} .reply .actions .primary`);
  await sees(a, THREADS, [{ anchor: 'On Paragraph: First slide', texts: ['A thread', 'Half a reply'] }]);
  await click(a, `${PANE} .draft .actions button:not(.primary)`);
  await a.waitFor(`!document.querySelector('${PANE} .draft')`);
  await sees(a, `Object.keys(sessionStorage).filter((k) => /comment/.test(k) && /Half/.test(sessionStorage.getItem(k)))`, []);
  assert.equal(await converge(server, [a]), TALK);
  clean(a);
});

const DRAFTED = `(() => { const d = document.querySelector('${PANE} .draft'); return d && { label: d.querySelector('.anchor').textContent, text: d.querySelector('textarea').value }; })()`;

async function left(server, page, others, change, has) {
  const url = await page.evaluate('location.href');
  await page.goto('about:blank');
  await change();
  await until(() => has(server.read()), 'the change to reach index.html');
  await converge(server, others);
  await page.goto(url);
  await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
  await page.waitFor(ONLINE);
  await converge(server, [page, ...others]);
}

async function drafted(page, target, kind = 'element') {
  await front(page);
  await page.evaluate(`window.BeesonEditor.exec('insert.comment', { kind: '${kind}', target: ${target} })`);
  await page.waitFor(`document.activeElement?.matches('${DRAFT}')`);
  await typeKeys(page, 'Half a draft');
  return page.evaluate(DRAFTED);
}

test('a draft stays on its element when an element before it is removed or inserted while its page is away', { timeout: 660_000 }, async (t) => {
  const { server, pages: [a, b] } = await pair(t);
  const state = DRAFTED;
  const away = (change, has) => left(server, a, [b], change, has);
  await show(a, 'Two');
  await a.evaluate(`window.BeesonEditor.exec('insert.comment', { kind: 'element', target: ${el(1, 'li')} })`);
  await a.waitFor(`document.activeElement?.matches('${DRAFT}')`);
  await typeKeys(a, 'Half a draft');
  const first = await a.evaluate(state);
  assert.deepEqual(first, { label: 'On Item: Alpha', text: 'Half a draft' });

  await away(async () => {
    await show(b, 'Two');
    await clickText(b, '.reveal section.present > p');
    await press(b, 'Escape');
    await b.evaluate(`window.BeesonEditor.exec('element.delete')`);
  }, (text) => !text.includes('Second slide'));
  await sees(a, state, first, 'the draft after a removal');

  await away(() => writeFileSync(server.file, server.read().replace('<li>Alpha</li>', '<li>Omega</li>\n    <li>Alpha</li>')), (text) => text.includes('Omega'));
  await sees(a, state, first, 'the draft after an insertion');

  await away(() => writeFileSync(server.file, server.read().replace('<li>Alpha</li>', '<li>Alpha, changed</li>')), (text) => text.includes('Alpha, changed'));
  await sees(a, state, { label: 'On Slide 2', text: 'Half a draft' }, 'the draft after a change of its element');

  await away(() => writeFileSync(server.file, server.read().replace('<section>\n  <h2>Two</h2>', '<section>\n  <h2>Between</h2>\n</section>\n\n<section>\n  <h2>Two</h2>')), (text) => text.includes('Between'));
  await sees(a, state, { label: 'On Slide 3', text: 'Half a draft' }, 'the draft after an insertion of a slide');
  await click(a, `${PANE} .draft .actions .primary`);
  await sees(a, `[${state}, ${THREADS}]`, [null, [{ anchor: 'On Slide 3', texts: ['Half a draft'] }]]);
  clean(a);
  clean(b);
});

test('a draft stays on its element when its page leaves with an edit before it that the edit command has not acknowledged', { timeout: 300_000 }, async (t) => {
  const { pages: [a] } = await pair(t, ['Ann']);
  await show(a, 'Two');
  const first = await drafted(a, el(1, 'li'));
  assert.deepEqual(first, { label: 'On Item: Alpha', text: 'Half a draft' });
  await a.evaluate(`(() => {
    const fetched = window.fetch;
    window.fetch = function (input, init) {
      const url = typeof input === 'string' ? input : input.url;
      return url.includes('/.session/op') ? new Promise(() => {}) : fetched.call(this, input, init);
    };
  })()`);
  await caretAtEnd(a, el(1, 'p'));
  await press(a, 'Enter');
  await typeKeys(a, 'Inserted');
  await a.evaluate(`${C}.port.rebase().then(() => true)`);
  await a.waitFor(`${C}.app.source.text.includes('Inserted') && !${C}.acked()`, 30_000);
  await a.send('Page.enable', {});
  const count = await loads(a);
  const accept = setInterval(() => a.send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {}), 200);
  accept.unref();
  await a.evaluate('location.reload()').catch(() => {});
  await until(async () => (await loads(a).catch(() => 0)) > count, 'the page to load again', 30_000);
  clearInterval(accept);
  await a.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
  await a.waitFor(ONLINE);
  await sees(a, DRAFTED, first, 'the draft after a reload with an edit before it that was not acknowledged');
});

test('a draft goes to its slide, and not to an element that reads the same, when its element is changed or removed while its page is away', { timeout: 660_000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talkWith(t, `<section>
  <h2>One</h2>
  <ul>
    <li>TBD</li>
  </ul>
</section>

<section>
  <h2>Two</h2>
  <table>
    <tr><td>a</td><td>0</td></tr>
    <tr><td>b</td><td>0</td></tr>
    <tr><td>c</td><td>0</td></tr>
  </table>
  <ul>
    <li>Done</li>
    <li>TBD</li>
  </ul>
</section>
`);
  const a = await open(browser, sessionUrl(server.edit), { name: 'Ann' });
  const b = await open(browser, sessionUrl(server.edit), { name: 'Ben' });
  await converge(server, [a, b]);
  const away = (change, has) => left(server, a, [b], () => writeFileSync(server.file, change(server.read())), has);
  const cancel = async () => {
    await click(a, `${PANE} .draft .actions button:not(.primary)`);
    await a.waitFor(`!document.querySelector('${PANE} .draft')`);
  };
  await show(a, 'Two');

  const cell = { label: 'On Table cell: 0', text: 'Half a draft' };
  assert.deepEqual(await drafted(a, el(1, 'tr:nth-child(3) td:nth-child(2)')), cell);
  await away((text) => text.replace('  <table>', '  <p>A paragraph written above the table while the page was away</p>\n  <table>'), (text) => text.includes('written above'));
  await sees(a, DRAFTED, cell, 'the draft after an insertion above three cells that read the same');
  await click(a, `${PANE} .draft .actions .primary`);
  await a.waitFor(`!document.querySelector('${PANE} .draft')`);
  await converge(server, [a, b]);
  const sent = await a.evaluate(`${C}.transport.comments(${C}.token).then((x) => x.comments.map((c) => c.anchor.start))`);
  assert.deepEqual(sent.map((start) => server.read().slice(start - 10, start + 10)), ['<td>c</td><td>0</td>'], 'the comment is on the cell of row c');

  await show(a, 'One');
  assert.deepEqual(await drafted(a, el(0, 'li')), { label: 'On Item: TBD', text: 'Half a draft' });
  await away((text) => text.replace('    <li>TBD</li>\n', ''), (text) => text.split('<li>TBD</li>').length === 2);
  await sees(a, DRAFTED, { label: 'On Slide 1', text: 'Half a draft' }, 'the draft after a removal of its item, which read as an item of another slide');
  await cancel();

  await show(a, 'Two');
  assert.deepEqual(await drafted(a, el(1, 'tr:nth-child(1) td:nth-child(2)')), cell);
  await away((text) => text.replace('<td>a</td><td>0</td>', '<td>a</td><td>7</td>'), (text) => text.includes('<td>7</td>'));
  await sees(a, DRAFTED, { label: 'On Slide 2', text: 'Half a draft' }, 'the draft after a change of its cell, which read as two other cells');
  clean(a);
  clean(b);
});

test('a mention is toasted once, also after a reload of the page, a reply, and an edit of the comment', { timeout: 300_000 }, async (t) => {
  const { pages: [a, b] } = await pair(t);
  const id = await post(b, 1, 'Look, @Ann');
  await sees(a, TOASTS, ['Ben mentioned you on slide 2']);
  const count = await loads(a);
  await a.evaluate('location.reload()').catch(() => {});
  await until(async () => (await loads(a).catch(() => 0)) > count, 'the page to load again');
  await a.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
  await a.waitFor(ONLINE);
  await openPane(a);
  await sees(a, THREADS, [{ anchor: 'On Slide 2', texts: ['Look, @Ann'] }]);
  await openThread(a, id);
  await act(b, id, 'reply', { text: 'plain reply', mentions: [] });
  await sees(a, `document.querySelector('${ARTICLE(id)} .replies')?.textContent ?? null`, '1 reply');
  await openThread(a, id);
  await sees(a, THREADS, [{ anchor: 'On Slide 2', texts: ['Look, @Ann', 'plain reply'] }]);
  assert.deepEqual(await a.evaluate(TOASTS), []);
  const ann = await a.evaluate(`${C}.person`);
  await act(b, id, 'edit', { text: `Look again, @{${ann}}`, mentions: [ann] });
  await sees(a, THREADS, [{ anchor: 'On Slide 2', texts: ['Look again, @Ann', 'plain reply'] }]);
  assert.deepEqual(await a.evaluate(TOASTS), []);
  clean(a);
  clean(b);
});

test('only a name picked from the list is a mention, and a name typed by hand is text', { timeout: 300_000 }, async (t) => {
  const { pages: [a, b] } = await pair(t, ['Ann', 'Ben', 'Annabel']);
  await show(b, 'One');
  await click(b, '.reveal .slides > section:nth-child(1) p');
  await press(b, COMMENT_KEY);
  await b.waitFor(`document.activeElement?.matches('${DRAFT}')`);
  await typeKeys(b, '@An');
  await sees(b, `[...document.querySelectorAll('${PANE} .draft .people li')].map((li) => li.children[1].textContent)`, ['Ann', 'Annabel']);
  await press(b, 'Enter');
  const annabel = await b.evaluate(`${C}.known.find((p) => p.name === 'Annabel').person`);
  await typeKeys(b, `@{${annabel}} and @Annabel`);
  await press(b, 'Escape');
  assert.equal(await b.evaluate('document.activeElement.value'), `@Ann @{${annabel}} and @Annabel`);
  await click(b, `${PANE} .draft .actions .primary`);
  await b.waitFor(`!document.querySelector('${PANE} .draft')`);
  const ann = await a.evaluate(`${C}.person`);
  assert.deepEqual((await stored(b)).map((c) => [c.text, c.mentions]), [[`@{${ann}} @\u2060{${annabel}} and @Annabel`, [ann]]]);
  clean(a);
  clean(b);
});

test('on a phone of 390 px, a toast and its buttons take a tap, with 32 px or more', { timeout: 300_000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t);
  const b = await open(browser, sessionUrl(server.edit), { name: 'Ben' });
  const c = await open(browser, sessionUrl(server.edit), { name: 'Cy', width: 390, height: 844, mobile: true });
  await converge(server, [b, c]);
  await toastTime(c, 60_000);
  await post(b, 0, 'Look, @Cy');
  await sees(c, TOASTS, ['Ben mentioned you on slide 1']);
  await sees(c, `document.querySelectorAll('.beeson-session-toast button').length`, 2);
  await sees(c, HITS('.beeson-session-toast button'), []);
  await touch(c, '.beeson-session-toast button[aria-label="Close"]');
  await sees(c, TOASTS, []);
  await post(b, 0, 'Again, @Cy');
  await sees(c, TOASTS, ['Ben mentioned you on slide 1']);
  await touch(c, '.beeson-session-toast button:not([aria-label="Close"])');
  await sees(c, `document.documentElement.classList.contains('beeson-comments')`, true);
  await sees(c, HITS(`${PANE} :is(button, textarea)`), []);
  clean(b);
  clean(c);
});

test('a draft whose element another person deletes moves to its slide and is sent as a thread on the slide', { timeout: 300_000 }, async (t) => {
  const { server, pages: [a, b] } = await pair(t);
  const state = `(() => { const d = document.querySelector('${PANE} .draft'); return d && { label: d.querySelector('.anchor').textContent, text: d.querySelector('textarea').value }; })()`;
  await show(a, 'Two');
  await click(a, '.reveal .slides > section:nth-child(2) > p');
  await press(a, COMMENT_KEY);
  await a.waitFor(`document.activeElement?.matches('${DRAFT}')`);
  await type(a, 'Draft on the paragraph');
  assert.deepEqual(await a.evaluate(state), { label: 'On Paragraph: Second slide', text: 'Draft on the paragraph' });
  await show(a, 'One');
  await click(a, '.reveal .slides > section:nth-child(1) > p');
  await press(a, 'Escape');
  await until(async () => (await b.evaluate(HOLDER(`document.querySelector('.reveal .slides > section:nth-child(2) > p')`))) === null, 'the paragraph that Ann left to be free on the page of Ben');
  await show(b, 'Two');
  await clickText(b, '.reveal section.present > p');
  await press(b, 'Escape');
  await b.evaluate(`window.BeesonEditor.exec('element.delete')`);
  await until(() => !server.read().includes('Second slide'), 'the removal to reach index.html');
  await converge(server, [a, b]);
  await sees(a, state, { label: 'On Slide 2', text: 'Draft on the paragraph' });
  await click(a, `${PANE} .draft .actions .primary`);
  await sees(a, `[${state}, ${THREADS}]`, [null, [{ anchor: 'On Slide 2', texts: ['Draft on the paragraph'] }]]);
  clean(a);
  clean(b);
});


