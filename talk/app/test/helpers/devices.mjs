import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startDeviceServer } from '../../server/device-server.ts';
import { DeviceJournals } from '../../../desktop/journal.ts';
import { DeviceSync } from '../../../desktop/sync.ts';
import { PersonKey } from '../../../src/sync/seal.ts';
import { SyncAccount } from '../../../src/sync/talk.ts';
import { REPO_ROOT, syncServer } from './sync.mjs';

const FAST = { round: 400, soon: 20, offline: 100, offlineMost: 400, opened: 10, quiet: 20, gap: 10, wait: 2000, walk: 0, parts: 300, most: 500 };
export const read = (path) => readFileSync(path, 'utf8');
export const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

export async function until(read, what, ms = 15_000) {
  for (const end = Date.now() + ms; ; await sleep(5)) {
    const value = await read();
    if (value) return value;
    assert.ok(Date.now() < end, `timed out waiting for ${what}`);
  }
}

function ask({ origin, key, session, ports }, path, method, body) {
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
    const device = {
      ...started,
      dataDir,
      logs,
      journals,
      pool,
      news: 0,
      sync: null,
      ask: (path, method = 'GET', body = undefined) => ask(started, path, method, body),
      async signIn(given = account) {
        const options = { person, dataDir, store, device: started.device, pool, journals, log, onNews: () => device.news++, times: { ...FAST, ...times } };
        device.sync = new DeviceSync({ ...options, account: given ?? (await accountOf()) });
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
      create: async (title) => (await device.ask('/api/projects', 'POST', { title })).project.id,
      settled: () => until(() => isSettled(device), `${name} to be settled: ${logs.join('\n')}`),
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

function isSettled(device) {
  const rows = new Map(rowsOf(device, 'talk').map(({ project, value }) => [project, value]));
  return !device.sync.arriving && device.records().every(({ id, archived }) => archived || rows.get(id)?.settled);
}

export function type(session, word, before = '</h1>') {
  const at = session.authority.text.indexOf(before);
  assert.ok(at >= 0, before);
  assert.ok(session.authority.enter([{ start: at, end: at, text: word }], 'tester').answer.ok);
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
