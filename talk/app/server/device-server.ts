import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { loadConfig } from './config.ts';
import { Device } from './device.ts';
import { startAppServer, type RunningAppServer } from './http.ts';
import { FileStore, hashToken } from './store.ts';
import type { LaunchBrowser } from './verify.ts';

export type DevicePorts = { home: number; decks: number };
export type DeviceServer = { running: RunningAppServer; origin: string; decks: string; key: string; session: string; ports: DevicePorts };

const HOST = '127.0.0.1';

const isFree = (port: number) =>
  new Promise<number | null>((done) => {
    const probe = createServer();
    probe.once('error', () => done(null));
    probe.listen(port, HOST, () => {
      const { port: found } = probe.address() as { port: number };
      probe.close(() => done(found));
    });
  });

function lastPorts(file: string): Partial<DevicePorts> {
  try {
    const { home, decks } = JSON.parse(readFileSync(file, 'utf8')) as DevicePorts;
    return Number.isInteger(home) && Number.isInteger(decks) && home !== decks ? { home, decks } : {};
  } catch {
    return {};
  }
}

async function freePorts(file: string): Promise<DevicePorts> {
  const last = lastPorts(file);
  const home = (await isFree(last.home ?? 0)) ?? (await isFree(0));
  let decks = await isFree(last.decks ?? 0);
  while (decks === null || decks === home) decks = await isFree(0);
  if (home === null) throw new Error('no free port was found');
  writeFileSync(file, `${JSON.stringify({ home, decks })}\n`);
  return { home, decks };
}

export async function startDeviceServer(options: { dataDir: string; repoRoot: string; userName: string; log?: (message: string) => void; launchBrowser?: LaunchBrowser }): Promise<DeviceServer> {
  mkdirSync(options.dataDir, { recursive: true });
  const ports = await freePorts(join(options.dataDir, 'ports.json'));
  const origin = `http://app.tycho.localhost:${ports.home}`;
  const decks = `http://*-deck.tycho.localhost:${ports.decks}`;
  const key = randomBytes(32).toString('base64url');
  const session = randomBytes(32).toString('base64url');
  const config = loadConfig(
    {},
    { host: HOST, port: ports.home, publicUrl: origin, deckPort: ports.decks, deckOrigin: decks, repoRoot: options.repoRoot, dataDir: options.dataDir, secureCookies: false },
  );
  const store = new FileStore(join(options.dataDir, 'store.json'));
  store.signInDevice(hashToken(session), options.userName);
  const running = await startAppServer(config, { store, log: options.log, device: new Device(options.dataDir), key, launchBrowser: options.launchBrowser });
  return { running, origin, decks, key, session, ports };
}
