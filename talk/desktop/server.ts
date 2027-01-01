import { execFileSync } from 'node:child_process';
import { totalmem, userInfo } from 'node:os';
import { join } from 'node:path';
import { startDeviceServer, type DeviceServer } from '../app/server/device-server.ts';
import { exportSizeFor } from './export-size.ts';
import { DeviceJournals, openJournals } from './journal.ts';
import { launchWith } from './launch-export.ts';
import { watchMemory } from './memory.ts';
import { launchPages } from './page.ts';
import type { KeychainCall, PageCall, ServerMessage, ServerRequest } from './protocol.ts';
import { readRegistration } from './registration.ts';
import { Syncing } from './syncing.ts';

type Port = {
  on: (event: 'message', run: (event: { data: ServerRequest }) => void) => void;
  postMessage: (message: ServerMessage) => void;
};

const port = (process as unknown as { parentPort: Port }).parentPort;

function userName(): string {
  try {
    return execFileSync('/usr/bin/id', ['-F'], { encoding: 'utf8' }).trim() || userInfo().username;
  } catch {
    return userInfo().username;
  }
}

const asked = new Map<number, { done: (value: unknown) => void; fail: (e: Error) => void }>();
let last = 0;
const ask = <T>(post: (id: number) => void) =>
  new Promise<T>((done, fail) => {
    asked.set(++last, { done: done as (value: unknown) => void, fail });
    post(last);
  });
const callPage = (call: PageCall) => ask<unknown>((id) => port.postMessage({ name: 'page', id, call }));
const callKeychain = (call: KeychainCall) => ask<string>((id) => port.postMessage({ name: 'keychain', id, call }));
const log = (message: string) => void process.stderr.write(`${message}\n`);

let started: Promise<DeviceServer> | null = null;
let journals: ReturnType<typeof openJournals> | null = null;
let syncing: Syncing | null = null;

function syncingIn(dataDir: string, name: string): Syncing | null {
  const registration = readRegistration(import.meta.dirname, process.env);
  if (!registration || !(journals instanceof DeviceJournals)) return null;
  return new Syncing({
    dataDir,
    userName: name,
    registration,
    journals,
    log,
    keychain: { seal: (text) => callKeychain({ op: 'seal', text }), open: (text) => callKeychain({ op: 'open', text }) },
    openBrowser: (url) => port.postMessage({ name: 'browse', url }),
    onNews: () => port.postMessage({ name: 'news', show: false }),
    onSignedIn: () => port.postMessage({ name: 'news', show: true }),
    onSignInFailed: (show) => port.postMessage({ name: 'signInFailed', show }),
  });
}

port.on('message', ({ data }) => {
  if (data.name === 'start') {
    const { dataDir, repoRoot, exportProgram: program } = data;
    const name = userName();
    journals = openJournals(join(dataDir, 'journal'), log);
    syncing = syncingIn(dataDir, name);
    started = startDeviceServer({
      dataDir,
      repoRoot,
      userName: name,
      journals,
      launchBrowser: launchPages(callPage),
      launchExport: launchWith(program),
      exportSize: exportSizeFor(totalmem()),
      account: syncing ?? undefined,
    });
    watchMemory((short) => port.postMessage({ name: 'memory', short }));
    started.then(
      (server) => {
        const { origin, key, session, ports } = server;
        port.postMessage({ name: 'started', origin, key, session, ports });
        if (syncing) syncing.start(server).catch((e: Error) => log(`the sync could not be started: ${e.stack ?? e.message}`));
        else if (server.store.deviceAccount() !== undefined) server.store.setDeviceAccount(name);
      },
      (e: Error) => {
        process.stderr.write(`${e.stack ?? e.message}\n`);
        process.exit(1);
      },
    );
  } else if (data.name === 'answer') {
    const call = asked.get(data.id);
    asked.delete(data.id);
    if (data.error === undefined) call?.done(data.value);
    else call?.fail(new Error(data.error));
  } else
    void (started ?? Promise.resolve(null))
      .then(async (server) => {
        await syncing?.close();
        await server?.running.close();
      })
      .then(() => journals?.close())
      .finally(() => process.exit(0));
});
