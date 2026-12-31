import { app, autoUpdater, session } from 'electron';
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream } from 'node:stream/web';
import { FULL_VERSION, RELEASES, updateFileOf, VERSION_FILE, type Version } from './releases.ts';

type Offer = { version: string; titles: string[] };
export type Update = { status: 'none' } | ({ status: 'newer' | 'ready' | 'failed' } & Offer) | ({ status: 'downloading'; fraction: number } & Offer);

const HEADERS = { 'User-Agent': 'tycho.talk', 'Accept-Language': '*' };
const FIRST_CHECK_MS = 60_000;
const CHECK_MS = 6 * 60 * 60_000;
const SILENT_MS = 60_000;

export function isNewer(offered: string, installed: string): boolean {
  const [numbers, suffix] = installed.split('-');
  const [a, b] = [offered, numbers!].map((version) => version.split('.').map(Number)) as [number[], number[]];
  const k = a.findIndex((number, i) => number !== b[i]);
  return k < 0 ? suffix !== undefined : a[k]! > b[k]!;
}

export function checkRegularly(check: () => Promise<unknown>): void {
  const run = () => void check().catch(() => {});
  setTimeout(() => {
    run();
    setInterval(run, CHECK_MS);
  }, FIRST_CHECK_MS);
}

async function* read(url: string, silentMs: number) {
  const silent = new AbortController();
  const late = setTimeout(() => silent.abort(new Error(`no answer from ${url}`)), silentMs);
  try {
    const requests = session.fromPartition('update', { cache: false });
    const response = await requests.fetch(url, { headers: HEADERS, credentials: 'omit', signal: silent.signal });
    if (!response.ok) throw new Error(`the answer ${response.status} from ${url}`);
    for await (const part of Readable.fromWeb(response.body as ReadableStream<Uint8Array>)) {
      late.refresh();
      yield part as Uint8Array;
    }
  } finally {
    clearTimeout(late);
    silent.abort();
  }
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

export function createUpdate(changed: (update: Update) => void, { releases = RELEASES, silentMs = SILENT_MS } = {}) {
  const folder = join(app.getPath('userData'), 'update');
  const remove = () => rm(folder, { recursive: true, force: true });
  let update: Update = { status: 'none' };
  let file = { size: 0, sha256: '' };
  let removed: Promise<void> | undefined;
  let server: Server | undefined;
  let installing = false;

  const set = (next: Update) => changed((update = next));
  const isKept = () => update.status === 'downloading' || update.status === 'ready';
  const endInstall = () => {
    server?.close();
    server?.closeAllConnections();
    server = undefined;
    installing = false;
  };
  const fail = async (e: Error) => {
    endInstall();
    if (update.status === 'none') return;
    const { version, titles } = update;
    process.stderr.write(`the update to ${version} failed: ${e.message}\n`);
    await remove().catch(() => {});
    set({ status: 'failed', version, titles });
  };

  async function check(): Promise<Update> {
    if (isKept()) return update;
    await (removed ??= remove().catch(() => {}));
    const parts: Uint8Array[] = [];
    for await (const part of read(`${releases}/latest/download/${VERSION_FILE}`, silentMs)) parts.push(part);
    const { version, titles, files } = JSON.parse(Buffer.concat(parts).toString()) as Version;
    if (!FULL_VERSION.test(version)) throw new Error(`${version} is not a version`);
    if (isKept()) return update;
    if (isNewer(version, app.getVersion())) {
      const found = files[updateFileOf(version)];
      if (!found) throw new Error(`${updateFileOf(version)} is not in the release`);
      file = found;
      set({ status: 'newer', version, titles });
    } else set({ status: 'none' });
    return update;
  }

  async function download(): Promise<void> {
    if (update.status !== 'newer' && update.status !== 'failed') return;
    const { version, titles } = update;
    const { size, sha256 } = file;
    const name = updateFileOf(version);
    set({ status: 'downloading', version, titles, fraction: 0 });
    try {
      await remove();
      await mkdir(folder, { recursive: true });
      const hash = createHash('sha256');
      let received = 0;
      let percent = 0;
      async function* counted() {
        for await (const part of read(`${releases}/download/v${version}/${name}`, silentMs)) {
          hash.update(part);
          received += part.length;
          if (received > size) throw new Error(`${name} has more than ${size} bytes`);
          yield part;
          const reached = Math.floor((100 * received) / size);
          if (reached > percent) set({ status: 'downloading', version, titles, fraction: received / size });
          percent = reached;
        }
      }
      await pipeline(counted, createWriteStream(join(folder, name)));
      if (hash.digest('hex') !== sha256) throw new Error(`${name} is not the file of the release`);
      set({ status: 'ready', version, titles });
    } catch (e) {
      await fail(e as Error);
    }
  }

  async function install(): Promise<void> {
    if (update.status !== 'ready' || installing) return;
    installing = true;
    try {
      let url = folder;
      if (process.platform === 'darwin') ({ server, url } = await serve(join(folder, updateFileOf(update.version))));
      autoUpdater.setFeedURL({ url });
      autoUpdater.checkForUpdates();
    } catch (e) {
      await fail(e as Error);
    }
  }

  autoUpdater.on('error', (e) => void fail(e));
  autoUpdater.on('update-not-available', () => void fail(new Error('the updater of the system did not take the file')));
  autoUpdater.on('update-downloaded', () => {
    endInstall();
    autoUpdater.quitAndInstall();
  });
  return { check, download, install };
}
