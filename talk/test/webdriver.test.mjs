import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { driverOf, launch, safariSkip, serve } from '../scripts/webdriver.mjs';
import { firefoxSkip } from './helpers/firefox.mjs';

const firefoxOptions = (env) => driverOf('firefox', env).capabilities['moz:firefoxOptions'];

test('FIREFOX_PATH is passed to geckodriver', () => {
  assert.equal(firefoxOptions({ FIREFOX_PATH: 'firefox-bin' }).binary, 'firefox-bin');
  assert.equal(firefoxOptions({}).binary, undefined);
});

test('Firefox sends every host but this machine to a proxy on a closed port', () => {
  for (const env of [{}, { DISPLAY: ':99', FIREFOX_PATH: 'firefox-bin' }]) {
    assert.deepEqual(firefoxOptions(env).prefs, {
      'network.proxy.type': 1,
      'network.proxy.http': '127.0.0.1',
      'network.proxy.http_port': 9,
      'network.proxy.ssl': '127.0.0.1',
      'network.proxy.ssl_port': 9,
    });
  }
});

test('a test in Firefox is skipped with the reason where geckodriver or Firefox is not installed, and is always run in CI', (t) => {
  const bin = mkdtempSync(join(tmpdir(), 'firefox-'));
  t.after(() => rmSync(bin, { recursive: true }));
  assert.equal(firefoxSkip({ PATH: bin }, 'linux'), 'geckodriver is not installed');
  assert.equal(firefoxSkip({ GECKOWEBDRIVER: bin }, 'linux'), 'geckodriver is not installed');
  writeFileSync(join(bin, 'geckodriver'), '');
  for (const env of [{ PATH: bin }, { GECKOWEBDRIVER: bin }]) {
    assert.equal(firefoxSkip(env, 'linux'), 'Firefox is not installed');
    assert.equal(firefoxSkip({ ...env, FIREFOX_PATH: 'firefox-bin' }, 'linux'), false);
  }
  writeFileSync(join(bin, 'firefox'), '');
  assert.equal(firefoxSkip({ PATH: bin }, 'linux'), false);
  assert.equal(firefoxSkip({ CI: 'true', PATH: '' }, 'linux'), false);
});

test('Safari, which opens a window, is started only with SAFARI=1, and a test in Safari is skipped with the reason without it', async () => {
  const message = 'Safari opens a window, hence it is tested only with SAFARI=1';
  for (const env of [{}, { SAFARI: '' }, { SAFARI: '0' }, { CI: 'true' }]) {
    assert.equal(safariSkip(env), message);
    assert.throws(() => driverOf('safari', env), { message });
    await assert.rejects(launch('safari', { env }), { message });
  }
  assert.equal(safariSkip({ SAFARI: '1' }), false);
  assert.equal(driverOf('safari', { SAFARI: '1' }).command, '/usr/bin/safaridriver');
});

test('an unknown browser is an error', () => {
  assert.throws(() => driverOf('edge', {}), /unknown browser edge/);
});

test('a folder is served on a local port, without the files outside it', async () => {
  const { origin, close } = await serve('theme');
  try {
    const page = await fetch(`${origin}/beeson.css?still`);
    assert.equal(page.status, 200);
    assert.equal(page.headers.get('content-type'), 'text/css; charset=utf-8');
    assert.equal((await fetch(`${origin}/missing.js`)).status, 404);
    assert.equal((await fetch(`${origin}/..%2fpackage.json`)).status, 404);
    assert.equal((await fetch(`${origin}//`)).status, 404);
  } finally {
    close();
  }
});

test('a missing /favicon.ico is answered with no content, which a page without an icon does not log as an error', async () => {
  const { origin, close } = await serve('theme');
  try {
    assert.equal((await fetch(`${origin}/favicon.ico`)).status, 204);
    assert.equal((await fetch(`${origin}/vendor/favicon.ico`)).status, 404);
  } finally {
    close();
  }
});

test('a page of Safari in a hidden window, e.g. minimized or behind a locked screen, fails its load within seconds with the reason, and is loaded once the window is shown again', { skip: safariSkip(), timeout: 120_000 }, async (t) => {
  const { origin, close } = await serve('test/pages');
  t.after(close);
  let browser;
  try {
    browser = await launch('safari', { timeout: 20_000 });
  } catch (error) {
    t.skip(`safaridriver did not start a session: ${String(error).split('\n')[0]}`);
    return;
  }
  t.after(() => browser.close());
  await browser.session('POST', '/window/minimize', {});
  const page = browser.newPage();
  const start = Date.now();
  await assert.rejects(page.goto(`${origin}/shapes.html`), /safari: the page is hidden, e.g. minimized or behind a locked screen, and it displays no frames/);
  assert.ok(Date.now() - start < 10_000, `the load failed after ${Date.now() - start} ms`);
  const shown = page.goto(`${origin}/shapes.html`);
  await setTimeout(1000);
  await browser.session('POST', '/window/rect', { width: 1920, height: 1080 });
  await shown;
  assert.equal(await page.evaluate('document.visibilityState'), 'visible');
});
