import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { GLYPHS, ICON_GRID, OCTICONS } from '../../../web/src/runtime/icons.ts';
import { launch } from '../../scripts/chrome.mjs';
import { BOT_EMAIL, BOT_NAME } from '../server/git.ts';
import { click, contrast, GROUND, INK } from '../../test/helpers/editor.mjs';
import { MOVED, recordToasts, SLOW_PAGE, WATCH_PLACES } from '../../test/helpers/history.mjs';
import { callIn } from '../../test/helpers/apply.mjs';
import { asksTwice } from '../../test/helpers/second-click.mjs';
import { call, deckWith, gitAs, openTalk, rig, slide, SLIDES } from './helpers/history.mjs';

let browser;
before(async () => (browser = await launch({ offline: false })));
after(() => browser.close());

const TIME = { timeout: 180_000 };
const Q = (q) => `document.querySelector('${q}')`;
const GO = '.beeson-session-history button.go';
const LINE = '.beeson-session-history .line';
const MESSAGE = '.beeson-session-history input.message';
const VIEW = '.beeson-session-compare:not([hidden])';
const FRAMES = `[...document.querySelectorAll('${VIEW} iframe')].map((f) => f.contentDocument)`;
const TEXT = 'window.BeesonSession.client().snapshot().mine';
const FINDERS = `
  window.actionOf = (label) => [...document.querySelectorAll('${VIEW} button')].find((b) => (b.textContent || b.getAttribute('aria-label')) === label);
  window.versionOf = (heading) => [...document.querySelectorAll('${VIEW} .side')].find((e) => e.querySelector('.label strong').textContent === heading);
  window.pointOf = (text) => [...document.querySelectorAll('.beeson-session-history .point')].find((e) => e.textContent.includes(text));
  window.itemOf = (label) => [...document.querySelectorAll('.beeson-edit-menu .item')].find((e) => e.querySelector('.label')?.textContent === label);
  window.placesOf = (parts) => JSON.stringify(parts.map((q) => { const r = (q.localName ? q : document.querySelector(q)).getBoundingClientRect(); return [q, r.left, r.top, r.width, r.height].join(' '); }));
`;
const PLACES = 'placesOf(given[0])';
const SHELL = ['.beeson-edit-titlebar', '.beeson-edit-top', '.beeson-edit-canvas', '.beeson-edit-nav', '.panel.history', '.beeson-session-github', '.beeson-edit-bottom'];
const BOX = [...SHELL, MESSAGE, GO, LINE, '.beeson-session-history .scroll'];
const BACK = `window.dispatchEvent(new Event('focus'))`;
const CHANGES = `[...document.querySelectorAll('.beeson-session-history .change')].map((e) => [e.querySelector('.name').textContent, e.querySelector('.what')?.textContent ?? null, e.querySelector('.kind').textContent])`;
const STATE = `${Q(GO)}?.textContent === given[0] && ${Q(LINE)}.textContent === given[1] && (given[2] === null || ${Q(MESSAGE)}.placeholder === given[2])`;

async function key(at, name, code, text) {
  for (const type of [text ? 'keyDown' : 'rawKeyDown', 'keyUp']) await at.page.send('Input.dispatchKeyEvent', { type, key: name, code: name, windowsVirtualKeyCode: code, ...(text && type === 'keyDown' ? { text } : {}) });
}

async function opened(talk, options) {
  const at = await openTalk(browser, talk, { script: FINDERS, ...options });
  at.shows = (label, line = '', message = null, timeout = 15_000) => at.until(STATE, timeout, label, line, message);
  await at.page.evaluate(`(() => { window.asked = []; window.answer = true; window.confirm = (text) => (asked.push(text), answer); })()`);
  await at.until(`!!${Q('.beeson-session-clock')}`);
  await at.run(`${Q('.beeson-session-clock')}.click()`);
  await at.until(`!!${Q(GO)}`);
  return at;
}

const edit = (talk, from, to) => writeFileSync(talk.file, talk.read().replace(from, to));
const settled = async (at, text) => at.until(`${TEXT}.includes(given[0])`, 15_000, text);

const BOTH = `JSON.stringify(${FRAMES}.map((d) => d?.querySelector('section.present p')?.textContent)) === JSON.stringify(given[0])`;
const KINDS = `[...document.querySelectorAll('.beeson-session-history .change .kind')].map((e) => (e.querySelector('svg') ? 'check' : e.textContent))`;
const PICKS = `[...document.querySelectorAll('${VIEW} .side')].map((e) => [e.querySelector('.label strong').textContent, e.querySelector('button').getAttribute('aria-pressed') === 'true', getComputedStyle(e.querySelector('.box')).outlineStyle !== 'none', getComputedStyle(e).opacity])`;
const FREE = [['GitHub', false, false, '1'], ['Mine', false, false, '1']];
const ON_GITHUB = [['GitHub', true, true, '1'], ['Mine', false, false, '0.5']];
const ON_MINE = [['GitHub', false, false, '0.5'], ['Mine', true, true, '1']];

async function tap(at, part) {
  const { x, y } = await at.run(`(() => { const r = ${part}.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  const frame = await at.page.evaluate(`(() => { const r = document.querySelector('iframe').getBoundingClientRect(); return { x: r.left, y: r.top }; })()`);
  const point = { x: x + frame.x, y: y + frame.y };
  if (!(await at.page.evaluate(`matchMedia('(pointer: coarse)').matches`))) return click(at.page, point);
  await at.page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
  await at.page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

async function restoreAll(at, still = false) {
  const places = await at.run(PLACES, [...SHELL, ...[' .info', ' .actions button', ' .actions [aria-haspopup]', ' .close', ' .side', ' .side:last-child'].map((q) => VIEW + q)]);
  await tap(at, `actionOf('Restore All Slides')`);
  await at.until(`!!itemOf('Restore All Slides')`);
  assert.deepEqual(await at.run(`[document.querySelectorAll('.beeson-edit-menu .item').length, !!document.querySelector('.beeson-edit-menu .danger')]`), [1, false]);
  if (still) assert.equal(await at.run(PLACES, [...SHELL, ...[' .info', ' .actions button', ' .actions [aria-haspopup]', ' .close', ' .side', ' .side:last-child'].map((q) => VIEW + q)]), places, 'a part was moved by the menu');
  await tap(at, `itemOf('Restore All Slides')`);
}

async function conflicted(t, { mine = [3], other = [3] } = {}) {
  const talk = await rig(t);
  await talk.invite('Ben');
  talk.peerCommit('Ben', 'Edits of Ben', (s) => other.reduce((x, n) => x.replace(`The text of slide ${n}<`, `GitHub text ${n}<`), s));
  for (const n of mine) edit(talk, slide(n), slide(n, undefined, `Current text ${n}`));
  return talk;
}

const stopped = async (talk) => assert.equal((await talk.api('git/commit', { message: 'Mine', sync: true })).data.pull.status, 'conflict');
const subjects = (talk, n) => gitAs('Pia', talk.remote, ['log', '--first-parent', `-${n}`, '--format=%s', 'main']).split('\n');

test('one button has the names Commit and Sync, Sync, Resolve, and Tag Version, and no other part is moved', TIME, async (t) => {
  const talk = await rig(t);
  await talk.invite('Ben');
  const at = await opened(talk);
  await at.shows('Commit and Sync', '', 'No changes');
  assert.deepEqual(await at.run(`[${Q(GO)}.disabled, ${Q(MESSAGE)}.disabled]`), [true, true]);
  await at.until(`!!${Q('.beeson-session-history .timeline h3')}`);
  const places = await at.run(PLACES, [...BOX, '.beeson-session-history .timeline h3']);
  const shell = await at.run(PLACES, SHELL);
  const line = await at.run(PLACES, [LINE]);

  talk.peerCommit('Ben', 'Edits of Ben', (s) => s.replace('The text of slide 9', 'Text of Ben'));
  await at.run(`${Q('.beeson-session-clock')}.click(); ${Q('.beeson-session-clock')}.click()`);
  await at.shows('Sync', '', 'No changes');
  assert.equal(await at.run(PLACES, [...BOX, '.beeson-session-history .timeline h3']), places, 'a part was moved by the name Sync');
  await at.run(`${Q(GO)}.click()`);
  await settled(at, 'Text of Ben');
  await at.until(`!${Q(GO)}.hasAttribute('aria-busy')`);
  await at.shows('Commit and Sync', '', 'No changes');
  assert.equal(await at.run(PLACES, [...BOX, '.beeson-session-history .timeline h3']), places);

  await at.page.send('Network.enable');
  await at.page.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await at.shows('Sync', 'Offline', null, 60_000);
  await at.page.evaluate('performance.clearResourceTimings()');
  await at.run(`${Q('.beeson-session-clock')}.click(); ${Q('.beeson-session-clock')}.click()`);
  await at.page.waitFor(`performance.getEntriesByType('resource').some((e) => e.name.includes('/git/status'))`);
  await at.shows('Sync', 'Offline');
  assert.equal(await at.run(PLACES, [...BOX, '.beeson-session-history .timeline h3']), places, 'a part was moved by the line Offline');
  edit(talk, 'The text of slide 11', 'Text 11');
  await at.page.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await at.shows('Commit and Sync', '', 'Slide 11', 60_000);
  assert.deepEqual(await at.run(CHANGES), [['Slide 11', 'Outlook', 'M']]);

  for (const file of ['notes.txt', 'tex.js']) writeFileSync(join(talk.dir, file), 'a\n');
  appendFileSync(join(talk.dir, 'project.json'), '\n');
  edit(talk, slide(3), slide(3, 'Another Orbit'));
  await at.shows('Commit and Sync', '', 'Slides 3 and 11');
  await at.run(`${Q('.beeson-session-clock')}.click(); ${Q('.beeson-session-clock')}.click()`);
  await at.until(`document.querySelectorAll('.beeson-session-history .change').length === 3`);
  assert.deepEqual(await at.run(CHANGES), [['Slide 3', 'Another Orbit', 'M'], ['Slide 11', 'Outlook', 'M'], ['notes.txt', null, 'A']]);
  await at.until(`[...document.querySelectorAll('.beeson-session-history .change .pic')].every((p) => !!p.shadowRoot?.querySelector('section, .beeson-picture'))`);
  assert.equal(await at.run(PLACES, SHELL), shell, 'a part of the shell was moved by the list of changes');
  talk.peerCommit('Ben', 'Twice', (s) => s.replace('The text of slide 3', 'GitHub text 3'));
  assert.equal(await at.run(`(() => { const b = ${Q(GO)}; b.click(); return b.getAttribute('aria-busy'); })()`), 'true');
  await at.shows('Resolve', '1 conflict', 'Merge origin/main into main');
  await at.until(`!${Q(GO)}.hasAttribute('aria-busy')`);
  assert.deepEqual(await at.run(CHANGES), [['Slide 3', 'Another Orbit', 'C']]);
  assert.equal((await at.run(PLACES, [LINE])).split(' ').at(-1), line.split(' ').at(-1), 'the line has another height');
  assert.equal(gitAs('Pia', talk.dir, ['log', '-1', '--format=%s']), 'Slides 3 and 11');
  assert.equal(await at.run(PLACES, SHELL), shell);
  assert.equal(gitAs('Pia', talk.remote, ['branch', '--format=%(refname:short)']), 'main', 'a branch was made on GitHub');
  await at.page.close();
});

test('a click with which a person comes back to the window opens the slide also when a changed file is listed before the release', TIME, async (t) => {
  const talk = await rig(t);
  const at = await opened(talk);
  await at.shows('Commit and Sync', '', 'No changes');
  edit(talk, 'The text of slide 11', 'Text 11');
  await at.shows('Commit and Sync', '', 'Slide 11');
  const [left, top] = await at.page.evaluate(`(() => { const r = document.querySelector('iframe').getBoundingClientRect(); return [r.x, r.y]; })()`);
  const [x, y] = await at.run(`(() => { const r = document.querySelector('button.change .text').getBoundingClientRect(); return [r.x + 10, r.y + r.height / 2]; })()`);
  const button = (type) => at.page.send('Input.dispatchMouseEvent', { type, x: left + x, y: top + y, button: 'left', clickCount: 1 });
  writeFileSync(join(talk.dir, 'notes.txt'), 'a\n');
  await button('mousePressed');
  await at.run(BACK);
  await at.until(`document.querySelectorAll('.beeson-session-history .change').length === 2`);
  await button('mouseReleased');
  await at.until(`document.querySelector('.reveal .slides > section.present').textContent.includes('Text 11')`, 5_000);
  await at.page.close();
});

test('a picture that was not drawn before History is closed is drawn when History is opened again', TIME, async (t) => {
  const talk = await rig(t);
  const at = await opened(talk);
  await at.shows('Commit and Sync', '', 'No changes');
  await at.run(`new MutationObserver((_, seen) => {
    const pic = document.querySelector('.beeson-session-history .change .pic');
    if (!pic) return;
    seen.disconnect();
    window.drawnAtClose = !!pic.shadowRoot;
    ${Q('.beeson-session-clock')}.click();
  }).observe(${Q('.beeson-session-history')}, { childList: true, subtree: true })`);
  edit(talk, 'The text of slide 11', 'Text 11');
  await at.until('window.drawnAtClose !== undefined');
  assert.equal(await at.run('drawnAtClose'), false);
  await at.run(`${Q('.beeson-session-clock')}.click()`);
  await at.shows('Commit and Sync', '', 'Slide 11');
  await at.until(`!!${Q('.beeson-session-history .change .pic')}.shadowRoot?.querySelector('section, .beeson-picture')`);
  await at.page.close();
});

test('without a repository, Tag Version adds a mark with the message made from the changed slides', TIME, async (t) => {
  const talk = await rig(t, { connected: false });
  const at = await opened(talk);
  await at.shows('Tag Version', '', 'No changes');
  const places = await at.run(PLACES, [...SHELL, MESSAGE, GO]);
  edit(talk, 'The text of slide 3', 'Another text');
  await at.shows('Tag Version', '', 'Slide 3');
  await at.run(`${Q(GO)}.click()`);
  await at.until(`!!pointOf('Slide 3')?.matches('.marked')`);
  await at.shows('Tag Version', '', 'No changes');
  await at.until(`!${Q(GO)}.hasAttribute('aria-busy')`);
  assert.equal(await at.run(PLACES, [...SHELL, MESSAGE, GO]), places);
  edit(talk, 'The text of slide 4', 'One more text');
  await at.shows('Tag Version', '', 'Slide 4');
  await at.run(`${Q(MESSAGE)}.focus()`);
  await at.page.send('Input.insertText', { text: 'For the rehearsal' });
  await key(at, 'Enter', 13, '\r');
  await at.until(`!!pointOf('For the rehearsal')?.matches('.marked')`);
  await at.until(`!${Q(GO)}.hasAttribute('aria-busy')`);
  assert.equal(await at.run(`${Q(MESSAGE)}.value`), '');
  assert.deepEqual(at.page.errors, []);
  await at.page.close();
});

const day = (days, hours, minutes) => {
  const d = new Date();
  d.setDate(d.getDate() - days);
  d.setHours(hours, minutes, 0, 0);
  return d;
};

test('commits and versions are on one rail by day, automatic versions are folded, and an arrow marks a commit not pushed', TIME, async (t) => {
  const v = (id, d, name) => ({ id, time: d.getTime(), name });
  const talk = await rig(t, { versions: [v('a1', day(2, 9, 15)), v('a2', day(2, 10, 5)), v('a3', day(2, 13, 30)), v('b0', day(1, 9, 0), 'Tagged'), v('b1', day(1, 14, 20)), v('b2', day(1, 17, 47))] });
  await talk.invite('Ben');
  talk.peerCommit('Ben', 'Shorter introduction\n\nSlides-Agent: claude', (s) => s.replace('The text of slide 2', 'Short'), day(1, 9, 30).toISOString());
  await talk.api('git/pull', {});
  edit(talk, 'The text of slide 5', 'Text 5');
  const at = await opened(talk);
  await settled(at, 'Text 5');
  gitAs('Pia', talk.dir, ['commit', '-qam', 'Rehearsal with the group'], day(1, 18, 18).toISOString());
  await at.run(`${Q('.beeson-session-clock')}.click(); ${Q('.beeson-session-clock')}.click()`);
  await at.until(`!!pointOf('Rehearsal') && !${Q('.beeson-session-history .change')}`);
  const ROWS = `[...document.querySelectorAll('.beeson-session-history .timeline > *')].map((e) => e.matches('h3') ? '# ' + e.textContent : [...e.querySelectorAll('.what, .sub, .right')].map((x) => x.textContent || (x.querySelector('svg') ? '^' : '')).filter(Boolean).join(' | '))`;
  const rows = await at.run(ROWS);
  const from = rows.indexOf('# Yesterday');
  assert.deepEqual(rows.slice(from, from + 5), ['# Yesterday', 'Rehearsal with the group | 6:18 PM | ^', '2 versions | 2:20 to 5:47 PM', 'Shorter introduction | 9:30 AM', 'Tagged | 9:00 AM']);
  assert.equal(rows.at(-1), '3 versions | 9:15 AM to 1:30 PM');
  assert.equal(await at.run(`pointOf('Shorter').querySelector('.beeson-agent-logo .beeson-agent-glyph').dataset.logo`), 'claude-color');
  assert.equal(await at.run(`!!pointOf('Shorter').querySelector('.owner')`), true);
  assert.deepEqual(await at.run(`(() => { const r = pointOf('Rehearsal').querySelector('.beeson-session-disc').getBoundingClientRect(); return [r.width, r.height]; })()`), [16, 16]);
  const fold = `pointOf('2:20 to 5:47')`;
  const places = await at.run(PLACES, BOX);
  const row = `JSON.stringify((() => { const r = ${fold}.getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; })())`;
  const foldPlace = await at.run(row);
  await at.run(`${fold}.focus(); ${fold}.click()`);
  await at.until(`${fold}.getAttribute('aria-expanded') === 'true'`);
  assert.equal((await at.run(ROWS)).length, rows.length + 2);
  assert.equal(await at.run(PLACES, BOX), places, 'a part was moved by an open fold');
  assert.equal(await at.run(row), foldPlace, 'the row itself was moved');
  assert.equal(await at.run(`document.activeElement === ${fold}`), true, 'the focus was lost');
  await at.run(`${fold}.click()`);
  assert.deepEqual(await at.run(ROWS), rows);
  const commit = `placesOf([...pointOf('Rehearsal').querySelectorAll('.mark, .what, .sub')])`;
  const placed = await at.run(commit);
  await at.run(`${Q(GO)}.click()`);
  await at.until(`!!pointOf('Rehearsal') && !pointOf('Rehearsal').querySelector('.right svg')`);
  assert.equal(await at.run(commit), placed, 'the row of a commit was moved when its arrow was removed');
  gitAs('Pia', talk.dir, ['commit', '-q', '--allow-empty', '-m', 'Automatic backup', `--author=${BOT_NAME} <${BOT_EMAIL}>`], day(1, 18, 30).toISOString());
  await at.run(`${Q('.beeson-session-clock')}.click(); ${Q('.beeson-session-clock')}.click()`);
  await at.until(`!!pointOf('6:30 PM')`);
  await at.run(`pointOf('6:30 PM').click()`);
  await at.until(`!!${Q('.beeson-session-history .point.version[data-key^="commit:"]')}`);
  assert.equal(await at.run(`!!${Q('.beeson-session-history .point.version[data-key^="commit:"] .right [aria-label="Not pushed"]')}`), true, 'the automatic commit has no arrow');
  assert.deepEqual(at.page.errors, []);
  await at.page.close();
});

for (const [where, size] of [['at desktop width', {}], ['on a phone', { width: 390, height: 844, mobile: true }]]) {
  for (const [first, last] of [['the versions', 'the commits'], ['the commits', 'the versions']]) {
    test(`${where}, no row of the panel is moved when ${first} arrive before ${last}`, TIME, async (t) => {
      const v = (id, d, name) => ({ id, time: d.getTime(), name });
      const talk = await rig(t, { versions: [v('a1', day(2, 9, 15)), v('b0', day(1, 9, 0), 'Tagged')] });
      const ben = await talk.invite('Ben');
      edit(talk, 'The text of slide 5', 'Text 5');
      writeFileSync(join(talk.dir, 'notes.txt'), 'a\n');
      const at = await openTalk(browser, talk, { script: SLOW_PAGE, ...size });
      await settled(at, 'Text 5');
      await at.until(`!!${Q('.beeson-session-clock')}`);
      const pages = { 'the versions': [at.run, '/.session/history?'], 'the commits': [(code) => at.page.evaluate(code), '/git/'] };
      for (const [run, part] of Object.values(pages)) await run(`window.holdAnswer('${part}')`);
      const release = async (name) => {
        const [run, part] = pages[name];
        await run(`window.releaseAnswer('${part}')`);
        await at.run(`new Promise((done) => setTimeout(() => done(true), 700))`);
      };
      await at.run(WATCH_PLACES);
      await at.run(`${Q('.beeson-session-clock')}.click()`);
      await release(first);
      const hello = new URL('.session/hello', await at.run('location.href')).pathname;
      assert.equal((await call(talk.app.url, hello, { method: 'POST', cookie: ben, body: { name: 'Ben' } })).status, 200);
      await at.until(`window.BeesonSession.client().known.some((k) => k.name === 'Ben')`);
      await release(last);
      await at.until(`document.querySelectorAll('.beeson-session-history .change').length === 2 && ['commit:', 'version:', 'fold:'].every((kind) => !!document.querySelector('.beeson-session-history [data-key^="' + kind + '"]'))`);
      await at.run(`new Promise((done) => setTimeout(() => done(true), 700))`);
      assert.deepEqual(await at.run(MOVED), []);
      assert.deepEqual(at.page.errors, []);
      await at.page.close();
    });
  }
}

test('a new commit and the changes that it ends are displayed in one step', TIME, async (t) => {
  const talk = await rig(t);
  edit(talk, 'The text of slide 5', 'Text 5');
  const at = await opened(talk, { script: `${FINDERS}${SLOW_PAGE}` });
  await at.shows('Commit and Sync', '', 'Slide 5');
  await at.run(WATCH_PLACES);
  const rows = await at.run('__places.size');
  await at.run(`${Q(GO)}.click()`);
  await at.until(`!!pointOf('Slide 5')?.matches('.marked') && !${Q('.beeson-session-history .change')}`, 60_000);
  await at.run(`new Promise((done) => setTimeout(() => done(true), 700))`);
  assert.ok(rows > 1);
  assert.deepEqual(await at.run(`[...__places.values()].map((tops) => tops.length)`), [...Array(rows).fill(2), 1]);
  assert.deepEqual(at.page.errors, []);
  await at.page.close();
});

test('a new talk that is connected to the repository of another talk takes that talk, and an edited one is left as it is', TIME, async (t) => {
  const talk = await rig(t);
  const fresh = async (title) => {
    const { project } = (await call(talk.app.url, '/api/projects', { method: 'POST', cookie: talk.cookie, body: { title, template: 'blank' } })).data;
    const api = (path, body) => call(talk.app.url, `/api/projects/${project.id}/${path}`, { method: body ? 'POST' : 'GET', cookie: talk.cookie, body });
    assert.equal((await api('git/link', { repo: talk.remote, branch: 'main', autoBackupMinutes: 0 })).status, 200);
    return { ...talk, api, file: join(talk.app.pool.projectDir(project.id), 'index.html'), dir: talk.app.pool.projectDir(project.id), url: `${talk.app.url}/project/${project.id}` };
  };
  const wanted = readFileSync(talk.file, 'utf8');
  const head = gitAs('Pia', talk.remote, ['rev-parse', 'main']);
  const taken = await fresh('Taken');
  const at = await opened(taken);
  await at.until(`${Q(GO)}.textContent === 'Commit and Sync' && !${Q(GO)}.disabled`);
  const before = await at.run(TEXT);
  await at.run(`${Q(GO)}.click()`);
  await at.until(`${TEXT} === given[0]`, 15_000, wanted);
  await at.shows('Commit and Sync', '', 'No changes');
  assert.equal(gitAs('Pia', taken.dir, ['rev-parse', 'HEAD']), head);
  assert.equal(gitAs('Pia', talk.remote, ['rev-parse', 'main']), head);
  const { versions } = await at.run(`fetch('.session/history?token=' + window.BeesonSession.client().token).then((r) => r.json())`);
  const texts = await Promise.all(versions.map((v) => at.run(`fetch('?version=' + given[0]).then((r) => r.text())`, v.id)));
  assert.ok(texts.includes(before), 'the deck before the import is not a version');
  await at.page.close();

  const edited = await fresh('Edited');
  writeFileSync(edited.file, readFileSync(edited.file, 'utf8').replace('Start editing here.', 'My own slide.'));
  const refused = await edited.api('git/commit', { message: 'Mine', sync: true });
  assert.equal(refused.status, 409);
  assert.match(refused.data.error, /unrelated.*an empty repository or a branch that does not exist yet/);
  assert.match(readFileSync(edited.file, 'utf8'), /My own slide\./);
  assert.throws(() => gitAs('Pia', edited.dir, ['rev-parse', '--verify', '-q', 'HEAD']), undefined, 'a commit was made in the talk before the sync was refused');
});

test('the GitHub logo opens a menu of the repository, with Branch and Auto-Backup', TIME, async (t) => {
  const talk = await rig(t);
  gitAs('Pia', talk.remote, ['branch', 'rehearsal', 'main']);
  const at = await opened(talk);
  await at.shows('Commit and Sync', '', 'No changes');
  const LOGO = Q('.beeson-session-github');
  const ITEMS = `[...document.querySelectorAll('.beeson-session-github-menu > :is(.item, .note)')].map((e) => [e.querySelector('.label')?.textContent ?? e.textContent, e.querySelector('.keys')?.textContent ?? ''])`;
  const places = await at.run(PLACES, BOX);
  await at.run(`${LOGO}.click()`);
  await at.until(`!!${Q('.beeson-session-github-menu')}`);
  assert.deepEqual(await at.run(ITEMS), [[talk.remote, ''], ['Open on GitHub', ''], ['Branch', 'main'], ['Auto-Backup', 'No backups'], ['Change Repository…', ''], ['Disconnect', '']]);
  assert.equal(await at.run(PLACES, BOX), places, 'a part was moved by the menu');
  const click = (label) => at.run(`(() => { const e = itemOf(given[0]), r = e.getBoundingClientRect(), o = { bubbles: true, cancelable: true, clientX: r.left + 9, clientY: r.top + 9, pointerType: 'mouse', button: 0 }; for (const n of ['pointerover', 'pointermove', 'pointerdown', 'pointerup']) e.dispatchEvent(new PointerEvent(n, o)); e.dispatchEvent(new MouseEvent('click', o)); })()`, label);
  await click('Auto-Backup');
  await at.until(`!!itemOf('Every hour')`);
  await click('Every hour');
  await at.until(`!${Q('.beeson-edit-menu')}`);
  for (let k = 0; k < 40 && (await talk.api('git/status')).data.autoBackupMinutes !== 60; k++) await new Promise((done) => setTimeout(done, 100));
  assert.equal((await talk.api('git/status')).data.autoBackupMinutes, 60);
  await at.run(`${LOGO}.click()`);
  await at.until(`itemOf('Auto-Backup')?.querySelector('.keys').textContent === 'Every hour'`);
  await click('Branch');
  await at.until(`!!itemOf('rehearsal')`);
  await at.run(`${LOGO}.click()`);
  await at.until(`!${Q('.beeson-edit-menu')}`);
  await at.page.evaluate('answer = false');
  await at.run(`${LOGO}.click()`);
  await click('Disconnect');
  await at.until(`!!${Q('.beeson-edit-menu .cancel.hi')}`);
  await key(at, 'ArrowRight', 39);
  await key(at, 'Enter', 13);
  await at.page.waitFor('asked.length === 2');
  assert.equal((await talk.api('git/status')).data.githubRepo, talk.remote, 'the talk is disconnected after a no in the app');
  await at.page.evaluate('answer = true');
  await disconnects(at, talk);
  assert.deepEqual(await at.page.evaluate('asked'), [`Back up this talk to ${talk.remote} on GitHub, branch main, every 60 minutes?`, UNLINK, UNLINK]);
  assert.deepEqual(at.page.errors, []);
  await at.page.close();
});

const UNLINK = 'Unlink this talk from its GitHub repository?';

async function disconnects(at, talk, touch = false) {
  const LOGO = Q('.beeson-session-github');
  await asksTwice(at.page, {
    label: 'Disconnect',
    touch,
    open: () => at.run(`${LOGO}.click()`),
    others: BOX.join(),
    kept: async () => (await talk.api('git/status')).data.githubRepo !== null,
    run: at.run,
    origin: () => at.page.evaluate(`(() => { const r = ${Q('iframe')}.getBoundingClientRect(); return { x: r.x, y: r.y }; })()`),
  });
  await at.shows('Tag Version');
}

test('the branches that arrive late do not close the buttons Cancel and Disconnect, also on a phone', TIME, async (t) => {
  const talk = await rig(t);
  const at = await opened(talk, { width: 390, height: 844, mobile: true });
  await at.shows('Commit and Sync', '', 'No changes');
  await at.run(`(() => { const post = parent.postMessage; window.late = null; parent.postMessage = (...sent) => (sent[0]?.op === 'branches' ? (window.late = () => post.apply(parent, sent)) : post.apply(parent, sent)); })()`);
  await at.run(`${Q('.beeson-session-github')}.click()`);
  await at.until(`!!itemOf('Disconnect') && !!window.late`);
  await at.run(`itemOf('Disconnect').click()`);
  await at.until(`!!${Q('.beeson-edit-menu .cancel.hi')}`);
  await at.run(`void (window.heard = new Promise((done) => addEventListener('message', (ev) => ev.data?.type === 'slides:git' && setTimeout(done, 100))))`);
  await at.run('late()');
  await at.run('heard');
  assert.equal(await at.run(`!!${Q('.beeson-edit-menu .cancel.hi')}`), true, 'the menu is opened again when the branches arrive');
  for (let n = 0; n < 2; n++) await key(at, 'Escape', 27);
  await at.until(`!${Q('.beeson-edit-menu')}`);
  await disconnects(at, talk, true);
  assert.deepEqual(await at.page.evaluate('asked'), [UNLINK]);
  assert.deepEqual(at.page.errors, []);
  await at.page.close();
});

const SEND = `new Promise((done) => {
  addEventListener('message', function heard(ev) { if (ev.data?.type === 'slides:git' && ev.data.id >= 9000) { removeEventListener('message', heard); done(ev.data); } });
  given[0].forEach(([op, args], n) => parent.postMessage({ type: 'slides:git', id: 9000 + n, op, args }, '*'));
})`;
const linkOf = async (talk) => {
  const { githubRepo, githubBranch, autoBackupMinutes } = (await talk.api('git/status')).data;
  return { githubRepo, githubBranch, autoBackupMinutes };
};

test('a script in the deck cannot change the link of the talk without a yes in the app', TIME, async (t) => {
  const talk = await rig(t);
  const other = join(talk.root, 'other.git');
  gitAs('Pia', talk.root, ['init', '-q', '--bare', '-b', 'main', other]);
  const at = await opened(talk);
  const before = await linkOf(talk);
  const connect = { repo: other, branch: 'main', autoBackupMinutes: 5 };
  await at.page.evaluate('answer = false');
  for (const [op, args] of [['connect', connect], ['disconnect', {}], ['link', connect], ['link', { repo: '' }]]) {
    const { ok, value } = await at.run(SEND, [[op, args]]);
    assert.deepEqual([ok, value?.text ?? null], [true, null], op);
    assert.deepEqual(await linkOf(talk), before, op);
  }
  const link = `Back up this talk to ${other} on GitHub, branch main, every 5 minutes?`;
  assert.deepEqual(await at.page.evaluate('asked'), [link, UNLINK, link, UNLINK]);
  await at.page.evaluate('answer = true');
  assert.equal((await at.run(SEND, [['connect', connect]])).ok, true);
  assert.deepEqual(await linkOf(talk), { githubRepo: other, githubBranch: 'main', autoBackupMinutes: 5 });
  await at.page.close();
});

const HOUR = 3_600_000;
const NAMES = [['scitech-2027', 2, true], ['lpsc-2027', 24 * 8, true], ['group-meetings', 24 * 22, false]];
const PICTURE = '/u/7?v=4';
const UNLISTED = { full_name: 'beeson-group/Unlisted-Talk', default_branch: 'slides' };
const CONNECT = `document.querySelector('.connect-dialog')`;
const ROWS = `[...${CONNECT}.querySelectorAll('[role=option]')].map((e) => [...e.querySelectorAll('span')].map((x) => x.textContent).concat(e.getAttribute('aria-selected')))`;
const READY = `!${CONNECT}.querySelector('.btn.primary').disabled`;
const CHOSEN = `${ROWS}.filter((r) => r.at(-1) === 'true').map((r) => r[0]).join()`;
const PICK = `function (name) { [...document.querySelectorAll('.connect-dialog [role=option]')].find((e) => e.textContent.startsWith(name)).click(); }`;
const PLACES_IN = (found) => `JSON.stringify([${CONNECT}, ...${CONNECT}.querySelectorAll('*')].filter((e) => ${found}).map((e) => { const r = e.getBoundingClientRect(); return [e.localName, r.left, r.top, r.width, r.height].join(' '); }))`;
const PARTS = PLACES_IN(`!e.closest('.repositories > *')`);
const IN_ROWS = PLACES_IN(`e.closest('.repositories > *')`);
const BOXES = PLACES_IN(`!e.closest('svg *')`);
const ICONS = `[...${CONNECT}.querySelectorAll('svg')].map((e) => { const r = e.getBoundingClientRect(), [p] = e.children; return [e.getAttribute('viewBox'), e.childElementCount, p.getAttribute('d'), r.width, r.height, getComputedStyle(p).fill, getComputedStyle(p).stroke]; })`;
const octicon = (name, size, ink) => {
  const { filled, grid = ICON_GRID } = OCTICONS[`octicon-${name}`];
  return [`0 0 ${grid} ${grid}`, 1, ...filled, size, size, ink, 'none'];
};
const LINK = `${CONNECT}.querySelector('.end a')`;
const CREATE = (name) => `https://github.com/new?owner=beeson-group&name=${name}&visibility=private`;
const BUTTON = `function (label) { [...document.querySelectorAll('.connect-dialog .end button')].find((b) => b.textContent === label).click(); }`;
const TYPE = `function (label, text) {
  const input = document.querySelector('.connect-dialog input[aria-label="' + label + '"]');
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, text);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}`;

async function onGithub(t) {
  const pem = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs1', format: 'pem' }).toString();
  const calls = [];
  const github = { refused: '', held: null };
  const hold = (path) => {
    let release;
    github.held = { path, wait: new Promise((done) => (release = done)) };
    return () => {
      github.held = null;
      release();
    };
  };
  const host = mkdtempSync(join(tmpdir(), 'slides-github-'));
  t.after(() => rmSync(host, { recursive: true, force: true }));
  const bare = (name) => gitAs('Pia', host, ['init', '-q', '--bare', '-b', 'main', join(host, 'beeson-group', `${name}.git`)]);
  for (const name of [...NAMES.map(([name]) => name), 'Unlisted-Talk']) bare(name);
  const repositories = NAMES.map(([name, hours, hidden]) => ({ full_name: `beeson-group/${name}`, private: hidden, pushed_at: new Date(Date.now() - hours * HOUR - 60_000).toISOString(), default_branch: name === 'lpsc-2027' ? 'talks' : 'main' }));
  github.create = (name) => {
    bare(name);
    repositories.push({ full_name: `beeson-group/${name}`, private: true, pushed_at: new Date().toISOString(), default_branch: 'main' });
  };
  const server = createServer(async (req, res) => {
    const answer = (status, data) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(data));
    calls.push(`${req.method} ${req.url}`);
    if (github.held && req.url.startsWith(github.held.path)) await github.held.wait;
    if (req.url === github.refused) return answer(500, {});
    if (req.url.startsWith(PICTURE)) return res.writeHead(200, { 'content-type': 'image/svg+xml', 'access-control-allow-origin': '*' }).end('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><rect width="1" height="1" fill="#4b3590"/></svg>');
    if (req.url === '/orgs/beeson-group/installation' || /^\/repos\/[^/]+\/[^/]+\/installation$/.test(req.url)) return answer(200, { id: 7 });
    if (req.url === '/app/installations/7/access_tokens') return answer(201, { token: 'ghs_x' });
    if (req.url.startsWith('/installation/repositories')) return answer(200, { repositories });
    const wanted = /^\/repos\/([^/]+\/[^/]+)$/.exec(req.url)?.[1].toLowerCase();
    const known = wanted && [...repositories, UNLISTED].find((x) => x.full_name.toLowerCase() === wanted);
    if (known) return answer(200, known);
    if (/\/collaborators\/[^/]+\/permission$/.test(req.url)) return answer(200, { permission: 'write', role_name: 'write' });
    return answer(403, { message: 'Resource not accessible by integration' });
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => server.close());
  const talk = await rig(t, { title: 'The Rehearsal Talk', connected: false, extra: { githubAllowedOrgs: ['beeson-group'], githubHost: pathToFileURL(host).href, githubApiBase: `http://127.0.0.1:${server.address().port}`, githubAppId: '1', githubAppPrivateKey: pem } });
  talk.app.store.state.users.find((user) => user.login === 'pia').avatarUrl = `http://127.0.0.1:${server.address().port}${PICTURE}`;
  return { talk, calls, github, hold };
}

async function chooser(talk, options) {
  const at = await opened(talk, options);
  await at.shows('Tag Version');
  await at.run(`${Q('.beeson-session-github')}.click()`);
  await at.page.waitFor(`${CONNECT}?.querySelectorAll('[role=option]').length === 3`, 15_000);
  return at;
}

test('a script in the deck gets neither the repositories of the owner nor a new repository', TIME, async (t) => {
  const { talk, calls } = await onGithub(t);
  const at = await opened(talk);
  await at.shows('Tag Version');
  const { id, ok } = await at.run(SEND, [['repositories', { query: '' }], ['create', { name: 'taken' }], ['choose', {}], ['branches', {}]]);
  assert.deepEqual([id, ok], [9003, true], 'an operation of the window was answered');
  await at.page.waitFor(`${CONNECT}?.querySelectorAll('[role=option]').length === 3`, 15_000);
  assert.equal(await at.run(`document.documentElement.outerHTML.includes('lpsc-2027')`), false);
  assert.equal(calls.some((c) => c.startsWith('POST /orgs/')), false, 'a repository was created');
  assert.deepEqual(await at.page.evaluate('asked'), []);
  assert.equal((await linkOf(talk)).githubRepo, null);
  await at.page.close();
});

for (const [device, width, height, mobile] of [['a desktop', 1280, 800, false], ['a phone', 390, 844, true]]) {
  test(`on ${device}, the logo of a talk without a repository opens the window Connect to GitHub`, TIME, async (t) => {
    const { talk } = await onGithub(t);
    const at = await chooser(talk, { width, height, mobile });
    const { page } = at;
    assert.equal(await page.evaluate(`${CONNECT}.querySelector('input').placeholder`), 'Search in beeson-group');
    assert.deepEqual(await page.evaluate(ROWS), [['scitech-2027', 'Private', '2 hours ago', 'false'], ['lpsc-2027', 'Private', '1 week ago', 'false'], ['group-meetings', 'Public', '3 weeks ago', 'false']]);
    assert.deepEqual(await page.evaluate(`[...${CONNECT}.querySelector('.end').children].map((e) => [e.tagName, e.textContent])`), [['A', 'New Repository'], ['BUTTON', 'Cancel'], ['BUTTON', 'Connect']]);
    assert.deepEqual(await page.evaluate(`(({ href, target, rel }) => [href, target, rel])(${LINK})`), [CREATE('talk-the-rehearsal-talk'), '_blank', 'noreferrer']);
    const parts = await page.evaluate(PARTS);
    assert.equal(await page.evaluate(`(() => { const r = ${CONNECT}.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; })()`), true, 'the window does not fit');
    assert.equal(await page.evaluate(READY), false, 'Connect can be used before a row is picked');
    await key(at, 'ArrowDown', 40);
    await page.waitFor(`${CHOSEN} === 'scitech-2027' && ${READY}`);
    await key(at, 'ArrowDown', 40);
    await page.waitFor(`${CHOSEN} === 'lpsc-2027'`);
    assert.equal(await page.evaluate(PARTS), parts, 'a part of the window was moved by a pick');
    await callIn(page, TYPE, 'Search', 'LPSC');
    await page.waitFor(`${CONNECT}.querySelectorAll('[role=option]').length === 1`);
    assert.equal(await page.evaluate(PARTS), parts, 'a part of the window was moved by the search');
    assert.equal(await page.evaluate(`${LINK}.href`), CREATE('LPSC'));
    await callIn(page, TYPE, 'Search', 'beeson-group/elsewhere');
    await page.waitFor(`JSON.stringify(${ROWS}) === '[["elsewhere","","true"]]'`);
    assert.equal(await page.evaluate(`${LINK}.href`), CREATE('talk-the-rehearsal-talk'));
    assert.equal(await page.evaluate(PARTS), parts, 'a part of the window was moved by the name of a new repository');
    await callIn(page, BUTTON, 'Connect');
    await page.waitFor(`!!document.querySelector('.toast.error')`);
    assert.match(await page.evaluate(`document.querySelector('.toast.error').textContent`), /GitHub did not name the default branch of beeson-group\/elsewhere \(403\)/);
    assert.equal(await page.evaluate(PARTS), parts, 'a part of the window was moved by an error');
    await callIn(page, BUTTON, 'Cancel');
    await page.waitFor(`!${CONNECT}`);
    assert.deepEqual(await page.evaluate('asked'), []);
    assert.equal((await linkOf(talk)).githubRepo, null);
    await page.close();
  });
}

for (const [width, height, mobile, theme, colors] of [
  [1440, 900, false, 'light', { link: 'rgb(9, 105, 218)', chosenLink: 'rgb(9, 105, 218)', chosen: 'rgb(221, 244, 255)', text: 'rgb(29, 29, 31)', muted: 'rgb(99, 99, 104)', gray: 'rgb(89, 99, 110)' }],
  [390, 844, true, 'dark', { link: 'rgb(68, 147, 248)', chosenLink: 'rgb(88, 166, 255)', chosen: 'rgba(56, 139, 253, 0.16)', text: 'rgb(236, 236, 238)', muted: 'rgb(166, 166, 171)', gray: 'rgb(145, 152, 161)' }],
]) {
  test(`at ${width} px, no part of the window Connect to GitHub is moved while the list and the picture are loaded or by a chosen row, and it has the look of GitHub`, TIME, async (t) => {
    const { talk, calls, hold } = await onGithub(t);
    const at = await opened(talk, { width, height, mobile, theme });
    const { page } = at;
    await at.shows('Tag Version');
    const lists = () => calls.filter((c) => c.includes('/installation/repositories')).length;
    const painted = () => page.evaluate('new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))');
    const before = lists();
    const showList = hold('/installation/repositories');
    await at.run(`${Q('.beeson-session-github')}.click()`);
    await page.waitFor(`${CONNECT}?.querySelector('.repositories').textContent === 'Loading…'`);
    await painted();
    const parts = await page.evaluate(PARTS);
    showList();
    await page.waitFor(`${ROWS}.length === 3 && ${CONNECT}.querySelector('.account img').naturalWidth > 0`);
    await painted();
    assert.equal(await page.evaluate(PARTS), parts, 'a part of the window was moved when the list was loaded');
    assert.equal(lists(), before + 1, 'the list was loaded more than once');

    assert.equal(await page.evaluate(`${CONNECT}.querySelector('h3').textContent`), 'Connect to GitHub');
    assert.equal(await page.evaluate(`${CONNECT}.querySelector('.account').textContent`), 'pia');
    assert.equal(await page.evaluate(`${CONNECT}.querySelector('.account img').getAttribute('src')`), talk.app.store.state.users.find((user) => user.login === 'pia').avatarUrl);
    const heading = await page.evaluate(`(() => {
      const [box, logo, title, picture, login] = ['', ' h3 svg', ' h3', ' .account .avatar', ' .account span:last-child'].map((q) => document.querySelector('.connect-dialog' + q).getBoundingClientRect());
      return [logo.left - box.left < 30, logo.right < title.right, title.right < picture.left, picture.right < login.left, box.right - login.right < 30, Math.abs(logo.top + logo.bottom - picture.top - picture.bottom) < 2];
    })()`);
    assert.deepEqual(heading, Array(6).fill(true), 'the logo is not left of the title, or the account is not at the top right');

    const icons = [octicon('mark-github', 22, colors.text), octicon('search', 16, colors.muted), ...['lock', 'lock', 'repo'].map((name) => octicon(name, 16, colors.gray))];
    assert.deepEqual(await page.evaluate(ICONS), icons, 'an icon of the window is not the one of GitHub');
    const license = `fetch(document.querySelector('script[type=module]').src).then((r) => r.text()).then((text) => /@license [^@]*Octicons[^@]*MIT License[^@]*GitHub Inc\\./.test(text))`;
    assert.equal(await page.evaluate(license), true, 'the license of the Octicons is not in the script of the web app');
    const rows = await page.evaluate(IN_ROWS);
    for (const name of ['scitech-2027', 'group-meetings']) {
      await callIn(page, PICK, name);
      await page.waitFor(`${CHOSEN} === '${name}' && ${READY}`);
      await painted();
      assert.equal(await page.evaluate(PARTS), parts, `a part of the window was moved when ${name} was chosen`);
      assert.equal(await page.evaluate(IN_ROWS), rows, `a part of a row was moved when ${name} was chosen`);
    }
    const texts = await page.evaluate(`[...${CONNECT}.querySelectorAll('[aria-selected=true] > span')].map((e) => [e.className, ${INK}(e), ${GROUND}(e)])`);
    const ratios = texts.map(([part, ink, ground]) => [part, Number(contrast(ink, ground).toFixed(2))]);
    t.diagnostic(JSON.stringify(ratios));
    assert.deepEqual(ratios.filter(([, ratio]) => ratio < 4.5), [], 'a text on the chosen row has a contrast below 4.5');
    const look = await page.evaluate(`[...${CONNECT}.querySelectorAll('[role=option]')].map((e) => [getComputedStyle(e.querySelector('.name')).color, getComputedStyle(e).backgroundColor, getComputedStyle(e).boxShadow])`);
    const plain = [colors.link, 'rgba(0, 0, 0, 0)', 'none'];
    assert.deepEqual(look, [plain, plain, [colors.chosenLink, colors.chosen, `${colors.chosenLink} 3px 0px 0px 0px inset`]]);
    const boxes = await page.evaluate(BOXES);
    await page.evaluate(`for (const e of ${CONNECT}.querySelectorAll('svg')) { e.setAttribute('viewBox', '0 0 ${ICON_GRID} ${ICON_GRID}'); e.firstElementChild.setAttribute('d', '${GLYPHS.lock.d.join(' ')}'); }`);
    await painted();
    assert.equal(await page.evaluate(BOXES), boxes, 'a part of the window has another place with the icons of the app');
    assert.deepEqual(page.errors, []);
    await page.close();
  });
}

test('Connect takes the default branch of the chosen repository, and a repository made on GitHub is listed when the person comes back', TIME, async (t) => {
  const { talk, calls, github } = await onGithub(t);
  const at = await chooser(talk);
  await callIn(at.page, PICK, 'lpsc-2027');
  await at.page.waitFor(READY);
  await callIn(at.page, BUTTON, 'Connect');
  await at.page.waitFor(`!${CONNECT}`, 15_000);
  assert.deepEqual(await linkOf(talk), { githubRepo: 'beeson-group/lpsc-2027', githubBranch: 'talks', autoBackupMinutes: 0 });
  await at.until(`${Q(GO)}.textContent !== 'Tag Version'`);
  assert.equal((await talk.api('git/link', { repo: 'beeson-group/lpsc-2027', branch: 'talks', autoBackupMinutes: 15 })).status, 200);

  await at.run(`${Q('.beeson-session-github')}.click()`);
  await at.until(`!!itemOf('Change Repository…')`);
  await at.run(`itemOf('Change Repository…').click()`);
  await at.page.waitFor(`${CONNECT}?.querySelectorAll('[role=option]').length === 3`, 15_000);
  assert.deepEqual(await at.page.evaluate(`[${CHOSEN}, ${READY}]`), ['', false], 'a repository is selected without a pick');
  const lists = () => calls.filter((c) => c.includes('/installation/repositories')).length;
  const before = lists();
  await at.page.evaluate(`document.addEventListener('click', (e) => e.target.closest('.connect-dialog a') && e.preventDefault(), true)`);
  await at.page.evaluate(BACK);
  await new Promise((done) => setTimeout(done, 400));
  assert.equal(lists(), before, 'the list was loaded again before New Repository was used');
  await callIn(at.page, TYPE, 'Search', 'talk-on-halos');
  await at.page.waitFor(`${ROWS}.length === 0 && ${CONNECT}.querySelector('.repositories').getAttribute('aria-busy') === 'false'`);
  assert.equal(await at.page.evaluate(`${LINK}.href`), CREATE('talk-on-halos'));
  await at.page.evaluate(`${LINK}.click()`);
  github.create('talk-on-halos');
  await at.page.evaluate(BACK);
  await at.page.waitFor(`${CHOSEN} === 'talk-on-halos' && ${READY}`, 15_000);
  await callIn(at.page, TYPE, 'Search', '');
  await at.page.waitFor(`${ROWS}.length === 4`);
  assert.deepEqual(await at.page.evaluate(`[${ROWS}[0][0], ${CHOSEN}, ${READY}]`), ['talk-on-halos', '', false], 'the new repository is not first, or it is selected without a pick');
  await callIn(at.page, PICK, 'talk-on-halos');
  await at.page.waitFor(READY);
  await callIn(at.page, BUTTON, 'Connect');
  await at.page.waitFor(`!${CONNECT}`, 15_000);
  assert.equal(calls.some((c) => c.startsWith('POST /orgs/')), false, 'the server asked GitHub for a new repository');
  assert.deepEqual(await linkOf(talk), { githubRepo: 'beeson-group/talk-on-halos', githubBranch: 'main', autoBackupMinutes: 15 });
  assert.deepEqual(await at.page.evaluate('asked'), []);
  assert.deepEqual(at.page.errors, []);
  await at.page.close();
});

test('Connect waits for the list of the typed text, and never takes a repository that was neither picked nor typed', TIME, async (t) => {
  const { talk, calls, hold } = await onGithub(t);
  const at = await chooser(talk);
  const LIST = '/installation/repositories';
  const lists = () => calls.filter((c) => c.includes(LIST)).length;
  for (const typed of ['beeson-group/lpsc-2027', 'lpsc-2027']) {
    await callIn(at.page, TYPE, 'Search', '');
    await at.page.waitFor(`${CONNECT}.querySelectorAll('[role=option]').length === 3 && !${READY}`);
    await callIn(at.page, PICK, 'scitech-2027');
    await at.page.waitFor(`${CHOSEN} === 'scitech-2027' && ${READY}`);
    const release = hold(LIST);
    const before = lists();
    await callIn(at.page, TYPE, 'Search', typed);
    assert.equal(await at.page.evaluate(READY), false, 'Connect can be used while the list belongs to another text');
    for (const end = Date.now() + 15_000; lists() === before && Date.now() < end; ) await new Promise((done) => setTimeout(done, 20));
    await callIn(at.page, BUTTON, 'Connect');
    assert.equal(await at.page.evaluate(READY), false);
    assert.equal((await linkOf(talk)).githubRepo, null);
    release();
    await at.page.waitFor(`${CHOSEN} === 'lpsc-2027' && ${READY}`);
  }
  await callIn(at.page, TYPE, 'Search', '2027');
  await at.page.waitFor(`${CONNECT}.querySelectorAll('[role=option]').length === 2`);
  assert.deepEqual(await at.page.evaluate(`[${CHOSEN}, ${READY}]`), ['', false], 'a part of a name selects a repository');
  await callIn(at.page, TYPE, 'Search', 'beeson-group/lpsc-2027');
  await at.page.waitFor(READY);
  await callIn(at.page, BUTTON, 'Connect');
  await at.page.waitFor(`!${CONNECT}`, 15_000);
  assert.deepEqual(await linkOf(talk), { githubRepo: 'beeson-group/lpsc-2027', githubBranch: 'talks', autoBackupMinutes: 0 });
  assert.deepEqual(at.page.errors, []);
  await at.page.close();
});

test('a typed repository is found without regard to capitals and is connected to its default branch', TIME, async (t) => {
  const { talk } = await onGithub(t);
  const at = await chooser(talk);
  await callIn(at.page, TYPE, 'Search', 'Beeson-Group/LPSC-2027');
  await at.page.waitFor(READY);
  assert.deepEqual(await at.page.evaluate(ROWS), [['lpsc-2027', 'Private', '1 week ago', 'true']]);
  await callIn(at.page, TYPE, 'Search', 'Beeson-Group/unlisted-talk');
  await at.page.waitFor(`${READY} && ${ROWS}[0][1] === ''`);
  await callIn(at.page, BUTTON, 'Connect');
  await at.page.waitFor(`!${CONNECT}`, 15_000);
  assert.deepEqual(await linkOf(talk), { githubRepo: 'beeson-group/Unlisted-Talk', githubBranch: 'slides', autoBackupMinutes: 0 });
  assert.equal((await talk.api('git/link', { repo: 'beeson-group/unlisted-talk', branch: 'drafts', autoBackupMinutes: 5 })).status, 200);
  assert.equal((await talk.api('git/link', { repo: 'Beeson-Group/Unlisted-Talk' })).status, 200);
  assert.deepEqual(await linkOf(talk), { githubRepo: 'beeson-group/Unlisted-Talk', githubBranch: 'drafts', autoBackupMinutes: 5 }, 'the branch or the interval of the present repository was changed');
  await at.page.close();
});

test('while a connection is being made, the search field and the rows cannot be used', TIME, async (t) => {
  const { talk, calls, hold } = await onGithub(t);
  const at = await chooser(talk);
  await callIn(at.page, PICK, 'lpsc-2027');
  await at.page.waitFor(READY);
  const parts = await at.page.evaluate(PARTS);
  const release = hold('/repos/beeson-group/lpsc-2027');
  await callIn(at.page, BUTTON, 'Connect');
  await at.page.waitFor(`!${READY}`);
  await at.page.evaluate(`${CONNECT}.querySelector('input').focus()`);
  await at.page.send('Input.insertText', { text: 'group' });
  await callIn(at.page, PICK, 'group-meetings');
  await key(at, 'ArrowUp', 38);
  await key(at, 'Escape', 27);
  await at.page.evaluate('new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))');
  assert.deepEqual(await at.page.evaluate(`[${CONNECT}.querySelector('input').value, ${CHOSEN}, ${ROWS}.length]`), ['', 'lpsc-2027', 3]);
  assert.equal(await at.page.evaluate(PARTS), parts, 'a part of the window was moved while the connection was made');
  assert.ok(calls.some((c) => c.startsWith('GET /repos/beeson-group/lpsc-2027')), 'the connection was not started');
  release();
  await at.page.waitFor(`!${CONNECT}`, 15_000);
  assert.equal((await linkOf(talk)).githubRepo, 'beeson-group/lpsc-2027');
  await at.page.close();
});

for (const [device, width, height, mobile] of [['a desktop', 1280, 800, false], ['a phone', 390, 844, true]]) {
  test(`on ${device}, an open version has the old slide above the current one, and Restore Slide and Restore All Slides save the deck first`, TIME, async (t) => {
    const talk = await rig(t);
    edit(talk, slide(3), slide(3, 'A Halo Orbit', 'New text 3'));
    edit(talk, slide(8), slide(8, 'Other Transfers'));
    const old = gitAs('Pia', talk.dir, ['show', 'HEAD:index.html']);
    const at = await opened(talk, { width, height, mobile });
    await at.shows('Commit and Sync', '', 'Slides 3 and 8');
    const before = await at.run(TEXT);
    const places = await at.run(PLACES, SHELL);
    const made = await at.run(`(() => { const row = pointOf('First outline'); row.click(); const days = [...document.querySelectorAll('.beeson-session-history .timeline h3')]; return [days.findLast((day) => day.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).textContent, row.querySelector('.sub').textContent].join(', '); })()`);
    await at.until(`${FRAMES}.length === 2 && ${FRAMES}.every((d) => d?.querySelectorAll('.beeson-changed-frame').length === 1)`, 30_000);
    assert.deepEqual(await at.run(`${FRAMES}.map((d) => d.querySelector('section.present p').textContent)`), ['The text of slide 3', 'New text 3']);
    assert.deepEqual(await at.run(`[...document.querySelectorAll('${VIEW} .label strong')].map((e) => e.textContent)`), [made, 'Current']);
    assert.deepEqual(await at.run(`[${Q(VIEW)}.querySelector('.info strong').textContent, ${Q(VIEW)}.querySelector('.info .sub').textContent]`), ['First outline', '2 slides changed since then']);
    assert.equal(await at.run(`(() => { const [a, b] = [...document.querySelectorAll('${VIEW} .box')].map((e) => e.getBoundingClientRect()); return a.bottom < b.top && a.left === b.left && a.width === b.width && b.right <= innerWidth; })()`), true, 'the slides are not one above the other');
    assert.equal(await at.run(PLACES, SHELL.filter((q) => mobile ? !/canvas/.test(q) : true)), mobile ? JSON.stringify(JSON.parse(places).filter((p) => !p.startsWith('.beeson-edit-canvas'))) : places, 'a part was moved by the open version');
    const buttons = await at.run(`[...document.querySelectorAll('${VIEW} button')].filter((b) => b.getClientRects().length).map((b) => { const r = b.getBoundingClientRect(); return [b.textContent || b.getAttribute('aria-label'), b.title, r.top, r.bottom <= document.querySelector('.beeson-edit-bottom').getBoundingClientRect().top]; })`);
    assert.deepEqual(buttons.map((b) => b[0]), [...(mobile ? ['Changed slides'] : []), 'Restore Slide', 'Restore All Slides', 'Close']);
    assert.ok(buttons.every((b) => b[1] === ''), 'a button has a tooltip');
    if (mobile) assert.ok(buttons.every((b) => (b[0].startsWith('Restore') ? b[2] > height * 0.8 && b[3] : b[2] < 130)), JSON.stringify(buttons));
    else {
      assert.ok(buttons.every((b) => b[2] < 130));
      assert.deepEqual(await at.run(`[...document.querySelectorAll('.beeson-edit-nav .row')].map((r) => r.dataset.history ?? '')`), SLIDES.map((_, k) => ([2, 7].includes(k) ? 'M' : '')));
      await at.run(`document.querySelectorAll('.beeson-edit-nav .row')[7].click()`);
      await at.until(`${FRAMES}.every((d) => d.querySelector('section.present h2').textContent.match(/Transfer/) && d.querySelectorAll('.beeson-changed-frame').length === 1)`);
      await at.run(`document.querySelectorAll('.beeson-edit-nav .row')[2].click()`);
      await at.until(`${FRAMES}[1].querySelector('section.present p').textContent === 'New text 3'`);
    }
    await at.run(`actionOf('Restore Slide').click()`);
    await at.until(`!${TEXT}.includes('New text 3')`);
    assert.equal(await at.run(TEXT), before.replace('New text 3', 'The text of slide 3'), 'more than the slide was restored');
    await at.until(`${Q(VIEW)}.querySelector('.info .sub').textContent === '1 slide changed since then'`);
    const versions = async () => {
      const { versions: list } = await at.run(`fetch('.session/history?token=' + window.BeesonSession.client().token).then((r) => r.json())`);
      return Promise.all(list.slice(0, 3).map((x) => at.run(`fetch('?version=' + given[0]).then((r) => r.text())`, x.id)));
    };
    let texts = await versions();
    assert.ok(texts[0].includes('The text of slide 3') && texts[0].includes('Other Transfers'), 'the restore added no version');
    assert.equal(texts[1], before, 'the deck before the restore was not saved');
    const between = await at.run(TEXT);
    await restoreAll(at, true);
    await at.until(`!${Q(VIEW)} && ${TEXT} !== given[0]`, 15_000, between);
    assert.equal(await at.run(TEXT), `${old}\n`.slice(0, (await at.run(TEXT)).length));
    texts = await versions();
    assert.equal(texts[1], between, 'the deck before Restore All Slides was not saved');
    assert.equal(await at.run(`document.documentElement.classList.contains('beeson-history')`), false);
    assert.equal(await at.run(`[...document.querySelectorAll('.beeson-edit-nav .row[data-history]')].length`), 0);
    assert.deepEqual(at.page.errors, []);
    await at.page.close();
  });
}

test('an open version loads the current deck again once after the edits have stopped, and only when its slide changed', TIME, async (t) => {
  const talk = await rig(t);
  edit(talk, slide(3), slide(3, undefined, 'New text 3'));
  const at = await opened(talk);
  await at.shows('Commit and Sync', '', 'Slide 3');
  const { project } = (await talk.api('')).data;
  const session = await talk.app.pool.lease(talk.id, project.slug, project.themeVersion, (s) => s, true);
  const typed = async (was, line) => {
    for (let k = 1; k <= 6; k++) {
      const text = session.authority.text;
      session.history.replace(text.replace(`${k === 1 ? was : `${line} ${k - 1}`}<`, `${line} ${k}<`), 'file', { time: 0 });
      await new Promise((done) => setTimeout(done, 350));
    }
  };
  await at.run(`pointOf('First outline').click()`);
  const NOW = `document.querySelectorAll('${VIEW} iframe')[1]?.contentDocument`;
  await at.until(`${NOW}?.querySelector('section.present p')?.textContent === 'New text 3' && ${NOW}.querySelectorAll('.beeson-changed-frame').length === 1`);
  await at.run(`(() => {
    window.loads = 0;
    new MutationObserver((records) => { for (const r of records) for (const n of r.addedNodes) if (n.localName === 'iframe') loads++; }).observe(${Q(VIEW)}, { childList: true, subtree: true });
  })()`);
  await typed('The text of slide 9', 'Text 9 of another person');
  await at.until(`${Q(VIEW)}.querySelector('.info .sub').textContent === '2 slides changed since then'`);
  assert.equal(await at.run('loads'), 0, 'the deck was loaded for an edit of another slide');
  await typed('New text 3', 'Text 3 of another person');
  await at.until(`${NOW}?.querySelector('section.present p')?.textContent === 'Text 3 of another person 6'`);
  assert.equal(await at.run('loads'), 1, 'the deck was loaded more than once');
  await at.run(`document.querySelectorAll('.beeson-edit-nav .row')[8].click()`);
  await at.until(`${NOW}?.querySelector('section.present p')?.textContent === 'Text 9 of another person 6'`);
  assert.equal(await at.run('loads'), 1, 'the deck was loaded for a slide that it already had');
  session.history.replace(session.authority.text.replace('<section>', '<section>\n  <h2>Added</h2>\n</section>\n\n<section>').replace('Text 9 of another person 6', 'Last text 9'), 'file', { time: 0 });
  await at.until(`${NOW}?.querySelector('section.present p')?.textContent === 'Last text 9'`);
  assert.equal(await at.run('loads'), 2);
  assert.deepEqual(at.page.errors, []);
  await at.page.close();
});

test('a slide deleted since a version is put back, and Escape closes the version', TIME, async (t) => {
  const talk = await rig(t);
  writeFileSync(talk.file, deckWith(talk.read(), SLIDES.filter((_, i) => i !== 4)));
  const at = await opened(talk);
  await at.shows('Commit and Sync', '', 'Slide 5');
  assert.deepEqual(await at.run(CHANGES), [['Slide 5', 'The Rotating Frame', 'D']]);
  await at.run(`pointOf('First outline').click()`);
  await at.until(`${Q(VIEW)}?.querySelector('iframe')?.contentDocument?.querySelector('section.present h2')?.textContent === 'The Rotating Frame'`);
  await at.run(`actionOf('Restore Slide').click()`);
  await at.until(`${TEXT}.includes('The Rotating Frame')`);
  assert.deepEqual((await at.run(TEXT)).match(/The text of slide \d+/g), SLIDES.map((_, i) => `The text of slide ${i + 1}`));
  await at.page.evaluate(`document.querySelector('iframe').focus()`);
  await key(at, 'Escape', 27);
  await at.until(`!${Q(VIEW)}`);
  await at.page.close();
});

test('the other people are told of a slide and of a deck that are taken from a commit or from GitHub', TIME, async (t) => {
  const talk = await rig(t);
  await talk.invite('Ben');
  const now = new Date();
  now.setMilliseconds(0);
  talk.peerCommit('Ben', 'Edits of Ben', (s) => s.replace('The text of slide 3<', 'GitHub text 3<'), now.toISOString());
  edit(talk, slide(3), slide(3, undefined, 'Current text 3'));
  edit(talk, slide(8), slide(8, undefined, 'Current text 8'));
  const second = await launch({ offline: false });
  t.after(() => second.close());
  const ben = await openTalk(second, talk, { name: 'Ben' });
  const at = await opened(talk);
  await recordToasts({ evaluate: ben.run });
  const lines = [];
  const told = async (line, time) => {
    lines.push(`${line}${await ben.run(`new Date(given[0]).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })`, time)}|status`);
    await ben.until('window.__toasts.length === given[0]', 15_000, lines.length);
    assert.deepEqual(await ben.run('window.__toasts'), lines);
  };
  await at.until(`!!pointOf('First outline')`);
  const first = Date.parse((await talk.api('git/log')).data.commits.find((c) => c.subject === 'First outline').date);
  await at.run(`pointOf('First outline').click()`);
  await at.until(`${Q(VIEW)}?.querySelector('iframe')?.contentDocument?.querySelector('section.present p')?.textContent === 'The text of slide 3'`);
  await at.run(`document.querySelectorAll('.beeson-edit-nav .row')[7].click()`);
  await at.until(`${Q(VIEW)}?.querySelector('iframe')?.contentDocument?.querySelector('section.present p')?.textContent === 'The text of slide 8'`);
  await at.run(`actionOf('Restore Slide').click()`);
  await told('Pia restored a slide of the version of ', first);
  await at.until(`!${TEXT}.includes('Current text 8')`);
  await at.run(`actionOf('Close').click()`);
  await at.until(`!${Q(VIEW)}`);
  await at.shows('Commit and Sync', '', 'Slide 3');
  await at.run(`${Q(GO)}.click()`);
  await at.shows('Resolve', '1 conflict');
  await at.run(`${Q(GO)}.click()`);
  await at.until(BOTH, 30_000, ['GitHub text 3', 'Current text 3']);
  await tap(at, `versionOf('GitHub')`);
  await at.shows('Commit and Sync', '');
  await at.run(`${Q(GO)}.click()`);
  await told('Pia restored a slide of the version of ', now.getTime());
  await settled(at, 'GitHub text 3');
  await at.until(`!${Q(VIEW)}`);
  await at.shows('Commit and Sync', '', 'No changes');
  await at.run(`pointOf('First outline').click()`);
  await at.until(`${Q(VIEW)}?.querySelector('iframe')?.contentDocument?.querySelector('section.present p')?.textContent === 'The text of slide 3'`);
  await restoreAll(at);
  await told('Pia restored the version of ', first);
  await at.until(`${TEXT}.includes('The text of slide 3')`);
  assert.deepEqual(at.page.errors, []);
  assert.deepEqual(ben.page.errors, []);
  await at.page.close();
  await ben.page.close();
});

const STILL = `[...document.querySelectorAll('.beeson-session-history, .beeson-session-history *, ${VIEW}, ${VIEW} *, ' + given[0])].filter((e) => !e.closest('svg')).map((e) => { const r = e.getBoundingClientRect(); return [e.localName, r.left, r.top, r.width, r.height].join(' '); })`;

for (const [device, width, height, mobile, theme] of [['a desktop', 1440, 900, false, 'light'], ['a phone', 390, 844, true, 'dark']]) {
  test(`on ${device}, a version is picked by a click on it, no other part is moved, and nothing is written before Commit and Sync`, TIME, async (t) => {
    const talk = await conflicted(t, { mine: [3, 8, 10], other: [3, 8, 9, 10] });
    const at = await opened(talk, { width, height, mobile, theme });
    await at.shows('Commit and Sync', '', 'Slides 3, 8, and 10');
    await at.run(`${Q(GO)}.click()`);
    await at.shows('Resolve', '3 conflicts', 'Merge origin/main into main');
    await at.until(`!${Q(GO)}.hasAttribute('aria-busy')`);
    const before = await at.run(TEXT);
    const state = async () => [
      await at.run(TEXT),
      await at.run(`fetch('.session/history?token=' + window.BeesonSession.client().token).then((r) => r.json()).then((a) => a.versions.length)`),
      gitAs('Pia', talk.dir, ['rev-parse', 'HEAD']),
      gitAs('Pia', talk.remote, ['rev-parse', 'main']),
      (await talk.api('git/status')).data.conflicts.slides.length,
    ];
    const written = await state();
    const sent = (route) => at.page.evaluate(`performance.getEntriesByType('resource').filter((e) => e.name.endsWith('/git/${route}')).length`);
    const shows = (n) => at.until(`${BOTH} && ${FRAMES}.every((d) => d.querySelectorAll('.beeson-changed-frame').length === 1)`, 30_000, [`GitHub text ${n}`, `Current text ${n}`]);

    await at.run(`${Q(GO)}.click()`);
    await shows(3);
    assert.deepEqual(await at.run(`[...${Q(VIEW)}.querySelectorAll('.info strong, .info .sub')].map((e) => e.textContent)`), ['Slide 3 was changed twice', '1 of 3 slides']);
    assert.match(await at.run(`versionOf('GitHub').querySelector('.label span').textContent`), /^Ben, \d+:\d\d [AP]M$/);
    assert.equal(await at.run(`versionOf('Mine').querySelector('.label span').textContent`), '');
    assert.deepEqual(await at.run(`[...document.querySelectorAll('${VIEW} button')].filter((b) => b.getClientRects().length && !b.matches('.side *')).map((b) => [b.textContent, b.getAttribute('aria-label'), b.title])`), [...(mobile ? [['', 'Changed slides', '']] : []), ['', 'Close', '']]);
    assert.deepEqual(await at.run(PICKS), FREE);
    assert.deepEqual(await at.run(KINDS), ['C', 'C', 'C']);
    const places = await at.run(STILL, SHELL.join());
    const still = async (what) => assert.deepEqual(await at.run(STILL, SHELL.join()), places, `a part was moved by ${what}`);

    await tap(at, `versionOf('Mine')`);
    await shows(8);
    assert.deepEqual(await at.run(PICKS), FREE);
    assert.deepEqual(await at.run(KINDS), ['check', 'C', 'C']);
    await at.shows('Resolve', '2 conflicts', 'Merge origin/main into main');
    await still('a pick');

    await at.run(`document.querySelectorAll('.beeson-session-history .change')[0].click()`);
    await shows(3);
    assert.deepEqual(await at.run(PICKS), ON_MINE);
    await still('a slide with a pick');
    await tap(at, `versionOf('GitHub')`);
    await shows(8);
    await at.run(`document.querySelectorAll('.beeson-session-history .change')[0].click()`);
    await shows(3);
    assert.deepEqual(await at.run(PICKS), ON_GITHUB);
    await still('a changed pick');

    await at.run(`${Q(GO)}.click()`);
    await shows(8);
    await tap(at, `versionOf('GitHub').querySelector('.label strong')`);
    await shows(10);
    await at.shows('Resolve', '1 conflict', 'Merge origin/main into main');
    await still('a slide with two digits');
    if (mobile) await tap(at, `versionOf('Mine')`);
    else {
      await at.run(`versionOf('Mine').querySelector('button').focus()`);
      assert.equal(await at.run('document.activeElement.getAttribute("aria-label")'), 'Mine');
      await key(at, 'Enter', 13, '\r');
    }
    await at.shows('Commit and Sync', '', 'Merge origin/main into main');
    assert.deepEqual(await at.run(PICKS), ON_MINE);
    assert.equal(await at.run(`${Q(VIEW)}.querySelector('.info strong').textContent`), 'Slide 10 was changed twice');
    assert.deepEqual(await at.run(KINDS), ['check', 'check', 'check']);
    await still('the last pick');

    await tap(at, `actionOf('Close')`);
    await at.until(`!${Q(VIEW)}`);
    await at.run(`document.querySelectorAll('.beeson-session-history .change')[1].click()`);
    await shows(8);
    assert.deepEqual(await at.run(PICKS), ON_GITHUB);
    await tap(at, `actionOf('Close')`);
    assert.deepEqual(await state(), written, 'a pick was written');
    assert.equal(await sent('resolve'), 0);

    await at.run(`${Q(GO)}.click()`);
    await at.shows('Commit and Sync', '', 'No changes');
    await settled(at, 'GitHub text 9');
    assert.equal(await sent('resolve'), 3);
    const after = await at.run(TEXT);
    assert.equal(after, before.replace('Current text 3', 'GitHub text 3').replace('Current text 8', 'GitHub text 8').replace('The text of slide 9', 'GitHub text 9'));
    assert.equal(gitAs('Pia', talk.remote, ['show', 'main:index.html']), after.trim());
    assert.deepEqual(subjects(talk, 4), ['Merge origin/main into main', 'Slides 3, 8, and 10', 'Slides 3, 8, and 10', 'First outline']);
    assert.equal(gitAs('Pia', talk.remote, ['branch', '--format=%(refname:short)']), 'main');
    assert.equal(await at.run(`!!${Q(VIEW)}`), false);
    assert.deepEqual(at.page.errors, []);
    await at.page.close();
  });
}

test('a typed text is the name of the merge and is kept until the merge, and the picks are lost on a new commit of GitHub and on a reload', TIME, async (t) => {
  const talk = await conflicted(t);
  await stopped(talk);
  let at = await opened(talk);
  const pick = async (heading, text) => {
    await at.run(`${Q(GO)}.click()`);
    await at.until(BOTH, 30_000, [text, 'Current text 3']);
    await tap(at, `versionOf('${heading}')`);
    await at.shows('Commit and Sync', '', 'Merge origin/main into main');
    assert.deepEqual(await at.run(KINDS), ['check']);
  };
  await at.shows('Resolve', '1 conflict', 'Merge origin/main into main');
  await at.run(`${Q(MESSAGE)}.value = 'The review with Ben'`);
  await pick('Mine', 'GitHub text 3');
  assert.equal(await at.run(`${Q(MESSAGE)}.value`), 'The review with Ben', 'the typed text was lost by Resolve');
  talk.peerCommit('Ben', 'More edits of Ben', (s) => s.replace('GitHub text 3<', 'Last text 3<'));
  await at.run(`${Q(GO)}.click()`);
  await at.shows('Resolve', '1 conflict', 'Merge origin/main into main');
  await at.until(`!${Q(GO)}.hasAttribute('aria-busy')`);
  assert.deepEqual(await at.run(KINDS), ['C']);
  assert.equal(await at.run(`${Q(MESSAGE)}.value`), 'The review with Ben', 'the typed text was lost before the merge');
  await pick('Mine', 'Last text 3');
  await at.page.close();

  at = await opened(talk);
  await at.shows('Resolve', '1 conflict', 'Merge origin/main into main');
  assert.deepEqual(await at.run(KINDS), ['C']);
  await at.run(`${Q(MESSAGE)}.value = 'The review with Ben'`);
  await pick('GitHub', 'Last text 3');
  await at.run(`${Q(GO)}.click()`);
  await at.shows('Commit and Sync', '', 'No changes');
  await settled(at, 'Last text 3');
  await at.until(`!${Q(GO)}.hasAttribute('aria-busy')`);
  assert.equal(await at.run(`${Q(MESSAGE)}.value`), '');
  assert.deepEqual(subjects(talk, 4), ['The review with Ben', 'Slide 3', 'Mine', 'First outline']);
  assert.deepEqual(at.page.errors, []);
  await at.page.close();
});

test('the name of a merge is used once, also when the panel is closed before the merge is answered', TIME, async (t) => {
  const talk = await conflicted(t);
  await stopped(talk);
  const at = await opened(talk, { script: `${FINDERS}${SLOW_PAGE}` });
  await at.shows('Resolve', '1 conflict', 'Merge origin/main into main');
  await at.run(`${Q(MESSAGE)}.value = 'The review with Ben'`);
  await at.run(`${Q(GO)}.click()`);
  await at.until(BOTH, 30_000, ['GitHub text 3', 'Current text 3']);
  await tap(at, `versionOf('GitHub')`);
  await at.shows('Commit and Sync', '', 'Merge origin/main into main');
  await at.page.evaluate(`window.holdAnswer('/git/commit')`);
  await at.run(`(window.button = ${Q(GO)}).click()`);
  await at.page.waitFor(`window.answersHeld('/git/commit') === 1`, 15_000);
  await at.run(`${Q('.beeson-session-clock')}.click()`);
  await at.page.evaluate(`window.releaseAnswer('/git/commit')`);
  await at.until(`!window.button.hasAttribute('aria-busy')`);
  await at.run(`${Q('.beeson-session-clock')}.click()`);
  await at.shows('Commit and Sync', '', 'No changes');
  assert.equal(await at.run(`${Q(MESSAGE)}.value`), '');
  edit(talk, 'The text of slide 5', 'Text 5');
  await at.shows('Commit and Sync', '', 'Slide 5');
  await at.run(`${Q(GO)}.click()`);
  await at.shows('Commit and Sync', '', 'No changes');
  assert.deepEqual(subjects(talk, 2), ['Slide 5', 'The review with Ben']);
  assert.deepEqual(at.page.errors, []);
  await at.page.close();
});

test('a click on Resolve and a click on Commit and Sync are followed while the panel is loaded again', TIME, async (t) => {
  const talk = await conflicted(t);
  const at = await opened(talk, { script: `${FINDERS}${SLOW_PAGE}` });
  await at.shows('Commit and Sync', '', 'Slide 3');
  await at.page.waitFor(`performance.getEntriesByType('resource').some((e) => e.name.endsWith('/git/status?fetch=1'))`, 15_000);
  const loading = () => at.page.waitFor(`window.answersHeld('/git/status') === 1`, 15_000);
  const commits = (n) => at.page.waitFor(`performance.getEntriesByType('resource').filter((e) => e.name.endsWith('/git/commit')).length === ${n}`, 15_000);
  await at.page.evaluate(`window.holdAnswer('/git/status')`);
  await at.run(`${Q(GO)}.click()`);
  await commits(1);
  await loading();
  await at.run(`(() => { const client = window.BeesonSession.client(); client.on('history', () => (window.heard = true)); return client.transport.post('history/current/name', { token: client.token, name: 'Before the review' }); })()`);
  await at.until('window.heard');
  await at.page.evaluate(`window.releaseAnswer('/git/status'); window.holdAnswer('/git/status')`);
  await at.shows('Resolve', '1 conflict');
  await loading();
  await at.run(`${Q(GO)}.click()`);
  await at.until(BOTH, 30_000, ['GitHub text 3', 'Current text 3']);
  await tap(at, `versionOf('Mine')`);
  await at.shows('Commit and Sync', '', 'Merge origin/main into main');
  await at.run(`${Q(GO)}.click()`);
  await commits(2);
  await at.page.evaluate(`window.releaseAnswer('/git/status')`);
  await at.shows('Commit and Sync', '', 'No changes');
  assert.deepEqual(subjects(talk, 2), ['Merge origin/main into main', 'Slide 3']);
  assert.deepEqual(at.page.errors, []);
  await at.page.close();
});

async function pickedThenChanged(t, slides, change) {
  const talk = await conflicted(t, slides);
  await stopped(talk);
  const at = await opened(talk, { script: `${FINDERS}${SLOW_PAGE}` });
  const count = (n) => `${n} ${n === 1 ? 'conflict' : 'conflicts'}`;
  await at.shows('Resolve', count(slides.mine.length));
  await at.run(`${Q(MESSAGE)}.value = 'The review with Ben'`);
  await at.run(`${Q(GO)}.click()`);
  for (const n of slides.mine) {
    await at.until(BOTH, 30_000, [`GitHub text ${n}`, `Current text ${n}`]);
    await tap(at, `versionOf('Mine')`);
  }
  await at.shows('Commit and Sync', '', 'Merge origin/main into main');
  const loadAgain = async (name) => {
    await at.run(`(() => { const client = window.BeesonSession.client(); window.heard = false; client.on('history', () => (window.heard = true)); return client.transport.post('history/current/name', { token: client.token, name: '${name}' }); })()`);
    await at.until('window.heard');
  };
  await at.page.evaluate(`window.holdAnswer('/git/status')`);
  await loadAgain('Before the review');
  await at.page.waitFor(`window.answersHeld('/git/status') === 1`, 15_000);
  change(talk);
  edit(talk, 'The text of slide 5', 'Text 5');
  await settled(at, 'Text 5');
  await stopped(talk);
  await loadAgain('After the review');
  await at.page.evaluate(`window.holdAnswer('/git/deck'); window.releaseAnswer('/git/status')`);
  await at.page.waitFor(`window.answersHeld('/git/deck') === 1`, 15_000);
  assert.equal(await at.run(`${Q(GO)}.textContent`), 'Commit and Sync');
  assert.equal((await at.run(KINDS)).includes('C'), false);
  const state = async () => [
    await at.run(TEXT),
    gitAs('Pia', talk.dir, ['rev-parse', 'HEAD']),
    gitAs('Pia', talk.remote, ['rev-parse', 'main']),
    (await talk.api('git/status')).data.conflicts?.slides.length,
    await at.page.evaluate(`performance.getEntriesByType('resource').filter((e) => /\\/git\\/(resolve|commit)$/.test(e.name)).length`),
  ];
  const before = await state();
  const opens = async (left, kinds, texts) => {
    await at.page.evaluate(`window.releaseAnswer('/git/deck')`);
    await at.until(`!${Q(GO)}.hasAttribute('aria-busy')`);
    assert.deepEqual(await state(), before, 'something was written');
    await at.shows('Resolve', count(left), 'Merge origin/main into main');
    await at.until(BOTH, 30_000, texts);
    assert.deepEqual(await at.run(PICKS), FREE);
    assert.deepEqual(await at.run(KINDS), kinds);
    assert.equal(await at.run(`${Q(MESSAGE)}.value`), 'The review with Ben', 'the typed text was lost');
    assert.deepEqual(at.page.errors, []);
    await at.page.close();
  };
  return { at, opens };
}

const newerCommit = (talk) => talk.peerCommit('Ben', 'More edits of Ben', (s) => s.replace('GitHub text 3<', 'Last text 3<').replace('GitHub text 8<', 'Last text 8<'));

for (const [what, slides, change, left, kinds, texts] of [
  ['a newer commit of GitHub', { mine: [3, 8], other: [3, 8] }, newerCommit, 2, ['C', 'C'], ['Last text 3', 'Current text 3']],
  ['one more slide changed twice', { mine: [3], other: [3, 8] }, (talk) => edit(talk, 'The text of slide 8', 'Current text 8'), 1, ['check', 'C'], ['GitHub text 8', 'Current text 8']],
]) {
  test(`Commit and Sync writes nothing and opens the slide without a pick when ${what} is being loaded`, TIME, async (t) => {
    const { at, opens } = await pickedThenChanged(t, slides, change);
    await at.run(`${Q(GO)}.click()`);
    await opens(left, kinds, texts);
  });
}

test('a click on a version is not a pick of the newer version that is being loaded', TIME, async (t) => {
  const { at, opens } = await pickedThenChanged(t, { mine: [3, 8], other: [3, 8] }, newerCommit);
  await tap(at, `versionOf('Mine')`);
  await opens(2, ['C', 'C'], ['Last text 3', 'Current text 3']);
});

test('a viewer sees both versions of a slide changed twice, and can pick neither', TIME, async (t) => {
  const talk = await conflicted(t);
  await stopped(talk);
  await talk.invite('Vera', 'viewer');
  const at = await opened(talk, { name: 'Vera' });
  await at.shows('Resolve', '1 conflict', 'Merge origin/main into main');
  await at.run(`document.querySelector('.beeson-session-history .change').click()`);
  await at.until(BOTH, 30_000, ['GitHub text 3', 'Current text 3']);
  assert.deepEqual(await at.run(`[...document.querySelectorAll('${VIEW} .side button')].map((b) => [b.disabled, b.title])`), [[true, 'View only'], [true, 'View only']]);
  await tap(at, `versionOf('Mine')`);
  assert.deepEqual(await at.run(PICKS), FREE);
  assert.deepEqual(await at.run(KINDS), ['C']);
  assert.deepEqual(at.page.errors, []);
  await at.page.close();
});
