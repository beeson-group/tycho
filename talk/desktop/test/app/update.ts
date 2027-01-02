import { app, autoUpdater } from 'electron';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { release } from 'node:os';
import { dirname, join } from 'node:path';
import { mock } from 'node:test';
import type { Offer, Update } from '../../../app/web/src/desktop.ts';
import { versionFile } from '../../publish.mjs';
import { diskImage, isNewer, macApp, updateFileOf, VERSION_FILE } from '../../releases.ts';
import { checkRegularly, createUpdate, updateFolder } from '../../update.ts';
import { serveRelease, throughRedirects } from '../release-server.mjs';
import { dir, trustReleaseServer, until } from '../stand-in.ts';

const NEWER = '99.0.0';
const TITLES = ['feat(talk): a File Tree in the web app', 'fix(talk): talks open faster'];
const OFFER = { version: NEWER, date: '2026-12-31T09:00:00.000Z', titles: TITLES };
const LIMIT_MS = 1500;
const CONTENT = contentOf(NEWER);
const HALF = CONTENT.length >> 1;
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
const half = (answer: ServerResponse) => answer.writeHead(200, { 'content-length': CONTENT.length }).write(CONTENT.subarray(0, HALF));

const ENDLESS = 150_000_000;
const FEW = 30_000_000;
function endless(answer: ServerResponse) {
  const sent = { bytes: 0 };
  const part = Buffer.alloc(1_000_000, ' ');
  const write = () => {
    while (!answer.destroyed && sent.bytes < ENDLESS) {
      sent.bytes += part.length;
      if (!answer.write(part)) return void answer.once('drain', write);
    }
    answer.end();
  };
  write();
  return sent;
}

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
      assert.deepEqual(await check(), { status: 'newer', ...OFFER });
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
          await until(() => existsSync(join(folder, NAME)) && statSync(join(folder, NAME)).size === HALF, 'the first half on the disk');
          await until(
            () => states.at(-1)!.status === 'downloading' && (states.at(-1) as { fraction: number }).fraction === HALF / CONTENT.length,
            'the fraction of the first half',
          );
          await Promise.all([download(), check()]);
          rest.end(CONTENT.subarray(HALF));
          await ended;
          assert.deepEqual(states.at(-1), { status: 'ready', ...OFFER });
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
        assert.equal(performance.now() - from < LIMIT_MS, cut);
        assert.deepEqual(states.at(-1), { status: 'failed', ...OFFER });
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
    'update: a file that the updater of the system refuses is kept and installed again, until a newer version is offered',
    offering(async ({ check, download, install, files, states, statuses, requests, restarts }) => {
      let refusals = 0;
      const system = standInForTheSystem(() => (refusals < 2 ? autoUpdater.emit('error', new Error(`refused ${++refusals}`)) : undefined));
      try {
        const { version, date, titles } = (await check()) as Offer;
        await download();
        const asked = requests.length;
        for (const count of [1, 2]) {
          await install();
          await until(() => refusals === count && states.length, 'the refusal');
          assert.deepEqual(states.at(-1), { status: 'installFailed', version, date, titles });
          assert.ok(readFileSync(join(folder, NAME)).equals(CONTENT));
        }
        await install();
        autoUpdater.emit('update-downloaded');
        assert.equal(restarts.length, 1);
        assert.equal(requests.length, asked);
        assert.equal((await check()).status, 'installFailed');
        assert.deepEqual(statuses(), ['newer', 'downloading', 'ready', 'installFailed']);
        files[VERSION_FILE] = (files[VERSION_FILE] as string).replaceAll(NEWER, '99.0.1');
        assert.deepEqual(await check(), { status: 'newer', version: '99.0.1', date, titles });
      } finally {
        system.end();
      }
    }),
  ],
  [
    'update: a check ends when its answer has no end, or is sent too slowly',
    offering(async ({ check, files, states }) => {
      let sent = { bytes: 0 };
      files[VERSION_FILE] = (answer) => void (sent = endless(answer));
      await assert.rejects(check());
      assert.ok(sent.bytes < FEW, `${sent.bytes} bytes were sent`);
      files[VERSION_FILE] = (answer) => {
        answer.writeHead(200, { 'content-type': 'application/octet-stream' });
        const dripping = setInterval(() => answer.write(' '), 100);
        setTimeout(() => answer.end(), 3 * LIMIT_MS);
        answer.on('close', () => clearInterval(dripping));
      };
      const from = performance.now();
      await assert.rejects(check());
      assert.ok(performance.now() - from < 2 * LIMIT_MS);
      assert.deepEqual(states, []);
    }),
  ],
  [
    'update: a download ends when more bytes are sent than the release says',
    offering(async ({ check, download, files, states }) => {
      let sent = { bytes: 0 };
      files[NAME] = (answer) => void (sent = endless(answer));
      await check();
      await download();
      assert.equal(states.at(-1)!.status, 'failed');
      assert.ok(sent.bytes < FEW, `${sent.bytes} bytes were sent`);
      assert.deepEqual(kept(), []);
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
    'update: a check whose answer comes after a download has started changes nothing',
    offering(async ({ check, download, files, asked, statuses }) => {
      await check();
      const about = files[VERSION_FILE] as string;
      let late: ServerResponse | undefined;
      files[VERSION_FILE] = (answer) => void (late = answer);
      const checked = check();
      await until(() => late, 'the second check');
      await download();
      late!.end(about);
      assert.equal((await checked).status, 'ready');
      assert.deepEqual(statuses(), ['newer', 'downloading', 'ready']);
      assert.equal(asked().length, 8);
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
    'update: an app for Intel asks for the file for Intel, and for the one for Apple silicon when it is translated on such a Mac',
    async () => {
      if (process.platform !== 'darwin') return;
      const [intel, silicon] = [macApp('x64'), macApp('arm64')];
      const [arch, translation] = [Object.getOwnPropertyDescriptor(process, 'arch')!, Object.getOwnPropertyDescriptor(app, 'runningUnderARM64Translation')];
      Object.defineProperty(process, 'arch', { ...arch, value: 'x64' });
      try {
        for (const [translated, name] of [
          [false, intel],
          [true, silicon],
        ] as const) {
          Object.defineProperty(app, 'runningUnderARM64Translation', { value: translated, configurable: true });
          await offering(async ({ check, download, install, files, asked, statuses }) => {
            const about = JSON.parse(files[VERSION_FILE] as string);
            const [file] = Object.values(about.files);
            files[VERSION_FILE] = JSON.stringify({ ...about, files: { [intel]: file, [silicon]: file, [diskImage('universal')]: file } });
            files[intel] = files[silicon] = CONTENT;
            await check();
            await download();
            assert.deepEqual(statuses(), ['newer', 'downloading', 'ready']);
            assert.deepEqual(asked(), [...throughRedirects(VERSION_FILE, 'latest'), ...throughRedirects(name)]);
            assert.deepEqual(kept(), [name]);
            let given = '';
            const system = standInForTheSystem((url) => void (given = url));
            await install();
            const { url } = (await (await fetch(given)).json()) as { url: string };
            assert.ok(Buffer.from(await (await fetch(url)).arrayBuffer()).equals(CONTENT));
            autoUpdater.emit('update-downloaded');
            system.end();
          })();
        }
      } finally {
        Object.defineProperty(process, 'arch', arch);
        if (translation) Object.defineProperty(app, 'runningUnderARM64Translation', translation);
        else Reflect.deleteProperty(app, 'runningUnderARM64Translation');
      }
    },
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
      assert.deepEqual(states, [{ status: 'newer', ...OFFER }]);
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
    'update: a Windows app outside the folder of Squirrel does not ask for a newer version, and leaves the files beside it',
    async () => {
      if (process.platform !== 'win32') return;
      rmSync(folder, { recursive: true, force: true });
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, 'of the person'), '');
      try {
        await offering(async ({ check, statuses, asked }) => {
          rmSync(updateProgram);
          assert.deepEqual(await check(), { status: 'none' });
          assert.deepEqual([statuses(), asked(), kept()], [[], [], ['of the person']]);
        })();
      } finally {
        rmSync(folder, { recursive: true });
      }
    },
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
