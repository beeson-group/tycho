import { app, autoUpdater, session } from 'electron';
import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream } from 'node:stream/web';
import { promisify } from 'node:util';
import type { Offer, Update } from '../app/web/src/desktop.ts';
import { fileIn, isNewer, readVersion, RELEASES, updateFileOf, VERSION_FILE, VERSION_FILE_BYTES } from './releases.ts';
import { folder as squirrelFolder, isInstalled, LOGIN_ITEM } from './squirrel.ts';

export type Updater = { check: () => Promise<Update>; download: () => Promise<void>; install: () => Promise<void> };

const HEADERS = { 'User-Agent': 'tycho.talk', 'Accept-Language': '*' };
const FIRST_CHECK_MS = 60_000;
const CHECK_MS = 6 * 60 * 60_000;
const LIMIT_MS = 60_000;
const PACKAGE_IN_ARCHIVE = 'tycho.talk.app/Contents/Resources/app/package.json';

export function checkRegularly(check: () => Promise<unknown>): void {
  const run = () => void check().catch(() => {});
  setTimeout(() => {
    run();
    setInterval(run, CHECK_MS);
  }, FIRST_CHECK_MS);
}

export const updateFolder = () => join(process.platform === 'win32' ? squirrelFolder : app.getPath('userData'), 'update');

export function updateSession() {
  const own = session.fromPartition('update', { cache: false });
  own.webRequest.onBeforeRequest(({ url }, answer) => answer({ cancel: !url.startsWith('https://') }));
  return own;
}

async function* read(url: string, maxBytes: number, limitMs: number, limitOf: 'request' | 'part') {
  const ended = new AbortController();
  const late = setTimeout(() => ended.abort(new Error(`no answer from ${url}`)), limitMs);
  let bytes = 0;
  try {
    const response = await updateSession().fetch(url, { headers: HEADERS, credentials: 'omit', signal: ended.signal });
    if (!response.ok) throw new Error(`the answer ${response.status} from ${url}`);
    for await (const part of Readable.fromWeb(response.body as ReadableStream<Uint8Array>)) {
      bytes += part.length;
      if (bytes > maxBytes) throw new Error(`more than ${maxBytes} bytes from ${url}`);
      if (limitOf === 'part') late.refresh();
      yield part as Uint8Array;
    }
  } finally {
    clearTimeout(late);
    ended.abort();
  }
}

const fileFor = (version: string) => updateFileOf(version, app.runningUnderARM64Translation ? 'arm64' : process.arch);

async function versionIn(archive: string): Promise<string> {
  const { stdout } = await promisify(execFile)('/usr/bin/unzip', ['-p', archive, PACKAGE_IN_ARCHIVE]);
  return JSON.parse(stdout).version;
}

async function serve(file: string): Promise<{ server: Server; url: string }> {
  const path = `/${randomBytes(32).toString('hex')}`;
  const server = createServer((request, response) => {
    if (request.url === path) response.end(JSON.stringify({ url: `${url}.zip` }));
    else if (request.url === `${path}.zip`) void pipeline(createReadStream(file), response).catch(() => {});
    else request.destroy();
  });
  await new Promise<void>((done, fail) => server.once('error', fail).listen(0, '127.0.0.1', done));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`;
  return { server, url };
}

export function restartUpdated(): void {
  if (process.platform !== 'win32') return autoUpdater.quitAndInstall();
  app.relaunch({ execPath: LOGIN_ITEM.path, args: [] });
  app.quit();
}

export function createUpdate(changed: (update: Update) => void, { releases = RELEASES, limitMs = LIMIT_MS, restart = restartUpdated } = {}): Updater {
  const folder = updateFolder();
  const remove = () => rm(folder, { recursive: true, force: true });
  let update: Update = { status: 'none' };
  let file = { size: 0, sha256: '' };
  let removed: Promise<void> | undefined;
  let server: Server | undefined;
  let installing = false;

  const set = (next: Update) => changed((update = next));
  const isKept = () => update.status === 'downloading' || update.status === 'ready';
  const canInstall = (given: Update): given is Offer & { status: 'ready' | 'installFailed' } => given.status === 'ready' || given.status === 'installFailed';
  const endInstall = () => {
    server?.close();
    server?.closeAllConnections();
    server = undefined;
    installing = false;
  };
  const fail = (status: 'failed' | 'installFailed', { version, date, titles }: Offer, e: Error) => {
    process.stderr.write(`the update to ${version} failed: ${e.message}\n`);
    set({ status, version, date, titles });
  };
  const failInstall = (e: Error) => {
    endInstall();
    if (canInstall(update)) fail('installFailed', update, e);
  };

  async function check(): Promise<Update> {
    if (isKept() || (process.platform === 'win32' && !isInstalled())) return update;
    await (removed ??= remove().catch(() => {}));
    const parts: Uint8Array[] = [];
    for await (const part of read(`${releases}/latest/download/${VERSION_FILE}`, VERSION_FILE_BYTES, limitMs, 'request')) parts.push(part);
    const { version, date, titles, files } = readVersion(Buffer.concat(parts).toString());
    if (isKept() || (update.status === 'installFailed' && update.version === version)) return update;
    if (isNewer(version, app.getVersion())) {
      file = fileIn(files, fileFor(version));
      set({ status: 'newer', version, date, titles });
    } else set({ status: 'none' });
    return update;
  }

  async function download(): Promise<void> {
    if (update.status !== 'newer' && update.status !== 'failed') return;
    const { version, date, titles } = update;
    const offer: Offer = { version, date, titles };
    const { size, sha256 } = file;
    const name = fileFor(version);
    const path = join(folder, name);
    set({ status: 'downloading', ...offer, fraction: 0 });
    try {
      await remove();
      await mkdir(folder, { recursive: true });
      const hash = createHash('sha256');
      let received = 0;
      let percent = 0;
      async function* counted() {
        for await (const part of read(`${releases}/download/v${version}/${name}`, size, limitMs, 'part')) {
          hash.update(part);
          received += part.length;
          yield part;
          const reached = Math.floor((100 * received) / size);
          if (reached > percent) set({ status: 'downloading', ...offer, fraction: received / size });
          percent = reached;
        }
      }
      await pipeline(counted, createWriteStream(path));
      if (hash.digest('hex') !== sha256) throw new Error(`${name} is not the file of the release`);
      if (process.platform === 'darwin' && (await versionIn(path)) !== version) throw new Error(`the app in ${name} is not of the version ${version}`);
      set({ status: 'ready', ...offer });
    } catch (e) {
      await remove().catch(() => {});
      fail('failed', offer, e as Error);
    }
  }

  async function install(): Promise<void> {
    if (!canInstall(update) || installing) return;
    installing = true;
    try {
      let url = folder;
      if (process.platform === 'darwin') ({ server, url } = await serve(join(folder, fileFor(update.version))));
      autoUpdater.setFeedURL({ url });
      autoUpdater.checkForUpdates();
    } catch (e) {
      failInstall(e as Error);
    }
  }

  autoUpdater.on('error', failInstall);
  autoUpdater.on('update-not-available', () => failInstall(new Error('the updater of the system did not take the file')));
  autoUpdater.on('update-downloaded', () => {
    endInstall();
    restart();
  });
  return { check, download, install };
}
