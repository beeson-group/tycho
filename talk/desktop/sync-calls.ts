import type { Patch, Version } from '../src/session/protocol.ts';
import { NEWER_FORMAT } from '../src/sync/protocol.ts';
import { NewerFormat } from '../src/sync/seal.ts';
import { SyncError } from '../src/sync/talk.ts';

export type Kind = 'talk' | 'start' | 'state' | 'unsent' | 'edit' | 'aside' | 'parts' | 'change' | 'base' | 'file';
export type Row = [kind: Kind, name: string | number, value: string | null];
export type Batch = { again: boolean; upto: number; rows: Row[] };
export type SavedRows = { start: string; state: string | null; unsent: string | null; parts: string | null; changes: string[] };
export type KeptAside = { file: string; time: number };
export type PartInfo = { name: string; version: string; file?: string; size: number };
export type SyncResult = { unsent: boolean; parts: PartInfo[] | null };

export type Swap = [from: string, to: string];
export type Content = { path: string; swap?: Swap } | { text: string } | null;

export type SyncCalls = {
  signIn: (given: { url: string; session: string; key: string }) => void;
  begin: (given: { text: string }) => { id: string; key: string; start: string };
  open: (given: { project: string; id: string; key: string; saved: SavedRows }) => PartInfo[];
  arrive: (given: { project: string; id: string; key: string }) => PartInfo[];
  arrived: (given: { project: string; deck: string }) => Batch;
  create: (given: { project: string }) => void;
  sync: (given: { project: string; wait: number }) => SyncResult;
  send: (given: { project: string }) => void;
  write: (given: { project: string; name: string; over: string; content: Content }) => PartInfo;
  read: (given: { project: string; name: string }) => string;
  download: (given: { project: string; name: string; file: string; to: string; swap?: Swap }) => void;
  fileId: (given: { project: string; name: string; path: string }) => string;
  close: (given: { project: string }) => void;
};

export type Meeting = { project: string; v: Version | null; batch: Batch | null; patches: Patch[] };
export type Met = { v: Version; ops: Patch[][]; text?: string; stored: boolean } | { error: string };
export type Failed = { message: string; status?: number; code?: string };

export const errorOf = ({ message, status, code }: Failed): Error => {
  if (code === NEWER_FORMAT) return new NewerFormat();
  return code === undefined ? new Error(message) : new SyncError(status ?? 0, code, message);
};
export const failedOf = (e: unknown): Failed => {
  const { message, status, code } = e as SyncError;
  if (e instanceof NewerFormat) return { message, code: NEWER_FORMAT };
  return e instanceof SyncError ? { message, status, code } : { message: String(message ?? e) };
};

export type ToWorker = { id: number; name: keyof SyncCalls; given: unknown } | { session: string } | { sessionFailed: Failed };
export type FromWorker = { id: number; value: unknown } | { id: number; failed: Failed } | { meet: Meeting } | { renew: true };
