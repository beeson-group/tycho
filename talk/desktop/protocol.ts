import type { DevicePorts } from '../app/server/device-server.ts';
import type { Program } from '../app/server/exports.ts';

export type PageCall =
  | { op: 'open'; width: number; height: number; proxy: string }
  | { op: 'send'; page: number; method: string; params?: Record<string, unknown> }
  | { op: 'close'; page: number };

export type KeychainCall = { op: 'seal' | 'open'; text: string };

export type ServerRequest = { name: 'start'; dataDir: string; repoRoot: string; exportProgram: Program } | { name: 'stop' } | { name: 'answer'; id: number; value?: unknown; error?: string };
export type ServerMessage = ({ name: 'started' } & ServerStarted) | { name: 'page'; id: number; call: PageCall } | { name: 'keychain'; id: number; call: KeychainCall } | { name: 'browse'; url: string } | { name: 'news'; show: boolean } | { name: 'signInFailed'; show: boolean } | { name: 'memory'; short: boolean };
export type ServerStarted = { origin: string; key: string; session: string; ports: DevicePorts };

const HOME_HOST = 'app.tycho.localhost';
const DECK_HOSTS = '-deck.tycho.localhost';

export function isOwnUrl(url: string, ports: DevicePorts): boolean {
  if (!URL.canParse(url)) return false;
  const { protocol, hostname, port } = new URL(url);
  if (protocol !== 'http:') return false;
  return (hostname === HOME_HOST && port === String(ports.home)) || (hostname.endsWith(DECK_HOSTS) && port === String(ports.decks));
}

export const isShowUrl = (url: string) => URL.canParse(url) && new URL(url).searchParams.has('from-editor');
