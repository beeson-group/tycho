import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { EditJournals } from '../../src/edit/journal.ts';
import { loadConfig, type ServerConfig } from './config.ts';
import { Device } from './device.ts';
import type { LaunchExport } from './exports.ts';
import { startAppServer, type DeviceAccounts, type RunningAppServer } from './http.ts';
import { FileStore, hashToken } from './store.ts';
import type { SignedIn } from './git.ts';
import type { LaunchBrowser } from './verify.ts';

export type DevicePorts = { home: number; decks: number };
export type DeviceServer = {
  running: RunningAppServer;
  origin: string;
  decks: string;
  key: string;
  session: string;
  ports: DevicePorts;
  store: FileStore;
  device: Device;
  person: string;
};

const HOST = '127.0.0.1';

function lastPorts(file: string): Partial<DevicePorts> {
  try {
    const { home, decks } = JSON.parse(readFileSync(file, 'utf8')) as DevicePorts;
    return Number.isInteger(home) && Number.isInteger(decks) ? { home, decks } : {};
  } catch {
    return {};
  }
}

export type DeviceServerOptions = {
  dataDir: string;
  repoRoot: string;
  userName: string;
  journals?: EditJournals;
  github?: SignedIn;
  log?: (message: string) => void;
  launchBrowser?: LaunchBrowser;
  launchExport?: LaunchExport;
  account?: DeviceAccounts;
} & Partial<Pick<ServerConfig, 'exportSize'>>;

export async function startDeviceServer(options: DeviceServerOptions): Promise<DeviceServer> {
  mkdirSync(options.dataDir, { recursive: true });
  const file = join(options.dataDir, 'ports.json');
  const last = lastPorts(file);
  const key = randomBytes(32).toString('base64url');
  const session = randomBytes(32).toString('base64url');
  const config = loadConfig(
    {},
    {
      host: HOST,
      port: last.home ?? 0,
      publicUrl: 'http://app.tycho.localhost:0',
      deckPort: last.decks ?? 0,
      deckOrigin: 'http://*-deck.tycho.localhost:0',
      repoRoot: options.repoRoot,
      dataDir: options.dataDir,
      secureCookies: false,
      exportSize: options.exportSize,
    },
  );
  const store = new FileStore(join(options.dataDir, 'store.json'));
  const { id: person } = store.signInDevice(hashToken(session), options.userName);
  const device = new Device(options.dataDir);
  const { log, journals, github, launchBrowser, launchExport, account } = options;
  const running = await startAppServer(config, { store, log, device, journals, github, key, launchBrowser, launchExport, account });
  const ports = { home: running.port, decks: running.deckPort! };
  writeFileSync(file, `${JSON.stringify(ports)}\n`);
  return { running, origin: `http://app.tycho.localhost:${ports.home}`, decks: running.deckOrigin!, key, session, ports, store, device, person };
}
