import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { launch } from '../../scripts/chrome.mjs';
import { loadConfig } from '../server/config.ts';
import { startAppServer } from '../server/http.ts';
import { coverOf, withCover } from '../server/verify.ts';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..');
const DAY = 86_400_000;
const WIDTHS = [1440, 390];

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
  assert.deepEqual(await codes((who) => who.remove(api)), [403, 403, 404, 404, 401]);
  assert.deepEqual(await codes((who) => who.put(`${api}/cover`, { slide: 2 })), [200, 403, 404, 404, 401]);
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

test('a slide is made the cover with the edits of an open session kept, and a duplicate keeps the cover', { timeout: 60_000 }, async (t) => {
  const { running } = await boot(t);
  const owner = await signIn(running.url, 'claudio');
  const talk = await create(owner, 'Covered');
  const api = `/api/projects/${talk.id}`;
  const slides = async (id = talk.id) => (await owner.get(`/api/projects/${id}/slides`)).data;
  assert.deepEqual([(await slides()).slides.length, (await slides()).cover], [2, 1]);
  const session = await running.pool.get(talk.id, talk.slug, talk.themeVersion);
  const at = session.authority.text.indexOf('First slide');
  session.authority.enter([{ start: at, end: at + 5, text: 'Other' }], 'p');
  const set = await owner.put(`${api}/cover`, { slide: 2 });
  assert.equal(set.status, 200);
  assert.match(session.authority.text, /<section data-cover>\s*<h2>Other slide/);
  assert.match(readFileSync(join(running.pool.projectDir(talk.id), 'index.html'), 'utf8'), /<section data-cover>\s*<h2>Other slide/);
  assert.equal((await slides()).cover, 2);
  for (const slide of [0, 3, 1.5, '2', null]) assert.equal((await owner.put(`${api}/cover`, { slide })).status, 400);
  const copy = (await owner.post(`${api}/duplicate`)).data.project;
  assert.equal((await slides(copy.id)).cover, 2);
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
      for (const type of ['keyDown', 'keyUp']) await page.send('Input.dispatchKeyEvent', { type, key: name, code: name, windowsVirtualKeyCode: name === 'Enter' ? 13 : 27, text: type === 'keyDown' && name === 'Enter' ? '\r' : undefined });
    };
    return Object.assign(page, { textOf, until, shown, press, click, choose, key });
  };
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

      const rest = await page.evaluate(places('.tool, .tool *, .me, .tile, .tile :not(img)'));
      for (const [title, items] of [['Alone', ['Rename', 'Set Cover…', 'Share', 'Duplicate', 'Delete']], ['From Ben', ['Rename', 'Set Cover…', 'Share', 'Duplicate']], ['Only seen', ['Share', 'Duplicate']]]) {
        await page.press(tile(title, '.more'));
        await page.waitFor(`!!document.querySelector('.menu')`);
        assert.deepEqual(await page.evaluate(ITEMS), items, title);
        assert.deepEqual(await page.evaluate(places('.tool, .tool *, .me, .tile, .tile :not(img)')), rest);
        await page.key('Escape');
        await page.waitFor(`!document.querySelector('.menu')`);
      }
      await page.click('.me');
      await page.waitFor(`!!document.querySelector('.menu')`);
      assert.deepEqual(await page.evaluate(ITEMS), ['Logos…', 'CLI tokens…', 'Sign Out']);
      assert.match(await page.evaluate(`document.querySelector('.menu').textContent`), /^Alice/);
      assert.ok(await page.evaluate(`document.querySelector('.menu').getBoundingClientRect().bottom <= document.querySelector('.me').getBoundingClientRect().top`));
      assert.deepEqual(await page.evaluate(places('.tool, .tool *, .me, .tile, .tile :not(img)')), rest);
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
    await new Promise((done) => setTimeout(done, 500));
    assert.deepEqual([pictures().length, lists()], [0, 0], 'fetched before the click');
    await page.press(item('Set Cover…'));
    await page.waitFor(DISPLAYED);
    await new Promise((done) => setTimeout(done, 300));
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

test('Delete shows Undo, and Recently Deleted restores the talk later', { timeout: 90_000 }, async (t) => {
  const { running } = await boot(t);
  const alice = await signIn(running.url, 'alice', 'Alice');
  for (const title of ['Kept', 'Generals']) await create(alice, title);
  const open = await browse(t);
  for (const width of WIDTHS) {
    const page = await open(alice, running.url, { width });
    await page.waitFor(`document.querySelectorAll('.tile').length === 2`);
    const rest = await page.evaluate(places('.tool, .tool *, .me, .tile, .tile :not(img)'));
    await page.choose('Generals', 'Delete');
    await page.shown(button('Undo'));
    await page.waitFor(`document.querySelectorAll('.tile').length === 1`);
    assert.equal(await page.evaluate(`document.querySelector('.toast').textContent`), 'Generals deletedUndo');
    assert.ok(await page.evaluate(`document.querySelector('.toast').offsetHeight < 50`), 'the name of the talk is wrapped');
    await page.press(button('Undo'));
    await page.waitFor(`document.querySelectorAll('.tile').length === 2 && !document.querySelector('.toast')`);
    assert.deepEqual(await page.evaluate(places('.tool, .tool *, .me, .tile, .tile :not(img)')), rest, 'the talk is back in its place');
    await page.choose('Generals', 'Delete');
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

test('New Talk asks for the name and offers Blank, Template, and Poster in one row', { timeout: 120_000 }, async (t) => {
  const { running } = await boot(t);
  const alice = await signIn(running.url, 'alice', 'Alice');
  assert.equal((await fetch(`${running.url}/api/template/thumb`)).status, 401);
  const open = await browse(t);
  for (const [width, choice, kind] of [[1440, 'Template', 'talk'], [390, 'Poster', 'poster']]) {
    const page = await open(alice, running.url, { width });
    await page.press(button('New Talk'));
    await page.waitFor(`${DIALOG} === 'New Talk' && document.activeElement.placeholder === 'Name'`);
    const RADIOS = `[...document.querySelectorAll('.dialog [role=radio]')].map((r) => [r.textContent, r.getAttribute('aria-checked')])`;
    assert.deepEqual(await page.evaluate(RADIOS), [['Blank', 'true'], ['Template', 'false'], ['Poster', 'false']]);
    assert.equal(await page.evaluate(`new Set([...document.querySelectorAll('.dialog [role=radio]')].map((r) => r.getBoundingClientRect().top)).size`), 1);
    const rest = await page.evaluate(places('.dialog, .dialog :not(img)'));
    await page.waitFor(`document.querySelector('.dialog [role=radio] img')?.naturalWidth > 0`, 30_000);
    await page.press(['.dialog [role=radio]', choice]);
    await page.shown(['.dialog [aria-checked=true]', choice]);
    assert.deepEqual(await page.evaluate(places('.dialog, .dialog :not(img)')), rest);
    await page.evaluate(`document.querySelector('.dialog input').focus()`);
    await page.send('Input.insertText', { text: `My ${choice}` });
    await page.key('Enter');
    await page.waitFor(`location.pathname.startsWith('/project/')`, 20_000);
    const made = (await alice.get('/api/projects')).data.projects.find((p) => p.title === `My ${choice}`);
    assert.equal(made.kind, kind);
    if (choice === 'Template') assert.equal((await alice.get(`/api/projects/${made.id}/slides`)).data.slides.length > 5, true);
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

test('Share on the home page is the window Share of the editor, with its people and its show link', { timeout: 60_000 }, async (t) => {
  const { running } = await boot(t);
  const [alice, ben] = [await signIn(running.url, 'alice', 'Alice'), await signIn(running.url, 'ben', 'Ben')];
  const talk = await create(alice, 'Together');
  const open = await browse(t);
  const page = await open(alice, running.url);
  await page.choose('Together', 'Share');
  await page.waitFor(`${DIALOG} === 'Share' && /Alice/.test(document.querySelector('.dialog .list').textContent)`);
  await page.evaluate(`document.querySelector('.dialog input').focus()`);
  await page.send('Input.insertText', { text: 'ben' });
  await page.press(button('Invite'));
  await page.waitFor(`/Ben.*Invited/.test(document.querySelector('.dialog .list').textContent)`);
  await page.press(button('Turn on'));
  await page.waitFor(`/[/]s[/]/.test(document.querySelector('.dialog input[aria-label="Show link"]')?.value)`);
  await ben.post(`/api/projects/${talk.id}/invite/respond`, { action: 'accept' });
  await page.press(button('Done'));
  await page.waitFor(`!document.querySelector('.dialog')`);
  await page.shown(tile('Together', '[aria-label=Shared]'));
});

test('the colors of the rings are those of the theme', () => {
  const read = (file) => Object.fromEntries([...readFileSync(join(REPO_ROOT, file), 'utf8').matchAll(/(--data-[2357]):\s*([^;]+);/g)].map((m) => [m[1], m[2]]));
  assert.deepEqual(read('app/web/src/styles.css'), read('theme/beeson.css'));
  assert.equal(Object.keys(read('theme/beeson.css')).length, 4);
});
