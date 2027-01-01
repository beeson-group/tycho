import type { Role, Version } from '../session/protocol.ts';
import { formatVersion, parseVersion } from '../session/protocol.ts';

export const FORMAT = 1;
export const SYNC_PATH = '/api/sync/';
export const WINDOW = 1000;
export const BOX_MAX = 4 * 1024 * 1024;
export const CHANGE_MAX = 64 * 1024 * 1024;
export const HEAD = 'x-head';
export const KEY = 'x-key';
export const VERSION = 'x-version';
export const NEWER_FORMAT = 'newer-format';

export type SyncRole = Extract<Role, 'owner' | 'editor' | 'viewer'>;

export type AccountInfo = {
  id: number;
  login: string;
  name: string;
  avatarUrl: string;
  email: string;
  used: number;
  limit: number;
  publicKey: string | null;
};

export type TalkInfo = { id: string; role: SyncRole; owner: number; key: string; time: number; deletedAt: number | null };

export type SealedChange = { n: number; base: number; client: string; seq: number; account: number; time: number; box: string };

export type SealedPart = { id: string; version: Version; account: number; time: number; head: string };

export type Feed = {
  role: SyncRole;
  deck: string;
  past: Version[];
  common: number | null;
  follows: boolean;
  upto: number;
  more: boolean;
  changes: SealedChange[];
  parts: SealedPart[];
};

export function commonOf(past: Version[], known: Version[]): number | null {
  const last = new Map(known.map((v) => parseVersion(v)!).map(({ epoch, n }) => [epoch, n]));
  for (const { epoch, n } of past.map((v) => parseVersion(v)!).reverse()) {
    const reached = last.get(epoch);
    if (reached !== undefined) return Math.min(n, reached);
  }
  return null;
}

export const knows = (known: Version[], v: Version): boolean => commonOf([v], known) === parseVersion(v)?.n;

export function pastUntil(past: Version[], n: number): Version[] {
  const last = past.findIndex((v) => parseVersion(v)!.n >= n);
  return last < 0 ? past : [...past.slice(0, last), formatVersion(parseVersion(past[last])!.epoch, n)];
}
