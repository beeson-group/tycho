import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startDeviceServer } from '../../server/device-server.ts';
import { DeviceJournals } from '../../../desktop/journal.ts';
import { DeviceSync } from '../../../desktop/sync.ts';
import { SyncedTalks } from '../../../desktop/synced.ts';
import { PersonKey } from '../../../src/sync/seal.ts';
import { SyncAccount } from '../../../src/sync/talk.ts';
import { Syncing } from '../../../desktop/syncing.ts';
import { keychain, registrationOf, REPO_ROOT, syncServer } from './sync.mjs';

export const FAST = {
  round: 400,
  soon: 20,
  offline: 100,
  offlineMost: 400,
  opened: 10,
  quiet: 20,
  gap: 10,
  wait: 2000,
  walk: 0,
  parts: 300,
  most: 500,
  again: 100,
};
export const read = (path) => readFileSync(path, 'utf8');
export const copied = (from, to) => execFileSync('cp', ['-a', from, to]);
export const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

export async function until(read, what, ms = 120_000) {
  for (const end = performance.now() + ms; ; await sleep(5)) {
    const value = await read();
    if (value) return value;
    assert.ok(performance.now() < end, `timed out waiting for ${what}`);
  }
}

export function ask({ origin, key, session, ports }, path, method = 'GET', body = undefined) {
  const headers = {
    host: new URL(origin).host,
    origin,
    'x-tycho-app': key,
    'x-slides-app': '1',
    'content-type': 'application/json',
    cookie: `slides_session=${session}`,
  };
  return new Promise((done, fail) => {
    const req = request({ host: '127.0.0.1', port: ports.home, path, method, headers }, async (res) => {
      let text = '';
      for await (const part of res) text += part;
      if (res.statusCode >= 400) fail(new Error(`${method} ${path}: ${res.statusCode} ${text}`));
      else done(JSON.parse(text));
    });
    req.on('error', fail);
    req.end(body && JSON.stringify(body));
  });
}

export async function devicesOf(t, server, login = 'ann') {
  const key = await PersonKey.make();
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'tycho-devices-')));
  const open = new Set();
  t.after(async () => {
    for (const device of open) await device.close();
    rmSync(root, { recursive: true, force: true });
  });
  const accountOf = async (keyOf = key, who = login) => {
    const session = await SyncAccount.signIn(server.url, server.github.token(who));
    const account = new SyncAccount({ url: server.url, session, key: keyOf });
    await account.publish();
    return account;
  };

  const boot = async (name, { times = {}, account = null, signedIn = true } = {}) => {
    const dataDir = join(root, name);
    const logs = [];
    const log = (message) => logs.push(message);
    const journals = new DeviceJournals(join(dataDir, 'journal'), log);
    const started = await startDeviceServer({ dataDir, repoRoot: REPO_ROOT, userName: 'Device', journals, log });
    const { store, running, person } = started;
    const { pool } = running;
    const synced = new SyncedTalks(journals, join(dataDir, 'synced'));
    const device = {
      ...started,
      dataDir,
      logs,
      journals,
      pool,
      synced,
      news: 0,
      rounds: 0,
      sync: null,
      ask: (path, method, body) => ask(started, path, method, body),
      async signIn(given = account) {
        const options = {
          person,
          dataDir,
          store,
          device: started.device,
          pool,
          journals,
          synced,
          log,
          onNews: () => device.news++,
          times: { ...FAST, ...times },
        };
        const signed = given ?? (await accountOf());
        const talks = signed.talks.bind(signed);
        signed.talks = () => (device.rounds++, talks());
        device.sync = new DeviceSync({ ...options, account: signed });
        device.sync.start();
      },
      async signOut() {
        await device.sync?.stop();
        device.sync = null;
      },
      records: () => store.records(),
      record: (title) => store.records().find((record) => record.title === title),
      file: (title, path) => join(started.device.dirOf(device.record(title).id), path),
      open(title) {
        const { id, slug, themeVersion } = device.record(title);
        return pool.get(id, slug, themeVersion);
      },
      shut: (title) => pool.evict(device.record(title).id),
      asides: (title) => synced.asides(device.record(title).id),
      create: async (title) => (await device.ask('/api/projects', 'POST', { title })).project.id,
      async round() {
        const { rounds } = device;
        await until(() => device.rounds > rounds + 1, `a round of ${name}`);
      },
      settled: () => until(() => isSettled({ journals, store, arriving: device.sync.arriving }), `${name} to be settled: ${logs.join('\n')}`),
      async close() {
        if (!open.delete(device)) return;
        await device.signOut();
        await running.close();
        journals.close();
      },
    };
    open.add(device);
    if (signedIn) await device.signIn();
    return device;
  };
  return { boot, accountOf, key, root };
}

export const rowsOf = (device, kind) =>
  device.journals.run('SELECT project, name, value FROM synced WHERE kind = ?', kind).map((row) => ({ ...row, value: JSON.parse(row.value) }));

function isSettled({ journals, store, arriving }) {
  const rows = new Map(rowsOf({ journals }, 'talk').map(({ project, value }) => [project, value]));
  return !arriving && store.records().every(({ id, archived }) => archived || rows.get(id)?.settled);
}

export function type(session, word, before = '</h1>') {
  const at = session.authority.text.indexOf(before);
  assert.ok(at >= 0, before);
  assert.ok(session.authority.enter([{ start: at, end: at, text: word }], 'tester').answer.ok);
}

export function retitle(session, title) {
  const { text } = session.authority;
  assert.ok(session.authority.enter([{ start: text.indexOf('<h1>') + 4, end: text.indexOf('</h1>'), text: title }], 'tester').answer.ok);
}

export function heldWrite(t, device, title, part) {
  const { id } = device.record(title);
  const { sync } = device;
  const { promise, resolve } = Promise.withResolvers();
  const version = () => sync.parts.get(id).get(part)?.version;
  const { call } = sync.thread;
  const held = t.mock.method(sync.thread, 'call', async function (name, given) {
    if (name === 'write' && given.name === part) {
      held.mock.restore();
      const before = version();
      resolve();
      await until(() => version() !== before, `${part} of the other device`);
    }
    return call.call(this, name, given);
  });
  return promise;
}

export async function pair(t, title = 'Shared', times = {}) {
  const server = await syncServer(t);
  const devices = await devicesOf(t, server);
  const a = await devices.boot('a', { times });
  await a.create(title);
  await a.settled();
  const b = await devices.boot('b', { times });
  await until(() => b.record(title), 'the talk to arrive');
  await b.settled();
  return { server, a, b, ...devices };
}

export async function desktopOf(t, server, { dataDir, ...options } = {}) {
  const dir = dataDir ?? realpathSync.native(mkdtempSync(join(tmpdir(), 'tycho-desktop-')));
  const desktop = { dataDir: dir, logs: [], news: 0, shown: 0, failed: [] };
  const log = (message) => desktop.logs.push(message);
  const journals = new DeviceJournals(join(dir, 'journal'), log);
  const syncing = new Syncing({
    dataDir: dir,
    userName: 'Device',
    journals,
    registration: registrationOf(server),
    keychain,
    openBrowser: (url) => void fetch(url).then((page) => page.text()),
    log,
    onNews: () => desktop.news++,
    onSignedIn: () => desktop.shown++,
    onSignInFailed: (show) => desktop.failed.push(show),
    times: FAST,
    ...options,
  });
  const started = await startDeviceServer({ dataDir: dir, repoRoot: REPO_ROOT, userName: 'Device', journals, log, account: syncing });
  let closed = false;
  desktop.close = async () => {
    if (closed) return;
    closed = true;
    await syncing.close();
    await started.running.close();
    journals.close();
  };
  t.after(async () => {
    await desktop.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const starting = syncing.start(started);
  return Object.assign(desktop, started, {
    syncing,
    starting,
    ask: (path, method, body) => ask(started, path, method, body),
    me: () => desktop.ask('/api/auth/me'),
    list: () => desktop.ask('/api/projects'),
    marks: async () => Object.fromEntries((await desktop.list()).projects.map(({ title, mark }) => [title, mark])),
    isSettled: () => isSettled({ journals, store: started.store, arriving: syncing.arriving }),
    titles: async () => (await desktop.list()).projects.map(({ title }) => title).sort(),
  });
}
