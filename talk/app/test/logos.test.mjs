import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { launch } from '../../scripts/chrome.mjs';
import { loadConfig } from '../server/config.ts';
import { startAppServer } from '../server/http.ts';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..');
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="20"><script>document.title = "ran"</script><rect width="80" height="20" fill="#2a8c82"/></svg>';

async function boot(t) {
  const dataDir = mkdtempSync(join(tmpdir(), 'tycho-talk-logos-'));
  const config = loadConfig({}, { port: 0, host: '127.0.0.1', repoRoot: REPO_ROOT, dataDir, devAuth: true, secureCookies: false, idleEvictMs: 0 });
  const running = await startAppServer(config, { log: () => {} });
  t.after(async () => {
    await running.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  return running;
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
