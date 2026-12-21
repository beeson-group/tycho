import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { loadConfig } from '../server/config.ts';
import { startAppServer } from '../server/http.ts';
import { launch } from '../../scripts/chrome.mjs';
import { caretAtEnd, showSlide } from '../../test/helpers/apply.mjs';
import { ONLINE, clean, open } from '../../test/helpers/client.mjs';
import { until } from '../../test/helpers/session.mjs';

const ROOT = resolve(import.meta.dirname, '..', '..');
const THEME = /\/@[0-9a-f]+\/(?:theme|brand)\//;
const USABLE = `!!window.BeesonEditor && BeesonEditor.ready.then(() => ${ONLINE} && document.fonts.ready).then((on) => !!on && Promise.all(Beeson.backdrops.filter((b) => Reveal.getCurrentSlide().contains(b.el)).map((b) => b.ready)).then(() => true))`;

async function call(base, path, { cookie, body } = {}) {
  const res = await fetch(`${base}${path}`, { method: 'POST', headers: { ...(cookie ? { cookie } : {}), origin: base, 'x-slides-app': '1', 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });
  return { data: await res.json(), setCookie: res.headers.getSetCookie() };
}

test('the first visit of a talk over a far link needs one response for a usable editor, and a save keeps the bytes of index.html', { timeout: 240_000 }, async (t) => {
  const undo = [];
  t.after(async () => {
    for (const step of undo.reverse()) await step();
  });
  const dataDir = mkdtempSync(join(tmpdir(), 'tycho-talk-cold-'));
  undo.push(() => rmSync(dataDir, { recursive: true, force: true }));
  const config = loadConfig({}, { port: 0, host: '127.0.0.1', repoRoot: ROOT, dataDir, devAuth: true, secureCookies: false, idleEvictMs: 0, deckPort: 0, deckOrigin: 'http://*.decks.test' });
  const running = await startAppServer(config, { log: () => {} });
  undo.push(() => running.close());
  const login = await call(running.url, '/api/auth/dev-login', { body: { login: 'claudio', name: 'Claudio', isOrgMember: true } });
  const cookie = login.setCookie.find((c) => c.startsWith('slides_session=')).split(';')[0];
  const { project } = (await call(running.url, '/api/projects', { cookie, body: { title: 'Alpha' } })).data;
  const file = join(dataDir, 'projects', project.id, 'index.html');
  const before = readFileSync(file, 'latin1');

  let withheld = [];
  const pages = [];
  const proxy = createServer((req, res) => {
    const url = new URL(req.url);
    const forward = () => {
      const up = request({ host: '127.0.0.1', port: running.deckPort, path: url.pathname + url.search, method: req.method, headers: req.headers }, (answer) => {
        res.writeHead(answer.statusCode, answer.headers);
        if (url.searchParams.has('session') && answer.statusCode === 200) pages.push(Number(answer.headers['content-length']));
        answer.pipe(res);
      });
      up.on('error', () => res.destroy());
      req.pipe(up);
    };
    if (withheld && THEME.test(url.pathname)) withheld.push(forward);
    else forward();
  });
  await new Promise((done) => proxy.listen(0, '127.0.0.1', done));
  undo.push(() => new Promise((done) => (proxy.closeAllConnections(), proxy.close(done))));
  const browser = await launch({ offline: false, proxy: `http://127.0.0.1:${proxy.address().port}` });
  undo.push(() => browser.close());
  const visit = async (before) => open(browser, `${(await call(running.url, `/api/projects/${project.id}/ticket`, { cookie })).data.launchUrl}&edit&session&far`, { before });

  let first;
  const opened = visit((page) => void (first = page));
  await until(() => first?.evaluate(USABLE).catch(() => false), 'a usable editor while every request for the theme waits', 60_000);
  for (const forward of withheld) forward();
  withheld = null;
  await opened;
  clean(first);

  await showSlide(first, 'First slide');
  await caretAtEnd(first, `Reveal.getCurrentSlide().querySelector('p')`);
  await first.evaluate(`document.execCommand('insertText', false, ' Go.')`);
  const after = before.replace('Start editing here.', 'Start editing here. Go.');
  await until(() => readFileSync(file, 'latin1') === after, 'index.html with the typed words and no other change');

  await first.waitFor(`document.cookie.includes('slides_tv=')`, 30_000);
  await visit();
  assert.ok(pages[1] < pages[0] / 2, `the page of the later visit has ${pages[1]} bytes, and the page of the first visit ${pages[0]}`);
});
