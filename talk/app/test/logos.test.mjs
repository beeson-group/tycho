import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { launch } from '../../scripts/chrome.mjs';
import { finishGithubOAuth } from '../server/auth.ts';
import { loadConfig } from '../server/config.ts';
import { startAppServer } from '../server/http.ts';
import { logosOf } from '../server/logos.ts';
import { FileStore } from '../server/store.ts';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..');
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="20"><script>document.title = "ran"</script><rect width="80" height="20" fill="#2a8c82"/></svg>';

async function boot(t, dataDir = mkdtempSync(join(tmpdir(), 'tycho-talk-logos-'))) {
  const config = loadConfig({}, { port: 0, host: '127.0.0.1', repoRoot: REPO_ROOT, dataDir, devAuth: true, secureCookies: false, idleEvictMs: 0 });
  const running = await startAppServer(config, { log: () => {} });
  t.after(async () => {
    await running.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  return { ...running, dataDir };
}

async function call(base, path, { method = 'GET', cookie, body, raw } = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { ...(cookie ? { cookie } : {}), ...(method === 'GET' ? {} : { origin: base, 'x-slides-app': '1' }), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
  });
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {}
  return { status: res.status, data, text, headers: res.headers };
}

async function signIn(base, login, isOrgMember = true) {
  const res = await call(base, '/api/auth/dev-login', { method: 'POST', body: { login, name: login, isOrgMember } });
  return res.headers.getSetCookie().find((c) => c.startsWith('slides_session=')).split(';')[0];
}

test('a logo set, replaced, and deleted through the files of a talk is followed by its live show, and its SVG never runs', { timeout: 90_000 }, async (t) => {
  const running = await boot(t);
  const base = running.url;
  const cookie = await signIn(base, 'owner');
  const { project } = (await call(base, '/api/projects', { method: 'POST', cookie, body: { title: 'Logos' } })).data;
  const api = `/api/projects/${project.id}`;
  const upload = (raw) => call(base, `${api}/files/figures/logos/mark.svg?overwrite=1`, { method: 'PUT', cookie, raw });
  assert.equal((await upload(SVG)).status, 200);
  const shown = (await call(base, `${api}/show-link`, { method: 'POST', cookie, body: { enabled: true } })).data;
  const show = `${base}/s/${shown.showLinkToken}/`;
  const served = await call(base, `/s/${shown.showLinkToken}/figures/logos/mark.svg`);
  assert.equal(served.status, 200);
  assert.match(served.headers.get('content-security-policy') ?? '', /sandbox/);
  assert.equal(served.headers.get('x-content-type-options'), 'nosniff');

  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(show);
  await page.waitFor(`!!window.Reveal?.isReady?.()`);
  const opened = await browser.newPage();
  await opened.goto(`${show}figures/logos/mark.svg`);
  await opened.waitFor(`document.readyState === 'complete' && !!document.querySelector('rect')`);
  assert.notEqual(await opened.evaluate('document.title'), 'ran');
  await opened.close();
  await page.evaluate('window.__same = true');
  const lockup = `getComputedStyle(document.querySelector('.reveal')).getPropertyValue('--lockup')`;
  assert.match(await page.evaluate(lockup), /brand\/lockup/);
  const deck = join(running.pool.projectDir(project.id), 'index.html');
  writeFileSync(deck, readFileSync(deck, 'utf8').replace(/<body[^>]*>/, '<body class="no-logo" data-lockup="figures/logos/mark.svg">'));
  await page.waitFor(`${lockup}.includes('figures/logos/mark.svg') && document.body.classList.contains('no-logo')`, 20_000);
  await page.waitFor(`new Promise((done) => { const i = new Image(); i.onload = () => done(i.naturalWidth === 80); i.onerror = () => done(false); i.src = 'figures/logos/mark.svg'; })`);
  const first = await page.evaluate(lockup);
  assert.equal((await upload(SVG.replace('2a8c82', 'd9822b'))).status, 200);
  await page.waitFor(`${lockup}.includes('figures/logos/mark.svg') && ${lockup} !== ${JSON.stringify(first)}`, 20_000);
  assert.equal((await call(base, `${api}/files/figures/logos/mark.svg`, { method: 'DELETE', cookie })).status, 200);
  await page.waitFor(`${lockup} === 'none'`, 20_000);
  assert.deepEqual(await page.evaluate(`window.__same`), true);
});

const PNG = readFileSync(join(REPO_ROOT, 'figures', 'figure-light.png'));

async function newTalk(running, cookie, template = 'blank') {
  const made = await call(running.url, '/api/projects', { method: 'POST', cookie, body: { title: 'New', template } });
  assert.equal(made.status, 201);
  const dir = running.pool.projectDir(made.data.project.id);
  const read = () => /<body[^>]*>/.exec(readFileSync(join(dir, 'index.html'), 'utf8'))[0];
  return { dir, read };
}

test('a new talk of a lab member has both logos, one of an outsider has none, and each user sets their own two defaults', async (t) => {
  const running = await boot(t);
  const { dataDir } = running;
  const base = running.url;
  const member = await signIn(base, 'member');
  assert.equal((await call(base, '/api/logos')).status, 401);
  assert.equal((await call(base, '/api/logos/logo', { method: 'POST', body: { choice: 'none' } })).status, 401);
  assert.deepEqual((await call(base, '/api/logos', { cookie: member })).data, { logos: { lockup: 'default', logo: 'default' }, member: true });
  for (const template of ['blank', 'demo']) assert.equal((await newTalk(running, member, template)).read(), '<body>');

  await signIn(base, 'guest');
  const guest = await signIn(base, 'guest', false);
  assert.deepEqual((await call(base, '/api/logos', { cookie: guest })).data, { logos: { lockup: 'none', logo: 'none' }, member: false });
  for (const name of ['lockup', 'logo']) assert.equal((await call(base, `/api/logos/${name}`, { method: 'POST', cookie: guest, body: { choice: 'default' } })).status, 403);
  for (const template of ['blank', 'demo']) assert.equal((await newTalk(running, guest, template)).read(), '<body class="no-lockup no-logo">');

  const before = await newTalk(running, member);
  const put = (name, file, raw) => call(base, `/api/logos/${name}?name=${file}`, { method: 'PUT', cookie: member, raw });
  assert.equal((await put('lockup', 'Our%20Mark.PNG', PNG)).status, 200);
  assert.equal((await call(base, '/api/logos/logo', { method: 'POST', cookie: member, body: { choice: 'none' } })).status, 200);
  const own = await newTalk(running, member, 'demo');
  const copied = join(own.dir, 'figures', 'logos', 'title-logo.png');
  assert.equal(own.read(), '<body class="no-logo" data-lockup="figures/logos/title-logo.png">');
  assert.deepEqual(readFileSync(copied), PNG);
  assert.equal(before.read(), '<body>');

  assert.equal((await put('lockup', 'mark.svg', SVG)).status, 200);
  const kept = join(dataDir, 'logos');
  assert.deepEqual(readdirSync(kept, { recursive: true }).filter((f) => f.includes('.')).map((f) => f.replace(/^.*[\\/]|-[0-9a-f]+(?=\.)/g, '')), ['lockup.svg']);
  assert.deepEqual(readFileSync(copied), PNG);
  assert.deepEqual((await call(base, '/api/logos', { cookie: guest })).data.logos, { lockup: 'none', logo: 'none' });
  assert.equal((await call(base, '/api/logos/lockup', { cookie: guest })).status, 404);

  const served = await call(base, '/api/logos/lockup', { cookie: member });
  assert.equal(served.text, SVG);
  assert.match(served.headers.get('content-security-policy'), /default-src 'none'.*sandbox/);
  assert.equal(served.headers.get('content-disposition'), 'attachment');
  assert.equal(served.headers.get('x-content-type-options'), 'nosniff');
  assert.equal((await call(base, '/api/logos/lockup')).status, 401);

  for (const [file, raw, status] of [['page.html', '<script>1</script>', 415], ['movie.mp4', 'x', 415], ['mark', 'x', 415], ['mark.png', '', 415], ['big.png', Buffer.alloc(5 * 1024 * 1024 + 1), 413]]) {
    assert.equal((await put('lockup', file, raw)).status, status, file);
  }
  assert.equal((await put('other', 'mark.png', PNG)).status, 404);
  assert.equal((await call(base, '/api/logos/logo', { method: 'POST', cookie: member, body: { choice: '../../store.json' } })).status, 400);
  assert.match((await call(base, '/api/logos', { cookie: member })).data.logos.lockup, /^lockup-[0-9a-f]{16}\.svg$/);

  rmSync(kept, { recursive: true });
  assert.equal((await newTalk(running, member)).read(), '<body class="no-lockup no-logo">');
});

test('a store file written before the default logos is loaded, and its users keep both logos until a sign-in stores their membership', async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'tycho-talk-logos-'));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const file = join(dataDir, 'store.json');
  const now = Date.now();
  const user = { id: 'usr_1', provider: 'github', externalId: '7', login: 'ryne', name: 'Ryne', role: 'member', status: 'active', createdAt: now, lastLoginAt: now };
  writeFileSync(file, JSON.stringify({ users: [user], sessions: [{ tokenHash: 'h', userId: 'usr_1', expiresAt: now + 60_000, createdAt: now }], allowlist: [{ id: 'a', login: 'ryne', addedBy: 'usr_1', createdAt: now }] }));

  const store = new FileStore(file);
  const signInAgain = (isOrgMember) => store.authenticateOAuth({ provider: 'github', externalId: '7', login: 'ryne', name: 'Ryne', isOrgMember, isBootstrapAdmin: false, sessionTokenHash: `h${isOrgMember}`, sessionExpiresAt: now + 60_000 });
  const logos = async (from = store) => logosOf(await from.whoami('h'));
  const both = { lockup: 'default', logo: 'default' };
  assert.deepEqual(await logos(), both);
  await signInAgain(undefined);
  assert.deepEqual(await logos(), both);
  await signInAgain(false);
  assert.deepEqual(await logos(), { lockup: 'none', logo: 'none' });
  await store.setLogo('h', 'logo', 'default');
  assert.deepEqual(await logos(new FileStore(file)), { lockup: 'none', logo: 'none' });
  await signInAgain(true);
  assert.deepEqual(await logos(), both);
});

test('a talk made before the default logos keeps every byte and shows both logos, also when its owner becomes an outsider', { timeout: 60_000 }, async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'tycho-talk-logos-'));
  const old = await boot(t, dataDir);
  const cookie = await signIn(old.url, 'owner');
  const { project } = (await call(old.url, '/api/projects', { method: 'POST', cookie, body: { title: 'Old', template: 'demo' } })).data;
  const { showLinkToken } = (await call(old.url, `/api/projects/${project.id}/show-link`, { method: 'POST', cookie, body: { enabled: true } })).data;
  const deck = join(old.pool.projectDir(project.id), 'index.html');
  const bytes = readFileSync(deck);
  await old.close();
  const file = join(dataDir, 'store.json');
  const state = JSON.parse(readFileSync(file, 'utf8'));
  for (const user of state.users) delete user.isOrgMember;
  writeFileSync(file, JSON.stringify(state));

  const running = await boot(t, dataDir);
  assert.equal((await newTalk(running, cookie)).read(), '<body>');
  const outsider = await signIn(running.url, 'owner', false);
  assert.equal((await newTalk(running, outsider)).read(), '<body class="no-lockup no-logo">');
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(`${running.url}/s/${showLinkToken}/`);
  await page.waitFor(`!!window.Reveal?.isReady?.()`, 15_000);
  const [lockup, logo] = await page.evaluate(`['--lockup', '--logo'].map((name) => getComputedStyle(document.querySelector('.reveal')).getPropertyValue(name))`);
  assert.match(lockup, /brand\/lockup-(dark|light)\.png/);
  assert.match(logo, /brand\/logo\.png/);
  assert.deepEqual(readFileSync(deck), bytes);
});

test('the membership is stored from the answer of GitHub, and is left open when GitHub does not give one', async (t) => {
  const real = globalThis.fetch;
  t.after(() => (globalThis.fetch = real));
  const reply = (status, body) => new Response(JSON.stringify(body), { status });
  const state = Buffer.from('{}').toString('base64url');
  const config = { adminExternalIds: [], adminLogins: [], secureCookies: false, publicUrl: 'http://127.0.0.1' };
  for (const [status, answer, githubOrg, expected] of [
    [200, { state: 'active' }, 'lab', true],
    [200, { state: 'pending' }, 'lab', false],
    [404, {}, 'lab', false],
    [403, {}, 'lab', undefined],
    [502, {}, 'lab', undefined],
    [200, { state: 'active' }, '', undefined],
  ]) {
    globalThis.fetch = async (url) => (String(url).includes('/memberships/') ? reply(status, answer) : String(url).includes('access_token') ? reply(200, { access_token: 'x' }) : reply(200, { id: 1, login: 'ann' }));
    let given;
    const store = { authenticateOAuth: async (input) => ((given = input), { user: {} }) };
    await finishGithubOAuth({ headers: { cookie: `slides_oauth_state=${state}` } }, 'code', state, { ...config, githubOrg }, store);
    assert.equal(given.isOrgMember, expected, `${status} ${JSON.stringify(answer)}`);
  }
});

for (const [width, scheme] of [[1280, 'light'], [390, 'dark']]) {
  test(`the dialog of the default logos and the dashboard keep their parts in place at ${width} px while logos are set and removed`, { timeout: 60_000 }, async (t) => {
    const running = await boot(t);
    const browser = await launch({ offline: false });
    t.after(() => browser.close());
    const page = await browser.newPage({ width, height: 844, mobile: width < 600 });
    await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
    const signInPage = async (isOrgMember) => {
      await page.goto(running.url);
      await page.evaluate(`fetch('/api/auth/dev-login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-slides-app': '1' }, body: JSON.stringify({ login: 'ann', name: 'Ann', isOrgMember: ${isOrgMember} }) }).then(() => true)`);
      await page.goto(running.url);
    };
    const openLogos = async () => {
      await page.waitFor(`!!document.querySelector('button.me')`, 15_000);
      await page.evaluate(`document.querySelector('button.me').click()`);
      await page.waitFor(`!!document.querySelector('[role=menuitem]')`, 15_000);
      await page.evaluate(`[...document.querySelectorAll('[role=menuitem]')].find((el) => el.textContent === 'Logos…').click()`);
    };
    await signInPage(true);
    await openLogos();
    const shown = `[...document.querySelectorAll('.dialog .logo')].map((el) => { const i = el.querySelector('img'); return i ? (i.complete && i.naturalWidth > 0 ? i.currentSrc.replace(/^.*[/](?=[^/]+$)|[?].*$/g, '') : 'loading') : 'none'; }).join()`;
    await page.waitFor(`${shown} === 'lockup-${scheme}.png,logo.png'`, 15_000);
    const options = `[...document.querySelectorAll('.dialog select')].map((s) => [...s.options].map((o) => o.text).join()).join('|')`;
    assert.equal(await page.evaluate(options), 'Princeton Engineering,None|Beeson Group,None');
    const boxes = `[...document.querySelectorAll('.browser, .browser *:not(option, .logo *, input)')].map((el) => { const r = el.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom].map(Math.round); })`;
    const at = await page.evaluate(boxes);
    assert.ok(await page.evaluate(`['.side', '.me', '.tool h1', '.content', '.dialog', '.logo', '.end'].every((part) => document.querySelector('.browser ' + part))`));
    for (const [left, , right] of at) assert.ok(left >= 0 && right <= width, `${left} to ${right}`);
    const pick = (name, value) => page.evaluate(`(() => { const s = document.querySelector('#logo-${name}'); s.value = '${value}'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    const give = (name, type, text) => page.evaluate(`(() => { const i = document.querySelectorAll('.dialog input[type=file]')[1]; const d = new DataTransfer(); d.items.add(new File([${JSON.stringify(text)}], '${name}', { type: '${type}' })); i.files = d.files; i.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    const placed = async (what) => {
      await page.waitFor(what, 15_000);
      assert.deepEqual(await page.evaluate(boxes), at, what);
    };
    await pick('lockup', 'none');
    await placed(`${shown} === 'none,logo.png'`);
    await give('mark.svg', 'image/svg+xml', SVG);
    await placed(`${shown} === 'none,logo'`);
    for (const [name, type] of [['page.html', 'text/html'], ['broken.png', 'image/png']]) {
      await give(name, type, 'x');
      await placed(`document.querySelector('.dialog .error').textContent === '${name} is not an image'`);
      assert.equal(await page.evaluate(shown), 'none,logo');
    }
    await pick('logo', 'default');
    await placed(`${shown} === 'none,logo.png'`);
    assert.notEqual(await page.evaluate('document.title'), 'ran');
    await signInPage(false);
    await openLogos();
    await page.waitFor(`${options} === 'None|None'`, 15_000);
    assert.equal(await page.evaluate(shown), 'none,none');
    assert.deepEqual(await page.evaluate(boxes), at);
  });
}
