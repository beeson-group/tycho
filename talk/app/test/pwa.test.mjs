import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { loadConfig } from '../server/config.ts';
import { startAppServer } from '../server/http.ts';
import { conflictGroups, resolvePerConflict, wholeTags } from '../../src/session/client/conflicts.ts';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..');

test('built PWA shell, manifest, service worker, and SPA routes are served cleanly', async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'slides-pwa-test-'));
  const config = loadConfig({}, { port: 0, host: '127.0.0.1', repoRoot: REPO_ROOT, dataDir, devAuth: true, secureCookies: false, idleEvictMs: 0 });
  const running = await startAppServer(config, { log: () => {} });
  t.after(async () => {
    await running.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  const rootRes = await fetch(`${running.url}/`);
  assert.equal(rootRes.status, 200);
  const rootHtml = await rootRes.text();
  assert.match(rootHtml, /Beeson Slides/);
  assert.match(rootHtml, /manifest\.webmanifest/);

  const manifestRes = await fetch(`${running.url}/manifest.webmanifest`);
  assert.equal(manifestRes.status, 200);
  const manifest = await manifestRes.json();
  assert.equal(manifest.display, 'standalone');

  const swRes = await fetch(`${running.url}/sw.js`);
  assert.equal(swRes.status, 200);
  const swText = await swRes.text();
  assert.match(swText, /CACHE_PROJECT/);

  const spaRes = await fetch(`${running.url}/project/example-id`);
  assert.equal(spaRes.status, 200);
  assert.match(await spaRes.text(), /<div id="root"><\/div>/);
});

test('per-conflict three-way merge supports mine, theirs, and both independently while auto-merging clean edits', () => {
  const base = '<section>\n<h2>First</h2>\n<p>Alpha</p>\n<p>Beta</p>\n<p>Gamma</p>\n</section>';
  const mine = '<section>\n<h2>Mine</h2>\n<p>One</p>\n<p>Beta</p>\n<p>Gamma-ours</p>\n</section>';
  const theirs = '<section>\n<h2>Theirs</h2>\n<p>Two</p>\n<p>Beta-clean</p>\n<p>Gamma</p>\n</section>';
  const fakeClient = { shell: { slidesAt: () => [1] } };
  const groups = conflictGroups(fakeClient, base, mine, theirs);
  assert.equal(groups.length, 2);

  const mixed = resolvePerConflict(base, mine, theirs, groups, ['theirs', 'both']);
  assert.ok(mixed.includes('<h2>Theirs</h2>'));
  assert.ok(mixed.includes('Two') && mixed.includes('One'));
  assert.ok(mixed.includes('<p>Beta-clean</p>'));
  assert.ok(mixed.includes('<p>Gamma-ours</p>'));
});

test('keep both falls back to mine when a conflicting fragment splits a tag', () => {
  assert.ok(wholeTags('<p class="a>b">One</p>'));
  assert.ok(wholeTags('plain text'));
  assert.ok(!wholeTags('p class="m">M'));
  assert.ok(!wholeTags('<p class="m"'));
  assert.ok(!wholeTags('M</p'));

  const base = '<div><p>A</p></div>';
  const at = base.indexOf('p>A');
  const ours = { start: at, end: at + 3, text: 'p class="m">M' };
  const theirs = { start: at, end: at + 3, text: 'p class="t">T' };
  const mine = base.slice(0, at) + ours.text + base.slice(at + 3);
  const other = base.slice(0, at) + theirs.text + base.slice(at + 3);
  const groups = [{ start: at, end: at + 3, ours: [ours], theirs: [theirs], slide: 1, mineText: '', theirsText: '', removed: false }];
  assert.equal(resolvePerConflict(base, mine, other, groups, ['both']), '<div><p class="m">M</p></div>');
});
