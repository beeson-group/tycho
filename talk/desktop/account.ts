import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { PersonKey } from '../src/sync/seal.ts';
import { SyncAccount, SyncError } from '../src/sync/talk.ts';
import type { Registration } from './registration.ts';
import { KeyGists, removeToken, tokensOf, type Tokens } from './sign-in.ts';

export type Profile = { id: number; login: string; name: string; email: string; avatarUrl: string };
export type Keychain = { seal: (text: string) => Promise<string>; open: (sealed: string) => Promise<string> };
type Kept = { profile: Profile; key: string; tokens: Tokens; session: string };
export type SignedIn = { profile: Profile; account: SyncAccount };

export type AccountOptions = {
  file: string;
  registration: Registration;
  keychain: Keychain;
  openBrowser: (url: string) => void;
  log: (message: string) => void;
  patience?: number;
};

const PATIENCE_MS = 10 * 60_000;
const ANSWER_MS = 60_000;
const UPLOAD_MS = 10 * 60_000;

export async function patient(url: string, init: RequestInit, answer = ANSWER_MS): Promise<Response> {
  const stop = new AbortController();
  let timer: NodeJS.Timeout;
  const waitAgain = (ms: number) => {
    clearTimeout(timer);
    timer = setTimeout(() => stop.abort(new Error('the server did not answer in time')), ms);
    timer.unref();
  };
  waitAgain(init.body ? UPLOAD_MS : answer);
  const response = await fetch(url, { ...init, signal: stop.signal });
  waitAgain(answer);
  const watched = new TransformStream<Uint8Array, Uint8Array>({
    transform: (chunk, to) => {
      waitAgain(answer);
      to.enqueue(chunk);
    },
    flush: () => clearTimeout(timer),
  });
  return new Response(response.body?.pipeThrough(watched), response);
}

export class DeviceAccount {
  onChange: (() => void) | null = null;
  private readonly options: AccountOptions;
  private kept: Kept | null = null;
  private signedIn: SyncAccount | null = null;
  private waiting: AbortController | null = null;

  constructor(options: AccountOptions) {
    this.options = options;
  }

  get current(): SyncAccount | null {
    return this.signedIn;
  }

  get profile(): Profile | null {
    return this.kept?.profile ?? null;
  }

  async start(): Promise<void> {
    const { file, keychain, log } = this.options;
    const sealed = await readFile(file, 'utf8').catch(() => null);
    if (sealed === null) return;
    try {
      const kept = JSON.parse(await keychain.open(sealed)) as Kept;
      await this.use(kept);
    } catch (e) {
      return log(`the account of this device could not be read, hence nobody is signed in: ${(e as Error).message}`);
    }
    await this.keepGist().catch((e: Error) => log(`could not check the gist of the key: ${e.message}`));
  }

  async signIn(): Promise<SignedIn> {
    const { registration, openBrowser, patience = PATIENCE_MS } = this.options;
    this.waiting?.abort(new Error('another sign-in was started'));
    const waiting = (this.waiting = new AbortController());
    const late = setTimeout(() => waiting.abort(new Error('the sign-in was not finished in time')), patience);
    let tokens: Tokens | null = null;
    try {
      tokens = await tokensOf(registration, openBrowser, waiting.signal);
      const session = await SyncAccount.signIn(registration.server, tokens.server);
      const { key, profile } = await this.keyOf(session, new KeyGists(registration, tokens.gists));
      if (waiting.signal.aborted) throw waiting.signal.reason;
      const account = await this.use({ profile, key: key.text, tokens, session });
      await this.keep();
      this.onChange?.();
      return { profile, account };
    } catch (e) {
      this.leave();
      if (tokens) await this.removeTokens(tokens);
      throw e;
    } finally {
      clearTimeout(late);
      if (this.waiting === waiting) this.waiting = null;
    }
  }

  async signOut(): Promise<void> {
    const { kept, signedIn } = this;
    await this.end();
    await signedIn?.signOut().catch(() => {});
    if (kept) await this.removeTokens(kept.tokens);
  }

  close(): void {
    this.waiting?.abort(new Error('the app was closed'));
  }

  private async keyOf(session: string, gists: KeyGists): Promise<{ key: PersonKey; profile: Profile }> {
    const { server: url } = this.options.registration;
    for (;;) {
      const candidate = await PersonKey.make();
      const account = new SyncAccount({ url, session, key: candidate, fetch: patient });
      const { publicKey, id, login, name, email, avatarUrl } = await account.account();
      const found = await gists.find(publicKey);
      if (!found && publicKey) throw new Error('the gist with the key of this account was not found');
      const key = found ?? candidate;
      const profile = { id, login, name, email, avatarUrl };
      if (publicKey) return { key, profile };
      const made = found ? null : await gists.add(key);
      try {
        await new SyncAccount({ url, session, key, fetch: patient }).publish();
        return { key, profile };
      } catch (e) {
        if (made) await gists.remove(made);
        if (!(e instanceof SyncError) || e.status !== 409) throw e;
      }
    }
  }

  private async keepGist(): Promise<void> {
    if (!this.kept || !this.signedIn) return;
    const { key } = this.signedIn;
    const gists = new KeyGists(this.options.registration, this.kept.tokens.gists);
    if (!(await gists.find(key.publicKey))) await gists.add(key);
  }

  private async use(kept: Kept): Promise<SyncAccount> {
    const key = await PersonKey.from(kept.key);
    const account = new SyncAccount({ url: this.options.registration.server, session: kept.session, key, fetch: patient, renew: () => this.renew(kept) });
    account.id = kept.profile.id;
    this.kept = kept;
    return (this.signedIn = account);
  }

  private async renew(kept: Kept): Promise<string> {
    try {
      kept.session = await SyncAccount.signIn(this.options.registration.server, kept.tokens.server);
    } catch (e) {
      if (e instanceof SyncError && e.status === 403 && this.kept === kept) {
        this.options.log(`GitHub does not know the sign-in of this device any more: ${e.message}`);
        await this.end();
      }
      throw e;
    }
    if (this.kept === kept) await this.keep();
    return kept.session;
  }

  private async keep(): Promise<void> {
    const { file, keychain } = this.options;
    const next = `${file}.tmp`;
    await writeFile(next, await keychain.seal(JSON.stringify(this.kept)), { mode: 0o600 });
    await rename(next, file);
  }

  private leave(): void {
    this.kept = null;
    this.signedIn = null;
  }

  private async end(): Promise<void> {
    this.leave();
    await rm(this.options.file, { force: true });
    this.onChange?.();
  }

  private async removeTokens({ gists, server }: Tokens): Promise<void> {
    await Promise.all([gists, server].map((token) => removeToken(this.options.registration, token)));
  }
}
