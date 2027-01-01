import { execFileSync } from 'node:child_process';
import { totalmem, userInfo } from 'node:os';
import { join } from 'node:path';
import { startDeviceServer, type DeviceServer } from '../app/server/device-server.ts';
import { exportSizeFor } from './export-size.ts';
import { openJournals } from './journal.ts';
import { launchWith } from './launch-export.ts';
import { watchMemory } from './memory.ts';
import { launchPages } from './page.ts';
import type { PageCall, ServerMessage, ServerRequest } from './protocol.ts';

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
const callPage = (call: PageCall) =>
  new Promise<unknown>((done, fail) => {
    asked.set(++last, { done, fail });
    port.postMessage({ name: 'page', id: last, call });
  });

let started: Promise<DeviceServer> | null = null;
let journals: ReturnType<typeof openJournals> | null = null;

port.on('message', ({ data }) => {
  if (data.name === 'start') {
    const { dataDir, repoRoot, exportProgram: program } = data;
    journals = openJournals(join(dataDir, 'journal'), (message) => process.stderr.write(`${message}\n`));
    started = startDeviceServer({
      dataDir,
      repoRoot,
      userName: userName(),
      journals,
      launchBrowser: launchPages(callPage),
      launchExport: launchWith(program),
      exportSize: exportSizeFor(totalmem()),
    });
    watchMemory((short) => port.postMessage({ name: 'memory', short }));
    started.then(
      ({ origin, key, session, ports }) => port.postMessage({ name: 'started', origin, key, session, ports }),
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
      .then((server) => server?.running.close())
      .then(() => journals?.close())
      .finally(() => process.exit(0));
});
