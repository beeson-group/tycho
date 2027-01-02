import { join } from 'node:path';
import type { Mark } from '../app/web/src/desktop-labels.ts';
import type { DeviceServer } from '../app/server/device-server.ts';
import type { SyncAccount } from '../src/sync/talk.ts';
import { DeviceAccount, Late, Stopped, type AccountOptions } from './account.ts';
import type { DeviceJournals } from './journal.ts';
import { DeviceSync, TIMES } from './sync.ts';
import { SyncedTalks, type StoredAside } from './synced.ts';

export type SyncingOptions = Omit<AccountOptions, 'file'> & {
  dataDir: string;
  userName: string;
  journals: DeviceJournals;
  onNews: () => void;
  onSignedIn: () => void;
  onSignInFailed: (show: boolean) => void;
  times?: Partial<typeof TIMES>;
};

const NEWS_MS = 1000;

export class Syncing {
  private readonly options: SyncingOptions;
  private readonly account: DeviceAccount;
  private readonly synced: SyncedTalks;
  private server: DeviceServer | null = null;
  private sync: DeviceSync | null = null;
  private turn: Promise<void> = Promise.resolve();
  private news: NodeJS.Timeout | null = null;
  private again: NodeJS.Timeout | null = null;
  private wait = 0;
  private more = false;
  private closed = false;

  constructor(options: SyncingOptions) {
    this.options = options;
    this.synced = new SyncedTalks(options.journals, join(options.dataDir, 'synced'));
    this.account = new DeviceAccount({ ...options, file: join(options.dataDir, 'account') });
    this.account.onChange = () => this.change();
  }

  get arriving(): boolean {
    return this.sync ? this.sync.arriving : this.server?.store.deviceAccount() !== undefined;
  }

  mark(id: string): Mark | undefined {
    return this.synced.mark(id, this.server?.store.deviceAccount(), this.sync?.isReached(id) ?? false);
  }

  asides(id: string): StoredAside[] {
    return this.synced.asides(id);
  }

  removeAside(id: string, aside: string): void {
    this.synced.removeAside(id, aside);
  }

  start(server: DeviceServer): Promise<void> {
    this.server = server;
    return this.account.start();
  }

  signIn(): void {
    if (this.account.current) return;
    this.account.signIn().then(
      () => this.options.onSignedIn(),
      (e: Error) => {
        this.options.log(`the sign-in was not finished: ${e.message}`);
        if (!(e instanceof Stopped)) this.options.onSignInFailed(!(e instanceof Late));
      },
    );
  }

  signOut(): Promise<void> {
    return this.account.signOut();
  }

  async close(): Promise<void> {
    this.closed = true;
    for (const timer of [this.news, this.again]) if (timer) clearTimeout(timer);
    await this.turn;
    await this.sync?.stop();
    await this.account.close();
  }

  private change(): void {
    const { profile, current } = this.account;
    const { store } = this.server!;
    if (this.again) clearTimeout(this.again);
    if (profile || store.deviceAccount() !== undefined) store.setDeviceAccount(this.options.userName, profile ?? undefined);
    this.turn = this.turn.then(async () => {
      const before = this.sync;
      this.sync = null;
      await before?.stop();
      if (current && current === this.account.current && !this.closed) this.run(current);
    });
    this.tell();
  }

  private run(account: SyncAccount): void {
    const { store, device, person, running } = this.server!;
    const { dataDir, journals, log } = this.options;
    const times = { ...TIMES, ...this.options.times };
    this.sync = new DeviceSync({
      ...{ account, person, dataDir, store, device, pool: running.pool, journals, synced: this.synced, log, times },
      onNews: () => this.tell(),
      onSynced: () => void (this.wait = 0),
      onEnd: () => {
        if (this.closed) return;
        this.wait = Math.min(times.most, this.wait * 2 || times.again);
        this.again = setTimeout(() => this.change(), this.wait);
      },
    });
    this.sync.start();
  }

  private tell(): void {
    if (this.closed) return;
    if (this.news) return void (this.more = true);
    this.options.onNews();
    this.news = setTimeout(() => {
      this.news = null;
      if (!this.more) return;
      this.more = false;
      this.tell();
    }, NEWS_MS);
  }
}
