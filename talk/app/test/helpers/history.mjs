import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadConfig } from '../../server/config.ts';
import { startAppServer } from '../../server/http.ts';
import { callIn, waitIn } from '../../../test/helpers/apply.mjs';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..', '..');

const TITLES = ['A Talk with Versions', 'Outline', 'A Halo Orbit', 'Three Bodies', 'The Rotating Frame', 'Equilibrium Points', 'Stability', 'The Transfer', 'Costs', 'Results', 'Outlook', 'Thank You'];
export const slide = (n, title = TITLES[n - 1], line = `The text of slide ${n}`) => `<section>\n  <h2>${title}</h2>\n  <p>${line}</p>\n</section>`;
export const SLIDES = TITLES.map((_, i) => slide(i + 1));

export const personEnv = (name, date = null) => ({
  ...process.env,
  GIT_AUTHOR_NAME: name,
  GIT_AUTHOR_EMAIL: `${name.toLowerCase()}@users.noreply.github.com`,
  GIT_COMMITTER_NAME: name,
  GIT_COMMITTER_EMAIL: `${name.toLowerCase()}@users.noreply.github.com`,
  ...(date ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : {}),
});
export const gitAs = (name, cwd, args, date = null) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: personEnv(name, date) }).trim();

export async function call(base, path, { method = 'GET', cookie, body } = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    redirect: 'manual',
    headers: { ...(cookie ? { cookie } : {}), ...(method === 'GET' ? {} : { origin: base, 'x-slides-app': '1' }), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data = text;
  try {
    data = JSON.parse(text);
  } catch {}
  return { status: res.status, data, cookies: res.headers.getSetCookie?.() ?? [] };
}

export async function signIn(base, login) {
  const res = await call(base, '/api/auth/dev-login', { method: 'POST', body: { login: login.toLowerCase(), name: login, isOrgMember: true } });
  assert.equal(res.status, 200);
  return res.cookies.find((c) => c.startsWith('slides_session=')).split(';')[0];
}

export const deckWith = (text, slides) => {
  const at = text.indexOf('>', text.indexOf('class="slides"')) + 1;
  const last = text.lastIndexOf('</section>') + '</section>'.length;
  return `${text.slice(0, at)}\n\n${slides.join('\n\n')}${text.slice(last)}`;
};

export async function rig(t, { owner = 'Pia', title = 'scitech-2027', connected = true, slides = SLIDES, versions = [], extra = {}, journals } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'slides-history-test-'));
  const config = loadConfig({}, { host: '127.0.0.1', port: 0, dataDir: join(root, 'data'), repoRoot: REPO_ROOT, devAuth: true, secureCookies: false, idleEvictMs: 0, adminLogins: [owner.toLowerCase()], allowLocalGitRemotes: true, ...extra });
  const app = await startAppServer(config, { log: () => {}, journals });
  t.after(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });
  const cookie = await signIn(app.url, owner);
  const made = await call(app.url, '/api/projects', { method: 'POST', cookie, body: { title, template: 'blank' } });
  assert.equal(made.status, 201);
  const id = made.data.project.id;
  const dir = app.pool.projectDir(id);
  const file = join(dir, 'index.html');
  const read = () => readFileSync(file, 'utf8');
  if (versions.length) {
    const texts = versions.map((v) => deckWith(read(), v.slides ?? slides));
    const rows = [{ kind: 'base', time: versions[0].time - 60_000, text: texts[0] }];
    versions.forEach((v, i) => {
      const was = texts[Math.max(0, i - 1)];
      const now = texts[i] + (i % 2 ? '\n' : '');
      if (i % 2) texts[i] = now;
      rows.push({ kind: 'version', id: v.id, time: v.time, authors: v.authors ?? ['file'], slides: [], patches: [{ start: 0, end: was.length, text: now }], marks: [] });
      if (v.name) rows.push({ kind: 'name', id: v.id, name: v.name });
    });
    mkdirSync(join(dir, '.session'), { recursive: true });
    writeFileSync(join(dir, '.session', 'history.jsonl'), rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
    writeFileSync(file, texts.at(-1));
  } else writeFileSync(file, deckWith(read(), slides));
  const remote = join(root, 'remote.git');
  const peer = join(root, 'peer');
  const api = (path, body, as = cookie) => call(app.url, `/api/projects/${encodeURIComponent(id)}/${path}`, { method: body === undefined ? 'GET' : 'POST', cookie: as, body });
  const rigged = {
    root, app, cookie, id, dir, file, read, remote, peer, api,
    url: `${app.url}/project/${encodeURIComponent(id)}`,
    invite: async (name, role = 'editor') => {
      const theirs = await signIn(app.url, name);
      assert.equal((await api('shares', { login: name.toLowerCase(), role })).status, 200);
      assert.equal((await api('invite/respond', { action: 'accept' }, theirs)).status, 200);
      return theirs;
    },
    peerCommit: (name, message, change, date = null) => {
      if (!existsSync(peer)) gitAs(name, root, ['clone', '-q', remote, peer]);
      else gitAs(name, peer, ['pull', '-q', '--ff-only']);
      const at = join(peer, 'index.html');
      writeFileSync(at, change(readFileSync(at, 'utf8')));
      gitAs(name, peer, ['add', '-A']);
      gitAs(name, peer, ['commit', '-q', '-m', message], date);
      gitAs(name, peer, ['push', '-q', 'origin', 'main']);
      return gitAs(name, peer, ['rev-parse', 'HEAD']);
    },
  };
  if (connected) {
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
    assert.equal((await api('git/link', { repo: remote, branch: 'main', autoBackupMinutes: 0 })).status, 200);
    const first = await api('git/commit', { message: 'First outline', sync: true });
    assert.equal(first.data.pushed, true, JSON.stringify(first.data));
  }
  return rigged;
}

const FRAME = `document.querySelector('iframe')?.contentWindow`;
const IN_TALK = `function (code, given) {
  const talk = document.querySelector('iframe')?.contentWindow;
  if (!talk) return null;
  talk.given = given;
  return talk.eval(code);
}`;

export async function openTalk(browser, rigged, { name = 'Pia', width = 1280, height = 800, mobile = false, theme = 'light', script = '' } = {}) {
  const page = await browser.newPage({ width, height, mobile });
  await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
  if (script) await page.send('Page.addScriptToEvaluateOnNewDocument', { source: script });
  const [cookie, value] = (await signIn(rigged.app.url, name)).split('=');
  await page.send('Network.setCookie', { name: cookie, value, url: rigged.app.url });
  await page.goto(rigged.url);
  await page.waitFor(`!!${FRAME}?.document?.querySelector('.beeson-edit-menubar') && ${FRAME}.eval("window.BeesonSession?.client?.()?.connection === 'online'")`, 60_000);
  const run = (code, ...given) => callIn(page, IN_TALK, code, given);
  const until = (code, timeout = 15_000, ...given) => waitIn(page, IN_TALK, [code, given], timeout);
  return { page, run, until };
}
