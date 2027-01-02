import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { launch } from '../../scripts/chrome.mjs';
import { click,  } from '../../test/helpers/editor.mjs';
import { callIn } from '../../test/helpers/apply.mjs';
import { gitAs, openTalk, rig, slide, SLIDES } from './helpers/history.mjs';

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

const unlink = (talk) => `Disconnect this talk from ${talk.remote}?`;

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
  assert.deepEqual(await at.page.evaluate('asked'), [link, unlink(talk), link, unlink(talk)]);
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
const LINK = `${CONNECT}.querySelector('.end a')`;
const CREATE = (name) => `https://github.com/new?owner=beeson-group&name=${name}&visibility=private`;
const BACK = `window.dispatchEvent(new Event('focus'))`;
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
    assert.deepEqual(await at.run(`[${Q(VIEW)}.querySelector('.info strong').textContent, ${Q(VIEW)}.querySelector('.info .sub').textContent]`), ['First outline', '2 slides edited since then']);
    assert.equal(await at.run(`(() => { const [a, b] = [...document.querySelectorAll('${VIEW} .box')].map((e) => e.getBoundingClientRect()); return a.bottom < b.top && a.left === b.left && a.width === b.width && b.right <= innerWidth; })()`), true, 'the slides are not one above the other');
    assert.equal(await at.run(PLACES, SHELL.filter((q) => mobile ? !/canvas/.test(q) : true)), mobile ? JSON.stringify(JSON.parse(places).filter((p) => !p.startsWith('.beeson-edit-canvas'))) : places, 'a part was moved by the open version');
    const buttons = await at.run(`[...document.querySelectorAll('${VIEW} button')].filter((b) => b.getClientRects().length).map((b) => { const r = b.getBoundingClientRect(); return [b.textContent || b.getAttribute('aria-label'), b.title, r.top, r.bottom <= document.querySelector('.beeson-edit-bottom').getBoundingClientRect().top]; })`);
    assert.deepEqual(buttons.map((b) => b[0]), [...(mobile ? ['Edited slides'] : []), 'Restore Slide', 'Restore All Slides', 'Close']);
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
    await at.until(`${Q(VIEW)}.querySelector('.info .sub').textContent === '1 slide edited since then'`);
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
    assert.deepEqual(await at.run(`[...${Q(VIEW)}.querySelectorAll('.info strong, .info .sub')].map((e) => e.textContent)`), ['Slide 3 was edited twice', '1 of 3 slides']);
    assert.match(await at.run(`versionOf('GitHub').querySelector('.label span').textContent`), /^Ben, \d+:\d\d [AP]M$/);
    assert.equal(await at.run(`versionOf('Mine').querySelector('.label span').textContent`), '');
    assert.deepEqual(await at.run(`[...document.querySelectorAll('${VIEW} button')].filter((b) => b.getClientRects().length && !b.matches('.side *')).map((b) => [b.textContent, b.getAttribute('aria-label'), b.title])`), [...(mobile ? [['', 'Edited slides', '']] : []), ['', 'Close', '']]);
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
    assert.equal(await at.run(`${Q(VIEW)}.querySelector('.info strong').textContent`), 'Slide 10 was edited twice');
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
