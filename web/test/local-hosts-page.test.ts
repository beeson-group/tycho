import { existsSync, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startChrome, waitFor } from '../scripts/headless.mjs';
import { Chrome, findChrome } from './chrome-driver';

const observer = fileURLToPath(new URL('../../observer/_build', import.meta.url));
const built = existsSync(join(observer, 'access', 'index.html'));
const chromePath = findChrome();
const types: Record<string, string> = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript' };

interface Tab {
  send: (method: string, params?: object) => Promise<unknown>;
  evaluate: <T>(expression: string) => Promise<T>;
}

const LAUNCHERS: [string, () => Promise<{ tab: Tab; close: () => Promise<void> }>][] = [
  [
    'Chrome.launch',
    async () => {
      const chrome = await Chrome.launch(chromePath!);
      return { tab: chrome, close: () => chrome.close() };
    },
  ],
  [
    'startChrome of the scripts',
    async () => {
      const chrome = await startChrome(process.env.CI ? ['--no-sandbox'] : []);
      return { tab: await chrome.openTab(), close: chrome.close };
    },
  ],
];

describe.skipIf(chromePath === null).each(LAUNCHERS)('a browser started with %s', (_, launch) => {
  let browser: Awaited<ReturnType<typeof launch>>;
  let server: Server;
  let port: number;
  const hosts = new Set<string>();
  const access = () =>
    readFileSync(join(observer, 'access', 'index.html'), 'utf8').replace(/data-address="[^"]*"/, `data-address="http://localhost:${port}/stand-in/"`);

  beforeAll(async () => {
    server = createServer((req, res) => {
      hosts.add(req.headers.host!);
      const path = new URL(req.url!, 'http://x').pathname;
      if (path === '/stand-in/') return void res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><title>another host</title>');
      const file = join(observer, path.endsWith('/') ? `${path}index.html` : path);
      if (!existsSync(file)) return void res.writeHead(404).end();
      res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' });
      res.end(path === '/access/' ? access() : readFileSync(file));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as { port: number }).port;
    browser = await launch();
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    await new Promise((resolve) => server?.close(resolve));
  });

  it('finds the local server and no other host, given by name or by address', async () => {
    const errorOf = async (url: string) => ((await browser.tab.send('Page.navigate', { url })) as { errorText?: string }).errorText;
    expect(await errorOf(`http://127.0.0.1:${port}/stand-in/`)).toBeUndefined();
    for (const url of [`http://localhost:${port}/stand-in/`, 'http://192.0.2.1/']) expect(await errorOf(url), url).toBe('net::ERR_NAME_NOT_RESOLVED');
  });

  it.skipIf(!built)('stays at the local server on the access page of a local build', async () => {
    expect(access()).toContain('data-address="http://localhost:');
    hosts.clear();
    const page = `http://127.0.0.1:${port}/access/`;
    await browser.tab.send('Page.navigate', { url: page });
    await waitFor(browser.tab, `location.hostname === 'localhost' || document.querySelector('.access')?.dataset.state === 'unverified'`, 'an answer');
    expect(await browser.tab.evaluate('location.href')).toBe(page);
    expect([...hosts]).toEqual([`127.0.0.1:${port}`]);
  });
});
