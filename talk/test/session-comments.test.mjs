import assert from 'node:assert/strict';
import { test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { caretAtEnd, front } from './helpers/apply.mjs';
import { C, clean, converge, loads, ONLINE, open, sessionUrl, show, STATE, talk, TALK } from './helpers/client.mjs';
import { center, click, clickText, press, type, typeKeys } from './helpers/editor.mjs';
import { ANSWERS, NET } from './helpers/net.mjs';
import { asksTwice } from './helpers/second-click.mjs';
import { until } from './helpers/session.mjs';

const el = (slide, selector) => `document.querySelectorAll('.reveal .slides > section')[${slide}].querySelector(${JSON.stringify(selector)})`;
const slideEl = (slide) => `document.querySelectorAll('.reveal .slides > section')[${slide}]`;
const COMMENT_KEY = process.platform === 'darwin' ? 'Mod+Alt+M' : 'Shift+F2';
const TAB_KEY = (n) => (process.platform === 'darwin' ? `Ctrl+Mod+${n}` : `Ctrl+Shift+${n}`);
const PANE = '.beeson-edit-inspector .panel.comments';
const OTHERS = `.beeson-edit-titlebar, .reveal .slides, .beeson-edit-bottom, ${PANE}, ${PANE} article, ${PANE} article .text`;
const KEPT = `${C}.transport.comments(${C}.token).then((a) => a.comments.map((t) => [t.text, t.replies.length]))`;
const ADD = '.beeson-edit-inspector .tabs .tools .add';
const OFFLINE = 'Comments can be sent once you are back online';
const ENDED = 'The session has ended';

const badgeOf = (expression, slide = false) => `(() => {
  const el = ${expression};
  if (!el) return null;
  const r = el.getBoundingClientRect();
  const b = [...document.querySelectorAll('.beeson-comment-badge')].find((b) => {
    const q = b.getBoundingClientRect();
    return ${slide} ? Math.abs(q.right - (r.right - 6)) < 2 && Math.abs(q.top - (r.top + 6)) < 2 : [4, 18].some((x) => Math.abs(q.left - (r.right + x)) < 2) && Math.abs(q.bottom - (r.top - 4)) < 2;
  });
  return b ? b.textContent + (b.querySelector('.unread') ? '*' : '') : null;
})()`;

const on = (heading, selector = null) => `[...document.querySelectorAll('.reveal .slides > section')].find((s) => s.querySelector('h2')?.textContent.startsWith(${JSON.stringify(heading)}))${selector ? `?.querySelector(${JSON.stringify(selector)})` : ''}`;

const THREADS = `[...document.querySelectorAll('${PANE} article')].map((a) => ({
  anchor: a.querySelector('.anchor')?.textContent ?? null,
  texts: [...a.querySelectorAll('.item .text')].map((p) => p.textContent),
}))`;
const GROUPS = `[...document.querySelectorAll('${PANE} h3')].map((h) => h.textContent)`;
const FOLD = `(() => { const f = document.querySelector('${PANE} .fold'); return !f || f.hidden ? null : [f.textContent, f.getAttribute('aria-expanded')]; })()`;
const EMPTY = `document.querySelector('${PANE} .empty')?.textContent ?? null`;
const COUNT = `document.querySelector('.beeson-session-comments').getAttribute('aria-label')`;
const TOASTS = `[...document.querySelectorAll('.beeson-session-toast > span')].map((s) => s.textContent)`;
const TABS = `[...document.querySelectorAll('.beeson-edit-inspector [role="tab"]')].filter((b) => !b.hidden).map((b) => b.id.slice('beeson-edit-tab-'.length))`;
const TAB = `(document.querySelector('.beeson-edit-inspector [role="tab"][aria-selected="true"]') ? document.querySelector('.beeson-edit-inspector > h2').textContent : null)`;
const REFUSED = [/ERR_CONNECTION_REFUSED|ERR_CONNECTION_RESET|ERR_EMPTY_RESPONSE|ERR_SOCKET_NOT_CONNECTED/, /status of 502/, /status of 404 .*\/\.session\/events\?/];

const HITS = (selector) => `[...document.querySelectorAll(${JSON.stringify(selector)})].filter((b) => b.getClientRects().length).map((b) => {
  const r = b.getBoundingClientRect();
  const a = getComputedStyle(b, '::after');
  const out = (v) => (a.content !== 'none' && a.position === 'absolute' ? Math.max(0, -parseFloat(v) || 0) : 0);
  return { name: b.getAttribute('aria-label') || b.textContent.trim() || b.localName, w: Math.round(r.width + out(a.left) + out(a.right)), h: Math.round(r.height + out(a.top) + out(a.bottom)) };
}).filter((b) => b.w < 32 || b.h < 32)`;

const toastTime = (page, ms) => page.evaluate(`((window.BeesonSession.toasts.shown = ${ms}), true)`);

const HOLD = `(() => {
  const fetched = window.fetch;
  window.__held = [];
  window.fetch = function (input, init) {
    const url = typeof input === 'string' ? input : input.url;
    if (url.includes('/.session/op') && !window.__going) return new Promise((done) => window.__held.push(() => done(fetched.call(this, input, init))));
    return fetched.call(this, input, init);
  };
  window.__go = () => {
    window.__going = true;
    for (const go of window.__held.splice(0)) go();
  };
})()`;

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

async function badge(page, heading, selector, want) {
  await show(page, heading);
  await sees(page, badgeOf(on(heading, selector), !selector), want, `the badge on ${selector ?? 'the slide'} of ${heading}`);
}

async function closePane(page) {
  if (await page.evaluate(TAB)) await click(page, '.beeson-edit-bottom .dock.right');
  await sees(page, TAB, null);
}

async function openPane(page) {
  await front(page);
  if (!(await page.evaluate(`window.BeesonEditor.state('view.comments').checked`))) await page.evaluate(`window.BeesonEditor.exec('view.comments')`);
  await page.waitFor(`!!document.querySelector('${PANE}:not([hidden])')`);
}

async function menu(page, label) {
  const item = `[...document.querySelectorAll('.beeson-edit-menu [role^="menuitem"]')].find((i) => (i.querySelector('.label') ?? i).textContent === ${JSON.stringify(label)})`;
  await page.waitFor(`!!${item}`);
  const at = await page.evaluate(`(() => { const r = ${item}.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await click(page, at);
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
  await page.waitFor(`document.activeElement?.matches('${PANE} .draft textarea')`);
  await type(page, text);
  const label = await page.evaluate(`document.querySelector('${PANE} .draft .anchor').textContent`);
  await click(page, `${PANE} .draft .actions .primary`);
  await page.waitFor(`!document.querySelector('${PANE} .draft')`);
  return label;
}

async function pair(t, names = ['Ann', 'Ben'], script = '', deck = undefined) {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t, { deck });
  const pages = [];
  for (const name of names) pages.push(await open(browser, sessionUrl(server.edit), { name, script }));
  await converge(server, pages);
  return { browser, server, pages };
}

test('a comment on an element, on the text element of the caret, and on a slide is seen on the other page with its badge', { timeout: 300_000 }, async (t) => {
  const { server, pages: [a, b] } = await pair(t);

  await show(a, 'One');
  await click(a, `.reveal .slides > section:nth-child(1) p`);
  assert.equal(await comment(a, 'The first comment'), 'On Paragraph: First slide');
  await show(b, 'One');
  await b.waitFor(`${badgeOf(el(0, 'p'))} === '1*'`);
  await sees(a, badgeOf(el(0, 'p')), '1', 'the badge on the page that made the comment');

  await show(a, 'Two');
  await caretAtEnd(a, el(1, 'h2'));
  assert.equal(await comment(a, 'On the heading'), 'On Heading: Two');
  await show(b, 'Two');
  await b.waitFor(`${badgeOf(el(1, 'h2'))} === '1*'`);

  await click(a, '.beeson-edit-nav .row:nth-of-type(2)');
  assert.equal(await comment(a, 'On the slide'), 'On Slide 2');
  await front(b);
  await b.waitFor(`${badgeOf(slideEl(1), true)} === '1*'`);

  assert.equal(await converge(server, [a, b]), TALK);
  clean(a);
  clean(b);
});

test('a thread stays on its element through the edits of another person and the unsent edits of its page', { timeout: 300_000 }, async (t) => {
  const { server, pages: [a, b] } = await pair(t);
  await show(a, 'Two');
  await click(a, '.reveal .slides > section:nth-child(2) > p');
  assert.equal(await comment(a, 'On the paragraph'), 'On Paragraph: Second slide');
  await badge(b, 'Two', 'p', '1*');

  await t.test('the other person typed before it', async () => {
    await show(b, 'Two');
    await caretAtEnd(b, on('Two', 'h2'));
    await type(b, ' typed');
    await until(() => server.read().includes('<h2>Two typed</h2>'), 'the typing to reach index.html');
    assert.ok((await converge(server, [a, b])).includes('<h2>Two typed</h2>'), 'the typing reaches both pages');
    await badge(a, 'Two', 'p', '1');
    await badge(b, 'Two', 'p', '1*');
  });

  await t.test('the other person inserted an element before it', async () => {
    await show(b, 'Two');
    await clickText(b, '.reveal section.present > h2');
    await press(b, 'Escape');
    await b.evaluate(`window.BeesonEditor.exec('edit.duplicate')`);
    await until(() => server.read().match(/>Two typed<\/h2>/g)?.length === 2, 'the copy to reach index.html');
    const text = await converge(server, [a, b]);
    assert.equal(text.match(/>Two typed<\/h2>/g).length, 2, text);
    await badge(a, 'Two', 'p', '1');
    await badge(b, 'Two', 'p', '1*');
  });

  await t.test('the other person inserted a slide before it', async () => {
    await show(b, 'One');
    await b.evaluate(`window.BeesonEditor.exec('slide.new')`);
    await until(() => server.read().match(/<section/g).length === 3, 'the new slide to reach index.html');
    assert.equal((await converge(server, [a, b])).match(/<section/g).length, 3);
    await badge(a, 'Two', 'p', '1');
    await badge(b, 'Two', 'p', '1*');
    await sees(a, GROUPS, ['Slide 3']);
  });

  await t.test('the other person moved it, and moved its slide', async () => {
    await show(b, 'Two');
    await clickText(b, '.reveal section.present > p');
    await press(b, 'Escape');
    await press(b, 'ArrowRight');
    await until(() => /<p style="translate: 1px [^"]*">Second slide<\/p>/.test(server.read()), 'the move to reach index.html');
    assert.match(await converge(server, [a, b]), /<p style="translate: 1px [^"]*">Second slide<\/p>/);
    await badge(a, 'Two', 'p', '1');
    await front(b);
    await click(b, '.beeson-edit-nav .row:nth-of-type(3)');
    await b.evaluate(`window.BeesonEditor.exec('slide.moveUp')`);
    await until(() => server.read().split('<section').findIndex((s) => s.includes('<h2>Two typed</h2>')) === 2, 'the slide moved up to reach index.html');
    await converge(server, [a, b]);
    await sees(a, `[...document.querySelectorAll('.reveal .slides > section')].indexOf(${on('Two')})`, 1, 'the index of the slide moved up');
    await badge(a, 'Two', 'p', '1');
    await badge(b, 'Two', 'p', '1*');
    await sees(a, GROUPS, ['Slide 2']);
  });

  await t.test('a comment made while the edits of its page are not sent is on the element it was made on', async () => {
    await show(a, 'Two');
    await a.evaluate(HOLD);
    await caretAtEnd(a, on('Two', 'h2'));
    await type(a, ' held');
    await clickText(a, '.reveal section.present li:last-child');
    const sent = comment(a, 'On Beta');
    await a.waitFor(`window.__held.length > 0 && !!document.querySelector('${PANE} .draft')`);
    await a.evaluate('window.__go()');
    assert.match(await sent, /Beta/);
    await until(() => server.read().includes('<h2>Two typed held</h2>'), 'the typing to reach index.html');
    assert.ok((await converge(server, [a, b])).includes('<h2>Two typed held</h2>'), 'the typing reaches both pages');
    await badge(b, 'Two', 'li:last-child', '1*');
    await badge(b, 'Two', 'p', '1*');
    await badge(a, 'Two', 'li:last-child', '1');
  });

  assert.equal(server.read().includes('comment'), false, 'a comment in index.html');
  clean(a);
  clean(b);
});

test('a thread on a removed element falls back to its slide, then to the deck, and comes back with an undo', { timeout: 300_000 }, async (t) => {
  const { server, pages: [a, b] } = await pair(t);
  await show(a, 'Two');
  await click(a, '.reveal .slides > section:nth-child(2) > p');
  await comment(a, 'On the paragraph');
  const before = await converge(server, [a, b]);
  const thread = (anchor) => [{ anchor, texts: ['On the paragraph'] }];

  await until(() => b.evaluate(`!window.BeesonSession.presence().holderOf(document.querySelector('.reveal .slides > section:nth-child(2) > p'))`), 'the paragraph that Ann left to be free on the page of Ben');
  await show(b, 'Two');
  await clickText(b, '.reveal section.present > p');
  await press(b, 'Escape');
  await b.evaluate(`window.BeesonEditor.exec('element.delete')`);
  await until(() => !server.read().includes('Second slide'), 'the removal to reach index.html');
  assert.equal((await converge(server, [a, b])).includes('Second slide'), false, 'the removed paragraph on the pages');
  await badge(a, 'Two', null, '1');
  await sees(a, THREADS, thread('On a removed element'));
  await sees(a, GROUPS, ['Slide 2']);

  await front(b);
  await press(b, 'Mod+Z');
  await until(() => server.read() === before, 'the undo to reach index.html');
  assert.equal(await converge(server, [a, b]), before);
  await badge(a, 'Two', 'p', '1');
  await sees(a, THREADS, thread('On Paragraph: Second slide'));

  await front(b);
  await click(b, '.beeson-edit-nav .row:nth-of-type(2)');
  await b.evaluate(`window.BeesonEditor.exec('slide.delete')`);
  await until(() => server.read().match(/<section/g).length === 1, 'the removal of the slide to reach index.html');
  assert.equal((await converge(server, [a, b])).match(/<section/g).length, 1);
  await sees(a, THREADS, thread('On a removed slide'));
  await sees(a, GROUPS, ['On the deck']);
  await sees(a, `document.querySelectorAll('.beeson-comment-badge').length`, 0, 'the badges after the removal of the slide');

  await front(b);
  await press(b, 'Mod+Z');
  await until(() => server.read() === before, 'the undo to reach index.html');
  assert.equal(await converge(server, [a, b]), before);
  await badge(a, 'Two', 'p', '1');
  await sees(a, THREADS, thread('On Paragraph: Second slide'));
  clean(a);
  clean(b);
});

const TWINS = TALK.replace('  <p>Second slide</p>\n', '  <p>Same</p>\n  <p>Same</p>\n').replace('  <p>First slide</p>\n', '  <p>Twin</p><p>Twin</p>\n');

test('a thread on the second of two equal elements stays on it, and the page of the thread removes the first, when another person removes the first, on lines of their own and on one line', { timeout: 300_000 }, async (t) => {
  const { server, pages: [a, b] } = await pair(t, ['Ann', 'Ben'], '', TWINS);
  for (const [heading, text, slide] of [['Two', 'Same', 2], ['One', 'Twin', 1]]) {
    const second = `.reveal .slides > section:nth-child(${slide}) > p:nth-of-type(2)`;
    await show(a, heading);
    await click(a, second);
    await comment(a, `On the second ${text}`);
    await converge(server, [a, b]);
    await until(() => b.evaluate(`!window.BeesonSession.presence().holderOf(document.querySelector('${second}'))`), 'the paragraph that Ann left to be free on the page of Ben');
    const twins = `[...document.querySelectorAll('.reveal .slides > section:nth-child(${slide}) > p')]`;
    await a.evaluate(`${twins}.forEach((p, i) => (p.twin = i))`);
    await show(b, heading);
    await clickText(b, `.reveal section.present > p`);
    await press(b, 'Escape');
    await b.evaluate(`window.BeesonEditor.exec('element.delete')`);
    await until(() => server.read().split(`<p>${text}</p>`).length === 2, `the removal of the first ${text} to reach index.html`);
    await converge(server, [a, b]);
    assert.deepEqual(await a.evaluate(`${twins}.map((p) => p.twin)`), [1], `the ${text} that the page of Ann keeps`);
    await openPane(a);
    await badge(a, heading, 'p', '1');
    await sees(a, `${THREADS}.filter((t) => t.texts[0] === 'On the second ${text}')`, [{ anchor: `On Paragraph: ${text}`, texts: [`On the second ${text}`] }]);
  }
  clean(a);
  clean(b);
});

test('the actions on a thread, the rights of its author, the resolved threads, a mention, a changed name, and a page that joins later or loads again', { timeout: 300_000 }, async (t) => {
  const { browser, server, pages: [a, b] } = await pair(t);
  await show(a, 'One');
  await click(a, '.reveal .slides > section:nth-child(1) p');
  await comment(a, 'The first comment');
  const id = await a.evaluate(`document.querySelector('${PANE} article').dataset.id`);
  const ARTICLE = `${PANE} article[data-id="${id}"]`;
  const first = (texts) => ({ anchor: 'On Paragraph: First slide', texts });
  await openPane(b);

  await t.test('a reply reaches the author, who alone can edit or delete the comment', async () => {
    await sees(b, THREADS, [first(['The first comment'])]);
    assert.equal(await b.evaluate(`!!document.querySelector('${ARTICLE} > .item:first-child .more')`), false, 'the menu of a comment of another person');
    assert.equal(await b.evaluate(`!!document.querySelector('${ARTICLE} .reply')`), false, 'the field Reply before a click on the thread');
    await click(b, `${ARTICLE} .text`);
    await click(b, `${ARTICLE} .reply textarea`);
    await type(b, 'A reply');
    await click(b, `${ARTICLE} .reply .actions .primary`);
    await sees(a, `document.querySelector('${ARTICLE} .replies')?.textContent ?? null`, '1 reply');
    await click(a, `${ARTICLE} .text`);
    await sees(a, THREADS, [first(['The first comment', 'A reply'])]);
    const refused = (route) => b.evaluate(`${C}.transport.post('comments/${id}/${route}', { token: ${C}.token, text: 'Taken over', mentions: [] }).then(() => 0, (e) => e.status)`);
    assert.equal(await refused('edit'), 403);
    assert.equal(await refused('delete'), 403);

    await front(a);
    await click(a, `${ARTICLE} > .item:first-child .more`);
    await menu(a, 'Edit');
    await a.waitFor(`document.activeElement?.matches('${ARTICLE} textarea') && document.activeElement.value === 'The first comment'`);
    await a.evaluate('document.activeElement.select()');
    await type(a, 'The first comment, edited');
    await click(a, `${ARTICLE} > .item:first-child .actions .primary`);
    await sees(b, THREADS, [first(['The first comment, edited', 'A reply'])]);
    assert.match(await b.evaluate(`document.querySelector('${ARTICLE} .item .time').textContent`), / \(edited\)$/);

    await front(b);
    const kept = async () => (await b.evaluate(KEPT))[0][1] === 1;
    await asksTwice(b, { label: 'Delete', open: () => click(b, `${ARTICLE} > .item ~ .item .more`), others: OTHERS, kept });
    await sees(a, THREADS, [first(['The first comment, edited'])]);
  });

  await t.test('a resolved thread is folded behind the count of the resolved ones, and Reopen brings it back', async () => {
    await front(a);
    await click(a, `${ARTICLE} .resolve`);
    await sees(b, THREADS, []);
    await sees(b, EMPTY, 'No open comments.');
    await badge(b, 'One', 'p', null);
    await sees(b, FOLD, ['1 resolved', 'false']);
    await click(b, `${PANE} .fold`);
    await sees(b, THREADS, [first(['The first comment, edited'])]);
    assert.match(await b.evaluate(`document.querySelector('${ARTICLE} .resolved-by').textContent`), /^Resolved by Ann, /);
    await click(b, `${ARTICLE} .text`);
    await click(b, `${ARTICLE} .text-button`);
    await sees(b, FOLD, null);
    await sees(b, THREADS, [first(['The first comment, edited'])]);
    await badge(a, 'One', 'p', '1');
  });

  await t.test('a mention reaches the person with a toast and a count, which a look at the thread clears', async () => {
    await toastTime(a, 3_600_000);
    await show(b, 'Two');
    await click(b, '.reveal section.present > p');
    await press(b, COMMENT_KEY);
    await b.waitFor(`document.activeElement?.matches('${PANE} .draft textarea')`);
    await typeKeys(b, 'Look, @An');
    await sees(b, `[...document.querySelectorAll('${PANE} .draft .people li')].map((li) => [li.children[1].textContent, li.getAttribute('aria-selected')])`, [['Ann', 'true']]);
    await press(b, 'Enter');
    await typeKeys(b, 'what do you think?');
    assert.equal(await b.evaluate('document.activeElement.value'), 'Look, @Ann what do you think?');
    await click(b, `${PANE} .draft .actions .primary`);
    await b.waitFor(`!document.querySelector('${PANE} .draft')`);
    const look = { anchor: 'On Paragraph: Second slide', texts: ['Look, @Ann what do you think?'] };

    await front(a);
    await sees(a, TOASTS, ['Ben mentioned you on slide 2']);
    await sees(a, COUNT, 'Comments, 1 unread');
    assert.equal(await a.evaluate(`document.querySelector('.beeson-session-comments .count').textContent`), '1');
    await sees(a, `[...document.querySelectorAll('${PANE} .mention')].map((m) => m.textContent)`, ['@Ann']);
    await badge(a, 'Two', 'p', '1*');

    await sees(a, THREADS, [first(['The first comment, edited']), look]);
    await front(b);
    await sees(b, THREADS, [first(['The first comment, edited']), look]);

    await front(a);
    await click(a, '.beeson-session-toast button');
    await toastTime(a, 6000);
    await sees(a, COUNT, 'Comments');
    await badge(a, 'Two', 'p', '1');
    assert.equal(await a.evaluate(`document.activeElement?.closest('article')?.querySelector('.text')?.textContent`), 'Look, @Ann what do you think?');
  });

  await t.test('a changed name is shown on the comments and the mentions of the person', async () => {
    await a.evaluate(`(async () => {
      const c = ${C};
      const answer = await c.transport.name(c.token, 'Annabel');
      localStorage.setItem('beeson-session-name', answer.name);
      c.setName(answer.name);
    })()`);
    await front(b);
    await sees(b, `[...document.querySelectorAll('${PANE} .item .who')].map((w) => w.textContent)`, ['Annabel', 'Ben']);
    await sees(b, `[...document.querySelectorAll('${PANE} .mention')].map((m) => m.textContent)`, ['@Annabel']);
  });

  await t.test('a page that joins later and a page that loads again show the threads, with what was read', async () => {
    const c = await open(browser, sessionUrl(server.edit), { name: 'Cy' });
    await openPane(c);
    await sees(c, THREADS, [first(['The first comment, edited']), { anchor: 'On Paragraph: Second slide', texts: ['Look, @Annabel what do you think?'] }]);
    await badge(c, 'One', 'p', '1*');
    await badge(c, 'Two', 'p', '1*');
    await sees(c, COUNT, 'Comments, unread threads');

    const count = await loads(a);
    await a.evaluate('location.reload()').catch(() => {});
    await until(async () => (await loads(a).catch(() => 0)) > count, 'the page to load again');
    await a.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
    await a.waitFor(ONLINE);
    await front(a);
    await badge(a, 'Two', 'p', '1');
    assert.equal(await a.evaluate(COUNT), 'Comments');
    await openPane(a);
    await sees(a, THREADS, [first(['The first comment, edited']), { anchor: 'On Paragraph: Second slide', texts: ['Look, @Annabel what do you think?'] }]);
    clean(c);
  });

  assert.equal(await converge(server, [a, b]), TALK);
  clean(a);
  clean(b, [/status of 403/]);
});

test('an own thread is deleted by the second button of the red entry, without a dialog, at 1440 and 390 px', { timeout: 300_000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t);
  const a = await open(browser, sessionUrl(server.edit), { name: 'Ann' });
  await show(a, 'One');
  await click(a, '.reveal .slides > section:nth-child(1) p');
  for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844, mobile: true }]) {
    await comment(a, 'To be deleted');
    await a.send('Emulation.setDeviceMetricsOverride', { deviceScaleFactor: 1, mobile: false, ...size });
    await a.send('Emulation.setTouchEmulationEnabled', { enabled: !!size.mobile });
    await openPane(a);
    await sees(a, `document.querySelectorAll('${PANE} article').length`, 1);
    await click(a, `${PANE} article .text`);
    await a.waitFor(`!!document.querySelector('${PANE} article .more')?.getClientRects().length`);
    await asksTwice(a, {
      label: 'Delete',
      touch: !!size.mobile,
      open: () => click(a, `${PANE} article .more`),
      others: OTHERS,
      kept: async () => (await a.evaluate(KEPT)).length === 1,
    });
    await sees(a, `[document.querySelectorAll('${PANE} article').length, document.querySelectorAll('dialog[open]').length]`, [0, 0]);
  }
  clean(a);
});

test('offline, the Comment command opens a draft, which is kept until the page is back online', { timeout: 300_000 }, async (t) => {
  const { server, pages: [a] } = await pair(t, ['Ann']);
  const { port } = server.edit;
  await show(a, 'One');
  await click(a, '.reveal .slides > section:nth-child(1) p');
  await comment(a, 'Before the stop');
  server.edit.child.kill('SIGKILL');
  await server.edit.exited;
  await a.waitFor(`/^Offline/.test(${STATE})`);
  await caretAtEnd(a, el(0, 'h2'));
  assert.deepEqual(await a.evaluate(`window.BeesonEditor.state('insert.comment')`), { id: 'insert.comment', label: 'Comment', enabled: true, checked: null });
  await press(a, COMMENT_KEY);
  await a.waitFor(`document.activeElement?.matches('${PANE} .draft textarea')`);
  await type(a, 'Written offline');
  await sees(a, `(() => { const b = document.querySelector('${PANE} .draft .actions .primary'); return [b.disabled, b.title, document.querySelector('${PANE} .draft textarea').value]; })()`, [true, OFFLINE, 'Written offline']);
  await sees(a, THREADS, [{ anchor: 'On Paragraph: First slide', texts: ['Before the stop'] }]);

  await server.start(['--port', String(port)]);
  await front(a);
  await a.evaluate(`${C}.tryNow()`);
  await a.waitFor(ONLINE);
  await sees(a, `document.querySelector('${PANE} .draft .actions .primary').disabled`, false);
  assert.equal(await a.evaluate(`document.querySelector('${PANE} .draft textarea').value`), 'Written offline');
  await click(a, `${PANE} .draft .actions .primary`);
  await a.waitFor(`!document.querySelector('${PANE} .draft')`);
  await sees(a, THREADS, [{ anchor: 'On Heading: One', texts: ['Written offline'] }, { anchor: 'On Paragraph: First slide', texts: ['Before the stop'] }]);
  assert.equal(await converge(server, [a]), TALK);
  clean(a, REFUSED);
});

const DRAFT = `(() => { const b = document.querySelector('${PANE} .draft .actions .primary'); return [b.disabled, b.title, document.querySelector('${PANE} .draft textarea').value]; })()`;

for (const [state, script, cut, back, why, ...refused] of [
  ['joining', `__net.rule('/.session/hello', 'hold');`, '', `__net.clear() && __net.release('/.session/hello')`, 'Comments can be sent once you have joined'],
  ['no-host', '', `__net.rule('/.session/', 'answer', { status: 502 }) && __net.drop('/.session/')`, `__net.clear() && (${C}.tryNow(), true)`, "Comments can be sent once the host's edit command runs", ...REFUSED],
  ['full', `__net.rule('/.session/hello', 'answer', { status: 503, body: '{"error":"the session is full"}' });`, '', `__net.clear() && (${C}.tryNow(), true)`, 'The session is full. Comments can be sent once you have joined', /status of 503 .*\/\.session\/hello/],
]) {
  test(`in the state ${state}, the Comment command opens a draft, whose send button says why it waits, and which is kept until the page is online`, { timeout: 300_000 }, async (t) => {
    const browser = await launch({ offline: false });
    t.after(() => browser.close());
    const server = await talk(t);
    const a = await open(browser, sessionUrl(server.edit), { name: 'Ann', script: `${NET}\n${script}`, wait: !script });
    if (cut) await a.evaluate(cut);
    await a.waitFor(state === 'full' ? `${C}.connection === 'offline' && ${C}.full` : `${C}.connection === ${JSON.stringify(state)}`);
    await show(a, 'One');
    await caretAtEnd(a, el(0, 'h2'));
    assert.deepEqual(await a.evaluate(`window.BeesonEditor.state('insert.comment')`), { id: 'insert.comment', label: 'Comment', enabled: true, checked: null });
    await press(a, COMMENT_KEY);
    await a.waitFor(`document.activeElement?.matches('${PANE} .draft textarea')`);
    await type(a, `Written while ${state}`);
    await sees(a, DRAFT, [true, why, `Written while ${state}`]);
    await a.evaluate(back);
    await a.waitFor(ONLINE);
    await sees(a, DRAFT, [false, '', `Written while ${state}`]);
    clean(a, refused);
  });
}

const SENDS = `[...document.querySelectorAll('${PANE} :is(.draft .actions .primary, article :is(.resolve, .more, .reply .actions .primary))')].map((b) => [b.getAttribute('aria-label') || b.textContent, b.disabled, b.title])`;

for (const from of ['online', 'offline']) {
  test(`once the session has ended ${from}, the Comment command is disabled, and the controls that send say that it has ended`, { timeout: 300_000 }, async (t) => {
    const { server, pages: [a] } = await pair(t, ['Ann'], `${NET}\n${ANSWERS}`);
    await show(a, 'One');
    await click(a, '.reveal .slides > section:nth-child(1) p');
    await comment(a, 'Before the end');
    await caretAtEnd(a, el(0, 'h2'));
    await press(a, COMMENT_KEY);
    await a.waitFor(`document.activeElement?.matches('${PANE} .draft textarea')`);
    await type(a, 'Not sent');
    await click(a, `${PANE} article .text`);
    if (from === 'offline') {
      server.edit.child.kill('SIGKILL');
      await server.edit.exited;
      await a.waitFor(`/^Offline/.test(${STATE})`);
      await sees(a, SENDS, [['Comment', true, OFFLINE], ['Resolve', true, OFFLINE], ['Thread actions', true, OFFLINE], ['Reply', true, OFFLINE]]);
    }
    await a.evaluate(`window.__before = window.__answers, window.__polls = __net.count('/.session/events'), ${C}.leave(), true`);
    await a.waitFor(`${C}.connection === 'ended'`);
    if (from === 'online') await a.waitFor(`window.__answers > window.__before`);
    assert.deepEqual(await a.evaluate(`window.BeesonEditor.state('insert.comment')`), { id: 'insert.comment', label: 'Comment', enabled: false, checked: null, why: ENDED });
    await sees(a, SENDS, [['Comment', true, ENDED], ['Resolve', true, ENDED], ['Thread actions', true, ENDED], ['Reply', true, ENDED]]);
    assert.deepEqual(await a.evaluate(`(() => { const b = document.querySelector('${ADD}'); return [b.disabled, b.title]; })()`), [true, ENDED]);
    assert.equal(await a.evaluate(`__net.count('/.session/events') - window.__polls`), 0, 'the page polled after it left');
    clean(a, from === 'offline' ? REFUSED : [/status of 404 .*\/\.session\/events\?/]);
  });
}

test('the panels of the inspector and the keys of the pane, text that looks like HTML, and a phone of 390 px', { timeout: 300_000 }, async (t) => {
  const { browser, server, pages: [a, b] } = await pair(t, ['<b>Ann</b>', 'Ben']);
  const RAW = '<img src=x onerror="window.__html = 1"><b>bold</b> & <script>window.__html = 2</script>';

  await t.test('Format, Steps, and Comments take their keys, and the tabs take the arrow keys', async () => {
    await front(a);
    assert.deepEqual(await a.evaluate(TABS), ['format', 'steps', 'comments', 'history']);
    await click(a, '.reveal .slides > section:nth-child(1)');
    for (const [n, tab] of [[4, 'Comments'], [1, 'Format'], [2, 'Steps'], [4, 'Comments'], [4, null]]) {
      await press(a, TAB_KEY(n));
      await sees(a, TAB, tab, `the tab after ${TAB_KEY(n)}`);
    }
    await press(a, TAB_KEY(1));
    await a.evaluate(`document.querySelector('#beeson-edit-tab-format').focus()`);
    for (const [key, tab] of [['ArrowRight', 'Steps'], ['ArrowRight', 'Comments'], ['ArrowLeft', 'Steps'], ['ArrowLeft', 'Format'], ['ArrowLeft', 'History'], ['ArrowRight', 'Format']]) {
      await press(a, key);
      await sees(a, `[${TAB}, document.activeElement.id]`, [tab, `beeson-edit-tab-${tab.toLowerCase()}`], `the tab after ${key}`);
    }
    await press(a, TAB_KEY(4));
    assert.equal(await a.evaluate(`window.BeesonEditor.state('view.comments').checked`), true, 'the command Comments checked');
  });

  await t.test('the text and the name of a person are shown as text', async () => {
    await show(a, 'One');
    await click(a, '.reveal .slides > section:nth-child(1) p');
    await comment(a, RAW);
    await openPane(b);
    await sees(b, THREADS, [{ anchor: 'On Paragraph: First slide', texts: [RAW] }]);
    assert.deepEqual(await b.evaluate(`({
      who: document.querySelector('${PANE} .item .who').textContent,
      elements: document.querySelectorAll('${PANE} :is(.text, .who, .avatar) *').length,
      html: window.__html ?? null,
    })`), { who: '<b>Ann</b>', elements: 0, html: null });
  });

  await t.test('the keys of the pane move between the threads, reply, resolve, and leave', async () => {
    await show(a, 'Two');
    await click(a, '.reveal .slides > section:nth-child(2) > p');
    await comment(a, 'The second thread');
    const ids = await a.evaluate(`[...document.querySelectorAll('${PANE} article')].map((n) => n.dataset.id)`);
    assert.equal(ids.length, 2);
    const at = `document.activeElement?.closest('article')?.dataset.id ?? null`;
    await a.evaluate(`document.querySelector('${PANE} article').focus()`);
    await press(a, 'J');
    await sees(a, `[${at}, Reveal.getIndices().h]`, [ids[1], 1]);
    await press(a, 'K');
    await sees(a, `[${at}, Reveal.getIndices().h]`, [ids[0], 0]);
    await press(a, 'R');
    await sees(a, `document.activeElement.matches('${PANE} article[data-id="${ids[0]}"] .reply textarea')`, true);
    await press(a, 'Escape');
    await sees(a, `document.activeElement.matches('${PANE} article[data-id="${ids[0]}"]')`, true);
    await press(a, 'U');
    await sees(a, `!!document.activeElement?.closest('${PANE}')`, false);
    await a.evaluate(`document.querySelector('${PANE} article[data-id="${ids[1]}"]').focus()`);
    await press(a, 'E');
    await sees(a, `[...document.querySelectorAll('${PANE} article')].map((n) => n.dataset.id)`, [ids[0]]);
  });

  await t.test('Comment Badges hides and shows the badges on the canvas', async () => {
    await show(a, 'One');
    await badge(a, 'One', 'p', '1');
    await click(a, '.reveal .slides > section:nth-child(1)');
    await press(a, 'Escape');
    await press(a, 'Shift+C');
    await sees(a, `document.querySelector('.beeson-comment-badges').hidden`, true);
    assert.equal(await a.evaluate(`window.BeesonEditor.state('view.commentBadges').checked`), false, 'the command Comment Badges checked');
    await press(a, 'Shift+C');
    await badge(a, 'One', 'p', '1');
  });

  await t.test('on a phone, the icon of the unread comments, the pane, and a badge take a tap, with 32 px or more', async () => {
    const c = await open(browser, sessionUrl(server.edit), { name: 'Cy', width: 390, height: 844, mobile: true });
    await front(c);
    assert.deepEqual(await c.evaluate(`(() => {
      const b = document.querySelector('.beeson-session-unread');
      const r = b.getBoundingClientRect();
      return { inside: r.left >= 0 && r.right <= innerWidth, hit: b.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)) };
    })()`), { inside: true, hit: true });
    await sees(c, HITS('.beeson-session-unread'), []);
    await sees(c, `(() => {
      const b = document.querySelector('.beeson-session-unread');
      const r = b.querySelector('.beeson-comment-mark.unread .bubble').getBoundingClientRect();
      const o = b.getBoundingClientRect();
      return [b.getAttribute('aria-label'), r.width > 0 && r.width < 24 && r.left >= o.left && r.right <= o.right && r.right <= innerWidth];
    })()`, ['Comments, unread threads', true]);
    await touch(c, '.beeson-session-unread');
    await sees(c, TAB, 'Comments');
    await sees(c, `document.querySelector('.beeson-session-unread').checkVisibility({ visibilityProperty: true })`, false);
    await show(c, 'One');
    await sees(c, `${badgeOf(el(0, 'p'))}`, '1*');
    await sees(c, HITS('.beeson-comment-badge'), []);
    await touch(c, '.beeson-comment-badge');
    await sees(c, TAB, 'Comments');
    await sees(c, `document.activeElement?.closest('article')?.querySelector('.text')?.textContent`, RAW);
    await sees(c, HITS(`.beeson-edit-inspector .tabs button, ${PANE} :is(button, textarea)`), []);
    await touch(c, `${PANE} article .reply textarea`);
    await type(c, 'From a phone');
    await sees(c, HITS(`${PANE} :is(button, textarea)`), []);
    await touch(c, `${PANE} article .reply .actions .primary`);
    await sees(a, `document.querySelector('${PANE} article .replies')?.textContent ?? null`, '1 reply');
    await click(a, `${PANE} article .text`);
    await sees(a, THREADS, [{ anchor: 'On Paragraph: First slide', texts: [RAW, 'From a phone'] }]);
    await touch(c, '.beeson-edit-bottom .dock.right');
    await sees(c, TAB, null);
    clean(c);
  });

  assert.equal(await converge(server, [a, b]), TALK);
  clean(a);
  clean(b);
});

test('the comment icon is the same in the selector of the right pane, in the status bar, on the slide, in the filmstrip, and in the Insert menu, and the other parts stay in place when comments arrive', { timeout: 300_000 }, async (t) => {
  const { pages: [a, b] } = await pair(t);
  const PARTS = `[...document.querySelectorAll('.beeson-edit-titlebar button, .beeson-edit-bottom > :not(.gap, .beeson-session-unread), .beeson-edit-nav, .beeson-edit-canvas')].filter((n) => n.getClientRects().length).map((n) => { const r = n.getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; })`;
  await closePane(b);
  const before = await b.evaluate(PARTS);
  await show(a, 'One');
  await click(a, '.reveal .slides > section:nth-child(1) p');
  await comment(a, 'The first thread, @Ben');
  await badge(b, 'One', 'p', '1*');
  await sees(b, `document.querySelector('.beeson-session-comments .beeson-comment-mark').classList.contains('unread')`, true);
  assert.equal(await b.evaluate(`document.querySelector('.beeson-session-unread').checkVisibility({ visibilityProperty: true })`), true);
  assert.deepEqual(await b.evaluate(PARTS), before);
  await b.evaluate(`document.querySelector('.beeson-edit-top button.insert').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))`);
  const shapes = await b.evaluate(`['.beeson-session-comments', '.beeson-session-unread', '.beeson-comment-badge', '.beeson-edit-nav .row'].map((q) => document.querySelector(q + ' .bubble').getAttribute('d'))
    .concat([...document.querySelectorAll('.beeson-edit-menu .item')].find((i) => i.querySelector('.label').textContent === 'Comment').querySelector('path').getAttribute('d'))`);
  assert.equal(shapes.length, 5);
  assert.equal(new Set(shapes).size, 1, shapes.join('\n'));
  clean(a);
  clean(b);
});

test('a badge, its label, and the count of its slide in the navigator read the number of open threads', { timeout: 300_000 }, async (t) => {
  const { pages: [a, b] } = await pair(t);
  await show(a, 'One');
  await click(a, '.reveal .slides > section:nth-child(1) p');
  await comment(a, 'The first thread');
  await click(a, '.reveal .slides > section:nth-child(1) p');
  await comment(a, 'The second thread');
  await badge(b, 'One', 'p', '2*');
  await sees(b, `[document.querySelector('.beeson-comment-badge').getAttribute('aria-label'), document.querySelector('.beeson-edit-nav .row:nth-of-type(1) .beeson-comment-mark')?.textContent ?? null]`, ['2 threads, unread', '2']);
  clean(a);
  clean(b);
});
