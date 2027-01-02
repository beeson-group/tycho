import { app, autoUpdater } from 'electron';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { release } from 'node:os';
import { dirname, join } from 'node:path';
import type { Update } from '../../../app/web/src/desktop.ts';
import { versionFile } from '../../publish.mjs';
import { updateFileOf, VERSION_FILE } from '../../releases.ts';
import { createUpdate, updateFolder } from '../../update.ts';
import { serveRelease } from '../release-server.mjs';
import { dir, trustReleaseServer, until } from '../stand-in.ts';

const NEWER = '99.0.0';
const TITLES = ['feat(talk): a File Tree in the web app', 'fix(talk): talks open faster'];
const OFFER = { version: NEWER, date: '2026-12-31T09:00:00.000Z', titles: TITLES };
const LIMIT_MS = 1500;
const CONTENT = contentOf(NEWER);
const NAME = updateFileOf(NEWER);
const HEADERS = {
  connection: 'keep-alive',
  'user-agent': 'tycho.talk',
  'accept-language': '*',
  'accept-encoding': 'gzip, deflate, br, zstd',
  'sec-fetch-site': 'none',
  'sec-fetch-mode': 'no-cors',
  'sec-fetch-dest': 'empty',
};
const folder = updateFolder();
const updateProgram = join(folder, '..', 'Update.exe');
const kept = () => (existsSync(folder) ? readdirSync(folder) : []);

function contentOf(version: string): Buffer {
  const filling = randomBytes(3_000_000);
  if (process.platform !== 'darwin') return filling;
  const [bundle, archive] = [`${version}/tycho.talk.app`, `${version}.zip`].map((name) => join(dir, 'archives', name)) as [string, string];
  const about = join(bundle, 'Contents', 'Resources', 'app', 'package.json');
  mkdirSync(dirname(about), { recursive: true });
  writeFileSync(about, JSON.stringify({ version }));
  writeFileSync(join(bundle, 'filling'), filling);
  execFileSync('/usr/bin/ditto', ['-c', '-k', '--keepParent', bundle, archive]);
  return readFileSync(archive);
}

type Content = Buffer | ((answer: ServerResponse) => void);
async function offer(version: string, content: Content) {
  const source = join(dir, updateFileOf(version));
  writeFileSync(source, Buffer.isBuffer(content) ? content : CONTENT);
  const files: Record<string, Content | string> = { [VERSION_FILE]: versionFile(version, TITLES, [source], OFFER.date), [updateFileOf(version)]: content };
  const server = await serveRelease(version, files);
  trustReleaseServer();
  const states: Update[] = [];
  const restarts: number[] = [];
  const restart = () => void restarts.push(Date.now());
  const update = createUpdate((state) => states.push(state), { releases: server.releases, limitMs: LIMIT_MS, restart });
  return {
    ...server,
    ...update,
    files,
    states,
    restarts,
    statuses: () => states.map(({ status }) => status).filter((status, k, all) => status !== all[k - 1]),
  };
}
const offering =
  (run: (offered: Awaited<ReturnType<typeof offer>>) => Promise<void>, version = NEWER, content: Content = CONTENT) =>
  async () => {
    const offered = await offer(version, content);
    if (process.platform === 'win32') writeFileSync(updateProgram, '');
    try {
      await run(offered);
    } finally {
      offered.close();
      autoUpdater.removeAllListeners();
      rmSync(updateProgram, { force: true });
    }
  };

async function redirectToHttp(content: Content | string, run: (redirect: (answer: ServerResponse) => void, asked: string[]) => Promise<void>) {
  const asked: string[] = [];
  const server = createServer((request, answer) => (asked.push(request.url!), answer.end(content)));
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const location = `http://127.0.0.1:${(server.address() as AddressInfo).port}/file`;
  try {
    await run((answer) => void answer.writeHead(302, { location }).end(), asked);
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

function standInForTheSystem(answer: (url: string) => void) {
  const { setFeedURL, checkForUpdates } = autoUpdater;
  let url = '';
  autoUpdater.setFeedURL = (options) => void (url = options.url);
  autoUpdater.checkForUpdates = () => answer(url);
  return { end: () => Object.assign(autoUpdater, { setFeedURL, checkForUpdates }) };
}

export const checks: [string, () => Promise<void>][] = [
  [
    'update: a file that differs from the checksum of the release is deleted and has failed',
    offering(async ({ check, download, files, states }) => {
      await check();
      const other = Buffer.from(CONTENT);
      other[CONTENT.length - 1]! ^= 1;
      for (const content of [other, CONTENT.subarray(1), Buffer.concat([CONTENT, CONTENT])]) {
        files[NAME] = content;
        await download();
        assert.deepEqual(states.at(-1), { status: 'failed', ...OFFER });
        assert.deepEqual(kept(), []);
      }
    }),
  ],
  [
    'update: the file is handed to the updater of the system from this computer only at the install, and the app is then ended',
    offering(async ({ check, download, install, states, restarts }) => {
      const all: string[] = [];
      const system = standInForTheSystem((url) => void all.push(url));
      try {
        await check();
        await download();
        assert.deepEqual(all, []);
        await Promise.all([install(), install()]);
        await until(() => all.length, 'the address');
        const given = all[0]!;
        if (process.platform === 'darwin') {
          const { origin, hostname, pathname, port } = new URL(given);
          assert.equal(hostname, '127.0.0.1');
          assert.match(pathname, /^\/[0-9a-f]{64}$/);
          const listening = ['-nP', '-a', '-p', String(process.pid), `-iTCP:${port}`, '-sTCP:LISTEN', '-Fn'];
          assert.match(execFileSync('/usr/sbin/lsof', listening, { encoding: 'utf8' }), new RegExp(`^p\\d+\\nf\\d+\\nn127\\.0\\.0\\.1:${port}\\n$`));
          for (const path of ['/', '/update.zip', `/${'0'.repeat(64)}`, `${pathname}/`, `${pathname}?x`]) await assert.rejects(fetch(`${origin}${path}`), path);
          const { url } = (await (await fetch(given)).json()) as { url: string };
          assert.ok(Buffer.from(await (await fetch(url)).arrayBuffer()).equals(CONTENT));
          autoUpdater.emit('update-downloaded');
          await assert.rejects(fetch(given), 'the server is closed');
        } else {
          assert.equal(given, folder);
          assert.deepEqual(kept(), [NAME]);
          autoUpdater.emit('update-downloaded');
        }
        assert.equal(restarts.length, 1);
        assert.equal(all.length, 1);
        assert.equal(states.at(-1)!.status, 'ready');
      } finally {
        system.end();
      }
    }),
  ],
  [
    'update: a redirect to an address without https is not followed, neither by the check nor by the download',
    offering(async ({ check, download, files, states, statuses }) => {
      const about = files[VERSION_FILE]!;
      await redirectToHttp(about, async (redirect, asked) => {
        files[VERSION_FILE] = redirect;
        await assert.rejects(check());
        assert.deepEqual(asked, []);
      });
      assert.deepEqual(states, []);
      files[VERSION_FILE] = about;
      await redirectToHttp(CONTENT, async (redirect, asked) => {
        files[NAME] = redirect;
        await check();
        await download();
        assert.deepEqual(asked, []);
      });
      assert.deepEqual(statuses(), ['newer', 'downloading', 'failed']);
    }),
  ],
  [
    'update: an answer with values of another kind is refused',
    offering(async ({ check, files, states }) => {
      const valid = JSON.parse(files[VERSION_FILE] as string);
      const file = valid.files[NAME];
      const others = [
        ...[undefined, ['99.0.0'], '99.0', '99.0.0-beta.1', '../99.0.0'].map((version) => ({ ...valid, version })),
        ...[undefined, {}, '<b>', { html: '<b>' }, [1], [''], ['two\nlines'], ['\u202e'], ['x'.repeat(151)], Array(101).fill('x')].map((titles) => ({
          ...valid,
          titles,
        })),
        ...[undefined, 1, ['2026-12-31T09:00:00Z'], '2026-12-31', '2026-13-31T09:00:00Z', '2026-12-31T09:00:00Z\n'].map((date) => ({ ...valid, date })),
        ...[undefined, null, '1', 0, -1, 1.5, 500_000_001].map((size) => ({ ...valid, files: { [NAME]: { ...file, size } } })),
        ...[undefined, null, '', 'g'.repeat(64), 'a'.repeat(63), ['a'.repeat(64)]].map((sha256) => ({ ...valid, files: { [NAME]: { ...file, sha256 } } })),
        ...[undefined, null, {}, [], { [NAME]: null }].map((given) => ({ ...valid, files: given })),
        ...[null, [], 1],
      ];
      for (const other of others) {
        files[VERSION_FILE] = JSON.stringify(other);
        await assert.rejects(check(), `${files[VERSION_FILE]}`);
      }
      assert.deepEqual(states, []);
      const unused = { 'source.tar.gz': { size: 600_000_000, sha256: '' }, other: null };
      files[VERSION_FILE] = JSON.stringify({ ...valid, files: { ...unused, ...valid.files }, titles: ['x'.repeat(150), '<tycho-viewer> \u{1f680}'], more: 1 });
      assert.equal((await check()).status, 'newer');
    }),
  ],
  [
    'update: an app of another version than the release says is deleted and has failed',
    async () => {
      if (process.platform !== 'darwin') return;
      for (const other of [contentOf('0.0.1'), randomBytes(1000)])
        await offering(
          async ({ check, download, states }) => {
            await check();
            await download();
            assert.equal(states.at(-1)!.status, 'failed');
            assert.deepEqual(kept(), []);
          },
          NEWER,
          other,
        )();
    },
  ],
  [
    'update: no request has a query, a cookie, or a header with the version, the system, or the language',
    offering(async ({ check, download, requests, states }) => {
      await check();
      await check();
      await download();
      assert.equal(states.at(-1)!.status, 'ready');
      assert.equal(requests.length, 8);
      const { electron, chrome, node } = process.versions;
      const languages = [app.getLocale(), app.getSystemLocale(), ...app.getPreferredSystemLanguages()].map((language) => language.split(/[-_]/)[0]!);
      const told = [app.getVersion(), electron, chrome, chrome.split('.')[0]!, node, release(), process.getSystemVersion()];
      for (const { place, url, headers } of requests) {
        const { host, ...sent } = headers;
        if (place !== 'files') assert.ok(!url.includes('?'), url);
        const text = [url.replaceAll(NEWER, ''), ...Object.values(sent)].join('\n').toLowerCase();
        for (const word of [...told, 'mozilla', 'windows nt', 'macintosh', 'darwin']) assert.ok(!text.includes(word.toLowerCase()), `${word} is in ${text}`);
        for (const language of languages) assert.ok(!text.split(/[^a-z]+/).includes(language), `${language} is in ${text}`);
        assert.deepEqual(sent, HEADERS);
      }
    }),
  ],
];
