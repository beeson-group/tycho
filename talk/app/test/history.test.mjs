import assert from 'node:assert/strict';
import { test } from 'node:test';
import { launch } from '../../scripts/chrome.mjs';
import { openTalk, rig } from './helpers/history.mjs';

const CLOCK = `document.querySelector('.beeson-session-clock')`;
const LOGO = `document.querySelector('.beeson-session-github')`;
const BADGE = `document.querySelector('.beeson-comment-badge')`;
const COMMENT = `(async () => {
  const c = window.BeesonSession.client();
  const start = c.base.text.indexOf('<section');
  await c.transport.post('comments', { token: c.token, anchor: null, slide: { start, end: c.base.text.indexOf('>', start) + 1 }, base: c.base.v, text: 'On one', mentions: [] });
})()`;
const PLACES = `Object.fromEntries(given[0].map((q) => [q, [...document.querySelectorAll(q)].filter((e) => e.getClientRects().length).map((e) => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map((v) => Math.round(v * 10) / 10).join(' '); })]))`;

test('the clock beside the speech bubble opens History in the right column, without tabs and without a cloud', { timeout: 180_000 }, async (t) => {
  const talk = await rig(t);
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  for (const [width, height, mobile] of [[1280, 800, false], [390, 844, true]]) {
    const { page, run, until } = await openTalk(browser, talk, { width, height, mobile });
    await until(`!!${CLOCK} && !!document.querySelector('.beeson-session-comments')`);
    if (!mobile) await run(COMMENT);
    await until(`!!${BADGE}`);
    assert.equal(await run(`!!document.querySelector('.beeson-session-state')`), false, 'the cloud is still in the title bar');
    assert.equal(await run(`${CLOCK}.nextElementSibling === document.querySelector('.beeson-session-comments')`), true, 'the clock is not beside the speech bubble');
    const TITLE_BAR = ['.beeson-edit-titlebar button', '.beeson-edit-bottom button', '.beeson-edit-nav'];
    const before = await run(PLACES, TITLE_BAR);
    await run(`${CLOCK}.click()`);
    await until(`!document.querySelector('.panel.history').hidden && !!${LOGO}`);
    assert.deepEqual(await run(`[...document.querySelectorAll('.beeson-edit-inspector :is(.tabs button, .title h2)')].filter((e) => e.getClientRects().length).map((e) => e.textContent)`), ['History']);
    assert.equal(await run(`${CLOCK}.getAttribute('aria-pressed')`), 'true');
    assert.equal(await run(`(() => { const r = ${BADGE}.getBoundingClientRect(); return !!document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2).closest('.beeson-edit-inspector'); })()`), mobile, `the badge of the comment and the panel at ${width} px`);
    assert.deepEqual(await run(PLACES, TITLE_BAR), before, `a part of the page was moved at ${width} px`);
    assert.equal(await run(`(() => { const t = document.querySelector('.title:has(.beeson-session-github) .close').getBoundingClientRect(), l = ${LOGO}.getBoundingClientRect(); return l.right <= t.left && t.left - l.right < 16; })()`), true, 'the GitHub logo is not beside the Close button of the title');
    await run(`document.querySelector('.beeson-session-comments').click()`);
    await until(`!document.querySelector('.panel.comments').hidden`);
    assert.deepEqual(await run(`[...document.querySelectorAll('.beeson-edit-inspector :is(.tabs button, .title h2)')].filter((e) => e.getClientRects().length).map((e) => e.textContent)`), ['Comments']);
    await run(`${CLOCK}.click()`);
    await run(`window.BeesonSession.client().app.commands.run('shell.format')`);
    await until(`!document.querySelector('.panel.format').hidden`);
    assert.deepEqual(await run(`[...document.querySelectorAll('.beeson-edit-inspector :is(.tabs button, .title h2)')].filter((e) => e.getClientRects().length).map((e) => e.textContent)`), ['Format', 'Steps']);
    await run(`${CLOCK}.click()`);
    await until(`!document.querySelector('.panel.history').hidden`);
    await run(`${CLOCK}.click()`);
    await until(`document.querySelector('.panel.history').hidden`);
    assert.deepEqual(page.errors, []);
    await page.close();
  }
});
