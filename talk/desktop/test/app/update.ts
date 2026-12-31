import { app, autoUpdater } from 'electron';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import type { ServerResponse } from 'node:http';
import { release } from 'node:os';
import { join } from 'node:path';
import { mock } from 'node:test';
import { versionFile } from '../../publish.mjs';
import { updateFileOf, VERSION_FILE } from '../../releases.ts';
import { checkRegularly, createUpdate, isNewer, type Update } from '../../update.ts';
import { serveRelease, throughRedirects } from '../release-server.mjs';
import { dir, until } from '../stand-in.ts';

const NEWER = '99.0.0';
const TITLES = ['feat(talk): a File Tree in the web app', 'fix(talk): talks open faster'];
const SILENT_MS = 1500;
const CONTENT = Buffer.alloc(3_000_000, 'an update ');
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
const folder = join(app.getPath('userData'), 'update');
const kept = () => (existsSync(folder) ? readdirSync(folder) : []);

type Content = Buffer | ((answer: ServerResponse) => void);
async function offer(version: string, content: Content) {
  const source = join(dir, updateFileOf(version));
  writeFileSync(source, CONTENT);
  const files: Record<string, Content | string> = { [VERSION_FILE]: versionFile(version, TITLES, [source]), [updateFileOf(version)]: content };
  const server = await serveRelease(version, files);
  const states: Update[] = [];
  const update = createUpdate((state) => states.push(state), { releases: server.releases, silentMs: SILENT_MS });
  return { ...server, ...update, files, states, statuses: () => states.map(({ status }) => status).filter((status, k, all) => status !== all[k - 1]) };
}
const offering =
  (run: (offered: Awaited<ReturnType<typeof offer>>) => Promise<void>, version = NEWER, content: Content = CONTENT) =>
  async () => {
    const offered = await offer(version, content);
    try {
      await run(offered);
    } finally {
      offered.close();
      autoUpdater.removeAllListeners();
    }
  };
const half = (answer: ServerResponse) => answer.writeHead(200, { 'content-length': CONTENT.length }).write(CONTENT.subarray(0, CONTENT.length / 2));

function standInForTheSystem(answer: (url: string) => void) {
  const { setFeedURL, checkForUpdates, quitAndInstall } = autoUpdater;
  const quits: number[] = [];
  let url = '';
  autoUpdater.setFeedURL = (options) => void (url = options.url);
  autoUpdater.checkForUpdates = () => answer(url);
  autoUpdater.quitAndInstall = () => void quits.push(Date.now());
  return { quits, end: () => Object.assign(autoUpdater, { setFeedURL, checkForUpdates, quitAndInstall }) };
}

export const checks: [string, () => Promise<void>][] = [
  [
    'update: without a newer version, a check reports none',
    async () => {
      await offering(async ({ check, statuses, asked }) => {
        assert.deepEqual(await check(), { status: 'none' });
        assert.deepEqual(statuses(), ['none']);
        assert.deepEqual(asked(), throughRedirects(VERSION_FILE, 'latest'));
      }, '0.0.1')();
      for (const [offered, installed, newer] of [
        ['0.9.0', '0.9.0-beta.6', true],
        ['0.9.0', '0.9.0', false],
        ['0.10.0', '0.9.9', true],
        ['0.9.9', '0.10.0-beta.1', false],
        ['1.0.0', '0.99.99', true],
      ] as const)
        assert.equal(isNewer(offered, installed), newer, `${offered} for ${installed}`);
    },
  ],
  [
    'update: a newer version is reported with its number and its titles, and is not downloaded',
    offering(async ({ check, install, files, statuses, asked }) => {
      assert.deepEqual(await check(), { status: 'newer', version: NEWER, titles: TITLES });
      await install();
      assert.deepEqual(statuses(), ['newer']);
      assert.deepEqual(asked(), throughRedirects(VERSION_FILE, 'latest'));
      assert.deepEqual(kept(), []);
      files[VERSION_FILE] = versionFile('0.0.1', [], []);
      assert.deepEqual(await check(), { status: 'none' });
      assert.deepEqual(statuses(), ['newer', 'none']);
    }),
  ],
  [
    'update: the file of an earlier download is deleted at the first check, which also works when the file cannot be deleted',
    async () => {
      for (const locked of process.platform === 'win32' ? [false] : [false, true]) {
        mkdirSync(folder, { recursive: true });
        writeFileSync(join(folder, 'earlier'), '');
        if (locked) chmodSync(folder, 0o500);
        try {
          await offering(async ({ check }) => {
            assert.equal((await check()).status, 'newer');
            assert.deepEqual(kept(), locked ? ['earlier'] : []);
          })();
        } finally {
          if (locked) chmodSync(folder, 0o700);
          rmSync(folder, { recursive: true, force: true });
        }
      }
    },
  ],
  [
    'update: a download is written as it arrives, reports its fraction, and is then ready with its number',
    async () => {
      let rest!: ServerResponse;
      await offering(
        async ({ check, download, states, statuses, asked, requests }) => {
          await check();
          const ended = download();
          await until(() => existsSync(join(folder, NAME)) && statSync(join(folder, NAME)).size === CONTENT.length / 2, 'the first half on the disk');
          await until(() => states.at(-1)!.status === 'downloading' && (states.at(-1) as { fraction: number }).fraction === 0.5, 'the fraction 0.5');
          await Promise.all([download(), check()]);
          rest.end(CONTENT.subarray(CONTENT.length / 2));
          await ended;
          assert.deepEqual(states.at(-1), { status: 'ready', version: NEWER, titles: TITLES });
          assert.deepEqual(statuses(), ['newer', 'downloading', 'ready']);
          const fractions = states.flatMap((state) => (state.status === 'downloading' ? [state.fraction] : []));
          assert.deepEqual([fractions[0], fractions.at(-1)], [0, 1]);
          assert.ok(fractions.length <= 101 && fractions.every((fraction, k) => k === 0 || fraction > fractions[k - 1]!));
          assert.ok(readFileSync(join(folder, NAME)).equals(CONTENT));
          assert.deepEqual(asked().slice(3), throughRedirects(NAME));
          const before = requests.length;
          assert.equal((await check()).status, 'ready');
          assert.equal(requests.length, before);
        },
        NEWER,
        (answer) => half((rest = answer)),
      )();
    },
  ],
  [
    'update: a download that is cut off or becomes silent has failed with its number, and can be started again',
    offering(async ({ check, download, files, states, statuses }) => {
      await check();
      for (const cut of [true, false]) {
        files[NAME] = (answer) => {
          half(answer);
          if (cut) setTimeout(() => answer.destroy(), 100);
        };
        const from = performance.now();
        await download();
        assert.equal(performance.now() - from < SILENT_MS, cut);
        assert.deepEqual(states.at(-1), { status: 'failed', version: NEWER, titles: TITLES });
        assert.deepEqual(kept(), []);
      }
      files[NAME] = CONTENT;
      await download();
      assert.deepEqual(statuses(), ['newer', 'downloading', 'failed', 'downloading', 'failed', 'downloading', 'ready']);
    }),
  ],
  [
    'update: a file that differs from the checksum of the release is deleted and has failed',
    offering(async ({ check, download, files, states }) => {
      await check();
      const other = Buffer.from(CONTENT);
      other[CONTENT.length - 1]! ^= 1;
      for (const content of [other, CONTENT.subarray(1), Buffer.concat([CONTENT, CONTENT])]) {
        files[NAME] = content;
        await download();
        assert.deepEqual(states.at(-1), { status: 'failed', version: NEWER, titles: TITLES });
        assert.deepEqual(kept(), []);
      }
    }),
  ],
  [
    'update: the file is handed to the updater of the system from this computer only at the install, and the app is then ended',
    offering(async ({ check, download, install, states }) => {
      let given = '';
      const system = standInForTheSystem((url) => {
        given = url;
      });
      try {
        await check();
        await download();
        assert.equal(given, '');
        await Promise.all([install(), install()]);
        await until(() => given, 'the address');
        if (process.platform === 'darwin') {
          const { origin, hostname, pathname } = new URL(given);
          assert.equal(hostname, '127.0.0.1');
          assert.match(pathname, /^\/[0-9a-f]{64}$/);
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
        assert.equal(system.quits.length, 1);
        assert.equal(states.at(-1)!.status, 'ready');
      } finally {
        system.end();
      }
    }),
  ],
  [
    'update: a file that the updater of the system refuses is deleted and has failed, and can be downloaded again',
    offering(async ({ check, download, install, states }) => {
      const system = standInForTheSystem(() => autoUpdater.emit('error', new Error('refused')));
      try {
        await check();
        for (let k = 0; k < 2; k++) {
          await download();
          assert.equal(states.at(-1)!.status, 'ready');
          await install();
          await until(() => states.at(-1)!.status === 'failed', 'the failure');
          assert.deepEqual(kept(), []);
        }
        assert.equal(system.quits.length, 0);
      } finally {
        system.end();
      }
    }),
  ],
  [
    'update: a check without an answer changes nothing',
    offering(async ({ check, files, states, close }) => {
      await check();
      const about = files[VERSION_FILE]!.toString();
      for (const answer of [(response: ServerResponse) => response.writeHead(500).end(), () => {}, 'no JSON', about.replace(NEWER, '../99.0.0')]) {
        files[VERSION_FILE] = answer;
        await assert.rejects(check());
      }
      close();
      await assert.rejects(check());
      assert.deepEqual(states, [{ status: 'newer', version: NEWER, titles: TITLES }]);
    }),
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
  [
    'update: the check is run one minute after the home page is displayed, and then every six hours',
    async () => {
      mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
      try {
        let count = 0;
        checkRegularly(async () => {
          count++;
          throw new Error('offline');
        });
        const counts = [59_999, 1, 6 * 3_600_000 - 1, 1, 6 * 3_600_000].map((ms) => (mock.timers.tick(ms), count));
        assert.deepEqual(counts, [0, 1, 1, 2, 3]);
      } finally {
        mock.timers.reset();
      }
    },
  ],
];
