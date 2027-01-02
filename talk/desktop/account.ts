import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import type { DeviceProfile } from '../app/server/store.ts';
import { PersonKey } from '../src/sync/seal.ts';
import { SyncAccount, SyncError } from '../src/sync/talk.ts';
import { patient } from './patient.ts';
import type { Registration } from './registration.ts';
import { KeyGists, removeToken, tokensOf, type Tokens } from './sign-in.ts';

export type Keychain = { seal: (text: string) => Promise<string>; open: (sealed: string) => Promise<string> };
type Kept = { profile: DeviceProfile; key: string; tokens: Tokens; session: string; since?: number };
export type SignedIn = { profile: DeviceProfile; account: SyncAccount };

export type AccountOptions = {
  file: string;
  registration: Registration;
  keychain: Keychain;
  openBrowser: (url: string) => void;
  log: (message: string) => void;
  patience?: number;
  renewAfter?: number;
  lookEvery?: number;
};

export class Stopped extends Error {}
export class Late extends Error {}

const PATIENCE_MS = 10 * 60_000;
const LEAVE_MS = 3000;
const RENEW_AFTER_MS = 20 * 86_400_000;
const LOOK_EVERY_MS = 3_600_000;

export class DeviceAccount {
  onChange: (() => void) | null = null;
  private readonly options: AccountOptions;
  private kept: Kept | null = null;
  private signedIn: SyncAccount | null = null;
  private waiting: AbortController | null = null;
  private leaving: Promise<unknown> = Promise.resolve();
  private reading: Promise<void> = Promise.resolve();
  private files: Promise<unknown> = Promise.resolve();
  private readonly looking: NodeJS.Timeout;

  constructor(options: AccountOptions) {
    this.options = options;
    this.looking = setInterval(() => void this.renewInTime(), options.lookEvery ?? LOOK_EVERY_MS).unref();
  }

  get current(): SyncAccount | null {
    return this.signedIn;
  }

  get profile(): DeviceProfile | null {
    return this.kept?.profile ?? null;
  }

  async start(): Promise<void> {
    await (this.reading = this.readKept());
    this.onChange?.();
    await this.renewInTime();
    await this.keepGist().catch((e: Error) => this.options.log(`could not check the gist of the key: ${e.message}`));
  }

  private async readKept(): Promise<void> {
    const { file, log } = this.options;
    try {
      const kept = await this.read<Kept>(file);
      if (kept) this.use(kept, await PersonKey.from(kept.key));
    } catch (e) {
      log(`the account of this device could not be read, hence nobody is signed in: ${(e as Error).message}`);
    }
  }

  private async renewInTime(): Promise<void> {
    const { renewAfter = RENEW_AFTER_MS, log } = this.options;
    if (!this.kept || Date.now() - (this.kept.since ?? 0) < renewAfter) return;
    await this.signedIn!.renewSession().catch((e: Error) => log(`the sign-in could not be renewed yet: ${e.message}`));
  }

  async signIn(): Promise<SignedIn> {
    const { registration, openBrowser, patience = PATIENCE_MS } = this.options;
    this.waiting?.abort(new Stopped('another sign-in was started'));
    const waiting = (this.waiting = new AbortController());
    const late = setTimeout(() => waiting.abort(new Late('the sign-in was not finished in time')), patience);
    let tokens: Tokens | null = null;
    try {
      tokens = await tokensOf(registration, openBrowser, waiting.signal);
      const session = await SyncAccount.signIn(registration.server, tokens.server);
      const { key, profile } = await this.keyOf(session, new KeyGists(registration, tokens.gists), waiting.signal);
      waiting.signal.throwIfAborted();
      const account = this.use({ profile, key: key.text, tokens, session, since: Date.now() }, key);
      await this.keep();
      await this.inTurn(() => rm(this.keyFile(profile.id), { force: true }));
      this.onChange?.();
      return { profile, account };
    } catch (e) {
      if (this.waiting === waiting) this.leave();
      if (tokens) await this.removeTokens(tokens);
      throw waiting.signal.aborted ? waiting.signal.reason : e;
    } finally {
      clearTimeout(late);
      if (this.waiting === waiting) this.waiting = null;
    }
  }

  async signOut(): Promise<void> {
    await this.reading;
    const { kept, signedIn } = this;
    await this.end();
    if (!kept) return;
    this.endSession(kept.session, signedIn!.key);
    this.leaving = Promise.all([this.leaving, this.removeTokens(kept.tokens)]);
  }

  async close(): Promise<void> {
    clearInterval(this.looking);
    this.waiting?.abort(new Stopped('the app was closed'));
    await Promise.race([this.leaving, new Promise((done) => setTimeout(done, LEAVE_MS).unref())]);
  }

  private async keyOf(session: string, gists: KeyGists, signal: AbortSignal): Promise<{ key: PersonKey; profile: DeviceProfile }> {
    const { server: url } = this.options.registration;
    for (;;) {
      const candidate = await PersonKey.make();
      const account = new SyncAccount({ url, session, key: candidate, fetch: patient });
      const { publicKey, id, login, name, email, avatarUrl } = await account.account();
      const profile = { id, login, name, email, avatarUrl };
      const found = await gists.find(publicKey);
      const key = found ?? (await this.unfinished(id, publicKey)) ?? candidate;
      if (publicKey && key === candidate) throw new Error('the gist with the key of this account was not found');
      await this.inTurn(async () => {
        signal.throwIfAborted();
        await this.write(this.keyFile(id), key.text);
      });
      const made = found ? null : await gists.add(key);
      if (publicKey) return { key, profile };
      try {
        await new SyncAccount({ url, session, key, fetch: patient }).publish();
        return { key, profile };
      } catch (e) {
        if (!(e instanceof SyncError) || e.status !== 409) throw e;
        if (made) await gists.remove(made);
      }
    }
  }

  private async unfinished(id: number, publicKey: string | null): Promise<PersonKey | null> {
    const text = await this.read<string>(this.keyFile(id)).catch(() => null);
    const key = text && (await PersonKey.from(text));
    return key && (publicKey === null || key.publicKey === publicKey) ? key : null;
  }

  private keyFile(id: number): string {
    return `${this.options.file}.${id}.key`;
  }

  private async keepGist(): Promise<void> {
    if (!this.kept || !this.signedIn) return;
    const { key } = this.signedIn;
    const gists = new KeyGists(this.options.registration, this.kept.tokens.gists);
    if (!(await gists.find(key.publicKey))) await gists.add(key);
  }

  private use(kept: Kept, key: PersonKey): SyncAccount {
    const account = new SyncAccount({ url: this.options.registration.server, session: kept.session, key, fetch: patient, renew: () => this.renew(kept, key) });
    account.id = kept.profile.id;
    this.kept = kept;
    return (this.signedIn = account);
  }

  private async renew(kept: Kept, key: PersonKey): Promise<string> {
    if (this.kept !== kept) throw new SyncError(0, 'signed-out', 'nobody is signed in on this device');
    try {
      kept.session = await SyncAccount.signIn(this.options.registration.server, kept.tokens.server, kept.session);
      kept.since = Date.now();
    } catch (e) {
      if (e instanceof SyncError && e.status === 403 && this.kept === kept) {
        this.options.log(`GitHub does not know the sign-in of this device any more: ${e.message}`);
        await this.end();
      }
      throw e;
    }
    if (this.kept === kept) await this.keep();
    else this.endSession(kept.session, key);
    return kept.session;
  }

  private endSession(session: string, key: PersonKey): void {
    const account = new SyncAccount({ url: this.options.registration.server, session, key, fetch: patient });
    this.leaving = Promise.all([this.leaving, account.signOut().catch(() => {})]);
  }

  private inTurn(work: () => Promise<void>): Promise<void> {
    const done = this.files.then(work);
    this.files = done.catch(() => {});
    return done;
  }

  private keep(): Promise<void> {
    return this.inTurn(async () => {
      if (this.kept) await this.write(this.options.file, this.kept);
    });
  }

  private async read<T>(path: string): Promise<T | null> {
    const sealed = await readFile(path, 'utf8').catch(() => null);
    return sealed === null ? null : (JSON.parse(await this.options.keychain.open(sealed)) as T);
  }

  private async write(path: string, value: unknown): Promise<void> {
    const next = `${path}.tmp`;
    await writeFile(next, await this.options.keychain.seal(JSON.stringify(value)), { mode: 0o600 });
    await rename(next, path);
  }

  private leave(): void {
    this.kept = null;
    this.signedIn = null;
  }

  private async end(): Promise<void> {
    this.leave();
    await this.inTurn(() => rm(this.options.file, { force: true }));
    this.onChange?.();
  }

  private async removeTokens({ gists, server }: Tokens): Promise<void> {
    await Promise.all([gists, server].map((token) => removeToken(this.options.registration, token)));
  }
}
