import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { launch } from '../../scripts/chrome.mjs';
import { loadConfig } from '../server/config.ts';
import { startAppServer } from '../server/http.ts';
import { coverOf, withCover } from '../server/verify.ts';
import { suggest } from '../web/src/suggest.ts';
import { dropper, stays } from './helpers/drop.mjs';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..');
const DAY = 86_400_000;
const WIDTHS = [1440, 390];
const KEYS = { Backspace: 8, Enter: 13, Escape: 27, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40 };

async function boot(t, extra = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'slides-home-test-'));
  const config = loadConfig({}, { port: 0, host: '127.0.0.1', repoRoot: REPO_ROOT, dataDir, adminLogins: ['ryne'], devAuth: true, secureCookies: false, idleEvictMs: 0, ...extra });
  let running = await startAppServer(config, { log: () => {} });
  t.after(async () => {
    await running.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  const restart = async () => {
    await running.close();
    return (running = await startAppServer(config, { log: () => {} }));
  };
  return { running, restart, dataDir, config };
}

async function call(base, path, { method = 'GET', cookie, body } = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { ...(cookie ? { cookie } : {}), ...(method === 'GET' ? {} : { origin: base, 'x-slides-app': '1', 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const bytes = Buffer.from(await res.arrayBuffer());
  let data = null;
  try {
    data = JSON.parse(bytes.toString('utf8'));
  } catch {}
  return { status: res.status, data, bytes, cookies: res.headers.getSetCookie() };
}

const person = (base, cookie, id) => ({
  id,
  cookie,
  get: (path) => call(base, path, { cookie }),
  post: (path, body = {}) => call(base, path, { method: 'POST', cookie, body }),
  put: (path, body) => call(base, path, { method: 'PUT', cookie, body }),
  patch: (path, body) => call(base, path, { method: 'PATCH', cookie, body }),
  remove: (path) => call(base, path, { method: 'DELETE', cookie }),
});

async function signIn(base, login, name = login) {
  const res = await call(base, '/api/auth/dev-login', { method: 'POST', body: { login, name, isOrgMember: true } });
  return person(base, res.cookies.find((c) => c.startsWith('slides_session=')).split(';')[0], res.data.user.id);
}

const create = async (who, title, more = {}) => (await who.post('/api/projects', { title, ...more })).data.project;

async function share(owner, project, who, login, role) {
  assert.equal((await owner.post(`/api/projects/${project.id}/shares`, { login, role })).status, 200);
  if (who) assert.equal((await who.post(`/api/projects/${project.id}/invite/respond`, { action: 'accept' })).status, 200);
}

function filesOf(dir, rel = '') {
  return Object.fromEntries(
    readdirSync(join(dir, rel), { withFileTypes: true })
      .flatMap((entry) => {
        const path = rel ? `${rel}/${entry.name}` : entry.name;
        return entry.isDirectory() ? [[`${path}/`, ''], ...Object.entries(filesOf(dir, path))] : [[path, createHash('sha256').update(readFileSync(join(dir, path))).digest('hex')]];
      })
      .sort(([a], [b]) => (a < b ? -1 : 1)),
  );
}

test('a deleted talk keeps every file for 30 days, and a restore brings back the same talk, also after a restart of the server', { timeout: 120_000 }, async (t) => {
  const { running: first, restart } = await boot(t);
  let running = first;
  let owner = await signIn(running.url, 'claudio');
  const editor = await signIn(running.url, 'ann');
  const talk = await create(owner, 'Generals');
  const api = `/api/projects/${talk.id}`;
  await share(owner, talk, editor, 'ann', 'editor');
  assert.equal((await owner.post(`${api}/show-link`, { enabled: true })).status, 200);
  const dir = running.pool.projectDir(talk.id);
  mkdirSync(join(dir, 'figures', 'deep'), { recursive: true });
  writeFileSync(join(dir, 'figures', 'deep', 'orbit.bin'), Buffer.from([0, 1, 2, 255]));
  mkdirSync(join(dir, '.git'), { recursive: true });
  writeFileSync(join(dir, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  await running.pool.lease(talk.id, talk.slug, talk.themeVersion, async (session) => {
    const at = session.authority.text.indexOf('Start editing here.');
    assert.equal(session.authority.enter([{ start: at, end: at + 5, text: 'Begin' }], 'p').answer.ok, true);
  });
  const listed = async (who) => (await who.get('/api/projects')).data;
  await new Promise((done) => setTimeout(done, 300));
  const before = (await listed(owner)).projects[0];

  assert.equal((await owner.remove(api)).status, 200);
  const kept = filesOf(dir);
  assert.match(readFileSync(join(dir, 'index.html'), 'utf8'), /Begin editing here/, 'the last edits are written before the talk is deleted');
  assert.ok(kept['figures/deep/orbit.bin'] && kept['.git/HEAD'] && kept['project.json']);
  for (const who of [owner, editor]) {
    assert.equal((await who.get(api)).status, 404);
    assert.deepEqual((await listed(who)).projects, []);
  }
  assert.deepEqual((await listed(owner)).deleted.map((p) => [p.id, p.title]), [[talk.id, 'Generals']]);
  assert.deepEqual((await listed(editor)).deleted, []);
  assert.equal((await fetch(`${running.url}/s/${before.showLinkToken}/`)).status, 404);

  running = await restart();
  owner = person(running.url, owner.cookie, owner.id);
  assert.deepEqual(await running.purgeDeleted(), []);
  assert.deepEqual(filesOf(dir), kept);
  assert.equal((await owner.post(`${api}/restore`)).status, 200);
  assert.deepEqual(filesOf(dir), kept);
  const after = await listed(owner);
  assert.deepEqual(after.deleted, []);
  assert.deepEqual(after.projects.map(({ thumbRev: _, ...p }) => p), [before].map(({ thumbRev: _, ...p }) => p));
  assert.equal((await person(running.url, editor.cookie).get(api)).data.project.role, 'editor');
  assert.equal((await fetch(`${running.url}/s/${before.showLinkToken}/`)).status, 200);
  assert.match((await owner.get(`${api}/files/index.html`)).bytes.toString('utf8'), /Begin editing here/);
});

test('a talk that is restored right after Delete is edited again at once', { timeout: 60_000 }, async (t) => {
  const { running } = await boot(t);
  const owner = await signIn(running.url, 'claudio');
  const talk = await create(owner, 'Undone');
  await running.pool.lease(talk.id, talk.slug, talk.themeVersion, async () => {});
  assert.equal((await owner.remove(`/api/projects/${talk.id}`)).status, 200);
  await assert.rejects(running.pool.get(talk.id, talk.slug, talk.themeVersion), /project not found/);
  assert.equal((await owner.post(`/api/projects/${talk.id}/restore`)).status, 200);
  assert.match((await running.pool.get(talk.id, talk.slug, talk.themeVersion)).authority.text, /Undone/);
});

test('only the owner deletes and restores a talk, and a request without a sign-in is refused', { timeout: 60_000 }, async (t) => {
  const { running } = await boot(t);
  const base = running.url;
  const [owner, editor, viewer, stranger, admin] = [await signIn(base, 'claudio'), await signIn(base, 'ann'), await signIn(base, 'vic'), await signIn(base, 'sam'), await signIn(base, 'ryne')];
  const talk = await create(owner, 'Guarded');
  const api = `/api/projects/${talk.id}`;
  await share(owner, talk, editor, 'ann', 'editor');
  await share(owner, talk, viewer, 'vic', 'viewer');
  const codes = async (run) => Promise.all([editor, viewer, stranger, admin, person(base)].map(async (who) => (await run(who)).status));
  const { slide } = (await owner.get(`${api}/slides`)).data.slides[1];
  assert.deepEqual(await codes((who) => who.remove(api)), [403, 403, 404, 404, 401]);
  assert.deepEqual(await codes((who) => who.put(`${api}/cover`, { slide })), [200, 403, 404, 404, 401]);
  assert.deepEqual(await codes((who) => who.patch(api, { title: 'Guarded' })), [200, 403, 404, 404, 401]);
  assert.deepEqual(await codes((who) => who.get(`${api}/slides`)), [200, 200, 404, 404, 401]);
  assert.equal((await owner.post(`${api}/restore`)).status, 404, 'a talk that is not deleted');
  assert.equal((await owner.remove(api)).status, 200);
  assert.deepEqual(await codes((who) => who.post(`${api}/restore`)), [404, 404, 404, 404, 401]);
  assert.equal((await owner.post(`${api}/restore`)).status, 200);
});

test('the files of a deleted talk are removed once 30 days are over, and not a minute earlier', { timeout: 60_000 }, async (t) => {
  const { running, dataDir } = await boot(t);
  const owner = await signIn(running.url, 'claudio');
  const [old, kept] = [await create(owner, 'Old'), await create(owner, 'Kept')];
  const dir = running.pool.projectDir(old.id);
  mkdirSync(join(dataDir, 'thumbs'), { recursive: true });
  for (const name of [`${old.id}-dark.jpg`, `${old.id}-light-12.jpg.stamp`, `${kept.id}-dark.jpg`]) writeFileSync(join(dataDir, 'thumbs', name), '');
  assert.equal((await owner.remove(`/api/projects/${old.id}`)).status, 200);
  const clock = Date.now.bind(Date);
  let shift = 30 * DAY - 60_000;
  t.mock.method(Date, 'now', () => clock() + shift);
  assert.deepEqual(await running.purgeDeleted(), []);
  assert.equal(existsSync(join(dir, 'index.html')), true);
  shift = 30 * DAY;
  assert.deepEqual(await running.purgeDeleted(), [old.id]);
  assert.equal(existsSync(dir), false);
  assert.equal(existsSync(running.pool.projectDir(kept.id)), true);
  assert.deepEqual(readdirSync(join(dataDir, 'thumbs')), [`${kept.id}-dark.jpg`]);
  assert.deepEqual(await running.purgeDeleted(), []);
});

test('the dashboard names the owner of a talk, whether it is shared, and the people who have it open', { timeout: 60_000 }, async (t) => {
  const { running } = await boot(t);
  const base = running.url;
  const owner = await signIn(base, 'claudio', 'Alice');
  const editor = await signIn(base, 'ann', 'Ben');
  const alone = await create(owner, 'Alone');
  const talk = await create(owner, 'Together');
  const cards = async (who) => Object.fromEntries((await who.get('/api/projects')).data.projects.map((p) => [p.title, { owner: p.owner.name, shared: p.shared, present: p.present.map((q) => q.name) }]));
  await share(owner, talk, null, 'ann', 'editor');
  assert.equal((await cards(owner)).Together.shared, false, 'an invitation without an answer');
  await share(owner, talk, editor, 'ann', 'editor');
  assert.deepEqual(await cards(owner), { Alone: { owner: 'Alice', shared: false, present: [] }, Together: { owner: 'Alice', shared: true, present: [] } });
  const session = await running.pool.get(talk.id, talk.slug, talk.themeVersion);
  for (const [who, name] of [[editor, 'Ben'], [editor, 'Ben'], [owner, 'Alice']]) session.people.hello(name, null, null, false, false, { userId: who.id, name, role: 'editor' });
  assert.deepEqual((await cards(editor)).Together, { owner: 'Alice', shared: true, present: ['Ben', 'Alice'] });
  const { present } = (await owner.get('/api/projects')).data.projects.find((p) => p.id === talk.id);
  assert.deepEqual(present.map((p) => p.color), [0, 1]);
  assert.equal((await owner.get('/api/projects')).data.projects.find((p) => p.id === alone.id).people, undefined);
});

const deck = (...slides) => `<div class="reveal"><div class="slides">${slides.join('')}</div></div>`;

test('the cover is the slide with the attribute data-cover, else the first slide that is shown', () => {
  const plain = deck('<section>a</section>', '<section class="b"><section>b1</section><section>b2</section></section>', '<section>c</section>');
  assert.equal(coverOf(plain), 1);
  assert.equal(coverOf(deck('<section data-visibility="hidden">a</section>', '<section>b</section>')), 2);
  const covered = withCover(plain, 3);
  assert.equal(covered, plain.replace('<section>b2', '<section data-cover>b2'));
  assert.equal(coverOf(covered), 3);
  assert.equal(withCover(covered, 4), plain.replace('<section>c', '<section data-cover>c'));
  assert.equal(coverOf(covered.replace('<section>a', '<section>new</section><section>a')), 4, 'the cover follows its slide');
  assert.equal(withCover(covered, 3), covered);
  assert.throws(() => withCover(plain, 5), /slide not found/);
});

test('the slide that was chosen is made the cover, also after a slide is inserted before it, with the edits of an open session kept', { timeout: 60_000 }, async (t) => {
  const { running } = await boot(t);
  const owner = await signIn(running.url, 'claudio');
  const talk = await create(owner, 'Covered');
  const api = `/api/projects/${talk.id}`;
  const slides = async (id = talk.id) => (await owner.get(`/api/projects/${id}/slides`)).data;
  const before = await slides();
  assert.deepEqual([before.slides.length, before.cover], [2, 1]);
  const session = await running.pool.get(talk.id, talk.slug, talk.themeVersion);
  const at = session.authority.text.search(/<section>\s*<h2>First slide/);
  const equal = '<section><h2>Equal</h2></section>';
  session.authority.enter([{ start: at, end: at, text: equal + equal }], 'p');
  assert.equal((await owner.put(`${api}/cover`, { slide: before.slides[1].slide })).status, 200);
  const file = () => readFileSync(join(running.pool.projectDir(talk.id), 'index.html'), 'utf8');
  for (const html of [session.authority.text, file()]) assert.match(html, /<h2>Equal<[^]*<section data-cover>\s*<h2>First slide/);
  const now = await slides();
  assert.equal(now.cover, 4);
  for (const slide of [0, 2, '2', null, undefined, before.slides[1].at]) assert.equal((await owner.put(`${api}/cover`, { slide })).status, 404);
  assert.equal((await owner.put(`${api}/cover`, { slide: now.slides[2].slide })).status, 200);
  assert.equal((await slides()).cover, 3, 'another slide with the same content is made the cover');
  const copy = (await owner.post(`${api}/duplicate`)).data.project;
  assert.equal((await slides(copy.id)).cover, 3, 'a duplicate loses the cover');
});

test('the picture of a slide is taken after its steps are shown, with nothing left of the slide before', { timeout: 60_000 }, async (t) => {
  const { running, config } = await boot(t);
  const owner = await signIn(running.url, 'claudio');
  const talk = await create(owner, 'Settled');
  const dir = running.pool.projectDir(talk.id);
  const html = readFileSync(join(dir, 'index.html'), 'utf8').replace('Start editing here.', 'Start editing here.</p><p class="fragment">The last step.');
  writeFileSync(join(dir, 'index.html'), html);
  const pictures = [];
  await running.verifier.thumbnails(dir, config.currentThemeVersion, 'dark', false, [1, 2, 2, 2], (_slide, picture) => pictures.push(picture.toString('base64')));
  assert.notEqual(pictures[0], pictures[1]);
  assert.equal(pictures[1], pictures[2]);
  assert.equal(pictures[1], pictures[3]);
});

const ITEMS = `[...document.querySelectorAll('.menu [role=menuitem]')].map((i) => i.textContent)`;
const TITLES = `[...document.querySelectorAll('.tile .title')].map((e) => e.textContent)`;
const DIALOG = `document.querySelector('.dialog')?.getAttribute('aria-label')`;
const IN_PAGE = `function (act, selector, text, box, inner) {
  const named = [...document.querySelectorAll(selector)].find((e) => e.textContent.trim() === text);
  const part = box ? named?.closest(box)?.querySelector(inner) : named;
  if (act === 'click') part?.click();
  return part?.textContent ?? null;
}`;
const button = (label) => ['button', label];
const item = (label) => ['.menu [role=menuitem]', label];
const tile = (title, inner) => ['.tile .title', title, '.tile', inner];
const bar = (title, inner) => ['.invite strong', title, '.invite', inner];
const places = (selector) => `Object.fromEntries([...document.querySelectorAll('${selector}')].map((e, i) => { const r = e.getBoundingClientRect(); return [i + ' ' + e.localName + '.' + (e.getAttribute('class') ?? ''), [r.left, r.top, r.width, r.height].map((n) => Math.round(n * 10) / 10).join(' ')]; }))`;

async function browse(t) {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  return async (who, base, { width = 1440, height = 844, scheme = 'dark', path = '/' } = {}) => {
    const page = await browser.newPage({ width, height, mobile: width < 600 });
    await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
    const [name, value] = who.cookie.split('=');
    await page.send('Network.setCookie', { name, value, url: base });
    await page.goto(`${base}${path}`);
    await page.waitFor(`!!document.querySelector('.me')`);
    const inPage = async (...values) => {
      const { result: root } = await page.send('Runtime.evaluate', { expression: 'window' });
      const { result, exceptionDetails } = await page.send('Runtime.callFunctionOn', { objectId: root.objectId, functionDeclaration: IN_PAGE, arguments: values.map((value) => ({ value })), returnByValue: true });
      assert.equal(exceptionDetails, undefined);
      return result.value;
    };
    const textOf = (target) => inPage('read', ...target);
    const until = async (check, what, ms = 8000) => {
      for (const end = Date.now() + ms; !(await check()); await new Promise((done) => setTimeout(done, 50))) assert.ok(Date.now() < end, `timed out waiting for ${what}`);
    };
    const shown = (target) => until(async () => (await textOf(target)) !== null, target.join(' '));
    const press = (target) => until(async () => (await inPage('click', ...target)) !== null, target.join(' '));
    const click = async (selector) => {
      await page.waitFor(`!!document.querySelector('${selector}')`, 8000);
      await page.evaluate(`document.querySelector('${selector}').click()`);
    };
    const choose = async (title, label) => {
      await press(tile(title, '.more'));
      await press(item(label));
    };
    const key = async (name) => {
      for (const type of ['keyDown', 'keyUp']) await page.send('Input.dispatchKeyEvent', { type, key: name, code: name, windowsVirtualKeyCode: KEYS[name], text: type === 'keyDown' && name === 'Enter' ? '\r' : undefined });
    };
    return Object.assign(page, { textOf, until, shown, press, click, choose, key });
  };
}

const ENTRIES = `[...document.querySelectorAll('.menu [role^=menuitem]')].map((i) => i.textContent)`;
const RED = `document.querySelector('.menu .danger')`;
const ERROR_COLOR = `(() => { const e = document.createElement('i'); e.style.color = 'var(--error)'; document.body.append(e); const { color } = getComputedStyle(e); e.remove(); return color; })()`;

async function asksTwice(page, { width, open, label, verb = label, others, kept }) {
  const clicks = async (at, count) => {
    for (let n = 1; n <= count; n++) {
      if (width < 600) {
        await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] });
        await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      } else for (const type of ['mousePressed', 'mouseReleased']) await page.send('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: n });
    }
  };
  const rest = await page.evaluate(places(others));
  assert.ok(Object.keys(rest).length > 10, others);
  await open();
  await page.shown(item(label));
  const entries = await page.evaluate(ENTRIES);
  assert.equal(entries.at(-1), label, 'the red entry is the last one');
  assert.equal(await page.evaluate(`${RED}.previousElementSibling?.getAttribute('role') ?? null`), entries.length > 1 ? 'separator' : null);
  assert.equal(await page.evaluate(`getComputedStyle(${RED}).color`), await page.evaluate(ERROR_COLOR));
  const menu = await page.evaluate(places('.menu'));
  const shows = async (expected, focused, what) => {
    const read = `[${ENTRIES}, document.activeElement.textContent]`;
    await page.waitFor(`JSON.stringify(${read}) === ${JSON.stringify(JSON.stringify([expected, focused]))}`, 3000).catch(() => {});
    assert.deepEqual(await page.evaluate(read), [expected, focused], `${label}: ${what} at ${width} px`);
    assert.deepEqual(await page.evaluate(places('.menu')), menu, `${label}: the menu after ${what} at ${width} px`);
    assert.deepEqual(await page.evaluate(places(others)), rest, `${label}: the other parts after ${what} at ${width} px`);
    assert.equal(await kept(), true, `${label} is run by ${what} at ${width} px`);
  };
  const asked = (what, focused = 'Cancel') => shows([...entries.slice(0, -1), 'Cancel', verb], focused, what);
  const back = (what) => shows(entries, label, what);
  for (const share of [0.2, 0.8]) {
    const at = await page.evaluate(`(() => { const r = ${RED}.getBoundingClientRect(); return { x: r.left + r.width * ${share}, y: r.top + r.height / 2 }; })()`);
    await clicks(at, 1);
    await asked('one click');
    if (width > 600) {
      for (const x of [at.x + 1, at.x]) await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y: at.y });
      await asked('a move of the mouse');
    }
    await page.key('Enter');
    await back('Return after one click');
    await clicks(at, 2);
    await back('a double click');
  }
  await page.key('Enter');
  await asked('Return');
  await page.key('ArrowRight');
  await asked('the right arrow key', verb);
  await page.key('Escape');
  await back('Escape');
  await page.key('Escape');
  await page.waitFor(`!${RED}`);
  await open();
  await page.press(item(label));
  await page.press(['.menu .danger', verb]);
  await page.waitFor(`!document.querySelector('.menu')`);
  await page.until(async () => !(await kept()), `${label} at ${width} px`);
}

const edited = (running, project, days) => {
  running.store.state.projects.find((p) => p.id === project.id).updatedAt = Date.now() - days * DAY;
};

test('the home page is one list by the last edit, with the marks beside the name and the account at the bottom left', { timeout: 120_000 }, async (t) => {
  const { running } = await boot(t);
  const base = running.url;
  const [alice, ben, admin] = [await signIn(base, 'alice', 'Alice'), await signIn(base, 'ben', 'Ben'), await signIn(base, 'ryne', 'Ryne')];
  const [alone, together, bens, seen] = [await create(alice, 'Alone'), await create(alice, 'Together'), await create(ben, 'From Ben'), await create(ben, 'Only seen')];
  await share(alice, together, ben, 'ben', 'editor');
  await share(ben, bens, alice, 'alice', 'editor');
  await share(ben, seen, alice, 'alice', 'viewer');
  for (const [project, days] of [[alone, 1.5], [together, 8], [bens, 0.1], [seen, 3]]) edited(running, project, days);
  const session = await running.pool.get(together.id, together.slug, together.themeVersion);
  session.people.hello('c', null, null, false, false, { userId: ben.id, name: 'Ben', role: 'editor' });
  const open = await browse(t);
  await Promise.all(
    WIDTHS.map(async (width) => {
      const page = await open(alice, base, { width });
      await page.waitFor(`document.querySelectorAll('.tile').length === 4`);
      assert.deepEqual(await page.evaluate(TITLES), ['From Ben', 'Alone', 'Only seen', 'Together']);
      assert.equal(await page.evaluate(`!!document.querySelector('.side, nav, h1, input')`), false, 'no sidebar, tab, heading, or search field');
      assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('.tile')].map((e) => [...e.querySelectorAll('.name > :not(.title)')].map((m) => m.getAttribute('aria-label') ?? m.getAttribute('title') ?? m.textContent))`), [['Ben'], [], ['Ben', 'View only'], ['Shared']]);
      assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('.tile .meta')].map((e) => e.textContent)`), ['2 hours ago', 'yesterday', '3 days ago', '1 week ago']);
      assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('.tile')].map((e) => [...e.querySelectorAll('.people > *')].map((p) => p.getAttribute('aria-label')))`), [[], [], [], ['Ben']]);
      const card = await page.evaluate(`(() => { const box = (s) => document.querySelector(s).getBoundingClientRect(); const [c, s, me] = ['.tile', '.tile .thumb', '.me'].map(box); return { taller: c.height - 8 - ((c.width - 8) * 9) / 16, border: getComputedStyle(document.querySelector('.tile')).borderTopWidth, round: [...document.querySelectorAll('.avatar')].map((a) => a.offsetWidth + ' ' + (a.offsetWidth === a.offsetHeight && getComputedStyle(a).borderRadius)), left: me.left, bottom: innerHeight - me.bottom, wide: document.documentElement.scrollWidth > innerWidth }; })()`);
      assert.ok(Math.abs(card.taller - 26) < 0.6, `${card.taller} px taller than the slide`);
      assert.deepEqual({ ...card, taller: 26 }, { taller: 26, border: '4px', round: ['18 50%', '18 50%', '25 50%', '32 50%'], left: 20, bottom: 20, wide: false });

      const rest = await page.evaluate(places('.tool, .tool *, .me, .tile, .tile :not(img, .menu, .menu *)'));
      for (const [title, items] of [['Alone', ['Rename', 'Set Cover…', 'Share', 'Duplicate', 'Delete']], ['From Ben', ['Rename', 'Set Cover…', 'Share', 'Duplicate']], ['Only seen', ['Share', 'Duplicate']]]) {
        await page.press(tile(title, '.more'));
        await page.waitFor(`!!document.querySelector('.menu')`);
        assert.deepEqual(await page.evaluate(ITEMS), items, title);
        assert.deepEqual(await page.evaluate(places('.tool, .tool *, .me, .tile, .tile :not(img, .menu, .menu *)')), rest);
        await page.key('Escape');
        await page.waitFor(`!document.querySelector('.menu')`);
      }
      await page.click('.me');
      await page.waitFor(`!!document.querySelector('.menu')`);
      assert.deepEqual(await page.evaluate(ITEMS), ['Logos…', 'CLI tokens…', 'Sign Out']);
      assert.match(await page.evaluate(`document.querySelector('.menu').textContent`), /^Alice/);
      assert.ok(await page.evaluate(`document.querySelector('.menu').getBoundingClientRect().bottom <= document.querySelector('.me').getBoundingClientRect().top`));
      assert.deepEqual(await page.evaluate(places('.tool, .tool *, .me, .tile, .tile :not(img, .menu, .menu *)')), rest);
    }),
  );
  const page = await open(admin, base);
  await page.click('.me');
  await page.waitFor(`!!document.querySelector('.menu')`);
  assert.deepEqual(await page.evaluate(ITEMS), ['Logos…', 'CLI tokens…', 'Administration', 'Sign Out']);
  await page.press(item('Administration'));
  await page.waitFor(`location.pathname === '/admin' && !!document.querySelector('.admin .table')`);
  await page.click('.brand');
  await page.waitFor(`location.pathname === '/' && !document.querySelector('.admin')`);
  await page.goto(`${base}/shared`);
  await page.waitFor(`!!document.querySelector('.content')`);
});

test('Rename changes the name in place, and Escape keeps the old one', { timeout: 60_000 }, async (t) => {
  const { running } = await boot(t);
  const alice = await signIn(running.url, 'alice', 'Alice');
  for (const title of ['First', 'Second']) await create(alice, title);
  const open = await browse(t);
  for (const width of WIDTHS) {
    const page = await open(alice, running.url, { width });
    const all = places('.tool, .tool *, .me, .tile, .tile :not(input, img)');
    await page.waitFor(`document.querySelectorAll('.tile').length === 2`);
    const [name] = await page.evaluate(TITLES);
    const rest = await page.evaluate(all);
    await page.choose(name, 'Rename');
    await page.waitFor(`document.activeElement.matches('.tile input')`);
    assert.equal(await page.evaluate(`document.activeElement.value`), name);
    assert.deepEqual(await page.evaluate(all), rest);
    await page.send('Input.insertText', { text: 'Never' });
    await page.key('Escape');
    await page.waitFor(`!document.querySelector('.tile input')`);
    assert.equal((await page.evaluate(TITLES))[0], name);
    await page.choose(name, 'Rename');
    await page.waitFor(`document.activeElement.matches('.tile input')`);
    await page.send('Input.insertText', { text: `Renamed ${width}` });
    await page.key('Enter');
    await page.waitFor(`!document.querySelector('.tile input') && ${TITLES}[0] === 'Renamed ${width}'`);
    await page.waitFor(`fetch('/api/projects').then((r) => r.json()).then((d) => d.projects.some((p) => p.title === 'Renamed ${width}'))`);
  }
});

test('Set Cover… shows every slide with its number, and a click on one makes it the cover', { timeout: 90_000 }, async (t) => {
  const { running } = await boot(t);
  const alice = await signIn(running.url, 'alice', 'Alice');
  const talk = await create(alice, 'SciTech 2027');
  const open = await browse(t);
  const page = await open(alice, running.url);
  const PICTURE = `document.querySelector('.tile .thumb img')?.src`;
  await page.waitFor(`!!${PICTURE}`, 30_000);
  const before = await page.evaluate(PICTURE);
  await page.choose('SciTech 2027', 'Set Cover…');
  await page.waitFor(`document.querySelectorAll('.dialog .covers button').length === 2`);
  assert.equal(await page.evaluate(DIALOG), 'Cover of SciTech 2027');
  const COVERS = `[...document.querySelectorAll('.dialog .covers button')].map((b) => [b.textContent, b.getAttribute('aria-pressed')])`;
  assert.deepEqual(await page.evaluate(COVERS), [['1', 'true'], ['2', 'false']]);
  const rest = await page.evaluate(places('.dialog, .dialog :not(img)'));
  await page.waitFor(`[...document.querySelectorAll('.dialog .covers button')].every((b) => b.querySelector('img')?.naturalWidth > 0)`, 30_000);
  assert.deepEqual(await page.evaluate(places('.dialog, .dialog :not(img)')), rest, 'the slides are moved when their pictures arrive');
  await page.press(['.dialog .covers button', '2']);
  await page.waitFor(`!document.querySelector('.dialog')`);
  assert.ok(await page.evaluate(`!!${PICTURE}`), 'the old cover is shown until the new one is drawn');
  await page.until(async () => (await page.evaluate(PICTURE)) !== before, 'the new cover', 30_000);
  assert.equal((await alice.get(`/api/projects/${talk.id}/slides`)).data.cover, 2);
});

async function covered(t, count) {
  const { running, dataDir } = await boot(t);
  const alice = await signIn(running.url, 'alice', 'Alice');
  const talk = await create(alice, 'Many slides');
  const file = join(running.pool.projectDir(talk.id), 'index.html');
  const write = (...texts) =>
    writeFileSync(file, readFileSync(file, 'utf8').replace(/<div class="slides">[^]*<\/section>/, () => `<div class="slides">\n${texts.map((text) => `<section><h2>${text}</h2></section>`).join('\n')}`));
  const names = Array.from({ length: count }, (_, i) => `Slide ${i + 1}`);
  write(...names);
  const slides = async (mode = 'dark') => (await alice.get(`/api/projects/${talk.id}/slides?mode=${mode}`)).data.slides;
  const ready = async () => {
    for (const mode of ['dark', 'light']) for (const end = Date.now() + 60_000; (await slides(mode)).some((slide) => 'old' in slide); await new Promise((done) => setTimeout(done, 100))) assert.ok(Date.now() < end, 'the pictures were not rendered');
  };
  const asked = [];
  running.server.on('request', (req) => asked.push(new URL(req.url, running.url)));
  const pictures = () => asked.filter((url) => url.pathname.endsWith('/thumb') && url.searchParams.has('slide')).map((url) => url.searchParams.get('slide'));
  const covers = () => asked.filter((url) => url.pathname.endsWith(`${talk.id}/thumb`) && !url.searchParams.has('slide')).length;
  const lists = () => asked.filter((url) => url.pathname.endsWith('/slides')).length;
  return { running, alice, talk, write, names, slides, ready, pictures, covers, lists, clear: () => asked.splice(0) };
}

const TILES = `[...document.querySelectorAll('.dialog .covers img')]`;
const inView = `${TILES}.filter((image) => { const [a, b] = [image, image.closest('.dialog')].map((e) => e.getBoundingClientRect()); return a.top < Math.min(b.bottom, innerHeight) && a.bottom > Math.max(b.top, 0); })`;
const DISPLAYED = `(() => { const tiles = ${inView}; return tiles.length > 0 && tiles.every((image) => image.complete && image.naturalWidth > 0); })()`;

const answered = async (page, pictures) => {
  for (let before = -1; before !== pictures().length; ) {
    before = pictures().length;
    await page.evaluate(`new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))).then(() => fetch('/api/projects')).then(() => {})`);
  }
};

test('the pictures are fetched when the menu of a talk is opened, the tiles in view first, and Set Cover asks for none again', { timeout: 120_000 }, async (t) => {
  const { running, alice, slides, ready, pictures, lists, clear } = await covered(t, 40);
  await ready();
  const keys = (await slides()).map(({ at }) => at);
  const open = await browse(t);
  const page = await open(alice, running.url);
  await page.press(tile('Many slides', '.more'));
  await page.until(() => pictures().length === 40, 'the pictures');
  assert.deepEqual(pictures().slice(0, 24).sort(), keys.slice(0, 24).sort());
  await page.waitFor(`performance.getEntriesByType('resource').filter((e) => e.name.includes('/thumb?slide=')).length === 40`);
  for (const visit of ['the first', 'a second']) {
    clear();
    if (visit === 'a second') {
      await page.goto(`${running.url}/`);
      await page.press(tile('Many slides', '.more'));
    }
    await page.press(item('Set Cover…'));
    await page.waitFor(DISPLAYED);
    await page.evaluate(`${TILES}.at(-1).scrollIntoView()`);
    await page.waitFor(DISPLAYED);
    assert.deepEqual(pictures(), [], `${visit} opening asks for a picture that is in the browser`);
    assert.ok(lists() <= 2);
  }
});

test('nothing is fetched before Set Cover on a phone or while data is saved, and then only the tiles near the view', { timeout: 120_000 }, async (t) => {
  const { running, alice, ready, pictures, lists, clear } = await covered(t, 60);
  await ready();
  const open = await browse(t);
  for (const [size, saving] of [[{ width: 390, height: 844 }, false], [{ width: 1440, height: 844 }, true]]) {
    const page = await open(alice, running.url, size);
    if (saving) await page.send('Emulation.setDataSaverOverride', { dataSaverEnabled: true });
    clear();
    await page.press(tile('Many slides', '.more'));
    await page.shown(item('Set Cover…'));
    await answered(page, pictures);
    assert.deepEqual([pictures().length, lists()], [0, 0], 'fetched before the click');
    await page.press(item('Set Cover…'));
    await page.waitFor(DISPLAYED);
    await answered(page, pictures);
    assert.ok(pictures().length < 60, `${pictures().length} pictures were fetched for the tiles in view`);
  }
});

test('the old picture of a changed slide is displayed until the new one is rendered, and the late one is cached', { timeout: 120_000 }, async (t) => {
  const { running, alice, write, names, slides, ready, pictures, covers, clear } = await covered(t, 6);
  await ready();
  const old = (await slides()).map(({ at }) => at);
  const draw = running.verifier.thumbnails.bind(running.verifier);
  let release;
  const held = new Promise((done) => (release = done));
  running.verifier.thumbnails = async (...args) => (await held, draw(...args));
  write('Another first', 'Another second', ...names.slice(2));
  const open = await browse(t);
  const page = await open(alice, running.url);
  const COVER = `document.querySelector('.tile .thumb img')`;
  await page.waitFor(`${COVER}?.naturalWidth > 0`);
  assert.equal(await page.evaluate(`new URL(${COVER}.src).searchParams.get('at')`), old[0]);
  await page.choose('Many slides', 'Set Cover…');
  await page.waitFor(DISPLAYED);
  const KEYS = `${TILES}.map((image) => new URL(image.src).searchParams.get('slide'))`;
  assert.deepEqual(await page.evaluate(KEYS), old);
  const places = `[...document.querySelectorAll('.dialog, .dialog *')].map((e) => { const r = e.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].join(' '); })`;
  const rest = await page.evaluate(places);
  await page.evaluate(`window.blank = 0; window.tiles = ${TILES}; (function look() { if (window.tiles.some((image) => !image.isConnected || (image.complete && !image.naturalWidth))) window.blank++; requestAnimationFrame(look); })()`);
  release();
  await page.until(async () => (await page.evaluate(KEYS)).every((key, i) => (key === old[i]) === i > 1), 'the new pictures', 30_000);
  await page.waitFor(DISPLAYED);
  assert.equal(await page.evaluate('window.blank'), 0, 'a tile is blank');
  assert.deepEqual(await page.evaluate(places), rest);
  const now = await page.evaluate(KEYS);
  await page.until(async () => (await page.evaluate(`new URL(${COVER}.src).searchParams.get('at')`)) === now[0], 'the new cover', 30_000);
  clear();
  await page.goto(`${running.url}/`);
  await page.waitFor(`${COVER}?.naturalWidth > 0`);
  await page.choose('Many slides', 'Set Cover…');
  await page.waitFor(DISPLAYED);
  assert.deepEqual(await page.evaluate(KEYS), now);
  assert.deepEqual([pictures(), covers()], [[], 0], 'a picture that came late is fetched again');
});

const COVERS = `[...document.querySelectorAll('.dialog .covers button')]`;

test('Set Cover shows no list of an earlier opening, keeps its tiles in place, and sets the slide that is displayed', { timeout: 120_000 }, async (t) => {
  const open = await browse(t);
  for (const width of WIDTHS) {
    const { running, alice, talk, write, names, ready, lists, clear } = await covered(t, 4);
    await ready();
    const page = await open(alice, running.url, { width });
    await page.choose('Many slides', 'Set Cover…');
    await page.waitFor(`${COVERS}.length === 4`);
    await page.key('Escape');
    await page.waitFor(`!document.querySelector('.dialog')`);
    await page.evaluate(`(() => { const ask = window.fetch; window.held = new Promise((done) => (window.release = done)); window.fetch = async (...args) => (String(args[0]).includes('/slides') && (await window.held), ask(...args)); })()`);
    const draw = running.verifier.thumbnails;
    let go;
    const held = new Promise((done) => (go = done));
    running.verifier.thumbnails = async (...args) => (await held, draw.apply(running.verifier, args));
    write('Before', ...names);
    await page.choose('Many slides', 'Set Cover…');
    await page.waitFor(`!!document.querySelector('.dialog .covers')`);
    assert.equal(await page.evaluate(`${COVERS}.length`), 0, 'the list of the last opening is displayed');
    await page.evaluate('window.release()');
    await page.waitFor(`${COVERS}.length === 5`);
    const tiles = `${COVERS}.map((b) => { const r = b.getBoundingClientRect(); return [b.textContent, b.querySelector('img')?.src, r.x, r.y, r.width, r.height].join(' '); })`;
    const rest = await page.evaluate(tiles);
    write('First', 'Second', 'Before', ...names);
    clear();
    await page.until(() => lists() > 2, 'the list to be asked for again');
    assert.deepEqual(await page.evaluate(tiles), rest, 'the tiles are moved while the dialog is open');
    await page.press(['.dialog .covers button', '4']);
    const html = () => readFileSync(join(running.pool.projectDir(talk.id), 'index.html'), 'utf8');
    await page.until(() => html().includes('data-cover'), 'the cover');
    assert.match(html(), /<section data-cover><h2>Slide 3</, 'another slide than the one displayed is the cover');
    go();
  }
});

test('a list or a picture whose request failed is asked for again while Set Cover is open, and the error is told once', { timeout: 120_000 }, async (t) => {
  const { running, alice, ready } = await covered(t, 4);
  await ready();
  const open = await browse(t);
  for (const width of WIDTHS) {
    const page = await open(alice, running.url, { width });
    const failing = async (...urls) => {
      await page.send('Network.enable');
      await page.send('Network.setBlockedURLs', { urls });
      await page.evaluate(`window.failed = 0`);
    };
    await page.evaluate(`(() => { const ask = window.fetch; window.fetch = (...args) => ask(...args).catch((e) => { window.failed++; throw e; }); addEventListener('error', () => window.failed++, true); })()`);
    await page.evaluate(`window.notes = 0; new MutationObserver((all) => { for (const { addedNodes } of all) for (const node of addedNodes) if (node.matches?.('.toast.error')) window.notes++; }).observe(document.body, { childList: true, subtree: true })`);
    await failing('*/slides?*');
    await page.choose('Many slides', 'Set Cover…');
    await page.waitFor('window.failed > 1');
    assert.equal(await page.evaluate(`${COVERS}.length`), 0);
    assert.equal(await page.evaluate('window.notes'), 1);
    await failing('*/thumb?slide=*');
    await page.waitFor(`${COVERS}.length === 4`);
    await page.waitFor('window.failed > 4');
    assert.equal(await page.evaluate(`${TILES}.filter((image) => image.naturalWidth).length`), 0);
    await failing();
    await page.waitFor(`${TILES}.length === 4 && ${DISPLAYED}`);
  }
});

test('the address of a picture keeps its picture, and a changed cover has another address', { timeout: 120_000 }, async (t) => {
  const { running, alice, talk, ready, slides } = await covered(t, 2);
  await ready();
  const at = async () => (await alice.get('/api/projects')).data.projects[0].thumbRev;
  const thumb = async (key) => {
    const res = await fetch(`${running.url}/api/projects/${talk.id}/thumb?mode=dark&at=${key}`, { headers: { cookie: alice.cookie } });
    return { cache: res.headers.get('cache-control'), picture: createHash('sha256').update(Buffer.from(await res.arrayBuffer())).digest('hex') };
  };
  const first = await at();
  const before = await thumb(first);
  assert.match(before.cache, /immutable/);
  await alice.put(`/api/projects/${talk.id}/cover`, { slide: (await slides())[1].slide });
  const second = await at();
  assert.notEqual(second, first);
  assert.deepEqual(await thumb(first), before);
  const after = await thumb(second);
  assert.match(after.cache, /immutable/);
  assert.notEqual(after.picture, before.picture);
  assert.deepEqual(await thumb('unknown'), { cache: 'private, no-cache', picture: after.picture });
});

test('a home page that was left open while the cover changed shows the new cover once it is seen again', { timeout: 120_000 }, async (t) => {
  const { running, alice, talk, ready, slides } = await covered(t, 3);
  await ready();
  const open = await browse(t);
  const page = await open(alice, running.url);
  const COVER = `document.querySelector('.tile .thumb img')`;
  const shown = () => page.evaluate(`${COVER}?.naturalWidth > 0 && new URL(${COVER}.src).searchParams.get('at')`);
  const all = await slides();
  for (const { slide, at } of [all[0], all[1], all[2], all[0]]) {
    assert.equal((await alice.put(`/api/projects/${talk.id}/cover`, { slide })).status, 200);
    await page.evaluate(`document.dispatchEvent(new Event('visibilitychange'))`);
    await page.until(async () => (await shown()) === at, 'the new cover');
  }
});

test('a cover has another address with a theme of other content under the same version', { timeout: 60_000 }, async (t) => {
  let talk;
  const covers = [];
  for (const css of ['h2 {}', 'h2 {}', 'h2 { color: red; }']) {
    const { running, dataDir } = await boot(t);
    mkdirSync(join(dataDir, 'themes', '0.0.1', 'theme'), { recursive: true });
    writeFileSync(join(dataDir, 'themes', '0.0.1', 'theme', 'beeson.css'), css);
    const alice = await signIn(running.url, 'alice', 'Alice');
    const { id } = await create(alice, 'Themed');
    const dir = running.pool.projectDir(id);
    if (talk) cpSync(talk, dir, { recursive: true });
    talk ??= dir;
    for (const name of readdirSync(dir, { recursive: true })) utimesSync(join(dir, name), 1, 1);
    running.store.state.projects.find((p) => p.id === id).themeVersion = '0.0.1';
    covers.push((await alice.get('/api/projects')).data.projects[0].thumbRev);
  }
  assert.equal(covers[0], covers[1]);
  assert.notEqual(covers[0], covers[2]);
});

test('the pictures of a talk are rendered once, also when the store and project.json name another kind', { timeout: 60_000 }, async (t) => {
  const { running, alice, talk, ready } = await covered(t, 2);
  running.store.state.projects.find((p) => p.id === talk.id).kind = 'poster';
  let rendered = 0;
  running.verifier.thumbnails = async (_root, _theme, _mode, _poster, slides, keep) => {
    for (const slide of slides) await keep(slide, Buffer.from(`picture ${rendered++}`));
  };
  await ready();
  for (let visit = 0; visit < 3; visit++) {
    const [card] = (await alice.get('/api/projects')).data.projects;
    assert.equal(card.thumbOld, undefined, 'the cover on the home page is not among the pictures of Set Cover');
    for (const mode of ['dark', 'light']) assert.equal((await alice.get(`/api/projects/${talk.id}/thumb?mode=${mode}&at=${card.thumbRev}`)).status, 200);
    await ready();
  }
  assert.equal(rendered, 4);
});

test('no answer without a picture is stored by a browser, and a server that closes stops its pictures first and starts none', { timeout: 120_000 }, async (t) => {
  const { running, alice, talk, slides } = await covered(t, 2);
  const bob = await signIn(running.url, 'bob', 'Bob');
  const answer = async (path, cookie) => {
    const res = await fetch(`${running.url}/api/projects/${path}`, { headers: cookie ? { cookie } : {} });
    return [res.status, res.headers.get('cache-control')];
  };
  const runs = [];
  running.verifier.thumbnails = (...args) => new Promise((done) => {
    const signal = args.at(-1);
    runs.push(signal);
    signal.addEventListener('abort', done);
  });
  const path = `${talk.id}/thumb?mode=dark`;
  assert.deepEqual(await answer(`${path}&at=0`, alice.cookie), [204, 'no-store']);
  assert.deepEqual(await answer(`${path}&slide=${(await slides())[0].at}`, alice.cookie), [204, 'no-store']);
  assert.deepEqual(await answer(`${path}&at=0`), [401, 'no-store']);
  assert.deepEqual(await answer(`${path}&at=0`, bob.cookie), [404, 'no-store']);
  assert.deepEqual(await answer('unknown/thumb?mode=dark&at=0', alice.cookie), [404, 'no-store']);
  assert.equal(runs.length, 1);
  const stop = running.gitAutoBackup.stop.bind(running.gitAutoBackup);
  const seen = {};
  running.gitAutoBackup.stop = async () => {
    seen.stopped = runs[0].aborted;
    seen.answer = await answer(`${path}&at=0`, alice.cookie).catch(() => null);
    await stop();
  };
  await running.close();
  assert.equal(seen.stopped, true, 'a picture is still rendered while the server closes');
  assert.deepEqual(seen.answer, null);
  assert.equal(runs.length, 1);
});

test('Delete shows Undo, and Recently Deleted restores the talk later', { timeout: 90_000 }, async (t) => {
  const { running } = await boot(t);
  const alice = await signIn(running.url, 'alice', 'Alice');
  for (const title of ['Kept', 'Generals']) await create(alice, title);
  const open = await browse(t);
  for (const width of WIDTHS) {
    const page = await open(alice, running.url, { width });
    await page.waitFor(`document.querySelectorAll('.tile').length === 2`);
    const rest = await page.evaluate(places('.tool, .tool *, .me, .tile, .tile :not(img, .menu, .menu *)'));
    await asksTwice(page, {
      width,
      open: () => page.press(tile('Generals', '.more')),
      label: 'Delete',
      others: '.tool, .tool *, .me, .tile, .tile :not(img, .menu, .menu *)',
      kept: async () => (await alice.get('/api/projects')).data.projects.length === 2,
    });
    await page.shown(button('Undo'));
    await page.waitFor(`document.querySelectorAll('.tile').length === 1`);
    assert.equal(await page.evaluate(`document.querySelector('.toast').textContent`), 'Generals deletedUndo');
    assert.ok(await page.evaluate(`document.querySelector('.toast').offsetHeight < 50`), 'the name of the talk is wrapped');
    await page.press(button('Undo'));
    await page.waitFor(`document.querySelectorAll('.tile').length === 2 && !document.querySelector('.toast')`);
    assert.deepEqual(await page.evaluate(places('.tool, .tool *, .me, .tile, .tile :not(img, .menu, .menu *)')), rest, 'the talk is back in its place');
    await page.choose('Generals', 'Delete');
    await page.press(item('Delete'));
    await page.shown(button('Undo'));
    await page.click('.me');
    await page.shown(item('Sign Out'));
    assert.ok(await page.evaluate(`(() => { const last = [...document.querySelectorAll('.menu [role=menuitem]')].at(-1); const r = last.getBoundingClientRect(); return document.elementFromPoint(r.right - 2, r.bottom - 2) === last; })()`), 'the message covers the menu of the account');
    await page.press(item('Recently Deleted'));
    await page.waitFor(`${DIALOG} === 'Recently Deleted'`);
    assert.match(await page.evaluate(`document.querySelector('.dialog .list').textContent`), /^Generals.*Restore$/);
    await page.press(button('Restore'));
    await page.waitFor(`!document.querySelector('.dialog') && document.querySelectorAll('.tile').length === 2 && !document.querySelector('.toast')`);
    await page.click('.me');
    await page.waitFor(`!!document.querySelector('.menu')`);
    assert.equal((await page.evaluate(ITEMS)).includes('Recently Deleted'), false);
  }
});

test('Undo and Recently Deleted work after a delete while the list cannot be loaded', { timeout: 60_000 }, async (t) => {
  const { running } = await boot(t);
  const alice = await signIn(running.url, 'alice', 'Alice');
  for (const title of ['Kept', 'Generals']) await create(alice, title);
  const open = await browse(t);
  const page = await open(alice, running.url);
  await page.shown(tile('Generals', '.more'));
  await page.evaluate(`(() => { const real = window.fetch; window.fetch = (url, init) => (url === '/api/projects' ? Promise.reject(new Error('offline')) : real(url, init)); window.online = () => (window.fetch = real); })()`);
  await page.choose('Generals', 'Delete');
  await page.press(item('Delete'));
  await page.shown(button('Undo'));
  await new Promise((done) => setTimeout(done, 300));
  assert.equal(await page.evaluate(`document.querySelector('.toast').textContent`), 'Generals deletedUndo');
  assert.deepEqual(await page.evaluate(TITLES), ['Kept']);
  await page.click('.me');
  await page.shown(item('Recently Deleted'));
  await page.key('Escape');
  await page.evaluate(`void window.online()`);
  await page.press(button('Undo'));
  await page.shown(tile('Generals', '.more'));
});

test('an invitation is a bar above the list with Decline and Accept', { timeout: 60_000 }, async (t) => {
  const { running } = await boot(t);
  const [alice, ben] = [await signIn(running.url, 'alice', 'Alice'), await signIn(running.url, 'ben', 'Ben')];
  for (const title of ['Group Meeting, Dec 18', 'Declined']) await share(ben, await create(ben, title), null, 'alice', 'editor');
  const open = await browse(t);
  const page = await open(alice, running.url);
  await page.waitFor(`document.querySelectorAll('.invite').length === 2`);
  assert.equal(await page.textOf(bar('Group Meeting, Dec 18', 'p')), 'Ben invited you to edit Group Meeting, Dec 18');
  assert.deepEqual([await page.textOf(bar('Declined', 'button')), await page.textOf(bar('Declined', 'button.primary'))], ['Decline', 'Accept']);
  await page.press(bar('Declined', 'button'));
  await page.waitFor(`document.querySelectorAll('.invite').length === 1`);
  await page.press(bar('Group Meeting, Dec 18', '.primary'));
  await page.waitFor(`!document.querySelector('.invite') && ${TITLES}.join() === 'Group Meeting, Dec 18'`);
});

test('New Talk offers Blank, Template, and Poster, and the template and the size of a poster below them', { timeout: 240_000 }, async (t) => {
  const { running, dataDir } = await boot(t);
  const alice = await signIn(running.url, 'alice', 'Alice');
  for (const path of ['', 'better/']) assert.equal((await fetch(`${running.url}/api/template/${path}thumb`)).status, 401);
  const open = await browse(t);
  const makes = [
    [1440, 'Template', 'talk'],
    [1440, 'Poster', 'poster', 'Better Poster', 'A0 Portrait', '841mm 1189mm'],
    [390, 'Poster', 'poster', 'Manifolds', 'Custom…', '24in 36in'],
  ];
  for (const [i, [width, choice, kind, template, size, paper]] of makes.entries()) {
    const page = await open(alice, running.url, { width });
    await page.press(button('New Talk'));
    await page.waitFor(`${DIALOG} === 'New Talk' && document.activeElement.placeholder === 'Name'`);
    const RADIOS = `[...document.querySelectorAll('.dialog [role=radio]')].map((r) => [r.textContent, r.getAttribute('aria-checked')])`;
    assert.deepEqual(await page.evaluate(RADIOS), [['Blank', 'true'], ['Template', 'false'], ['Poster', 'false']]);
    assert.equal(await page.evaluate(`new Set([...document.querySelectorAll('.dialog [role=radio]')].map((r) => r.getBoundingClientRect().top)).size`), 1);
    const ABOVE = places('.dialog > :not(.paper, .end), .dialog > :not(.paper, .end) :not(img)'), ALL = places('.dialog, .dialog :not(img, .pick .value)');
    const above = await page.evaluate(ABOVE);
    await page.waitFor(`[...document.querySelectorAll('.dialog [role=radio] img')].filter((i) => i.naturalWidth > 0).length === 2`, 90_000);
    await page.press(['.dialog [role=radio]', choice]);
    await page.shown(['.dialog [aria-checked=true]', choice]);
    assert.deepEqual(await page.evaluate(ABOVE), above);
    assert.equal(await page.evaluate(`!!document.querySelector('.dialog .paper')`), !!template);
    if (template) {
      const rest = await page.evaluate(ALL);
      const pick = async (from, to) => {
        await page.press(['.paper .pick', from]);
        await page.press(['.menu [role^=menuitem]', to]);
        await page.shown(['.paper .pick', to]);
      };
      await pick('Better Poster', 'Manifolds');
      await page.waitFor(`document.querySelector('.slide.poster img')?.src.includes('/manifolds/') && document.querySelector('.slide.poster img').naturalWidth > 0`, 60_000);
      if (template !== 'Manifolds') await pick('Manifolds', template);
      await pick('48 × 36 in', 'A0 Portrait');
      assert.deepEqual(await page.evaluate(ALL), rest);
      if (size !== 'A0 Portrait') await pick('A0 Portrait', size);
      assert.deepEqual(await page.evaluate(ABOVE), above);
      assert.equal(await page.evaluate(`document.querySelector('.dialog').scrollWidth <= document.querySelector('.dialog').clientWidth`), true);
    }
    if (size === 'Custom…') {
      const rest = await page.evaluate(ALL);
      for (const [i, typed, settled] of [[0, '0.2', '1.00'], [0, '24', '24.00'], [1, 'abc', '46.81'], [1, '36', '36.00']]) {
        await page.evaluate(`document.querySelectorAll('.paper input')[${i}].focus()`);
        await page.send('Input.insertText', { text: typed });
        await page.evaluate(`document.querySelector('.dialog input').focus()`);
        await page.waitFor(`document.querySelectorAll('.paper input')[${i}].value === '${settled}'`);
      }
      assert.deepEqual(await page.evaluate(ALL), rest);
    }
    await page.evaluate(`document.querySelector('.dialog input').focus()`);
    await page.send('Input.insertText', { text: `Talk ${i}` });
    await page.key('Enter');
    await page.waitFor(`location.pathname.startsWith('/project/')`, 20_000);
    const made = (await alice.get('/api/projects')).data.projects.find((p) => p.title === `Talk ${i}`);
    assert.equal(made.kind, kind);
    const { slides } = (await alice.get(`/api/projects/${made.id}/slides`)).data;
    assert.equal(slides.length > 1, kind === 'talk');
    if (paper) {
      const html = readFileSync(join(dataDir, 'projects', made.id, 'index.html'), 'utf8');
      assert.match(html, new RegExp(`<body data-paper="${paper}">`));
    }
  }
});

test('the arrow of a theme update opens the talk with the window Update Theme', { timeout: 120_000 }, async (t) => {
  const themesDir = mkdtempSync(join(tmpdir(), 'slides-home-themes-'));
  t.after(() => rmSync(themesDir, { recursive: true, force: true }));
  mkdirSync(join(themesDir, '0.1.0', 'theme'), { recursive: true });
  const { running } = await boot(t, { themesDir });
  const alice = await signIn(running.url, 'alice', 'Alice');
  const talk = await create(alice, 'L1 Gateway');
  await create(alice, 'Fresh');
  await running.store.setThemeVersion(talk.id, '0.1.0');
  const open = await browse(t);
  const page = await open(alice, running.url);
  await page.waitFor(`document.querySelectorAll('.tile').length === 2`);
  assert.equal(await page.textOf(tile('Fresh', '.update')), null);
  await page.press(tile('L1 Gateway', '.update'));
  await page.waitFor(`${DIALOG} === 'Update Theme'`, 20_000);
  assert.equal(await page.evaluate(`location.pathname`), `/project/${talk.id}`);
  await page.press(button('Cancel'));
  await page.waitFor(`!document.querySelector('.dialog')`);
});

test('the people whom a person already shared a talk with are listed once, and only for that person', { timeout: 60_000 }, async (t) => {
  const { running } = await boot(t);
  const base = running.url;
  const [owner, ben, mira] = [await signIn(base, 'alice', 'Alice'), await signIn(base, 'ben', 'Ben'), await signIn(base, 'mira', 'Mira')];
  await signIn(base, 'nora', 'Nora');
  const [first, second, deleted, bens] = [await create(owner, 'First'), await create(owner, 'Second'), await create(owner, 'Deleted'), await create(ben, 'From Ben')];
  await share(owner, first, ben, 'ben', 'editor');
  await share(owner, second, ben, 'ben', 'viewer');
  await share(owner, second, null, 'mira', 'viewer');
  await share(owner, deleted, null, 'nora', 'viewer');
  await share(ben, bens, owner, 'alice', 'editor');
  assert.equal((await owner.remove(`/api/projects/${deleted.id}`)).status, 200);
  for (const [project, days] of [[first, 1], [second, 2]]) edited(running, project, days);
  const known = async (who) => (await who.get('/api/people')).data.people;
  assert.deepEqual(await known(owner), [{ login: 'ben', name: 'Ben' }, { login: 'mira', name: 'Mira' }]);
  assert.deepEqual(await known(ben), [{ login: 'alice', name: 'Alice' }]);
  assert.deepEqual(await known(mira), []);
  assert.equal((await fetch(`${base}/api/people`)).status, 401);
});

test('a few letters of a name or of a username find the person, the closest match first', () => {
  const people = [
    { login: 'aholt', name: 'Andreas Holt' },
    { login: 'nora', name: 'Zoë Berg' },
    { login: 'noralind', name: 'Nora Lind' },
    { login: 'jsk', name: 'Jörg Skaar' },
  ];
  const found = (text) => suggest(text, people).map(({ person, name, login }) => [person.login, name.join(), login.join()]);
  assert.deepEqual(found('nra'), [['nora', '', '0,2,3'], ['noralind', '0,2,3', ''], ['aholt', '1,3,5', '']]);
  assert.deepEqual(found('nora')[0], ['nora', '', '0,1,2,3']);
  assert.deepEqual(found('@NORAL'), [['noralind', '', '0,1,2,3,4']]);
  assert.deepEqual(found('zoe'), [['nora', '0,1,2', '']]);
  assert.deepEqual(found('jorg'), [['jsk', '0,1,2,3', '']]);
  assert.deepEqual(found('xyz'), []);
  assert.deepEqual(found(''), []);
});

const choice = (label) => ['.menu [role^=menuitem]', label];
const member = (name, inner = '.pick') => ['.person .who span', name, '.person', inner];
const CHIPS = `[...document.querySelectorAll('.dialog .chip > .avatar + span')].map((c) => c.textContent)`;
const SUGGESTED = `[...document.querySelectorAll('.dialog [role=option]')].map((o) => (o.getAttribute('aria-selected') === 'true' ? '> ' : '') + [...o.querySelectorAll('.who > span')].map((s) => s.textContent).join(' '))`;
const PEOPLE = `[...document.querySelectorAll('.dialog .person')].map((p) => [...p.querySelectorAll('.who > span'), p.querySelector('.role')].map((s) => s.textContent).join(' '))`;
const LINK = `document.querySelector('.dialog .url code')?.textContent`;
const PLACEHOLDER = `document.querySelector('.dialog input').placeholder`;

async function openShare(open, who, base, title, width) {
  const page = await open(who, base, { width });
  await page.choose(title, 'Share');
  await page.waitFor(`${DIALOG} === 'Share ${title}' && document.querySelectorAll('.dialog .person').length > 0`);
  return Object.assign(page, {
    type: async (text) => {
      await page.evaluate(`document.querySelector('.dialog input').focus()`);
      await page.send('Input.insertText', { text });
    },
    reads: async (expression, expected) => {
      await page.waitFor(`JSON.stringify(${expression}) === ${JSON.stringify(JSON.stringify(expected))}`, 8000).catch(() => {});
      assert.deepEqual(await page.evaluate(expression), expected);
    },
    tap: async (selector) => {
      const at = await page.evaluate(`(() => { const r = document.querySelector('${selector}').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
      if (width < 600) {
        await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] });
        await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      } else for (const type of ['mousePressed', 'mouseReleased']) await page.send('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 1 });
    },
  });
}

test('the box of the window Share takes several names, by keyboard, by a paste, and from the people known already', { timeout: 120_000 }, async (t) => {
  const { running } = await boot(t);
  const base = running.url;
  for (const [login, name] of [['ben', 'Ben'], ['noralind', 'Nora Lind'], ['aholt', 'Andreas Holt'], ['mira', 'Mira'], ['kai', 'Kai']]) await signIn(base, login, name);
  const open = await browse(t);
  for (const width of WIDTHS) {
    const alice = await signIn(base, `alice${width}`, 'Alice');
    const past = await create(alice, 'Past');
    for (const login of ['noralind', 'aholt', 'ben']) await share(alice, past, null, login, 'viewer');
    const title = 'SciTech 2027';
    const talk = await create(alice, title);
    await share(alice, talk, null, 'ben', 'editor');
    const page = await openShare(open, alice, base, title, width);
    const invite = `[...document.querySelectorAll('.dialog button')].find((b) => b.textContent === 'Invite')`;
    const ready = async (is) => {
      assert.equal(await page.evaluate(`!${invite}.disabled`), is);
      assert.equal(await page.evaluate(`!!document.querySelector('.ask .pick')`), is, 'the role is shown together with the first name');
    };
    assert.equal(await page.evaluate(PLACEHOLDER), 'GitHub username');
    assert.equal(await page.evaluate(`document.querySelectorAll('.dialog label').length`), 0);
    if (width < 600) assert.equal(await page.evaluate(`getComputedStyle(document.querySelector('.dialog input')).fontSize`), '16px', 'Safari on an iPhone zooms into a box with a smaller font');
    await ready(false);

    await page.type('n');
    await page.reads(SUGGESTED, ['> Nora Lind @noralind', 'Andreas Holt @aholt']);
    await ready(false);
    await page.key('ArrowDown');
    await page.reads(SUGGESTED, ['Nora Lind @noralind', '> Andreas Holt @aholt']);
    await page.key('Escape');
    await page.reads(SUGGESTED, []);
    assert.equal(await page.evaluate(DIALOG), `Share ${title}`, 'Escape closes the list and not the window');
    await page.type('r');
    await page.reads(SUGGESTED, ['> Nora Lind @noralind', 'Andreas Holt @aholt']);
    await page.key('ArrowUp');
    await page.key('Enter');
    await page.reads(CHIPS, ['Andreas Holt']);
    await ready(true);
    assert.equal(await page.evaluate(PLACEHOLDER), '');
    await page.type('lind');
    await page.reads(SUGGESTED, ['> Nora Lind @noralind']);
    await page.tap('.dialog [role=option]');
    await page.reads(CHIPS, ['Andreas Holt', 'Nora Lind']);
    assert.equal(await page.evaluate(`document.activeElement.matches('.dialog input') && document.activeElement.value === ''`), true);

    for (const text of ['kai,', '@KAI ', 'mira ']) await page.type(text);
    await page.reads(CHIPS, ['Andreas Holt', 'Nora Lind', 'kai', 'mira']);
    await page.key('Backspace');
    await page.key('Backspace');
    await page.tap('.dialog .chip button');
    await page.reads(CHIPS, ['Nora Lind']);
    await page.tap('.dialog .chip button');
    await page.reads(CHIPS, []);
    await ready(false);

    await page.type('ka');
    await page.evaluate(`(() => { const clipboardData = new DataTransfer(); clipboardData.setData('text', 'i, @mira\\nnobody'); document.querySelector('.dialog input').dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true })); })()`);
    await page.reads(CHIPS, ['kai', 'mira', 'nobody']);
    await page.click('.ask .pick');
    await page.reads(`[...document.querySelectorAll('.menu [role^=menuitem]')].map((i) => [i.textContent, i.getAttribute('aria-checked'), i.querySelectorAll('svg').length])`, [['Editor', 'true', 2], ['Viewer', 'false', 1]]);
    await page.press(choice('Viewer'));
    await page.press(button('Invite'));
    await page.reads(PEOPLE, [`Alice @alice${width} Owner`, 'Ben @ben · Invited Editor', 'Kai @kai · Invited Viewer', 'Mira @mira · Invited Viewer']);
    await page.reads(CHIPS, ['nobody']);
    await page.waitFor(`document.querySelector('.toast.error')?.textContent.startsWith('member not found')`);
    assert.deepEqual((await alice.get(`/api/projects/${talk.id}/shares`)).data.members.map((m) => [m.login, m.role]), [[`alice${width}`, 'owner'], ['ben', 'editor'], ['kai', 'viewer'], ['mira', 'viewer']]);
  }
});

test('in the window Share nothing else moves when a role, the access of a person, or the link is changed', { timeout: 120_000 }, async (t) => {
  const { running } = await boot(t);
  const base = running.url;
  const alice = await signIn(base, 'alice', 'Alice');
  const [ben, mira] = [await signIn(base, 'ben', 'Ben Bartholomew Longfellow-Montgomery'), await signIn(base, 'mira', 'Mira')];
  const far = 'a-username-with-all-of-the-39-character';
  await signIn(base, far, 'Zoe');
  const open = await browse(t);
  for (const width of WIDTHS) {
    const title = `Talk ${width}`;
    const talk = await create(alice, title);
    await share(alice, talk, ben, 'ben', 'editor');
    await share(alice, talk, mira, 'mira', 'viewer');
    await share(alice, talk, null, far, 'viewer');
    const page = await openShare(open, alice, base, title, width);
    assert.equal(await page.evaluate(`(() => { const last = [...document.querySelectorAll('.person .handle')].at(-1); return last.lastElementChild.textContent === ' · Invited' && last.lastElementChild.getBoundingClientRect().right <= last.closest('.who').getBoundingClientRect().right; })()`), true, 'a long username hides that the person is invited');
    assert.equal(await page.evaluate(`[...document.querySelectorAll('.person')].every((p) => p.querySelector('.who').offsetHeight <= p.offsetHeight)`), true, 'the text of a person is higher than the row');
    const stays = async (selector, change, what) => {
      const before = await page.evaluate(places(selector));
      assert.ok(Object.keys(before).length > 10, selector);
      await change();
      assert.deepEqual(await page.evaluate(places(selector)), before, `${what} at ${width} px`);
    };
    const beside = '.dialog, .dialog :not(.pick, .pick *, .url, .url *)';
    const aroundBox = '.dialog, .dialog :not(.names, .names *, .ask .pick, .ask .pick *)';
    const box = `(() => { const r = document.querySelector('.names').getBoundingClientRect(); return [r.left, r.top, r.height]; })()`;

    const boxAt = await page.evaluate(box);
    await stays(aroundBox, async () => {
      await page.type('kai ');
      await page.waitFor(`!!document.querySelector('.ask .pick')`);
    }, 'the role beside the box appears');
    await stays(`${aroundBox}, .names, .ask .pick`, async () => {
      await page.click('.ask .pick');
      await page.press(choice('Viewer'));
      await page.waitFor(`document.querySelector('.ask .pick').textContent === 'Viewer'`);
    }, 'the role beside the box is changed');
    await stays(aroundBox, async () => {
      for (let n = 0; n < 12; n++) await page.type(`somebody-${n} `);
      await page.waitFor(`document.querySelectorAll('.dialog .chip').length === 13`);
    }, 'the box has many names');
    assert.deepEqual(await page.evaluate(box), boxAt);
    assert.equal(await page.evaluate(`(() => { const [a, b] = ['.names', '.names input'].map((s) => document.querySelector(s).getBoundingClientRect()); return b.right <= a.right && b.left >= a.left; })()`), true, 'the text that is typed is in sight');
    await page.evaluate(`(async () => { for (let chip; (chip = document.querySelector('.dialog .chip button')); await new Promise((done) => setTimeout(done))) chip.click(); })()`);
    await page.waitFor(`!document.querySelector('.ask .pick')`);

    const long = 'Ben Bartholomew Longfellow-Montgomery';
    await stays(beside, async () => {
      await page.press(member(long));
      await page.reads(`[...document.querySelectorAll('.menu [role^=menuitem]')].map((i) => i.textContent)`, ['Editor', 'Viewer', 'Remove access']);
      await page.press(choice('Viewer'));
      await page.reads(`${PEOPLE}[1]`, `${long} @ben Viewer`);
    }, 'the role of a person is changed');
    assert.equal((await ben.get(`/api/projects/${talk.id}`)).data.project.role, 'viewer');

    const link = async (label) => {
      await page.click('.dialog .pick.where');
      await page.press(choice(label));
    };
    assert.equal(await page.textOf(['.pick.where', 'Only invited people']), 'Only invited people');
    await stays(beside, async () => {
      await link('Anyone with the link');
      await page.waitFor(`/[/]s[/]/.test(${LINK})`);
    }, 'the link is switched on');
    const old = await page.evaluate(LINK);
    assert.equal((await fetch(old)).status, 200);
    assert.ok(await page.evaluate(`document.querySelector('.url code').scrollHeight <= document.querySelector('.url code').clientHeight`), 'the whole link is shown');
    await stays(beside, async () => {
      await link('Only invited people');
      await page.waitFor(`!${LINK}`);
    }, 'the link is switched off');
    assert.equal((await fetch(old)).status, 404);
    await link('Anyone with the link');
    await page.waitFor(`/[/]s[/]/.test(${LINK})`);
    assert.notEqual(await page.evaluate(LINK), old, 'a link that is switched off and on again is a new one');
    assert.equal((await fetch(old)).status, 404);

    await asksTwice(page, {
      width,
      open: () => page.press(member(long)),
      label: 'Remove access',
      verb: 'Remove',
      others: '.dialog, .dialog :not(.menu, .menu *)',
      kept: async () => (await alice.get(`/api/projects/${talk.id}/shares`)).data.members.length === 4,
    });
    await page.reads(PEOPLE, ['Alice @alice Owner', 'Mira @mira Viewer', `Zoe @${far} · Invited Viewer`]);
    assert.equal((await ben.get(`/api/projects/${talk.id}`)).status, 404);
    assert.equal(await page.evaluate(`document.documentElement.scrollWidth <= innerWidth`), true);
    await page.press(button('Done'));
    await page.waitFor(`!document.querySelector('.dialog')`);
    await page.shown(tile(title, '[aria-label=Shared]'));
  }
});

test('a person who does not own the talk sees its people in the window Share, and nothing to change', { timeout: 60_000 }, async (t) => {
  const { running } = await boot(t);
  const [alice, ben] = [await signIn(running.url, 'alice', 'Alice'), await signIn(running.url, 'ben', 'Ben')];
  const talk = await create(alice, 'Together');
  await share(alice, talk, ben, 'ben', 'editor');
  const open = await browse(t);
  const page = await openShare(open, ben, running.url, 'Together', 1440);
  await page.reads(PEOPLE, ['Alice @alice Owner', 'Ben @ben Editor']);
  assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('.dialog button, .dialog input, .dialog h4')].map((e) => e.textContent)`), ['Invited people', 'Done']);
});

test('the three dots of a talk, of a CLI token, and of the rows of the admin are one button', { timeout: 60_000 }, async (t) => {
  const { running } = await boot(t);
  const admin = await signIn(running.url, 'ryne', 'Ryne');
  await create(admin, 'Generals');
  await admin.post('/api/auth/cli-tokens', { name: 'Desk' });
  await admin.post('/api/admin/allowlist', { login: 'guest', note: 'Visitor' });
  await admin.post('/api/admin/invites', { maxUses: 3 });
  const open = await browse(t);
  const dots = (selector) => `[...document.querySelectorAll('${selector}')].map((b) => { const box = b.getBoundingClientRect(); const { color, backgroundColor, borderRadius, fontSize, cursor } = getComputedStyle(b); return { text: b.textContent, label: b.getAttribute('aria-label').replace(/ .{10}…$/, ' link'), popup: b.getAttribute('aria-haspopup'), width: box.width, height: box.height, color, backgroundColor, borderRadius, fontSize, cursor }; })`;
  for (const width of WIDTHS) {
    const page = await open(admin, running.url, { width });
    await page.waitFor(`!!document.querySelector('.tile .more')`);
    const [talk] = await page.evaluate(dots('.tile .more'));
    assert.deepEqual([talk.text, talk.label, talk.width, talk.height], ['⋯', 'Actions on Generals', 28, 26]);
    const same = (...names) => names.map((name) => ({ ...talk, label: `Actions on ${name}` }));
    await page.click('.me');
    await page.press(item('CLI tokens…'));
    await page.waitFor(`!!document.querySelector('.dialog .list > div')`);
    assert.deepEqual(await page.evaluate(dots('.dialog .list button')), same('Desk'), `the tokens at ${width} px`);
    const table = await open(admin, running.url, { width, path: '/admin' });
    await table.waitFor(`document.querySelectorAll('.admin .act').length === 3`);
    assert.deepEqual(await table.evaluate(dots('.admin .act button')), same('Ryne', '@guest', 'link'), `the admin at ${width} px`);
  }
});

test('Delete of a CLI token asks a second time, and its error moves nothing', { timeout: 90_000 }, async (t) => {
  const { running } = await boot(t);
  const alice = await signIn(running.url, 'alice', 'Alice');
  for (const name of ['Desk', 'Laptop']) await alice.post('/api/auth/cli-tokens', { name });
  const open = await browse(t);
  for (const width of WIDTHS) {
    if (width !== WIDTHS[0]) await alice.post('/api/auth/cli-tokens', { name: 'Laptop' });
    const page = await open(alice, running.url, { width });
    await page.click('.me');
    await page.press(item('CLI tokens…'));
    await page.waitFor(`document.querySelectorAll('.dialog .list > div').length === 2`);
    const row = (name) => ['.dialog .list .grow', name, '.list > div', '.more'];
    const deletes = async (name) => {
      await page.press(row(name));
      await page.press(item('Delete'));
      await page.press(item('Delete'));
    };
    const rest = await page.evaluate(places('.dialog, .dialog *'));
    await page.evaluate(`(() => { const real = window.fetch; window.fetch = (url, init) => (init?.method === 'DELETE' ? Promise.reject(new Error('offline')) : real(url, init)); window.online = () => (window.fetch = real); })()`);
    await deletes('Laptop');
    await page.waitFor(`document.querySelector('.dialog [role=alert]')?.textContent === 'offline'`);
    assert.deepEqual(await page.evaluate(places('.dialog, .dialog *')), rest, `the error at ${width} px`);
    await page.evaluate(`void window.online()`);
    await asksTwice(page, {
      width,
      open: () => page.press(row('Laptop')),
      label: 'Delete',
      others: '.dialog, .dialog :not(.menu, .menu *)',
      kept: async () => (await alice.get('/api/auth/cli-tokens')).data.tokens.length === 2,
    });
    await page.waitFor(`document.querySelectorAll('.dialog .list > div').length === 1 && document.querySelector('.dialog .list .grow').textContent === 'Desk'`);
    assert.equal(await page.evaluate(`document.querySelector('.dialog [role=alert]').textContent`), '');
  }
});

test('Disable, Remove, and Revoke of the admin ask a second time, and a member is enabled at one click', { timeout: 120_000 }, async (t) => {
  const { running } = await boot(t);
  const base = running.url;
  const [admin] = [await signIn(base, 'ryne', 'Ryne'), await signIn(base, 'ben', 'Ben')];
  await admin.post('/api/admin/allowlist', { login: 'kept', note: 'Visitor' });
  await admin.post('/api/admin/invites', { maxUses: 3 });
  const open = await browse(t);
  const list = async (name) => (await admin.get(`/api/admin/${name}`)).data[name];
  const live = async () => (await list('invites')).filter((i) => !i.revoked).length;
  for (const width of WIDTHS) {
    await admin.post('/api/admin/allowlist', { login: 'guest', note: 'Visitor' });
    await admin.post('/api/admin/invites', { maxUses: 3 });
    const links = await live();
    const page = await open(admin, base, { width, height: 1200, path: '/admin' });
    await page.waitFor(`document.querySelectorAll('.admin .act .more').length === ${4 + links}`);
    const row = (name, inner = '.more') => ['.admin td', name, 'tr', inner];
    const all = '.tool, .tool *, .me, .admin, .admin :not(.menu, .menu *)';
    const beside = '.tool, .tool *, .me, .admin, .admin :not(.act *)';
    const rest = await page.evaluate(places(beside));
    const stays = async (what) => assert.deepEqual(await page.evaluate(places(beside)), rest, `${what} at ${width} px`);

    const active = async () => (await list('users')).find((u) => u.login === 'ben').status === 'active';
    await asksTwice(page, { width, open: () => page.press(row('Ben')), label: 'Disable', others: all, kept: active });
    await page.shown(['.admin button', 'Enable']);
    await stays('Disable');
    await page.press(['.admin button', 'Enable']);
    await page.until(active, 'Enable');
    await page.shown(row('Ben'));
    await stays('Enable');

    const token = `${(await list('invites')).find((i) => !i.revoked).token.slice(0, 10)}…`;
    await asksTwice(page, { width, open: () => page.press(row(token)), label: 'Revoke', others: all, kept: async () => (await live()) === links });
    await page.waitFor(`document.querySelectorAll('.admin .act .more').length === ${3 + links}`);
    await stays('Revoke');

    await asksTwice(page, { width, open: () => page.press(row('@guest')), label: 'Remove', others: all, kept: async () => (await list('allowlist')).length === 2 });
    await page.until(async () => (await page.textOf(row('@guest'))) === null, 'the login to leave the page');
    assert.equal(await page.textOf(row('@kept', '.muted')), 'Visitor');
  }
});

test('a file dropped on the home page or on a dialog does nothing, and the cursor shows that it is refused', { timeout: 60_000 }, async (t) => {
  const { running } = await boot(t);
  const alice = await signIn(running.url, 'alice', 'Alice');
  await create(alice, 'L1 Gateway');
  const drop = dropper(t);
  const page = await (await browse(t))(alice, running.url);
  await page.waitFor(`!!document.querySelector('.tile')`);
  const centerOf = (selector) => page.evaluate(`(() => { const r = document.querySelector('${selector}').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  await stays(page, drop, await centerOf('.tile'), 'a talk');
  await stays(page, drop, { x: 720, y: 800 }, 'the page below the talks');
  await page.press(button('New Talk'));
  await page.waitFor(`!!document.querySelector('.dialog input')`);
  await stays(page, drop, await centerOf('.dialog'), 'a dialog');
  await stays(page, drop, await centerOf('.dialog input'), 'a field of a dialog');
  await stays(page, drop, { x: 8, y: 8 }, 'the page behind a dialog');
});

test('the colors of the rings are those of the theme', () => {
  const read = (file) => Object.fromEntries([...readFileSync(join(REPO_ROOT, file), 'utf8').matchAll(/(--data-[2357]):\s*([^;]+);/g)].map((m) => [m[1], m[2]]));
  assert.deepEqual(read('app/web/src/styles.css'), read('theme/beeson.css'));
  assert.equal(Object.keys(read('theme/beeson.css')).length, 4);
});
