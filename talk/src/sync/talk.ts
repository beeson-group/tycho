import { Authority } from '../session/authority.ts';
import { checksum, diff, mergeTexts, valid, type Patch } from '../session/patch.ts';
import { canEdit, formatVersion, parseVersion, type AppliedOp, type OpAnswer, type OpRequest, type Version } from '../session/protocol.ts';
import { Replica, type Flight } from '../session/replica.ts';
import { nearOf, placeNear } from './place.ts';
import {
  BOX_MAX,
  HEAD,
  KEY,
  knows,
  NEWER_FORMAT,
  SYNC_PATH,
  VERSION,
  WINDOW,
  type AccountInfo,
  type Feed,
  type SealedChange,
  type SealedPart,
  type SyncRole,
  type TalkInfo,
} from './protocol.ts';
import { fromBase64Url, joined, NewerFormat, randomBytes, SEAL_BYTES, sumOf, TalkKey, textOf, toBase64Url, utf8, type Bytes, type PersonKey } from './seal.ts';

const DECK = 'index.html';
const EPOCH = 'talk';
const FOLD_AFTER = 500;
const FOLD_BYTES = BOX_MAX;
const CLIENTS = 1000;
const RELOAD_AFTER = 60_000;
const RESTORES_MAX = 10;
export const PIECE_BYTES = BOX_MAX - SEAL_BYTES;
const CHANGE_LETTERS = BOX_MAX / 8;

export type Applied = [client: string, seq: number][];
type Content = { sum: string; patches: Patch[]; near?: string[]; after?: number; restores?: Applied };
export type Change = Omit<SealedChange, 'box'> & { size: number; content: Content | null };
type Sending = { request: OpRequest; about: Omit<Content, 'patches'>; stored: boolean };
export type Start = { n: number; text: string; applied: Applied };
export type TalkState = {
  n: number;
  upto: number;
  role: SyncRole;
  past: Version[];
  parts: KnownPart[];
  doubted: boolean;
  flight: Flight | null;
  sending: Sending | null;
};
export type SavedTalk = { start: Start; changes: Change[]; state: TalkState };
export type Unsaved = { start: Start | null; again: boolean; changes: Change[]; state: TalkState };
type Head = { name: string; was: string; file?: string; size?: number; gone?: true; upto?: number; sum?: string };
export type Source = { size: number; read: (start: number, end: number) => Promise<Bytes> };
type Fetch = (url: string, init: RequestInit) => Promise<Response>;
export type AccountOptions = { url: string; session: string; key: PersonKey; fetch?: Fetch; renew?: () => Promise<string> };
type Stored = { version: Version } & Partial<Head>;
type KnownPart = Omit<SealedPart, 'head'> & Partial<Head>;

export type Part = Omit<SealedPart, 'head'> & Head;

export class SyncError extends Error {
  readonly status: number;
  readonly code: string;
  readonly n: number;

  constructor(status: number, code: string, message: string, n = 0) {
    super(message);
    this.status = status;
    this.code = code;
    this.n = n;
  }

  static async of(response: Response): Promise<Error> {
    const { code, error, n } = await response.json().catch(() => ({}));
    if (code === NEWER_FORMAT) return new NewerFormat();
    return new SyncError(response.status, code ?? 'failed', error ?? response.statusText, n);
  }
}

const differs = () => new SyncError(0, 'differs', 'the server gave a talk that differs from the one that was written on the devices');
const isDiffers = (e: unknown): boolean => e instanceof SyncError && e.code === 'differs';

export class SyncAccount {
  readonly url: string;
  session: string;
  readonly key: PersonKey;
  id = 0;
  private readonly fetch: Fetch;
  private readonly renew?: () => Promise<string>;
  private renewed: Promise<string> | null = null;

  constructor({ url, session, key, fetch = (to, init) => globalThis.fetch(to, init), renew }: AccountOptions) {
    this.url = url;
    this.session = session;
    this.key = key;
    this.fetch = fetch;
    this.renew = renew;
  }

  static async signIn(url: string, token: string): Promise<string> {
    const response = await fetch(`${url}${SYNC_PATH}sign-in`, { method: 'POST', body: JSON.stringify({ token }) });
    if (!response.ok) throw await SyncError.of(response);
    return (await response.json()).session;
  }

  async request(method: string, path: string, body?: BodyInit, headers: Record<string, string> = {}, again = false): Promise<Response> {
    const { session } = this;
    const response = await this.fetch(`${this.url}${SYNC_PATH}${path}`, { method, body, headers: { ...headers, authorization: `Bearer ${session}` } });
    if (response.ok) return response;
    const failed = await SyncError.of(response);
    if (!(failed instanceof SyncError) || failed.code !== 'signed-out' || !this.renew || again) throw failed;
    if (this.session === session) {
      this.renewed ??= this.renew().finally(() => (this.renewed = null));
      this.session = await this.renewed;
    }
    return this.request(method, path, body, headers, true);
  }

  async json<T>(method: string, path: string, body?: BodyInit, headers?: Record<string, string>): Promise<T> {
    return (await this.request(method, path, body, headers)).json();
  }

  async account(): Promise<AccountInfo> {
    const info = await this.json<AccountInfo>('GET', 'account');
    this.id = info.id;
    return info;
  }

  async publish(): Promise<void> {
    await this.request('PUT', 'account/key', JSON.stringify({ publicKey: this.key.publicKey }));
    await this.account();
  }

  async signOut(): Promise<void> {
    await this.request('DELETE', 'sign-in');
  }

  async erase(id: string): Promise<void> {
    await this.request('DELETE', `talks/${id}`);
  }

  setLimit(account: number, limit: number): Promise<AccountInfo> {
    return this.json('PUT', `accounts/${account}`, JSON.stringify({ limit }));
  }

  talks(): Promise<TalkInfo[]> {
    return this.json('GET', 'talks');
  }

  async create(deck: string, key?: TalkKey, applied: Applied = []): Promise<SyncTalk> {
    const talk = new SyncTalk(this, key ?? (await TalkKey.make()));
    await talk.begin(deck, applied);
    return talk;
  }

  async open(id: string): Promise<SyncTalk> {
    const info = (await this.talks()).find((talk) => talk.id === id);
    if (!info) throw new SyncError(404, 'not-found', 'this talk was not found');
    const talk = new SyncTalk(this, await this.keyOf(info));
    await talk.receive();
    return talk;
  }

  keyOf({ id, key }: Pick<TalkInfo, 'id' | 'key'>): Promise<TalkKey> {
    return this.key.unwrap(id, fromBase64Url(key));
  }
}

export class SyncTalk {
  readonly id: string;
  readonly key: TalkKey;
  role: SyncRole = 'owner';
  foldAfter = FOLD_AFTER;
  onChange: (() => void) | null = null;
  private readonly account: SyncAccount;
  private readonly client: string;
  private known = new Map<string, KnownPart>();
  private order = new Order('', 0, []);
  private replica: Replica | null = null;
  private past: Version[] = [];
  private upto = 0;
  private sizes: { n: number; size: number }[] = [];
  private own = 0;
  private doubted = false;
  private reloaded = 0;
  private repaired = 0;
  private sending: Sending | null = null;
  private turn: Promise<unknown> = Promise.resolve();

  constructor(account: SyncAccount, key: TalkKey, saved?: SavedTalk) {
    this.account = account;
    this.key = key;
    this.id = key.id;
    this.client = saved?.state.flight?.client ?? toBase64Url(randomBytes(12));
    if (saved) this.resume(saved);
  }

  private resume({ start, changes, state }: SavedTalk): void {
    this.order = new Order(start.text, start.n, start.applied);
    this.order.follow(changes, state.n, () => {});
    this.replica = new Replica(this.client, this.order.text, this.order.version, state.flight?.seq, state.flight);
    this.sending = state.sending;
    this.doubted = state.doubted;
    this.known = new Map(state.parts.map((part) => [part.id, part]));
    this.role = state.role;
    this.past = state.past;
    this.upto = state.upto;
    this.sizes = changes.filter(({ n }) => n > state.upto).map(({ n, size }) => ({ n, size }));
    this.order.unsaved(start.n);
  }

  unsaved(): Unsaved {
    const { order, upto, role, past, doubted, sending } = this;
    const state = { n: order.n, upto, role, past, parts: [...this.known.values()], doubted, flight: this.replica!.sent, sending };
    return { ...order.unsaved(upto), state };
  }

  get text(): string {
    return this.replica!.mine;
  }

  get confirmed(): { text: string; applied: Applied } {
    return { text: this.order.text, applied: this.order.table() };
  }

  get version(): Version {
    return this.past.at(-1)!;
  }

  get unsent(): boolean {
    return this.replica!.inFlight || this.replica!.mine !== this.replica!.base;
  }

  get parts(): Map<string, Part> {
    return new Map([...this.known.values()].filter((part): part is Part => part.name !== undefined).map((part) => [part.name, part]));
  }

  knows(version: Version): boolean {
    return knows(this.past, version);
  }

  edit(text: string, from = this.text): void {
    this.replica!.edit(from === this.text ? text : mergeTexts(from, this.text, text));
  }

  async sync(wait = 0): Promise<void> {
    const failed = await this.send().then(
      () => null,
      (e) => e,
    );
    await this.receive(wait);
    if (failed) throw failed;
    await this.fold();
  }

  send(): Promise<boolean> {
    return this.alone(async () => {
      if (!this.sending) {
        const request = this.replica!.outgoing(undefined, CHANGE_LETTERS);
        if (!request) return false;
        const { client, seq, base, patches } = request;
        const near = nearOf(this.replica!.base, patches);
        const about = { sum: this.order.sumAt(parseVersion(base)!.n)!, near, after: this.order.applied.get(client) };
        this.sending = { request: { client, seq, base, patches }, about, stored: false };
        this.onChange?.();
      }
      const { sending } = this;
      if (sending.stored) return false;
      const { client, seq, patches } = sending.request;
      const base = parseVersion(sending.request.base)!.n;
      try {
        const box = await this.sealedChange({ client, seq, base }, { ...sending.about, patches });
        await this.post(client, seq, formatVersion(parseVersion(this.version)!.epoch, base), box);
        return (sending.stored = true);
      } catch (e) {
        if (!(e instanceof SyncError) || e.status !== 409) throw e;
        if (e.code === 'removed') await this.load();
        else if (e.code === 'stale' && this.sending === sending) this.refused(seq, { ok: false, reason: 'conflict', v: formatVersion(EPOCH, e.n) });
        return false;
      }
    });
  }

  async receive(wait = 0): Promise<void> {
    const { replica } = this;
    if (!replica) return this.alone(() => this.load());
    const asked = this.version;
    const { feed, changes, parts } = await this.feed(`wait=${wait}`);
    if (this.version !== asked) return;
    if (!feed.follows || parts.some((part) => this.differs(this.known.get(part.id), part, feed.past))) return this.alone(() => this.load());
    this.order.follow(
      changes,
      nOf(feed),
      (op) => {
        if (op.client === this.client) this.own = this.order.n;
        replica.receive(op);
      },
      (change, answer) => {
        if (change.client === this.client) this.refused(change.seq, answer);
      },
      () => (this.doubted = true),
    );
    if (!replica.inFlight) this.sending = null;
    for (const part of parts) this.take(part);
    this.arrived(feed, changes);
    const { upto, sum } = parts.find(({ id }) => id === feed.deck) ?? {};
    if (sum !== undefined && (this.order.sumAt(upto!) ?? sum) !== sum) this.doubted = true;
    if (changes.length || parts.length) this.onChange?.();
    if (this.doubted && Date.now() - this.reloaded >= RELOAD_AFTER) {
      this.reloaded = Date.now();
      return this.alone(() => this.load());
    }
    if (feed.more) await this.receive();
  }

  async read(name: string): Promise<Bytes | null> {
    const read = async () => {
      const known = this.parts.get(name);
      if (!known || known.gone) return null;
      const { bytes, ...part } = await this.contents(known.id);
      if (this.differs(known, part, this.past)) throw differs();
      return bytes;
    };
    return read().catch(async (e) => {
      if (!isDiffers(e)) throw e;
      await this.alone(() => this.load());
      return read();
    });
  }

  async readPieces(name: string, take: (piece: Bytes) => Promise<void>, from = 0): Promise<void> {
    const known = this.parts.get(name);
    if (!known || known.gone) throw new SyncError(404, 'not-found', 'this file was not found');
    for (let i = from; i < countOf(known.size!); i++) await take((await this.piece(known.id, i, known)).bytes);
  }

  async fileOf(name: string, source: Source): Promise<string> {
    return this.fileIn(await this.key.partId(name), source);
  }

  async write(name: string, content: Bytes | Source | null): Promise<void> {
    await this.put(name, content instanceof Uint8Array ? sourceOf(content) : content);
  }

  async share(account: number, role: SyncRole, publicKey: string): Promise<void> {
    await this.account.request('PUT', `talks/${this.id}/people/${account}?role=${role}`, undefined, { [KEY]: toBase64Url(await this.key.wrapFor(publicKey)) });
  }

  async unshare(account: number): Promise<void> {
    await this.account.request('DELETE', `talks/${this.id}/people/${account}`);
  }

  async begin(deck: string, applied: Applied = []): Promise<void> {
    const id = await this.key.partId(DECK);
    const source = sourceOf(deckWith(applied, deck));
    const file = await this.upload(id, source);
    const head = await this.sealedHead(id, { name: DECK, was: '', file, size: source.size });
    const wrapped = await this.key.wrapFor(this.account.key.publicKey);
    await this.account.request('PUT', `talks/${this.id}?deck=${id}&file=${file}`, undefined, { [HEAD]: head, [KEY]: toBase64Url(wrapped) });
    await this.receive();
  }

  private alone<T>(work: () => Promise<T>): Promise<T> {
    const next = this.turn.then(work);
    this.turn = next.catch(() => {});
    return next;
  }

  private async feed(query: string): Promise<{ feed: Feed; changes: Change[]; parts: KnownPart[] }> {
    const feed = await this.account.json<Feed>('GET', `talks/${this.id}/changes?past=${this.past.join()}&${query}`);
    const changes = await Promise.all(feed.changes.map(({ box, ...change }) => this.opened(change, fromBase64Url(box))));
    const parts = await Promise.all(feed.parts.map(async ({ head, ...part }) => ({ ...part, ...(await this.headOf(part.id, head).catch(unlessNewer)) })));
    return { feed, changes, parts };
  }

  private async whole(): Promise<{ feed: Feed; changes: Change[]; parts: Map<string, KnownPart> }> {
    const pages = [await this.feed('whole=0')];
    for (let { feed } = pages[0]; feed.more; feed = pages.at(-1)!.feed) {
      const page = await this.feed(`whole=${nOf(feed) + 1}`);
      if (page.feed.upto !== feed.upto || !knows(page.feed.past, feed.past.at(-1)!)) return this.whole();
      pages.push(page);
    }
    return {
      feed: pages.at(-1)!.feed,
      changes: pages.flatMap(({ changes }) => changes),
      parts: new Map(pages.flatMap(({ parts }) => parts).map((part) => [part.id, part])),
    };
  }

  private async json(label: string, box: Bytes): Promise<unknown> {
    return JSON.parse(textOf(await this.key.open(label, box)));
  }

  private async headOf(id: string, box: string): Promise<Head> {
    const head = (await this.json(`head ${id}`, fromBase64Url(box))) as Head;
    if ((await this.key.partId(head.name)) !== id) throw new Error('this head belongs to another part');
    return head;
  }

  private async sealedHead(id: string, head: Head): Promise<string> {
    return toBase64Url(await this.key.seal(`head ${id}`, utf8(JSON.stringify(head))));
  }

  private async opened(change: Omit<SealedChange, 'box'>, box: Bytes): Promise<Change> {
    const size = box.length;
    try {
      const content = (await this.json(labelOf(change), box)) as Content;
      return { ...change, size, content: isContent(content) ? content : null };
    } catch (e) {
      return { ...change, size, ...unlessNewer(e), content: null };
    }
  }

  private sealedChange(change: { client: string; seq: number; base: number }, content: Content): Promise<Bytes> {
    return this.key.seal(labelOf(change), utf8(JSON.stringify(content)));
  }

  private post(client: string, seq: number, base: Version, box: Bytes, query = ''): Promise<Response> {
    return this.account.request('POST', `talks/${this.id}/changes?client=${client}&seq=${seq}&base=${base}${query}`, box);
  }

  private refused(seq: number, answer: OpAnswer): void {
    const replica = this.replica!;
    replica.answer({ client: this.client, seq, base: formatVersion(EPOCH, -1), patches: [] }, answer);
    if (replica.needsResync) this.follow(this.order);
    this.sending = null;
  }

  private follow(order: Order): void {
    this.replica!.resync(order.text, order.version, order.applied.get(this.client), undefined, [], true);
  }

  private async load(restored = 0): Promise<void> {
    const asked = this.version;
    const { feed, changes, parts } = await this.whole();
    const deck = await this.contents(feed.deck);
    if (this.version !== asked) return;
    if (deck.version !== parts.get(feed.deck)?.version) return this.load(restored);
    if (deck.name !== DECK) throw differs();
    const { applied, text } = deckOf(deck.bytes);
    const next = new Order(text, feed.upto, applied);
    let common: string | null = null;
    const see = () => {
      if (next.n === feed.common) common = next.text;
    };
    see();
    next.follow(changes, nOf(feed), see);
    if (!this.replica) this.replica = new Replica(this.client, next.text, next.version);
    else {
      const known = feed.common === this.order.n ? null : feed.common;
      const unknown = known === null && next.applied.size >= CLIENTS ? Infinity : 0;
      if (canEdit(feed.role) && next.lacks(this.order.applied, unknown)) {
        if (restored === RESTORES_MAX) throw differs();
        const from = this.order.textBefore(next, unknown, known, common);
        await this.restore(mergeTexts(from, next.text, this.order.text, true), next, feed.past.at(-1)!, deck.version);
        return this.load(restored + 1);
      }
      this.follow(next);
    }
    this.doubted = false;
    this.order = next;
    this.sending = null;
    this.own = 0;
    this.sizes = [];
    this.arrived(feed, changes);
    const wrong = [...this.known.values()].filter((part) => this.differs(part, parts.get(part.id), feed.past));
    this.known = new Map([...parts, ...wrong.map((part): [string, KnownPart] => [part.id, part])]);
    this.onChange?.();
    if (wrong.length) throw differs();
  }

  private async restore(text: string, over: Order, version: Version, was: string): Promise<void> {
    const change = { client: toBase64Url(randomBytes(12)), seq: 1, base: over.n };
    const patches = diff(over.text, text);
    const content = { sum: over.sumAt(over.n)!, patches, near: nearOf(over.text, patches), restores: this.order.table() };
    const box = await this.sealedChange(change, content);
    try {
      if (box.length <= BOX_MAX) await this.post(change.client, change.seq, version, box, '&newest');
      else {
        over.reached(this.order.table());
        await this.rewrite(over.table(), text, version, was);
      }
    } catch (e) {
      if (!(e instanceof SyncError) || e.status !== 409) throw e;
    }
  }

  private arrived(feed: Feed, changes: Change[]): void {
    this.role = feed.role;
    this.past = feed.past;
    this.upto = feed.upto;
    this.sizes = [...this.sizes, ...changes].filter(({ n }) => n > feed.upto).map(({ n, size }) => ({ n, size }));
  }

  private take(part: KnownPart): void {
    const known = this.known.get(part.id);
    if (!known || numberIn(part.version) > numberIn(known.version)) this.known.set(part.id, part);
  }

  private differs(known: Stored | undefined, part: Stored | undefined, past: Version[]): boolean {
    if (!known || !knows(past, known.version)) return false;
    if (!part) return true;
    if (known.name === undefined || part.name === undefined) return false;
    return part.version === known.version ? part.file !== known.file : numberIn(part.was!) < numberIn(known.version);
  }

  private async contents(id: string): Promise<Stored & { bytes: Bytes }> {
    const first = await this.piece(id, 0);
    const pieces = countOf(first.size!);
    if (pieces === 1) return first;
    const bytes = new Uint8Array(first.size!);
    bytes.set(first.bytes);
    try {
      for (let i = 1; i < pieces; i++) bytes.set((await this.piece(id, i, first)).bytes, i * PIECE_BYTES);
    } catch (e) {
      if (e instanceof SyncError && e.code === 'changed') return this.contents(id);
      throw e;
    }
    return { ...first, bytes };
  }

  private async piece(id: string, i: number, of?: Stored): Promise<Stored & { bytes: Bytes }> {
    const response = await this.account.request('GET', `talks/${this.id}/parts/${id}?i=${i}${of ? `&version=${of.version}` : ''}`);
    const part = of ?? { version: response.headers.get(VERSION)!, ...(await this.headOf(id, response.headers.get(HEAD)!)) };
    const bytes = await this.key.open(pieceOf(id, part.file!, i), new Uint8Array(await response.arrayBuffer()));
    if (bytes.length !== Math.min(PIECE_BYTES, part.size! - i * PIECE_BYTES)) throw new Error('this part is not complete');
    return { ...part, bytes };
  }

  private async fileIn(id: string, source: Source): Promise<string> {
    const sums: Bytes[] = [];
    for (let i = 0; i < countOf(source.size); i++) sums.push(await sumOf(await pieceAt(source, i)));
    return this.key.fileIdOf(id, await sumOf(joined(...sums)));
  }

  private async upload(id: string, source: Source, query = ''): Promise<string> {
    const pieces = countOf(source.size);
    const file = await this.fileIn(id, source);
    const path = `talks/${this.id}/pieces/${id}?file=${file}${query}`;
    const size = source.size + pieces * SEAL_BYTES;
    let { n } = pieces > 1 ? await this.account.json<{ n: number }>('GET', path) : { n: 0 };
    while (n < pieces) {
      const box = await this.key.seal(pieceOf(id, file, n), await pieceAt(source, n));
      ({ n } = await this.account.json<{ n: number }>('PUT', `${path}&i=${n}&size=${size}`, box));
    }
    return file;
  }

  private rewrite(applied: Applied, text: string, version: Version, was?: string): Promise<void> {
    return this.put(DECK, sourceOf(deckWith(applied, text)), `&upto=${version}`, { was, upto: numberIn(version), sum: checksum(text) });
  }

  private async put(name: string, source: Source | null, query = '', about: Partial<Head> = {}): Promise<void> {
    const id = await this.key.partId(name);
    const was = about.was ?? this.known.get(id)?.version ?? '';
    const file = source && (await this.upload(id, source, query));
    const head: Head = file ? { ...about, name, was, file, size: source.size } : { name, was, gone: true };
    const path = `talks/${this.id}/parts/${id}?was=${was}${file ? `&file=${file}` : ''}${query}`;
    const part = await this.account.json<Omit<SealedPart, 'head'>>('PUT', path, undefined, { [HEAD]: await this.sealedHead(id, head) });
    this.take({ ...part, ...head });
  }

  private async fold(): Promise<void> {
    if (this.doubted) return;
    const { n, text, placed } = this.order;
    const size = this.sizes.reduce((sum, one) => sum + one.size, 0);
    const long = this.own === n && (n - this.upto >= this.foldAfter || size >= FOLD_BYTES);
    const repairs = placed > this.upto && canEdit(this.role) && Date.now() - this.repaired >= RELOAD_AFTER;
    if (!long && !repairs) return;
    this.own = 0;
    if (repairs) this.repaired = Date.now();
    try {
      await this.rewrite(this.order.table(), text, this.version);
    } catch (e) {
      if (!(e instanceof SyncError)) throw e;
    }
  }
}

export class Order {
  readonly applied: Map<string, number>;
  placed = 0;
  private from: number;
  private start: Start | null;
  private changes: Change[] = [];
  private readonly authority: Authority;
  private readonly sums: Map<number, string>;
  private steps: { n: number; was: Applied }[] = [];

  constructor(text: string, n: number, applied: Applied) {
    this.applied = new Map(applied);
    this.from = n;
    this.start = { n, text, applied };
    this.sums = new Map([[n, checksum(text)]]);
    this.authority = new Authority(text, { epoch: EPOCH, maxOps: WINDOW, maxBytes: Infinity });
    this.authority.reset(text, n);
  }

  get n(): number {
    return this.authority.n;
  }

  get text(): string {
    return this.authority.text;
  }

  get version(): Version {
    return this.authority.version;
  }

  table(): Applied {
    return [...this.applied];
  }

  unsaved(upto: number): Omit<Unsaved, 'state'> {
    const again = this.start !== null;
    const start = this.start ?? (upto > this.from ? this.startAt(upto) : null);
    this.from = start?.n ?? this.from;
    this.start = null;
    const changes = this.changes.filter(({ n }) => n > this.from);
    this.changes = [];
    return { start, again, changes };
  }

  private startAt(n: number): Start | null {
    const text = this.authority.textAt(n);
    if (text === null) return null;
    const applied = new Map(this.applied);
    for (const { was } of this.steps.filter((step) => step.n > n).reverse())
      for (const [client, seq] of was) {
        if (seq) applied.set(client, seq);
        else applied.delete(client);
      }
    return { n, text, applied: [...applied] };
  }

  sumAt(n: number): string | undefined {
    return this.sums.get(n);
  }

  lacks(reached: Map<string, number>, unknown: number): boolean {
    return [...reached].some(([client, seq]) => (this.applied.get(client) ?? unknown) < seq);
  }

  follow(
    changes: Change[],
    to: number,
    applied: (op: AppliedOp) => void,
    refused: (change: Change, answer: OpAnswer) => void = () => {},
    differs: () => void = () => {},
  ): void {
    for (const change of changes) {
      const { n, client, seq, base, content, account } = change;
      this.fill(n - 1, applied);
      this.changes.push(change);
      const same = !content || content.sum === this.sumAt(base);
      if (!same) differs();
      const patches = same ? content?.patches : placeNear(this.text, content.patches, content.near);
      const request = { client, seq, base: same ? formatVersion(EPOCH, base) : this.version, patches: patches as Patch[] };
      const { op, answer } = this.authority.submit(request, String(account));
      if (op) {
        if (!same) this.placed = this.n;
        if (same || (this.applied.get(client) ?? 0) >= (content.after ?? 0)) this.reached(content?.restores ?? [[client, seq]]);
        this.follows(op, applied);
      } else {
        this.fill(n, applied);
        refused(change, { ...answer, v: this.version });
      }
    }
    this.fill(to, applied);
  }

  textBefore(other: Order, unknown: number, known: number | null, common: string | null): string {
    const reached = new Map(this.applied);
    let { n } = this;
    for (const step of this.steps.filter((one) => one.n > this.authority.oldest).reverse()) {
      if (!other.lacks(reached, unknown)) break;
      n = step.n - 1;
      for (const [client, seq] of step.was) reached.set(client, seq);
    }
    if (!other.lacks(reached, unknown) || (known !== null && known >= n)) return this.authority.textAt(Math.max(n, known ?? 0))!;
    if (common === null) throw new SyncError(0, 'apart', 'the server has an older copy of this talk, and the text that both have in common is not known');
    return common;
  }

  reached(changes: Applied): void {
    const was = changes.map(([client]): [string, number] => [client, this.applied.get(client) ?? 0]);
    changes.forEach(([client, seq], i) => {
      this.applied.delete(client);
      this.applied.set(client, Math.max(seq, was[i][1]));
    });
    for (const one of [...this.applied].slice(0, -CLIENTS)) {
      this.applied.delete(one[0]);
      was.push(one);
    }
    this.steps.push({ n: this.n, was });
    if (this.steps.length > WINDOW) this.steps.shift();
  }

  private fill(to: number, applied: (op: AppliedOp) => void): void {
    while (this.n < to) this.follows(this.authority.enter([], '').op!, applied);
  }

  private follows(op: AppliedOp, applied: (op: AppliedOp) => void): void {
    this.sums.set(this.n, op.sum);
    this.sums.delete(this.n - WINDOW - 1);
    applied(op);
  }
}

const sourceOf = (bytes: Bytes): Source => ({ size: bytes.length, read: async (start, end) => bytes.subarray(start, end) });

const countOf = (size: number): number => Math.max(1, Math.ceil(size / PIECE_BYTES));

const pieceAt = (source: Source, i: number): Promise<Bytes> => source.read(i * PIECE_BYTES, Math.min(source.size, (i + 1) * PIECE_BYTES));

const isTable = (table: unknown): table is Applied =>
  Array.isArray(table) && table.every((one) => Array.isArray(one) && typeof one[0] === 'string' && Number.isSafeInteger(one[1]));

const isContent = (content: Content | null): boolean =>
  typeof content?.sum === 'string' &&
  valid(content.patches, Infinity) &&
  (content.near === undefined || (Array.isArray(content.near) && content.near.every((words) => typeof words === 'string'))) &&
  (content.after === undefined || Number.isSafeInteger(content.after)) &&
  (content.restores === undefined || isTable(content.restores));

function unlessNewer(e: unknown): Record<string, never> {
  if (e instanceof NewerFormat) throw e;
  return {};
}

const numberIn = (version: string): number => parseVersion(version)?.n ?? -1;

const nOf = (feed: Feed): number => numberIn(feed.past.at(-1)!);

const pieceOf = (part: string, file: string, i: number): string => `piece ${part} ${file} ${i}`;

const labelOf = ({ client, seq, base }: { client: string; seq: number; base: number }): string => `change ${client} ${seq} ${base}`;

const deckWith = (applied: Applied, text: string): Bytes => utf8(`${JSON.stringify(applied)}\n${text}`);

function deckOf(bytes: Bytes): { applied: Applied; text: string } {
  const all = textOf(bytes);
  const end = all.indexOf('\n');
  return { applied: JSON.parse(all.slice(0, end)), text: all.slice(end + 1) };
}
