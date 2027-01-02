import assert from 'node:assert/strict';
import { test } from 'node:test';
import { launch } from '../../scripts/chrome.mjs';
import { openTalk, rig } from './helpers/history.mjs';

const CLOCK = `document.querySelector('.beeson-session-clock')`;
const LOGO = `document.querySelector('.beeson-session-github')`;
const BADGE = `document.querySelector('.beeson-comment-badge')`;
const SELECTED = `[document.querySelector('.beeson-edit-inspector > h2').textContent, ...[...document.querySelectorAll('.beeson-edit-inspector .tabs button')].filter((e) => e.getClientRects().length).map((e) => e.id.replace('beeson-edit-tab-', '') || e.getAttribute('aria-label'))]`;
const COMMENT = `(async () => {
  const c = window.BeesonSession.client();
  const start = c.base.text.indexOf('<section');
  await c.transport.post('comments', { token: c.token, anchor: null, slide: { start, end: c.base.text.indexOf('>', start) + 1 }, base: c.base.v, text: 'On one', mentions: [] });
})()`;
const PLACES = `Object.fromEntries(given[0].map((q) => [q, [...document.querySelectorAll(q)].filter((e) => e.getClientRects().length).map((e) => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map((v) => Math.round(v * 10) / 10).join(' '); })]))`;

test('the clock in the selector of the right pane opens History, without a cloud in the title bar', { timeout: 180_000 }, async (t) => {
  const talk = await rig(t);
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  for (const [width, height, mobile] of [[1280, 800, false], [390, 844, true]]) {
    const { page, run, until } = await openTalk(browser, talk, { width, height, mobile });
    await until(`!!${CLOCK} && !!document.querySelector('.beeson-session-comments')`);
    if (!mobile) await run(COMMENT);
    await until(`!!${BADGE}`);
    assert.equal(await run(`!!document.querySelector('.beeson-session-state')`), false, 'the cloud is still in the title bar');
    const TITLE_BAR = ['.beeson-edit-titlebar button', '.beeson-edit-bottom button', ...(mobile ? [] : ['.beeson-edit-nav'])];
    const before = await run(PLACES, TITLE_BAR);
    await run(`${CLOCK}.click()`);
    await until(`!document.querySelector('.panel.history').hidden && !!${LOGO}`);
    assert.deepEqual(await run(SELECTED), ['History', 'format', 'steps', 'comments', 'history', 'GitHub']);
    assert.equal(await run(`${CLOCK}.getAttribute('aria-selected')`), 'true');
    assert.equal(await run(`(() => { const r = ${BADGE}.getBoundingClientRect(); return !!document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2).closest('.beeson-edit-inspector'); })()`), false, `the badge of the comment and the panel at ${width} px`);
    assert.deepEqual(await run(PLACES, TITLE_BAR), before, `a part of the page was moved at ${width} px`);
    assert.equal(await run(`(() => { const c = ${CLOCK}.getBoundingClientRect(), l = ${LOGO}.getBoundingClientRect(); return l.left > c.right && l.top === c.top; })()`), true, 'the GitHub logo is not on the row of the selector');
    await run(`document.querySelector('.beeson-session-comments').click()`);
    await until(`!document.querySelector('.panel.comments').hidden`);
    assert.deepEqual(await run(SELECTED), ['Comments', 'format', 'steps', 'comments', 'history', 'Comment']);
    await run(`${CLOCK}.click()`);
    await run(`window.BeesonSession.client().app.commands.run('shell.format')`);
    await until(`!document.querySelector('.panel.format').hidden`);
    assert.deepEqual(await run(SELECTED), ['Format', 'format', 'steps', 'comments', 'history']);
    await run(`${CLOCK}.click()`);
    await until(`!document.querySelector('.panel.history').hidden`);
    await run(`document.querySelector('.beeson-edit-bottom .dock.right').click()`);
    await until(`document.querySelector('.panel.history').hidden`);
    assert.deepEqual(page.errors, []);
    await page.close();
  }
});
