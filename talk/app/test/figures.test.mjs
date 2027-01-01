import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { launch } from '../../scripts/chrome.mjs';
import { loadConfig } from '../server/config.ts';
import { startAppServer } from '../server/http.ts';
import { ENGINE_FOLDER, ENGINE_WORKER } from '../../src/layout.mjs';
import { C, open } from '../../test/helpers/client.mjs';
import { until } from '../../test/helpers/session.mjs';
import { written } from '../../test/helpers/tex.mjs';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..');
const SMALL = '\\begin{tikzpicture}\\draw (0,0) -- (1,1);\\end{tikzpicture}\n';

test('in the web app a figure is compiled on the page of an editor, and the home page requests nothing of the engine', { timeout: 120_000 }, async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'slides-figures-test-'));
  const texbin = process.env.TYCHO_TALK_TEXBIN;
  process.env.TYCHO_TALK_TEXBIN = dataDir;
  t.after(() => (texbin === undefined ? delete process.env.TYCHO_TALK_TEXBIN : (process.env.TYCHO_TALK_TEXBIN = texbin)));
  const config = loadConfig({}, { port: 0, host: '127.0.0.1', repoRoot: REPO_ROOT, dataDir, devAuth: true, secureCookies: false, idleEvictMs: 0 });
  const running = await startAppServer(config, { log: () => {} });
  const browser = await launch({ offline: false });
  t.after(async () => {
    await browser.close();
    await running.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  const asked = [];
  running.server.on('request', (request) => (request.url.includes(ENGINE_FOLDER) || request.url.includes(ENGINE_WORKER)) && asked.push(request.url.split(/[?]/)[0].split('/').slice(-1)[0]));
  const call = async (path, body, cookie = '') => fetch(running.url + path, { method: 'POST', headers: { origin: running.url, 'x-slides-app': '1', 'content-type': 'application/json', cookie }, body: JSON.stringify(body) });
  const signed = await call('/api/auth/dev-login', { login: 'alice', name: 'Alice', isOrgMember: true });
  const cookie = signed.headers.getSetCookie().find((c) => c.startsWith('slides_session=')).split(';')[0];
  const { project } = await (await call('/api/projects', { title: 'Talk', template: 'demo' }, cookie)).json();
  const signIn = async (page) => {
    const [name, value] = cookie.split('=');
    await page.send('Network.setCookie', { name, value, url: running.url });
  };
  const home = await browser.newPage({ width: 1280, height: 800 });
  await signIn(home);
  await home.goto(running.url);
  await home.waitFor(`document.querySelectorAll('.tile').length === 1`);
  const page = await open(browser, `${running.url}/p/${project.id}/index.html?edit&session`, { name: '', before: signIn });
  await page.waitFor(`${C}.figures?.compiler === 'found' && ${C}.figures.uncompiled === 0`, 30_000);
  assert.deepEqual(asked, []);
  const dir = running.pool.projectDir(project.id);
  const { hash } = written(join(dir, 'tikz', 'cr3bp.js'));
  writeFileSync(join(dir, 'tikz', 'cr3bp.tex'), SMALL);
  await until(() => written(join(dir, 'tikz', 'cr3bp.js')).hash !== hash, 'the figure to be compiled', 60_000);
  assert.deepEqual(await page.evaluate(`({ errors: ${C}.figures.errors, compiles: ${C}.compiles })`), { errors: {}, compiles: true });
  for (const file of ['tex-worker.mjs', 'tex.wasm.gz', 'dvisvgm.wasm.gz', 'tex.gz']) assert.ok(asked.includes(file), `${file} in ${asked.join(', ')}`);
  const { version, files } = await (await fetch(`${running.url}/api/projects/${project.id}/theme`, { headers: { cookie } })).json();
  assert.ok(version && files.includes('theme/beeson.js'));
  assert.deepEqual(files.filter((path) => path.startsWith(ENGINE_FOLDER)), [], 'the theme that is downloaded into a talk folder');
});
