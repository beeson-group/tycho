import { checksum, type Patch } from '../session/patch.ts';
import { parseVersion, type Version } from '../session/protocol.ts';
import { Device, type Aside, type Flight } from './device.ts';
import { Order, type Applied, type Change, type Content } from './order.ts';
import {
  BOX_MAX,
  HEAD,
  KEY,
  knows,
  NEWER_FORMAT,
  pastUntil,
  SYNC_PATH,
  VERSION,
  type AccountInfo,
  type Feed,
  type SealedChange,
  type SealedPart,
  type SyncRole,
  type TalkInfo,
} from './protocol.ts';
import { fromBase64Url, joined, NewerFormat, randomBytes, SEAL_BYTES, sumOf, TalkKey, textOf, toBase64Url, utf8, type Bytes, type PersonKey } from './seal.ts';

const DECK = 'index.html';
const FOLD_AFTER = 500;
const FOLD_BYTES = BOX_MAX;
const RELOAD_AFTER = 60_000;
export const PIECE_BYTES = BOX_MAX - SEAL_BYTES;
const CHANGE_LETTERS = BOX_MAX / 8;

type Arrived = Change & { size: number };
type Sent = { flight: Flight; base: Version; box: Bytes };
type Head = { name: string; was: string; file?: string; size?: number; gone?: true; upto?: number; sum?: string };
export type Source = { size: number; read: (start: number, end: number) => Promise<Bytes> };
type Fetch = (url: string, init: RequestInit) => Promise<Response>;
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
  readonly session: string;
  readonly key: PersonKey;
  id = 0;
  private readonly fetch: Fetch;

  constructor({ url, session, key, fetch = (to, init) => globalThis.fetch(to, init) }: { url: string; session: string; key: PersonKey; fetch?: Fetch }) {
    this.url = url;
    this.session = session;
    this.key = key;
    this.fetch = fetch;
  }

  static async signIn(url: string, token: string): Promise<string> {
    const response = await fetch(`${url}${SYNC_PATH}sign-in`, { method: 'POST', body: JSON.stringify({ token }) });
    if (!response.ok) throw await SyncError.of(response);
    return (await response.json()).session;
  }

  async request(method: string, path: string, body?: BodyInit, headers: Record<string, string> = {}): Promise<Response> {
    const response = await this.fetch(`${this.url}${SYNC_PATH}${path}`, { method, body, headers: { ...headers, authorization: `Bearer ${this.session}` } });
    if (!response.ok) throw await SyncError.of(response);
    return response;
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

  setLimit(account: number, limit: number): Promise<AccountInfo> {
    return this.json('PUT', `accounts/${account}`, JSON.stringify({ limit }));
  }

  talks(): Promise<TalkInfo[]> {
    return this.json('GET', 'talks');
  }

  async create(deck: string, key?: TalkKey): Promise<SyncTalk> {
    const talk = new SyncTalk(this, key ?? (await TalkKey.make()));
    await talk.begin(deck);
    return talk;
  }

  async open(id: string): Promise<SyncTalk> {
    const info = (await this.talks()).find((talk) => talk.id === id);
    if (!info) throw new SyncError(404, 'not-found', 'this talk was not found');
    const talk = new SyncTalk(this, await this.key.unwrap(id, fromBase64Url(info.key)));
    await talk.receive();
    return talk;
  }
}

export class SyncTalk {
  readonly id: string;
  readonly key: TalkKey;
  role: SyncRole = 'owner';
  foldAfter = FOLD_AFTER;
  onPatches: (patches: Patch[]) => void = () => {};
  private readonly account: SyncAccount;
  private known = new Map<string, KnownPart>();
  private device: Device | null = null;
  private past: Version[] = [];
  private upto = 0;
  private sizes: { n: number; size: number }[] = [];
  private own = 0;
  private reloaded = 0;
  private sent: Sent | null = null;
  private lateUntil = 0;
  private turn: Promise<unknown> = Promise.resolve();

  constructor(account: SyncAccount, key: TalkKey) {
    this.account = account;
    this.key = key;
    this.id = key.id;
  }

  get text(): string {
    return this.device!.text;
  }

  get asides(): Aside[] {
    return this.device!.asides;
  }

  get version(): Version {
    return this.past.at(-1)!;
  }

  get unsent(): boolean {
    return this.device!.isUnsent;
  }

  get parts(): Map<string, Part> {
    return new Map([...this.known.values()].filter((part): part is Part => part.name !== undefined).map((part) => [part.name, part]));
  }

  knows(version: Version): boolean {
    return knows(this.past, version);
  }

  edit(text: string, from?: string): void {
    this.device!.edit(text, from);
  }

  change(patches: Patch[]): void {
    this.device!.change(patches);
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
      const { device } = this;
      const flight = this.lateUntil > device!.order.n ? null : device!.takeOff(CHANGE_LETTERS);
      if (!flight || flight.isStored) return false;
      if (this.sent?.flight.seq !== flight.seq) this.sent = await this.sealed(flight);
      const { base, box } = this.sent;
      try {
        await this.account.request('POST', `talks/${this.id}/changes?client=${device!.client}&seq=${flight.seq}&base=${base}`, box);
      } catch (e) {
        if (!(e instanceof SyncError) || e.status !== 409) throw e;
        this.lateUntil = e.n;
        this.recallLate();
        return false;
      }
      flight.isStored = true;
      return true;
    });
  }

  async receive(wait = 0): Promise<void> {
    const { device } = this;
    if (!device) return this.alone(() => this.load());
    const asked = this.version;
    const stored = device.flight?.isStored ? device.flight : null;
    const { feed, changes, parts } = await this.feed(`wait=${wait}`);
    if (this.version !== asked) return;
    if (!feed.follows || parts.some((part) => this.differs(this.known.get(part.id), part, feed.past))) return this.alone(() => this.load());
    const patches = device.follow(changes, nOf(feed));
    if (stored && stored === device.flight && !feed.more) stored.isStored = false;
    this.own = changes.filter(({ client }) => client === device.client).at(-1)?.n ?? this.own;
    const { upto, sum, version } = parts.find(({ id }) => id === feed.deck) ?? {};
    if (sum !== undefined && version !== this.known.get(feed.deck)?.version) device.order.isDoubted ||= (device.order.sumAt(upto!) ?? sum) !== sum;
    for (const part of parts) this.take(part);
    this.arrived(feed, changes, patches);
    if (device.order.isDoubted && Date.now() - this.reloaded >= RELOAD_AFTER) {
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

  async write(name: string, content: Bytes | Source | null): Promise<void> {
    await this.put(name, content instanceof Uint8Array ? sourceOf(content) : content);
  }

  async share(account: number, role: SyncRole, publicKey: string): Promise<void> {
    await this.account.request('PUT', `talks/${this.id}/people/${account}?role=${role}`, undefined, { [KEY]: toBase64Url(await this.key.wrapFor(publicKey)) });
  }

  async unshare(account: number): Promise<void> {
    await this.account.request('DELETE', `talks/${this.id}/people/${account}`);
  }

  async begin(deck: string): Promise<void> {
    const id = await this.key.partId(DECK);
    const source = sourceOf(deckWith([], deck));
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

  private async feed(query: string): Promise<{ feed: Feed; changes: Arrived[]; parts: KnownPart[] }> {
    const feed = await this.account.json<Feed>('GET', `talks/${this.id}/changes?past=${this.past.join()}&${query}`);
    const changes = await Promise.all(feed.changes.map(({ box, ...change }) => this.opened(change, fromBase64Url(box))));
    const parts = await Promise.all(feed.parts.map(async ({ head, ...part }) => ({ ...part, ...(await this.headOf(part.id, head).catch(unlessNewer)) })));
    return { feed, changes, parts };
  }

  private async whole(): Promise<{ feed: Feed; changes: Arrived[]; parts: Map<string, KnownPart> }> {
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

  private async opened(change: Omit<SealedChange, 'box'>, box: Bytes): Promise<Arrived> {
    const size = box.length;
    try {
      const content = (await this.json(labelOf(change), box)) as Content;
      return { ...change, size, content: isContent(content) ? content : null };
    } catch (e) {
      return { ...change, size, ...unlessNewer(e), content: null };
    }
  }

  private async sealed(flight: Flight): Promise<Sent> {
    const { client, order } = this.device!;
    const { seq, base, patches } = flight;
    const content: Content = { patches, sum: order.sumFor(base) };
    return { flight, base: this.version, box: await this.key.seal(labelOf({ client, seq, base }), utf8(JSON.stringify(content))) };
  }

  private recallLate(): void {
    if (!this.lateUntil || this.device!.order.n < this.lateUntil) return;
    this.lateUntil = 0;
    this.device!.recall();
  }

  private async load(): Promise<void> {
    const asked = this.version;
    const { feed, changes, parts } = await this.whole();
    const deck = await this.contents(feed.deck);
    if (this.version !== asked) return;
    if (deck.version !== parts.get(feed.deck)?.version) return this.load();
    if (deck.name !== DECK) throw differs();
    const { applied, text } = deckOf(deck.bytes);
    const next = new Order(text, feed.upto, applied);
    const { device } = this;
    const n = device?.order.n ?? 0;
    const known = changes.filter((change) => change.n <= n);
    next.follow(known, Math.max(next.n, Math.min(n, nOf(feed))));
    const isLost = feed.common !== n || (n >= feed.upto && next.text !== device?.order.text);
    next.follow(changes.slice(known.length), nOf(feed));
    next.isDoubted = false;
    this.own = 0;
    this.sizes = [];
    this.lateUntil = 0;
    this.device ??= new Device(toBase64Url(randomBytes(12)), next);
    this.arrived(feed, changes, device?.moveTo(next, isLost, (feed.common ?? -1) >= (device.flight?.base ?? 0)) ?? []);
    const wrong = [...this.known.values()].filter((part) => this.differs(part, parts.get(part.id), feed.past));
    this.known = new Map([...parts, ...wrong.map((part): [string, KnownPart] => [part.id, part])]);
    if (wrong.length) throw differs();
  }

  private arrived(feed: Feed, changes: Arrived[], patches: Patch[]): void {
    this.role = feed.role;
    this.past = feed.past;
    this.upto = feed.upto;
    this.sizes = [...this.sizes, ...changes].filter(({ n }) => n > feed.upto).map(({ n, size }) => ({ n, size }));
    this.recallLate();
    if (patches.length) this.onPatches(patches);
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

  private async upload(id: string, source: Source, query = ''): Promise<string> {
    const pieces = countOf(source.size);
    const pieceAt = (i: number) => source.read(i * PIECE_BYTES, Math.min(source.size, (i + 1) * PIECE_BYTES));
    const sums: Bytes[] = [];
    for (let i = 0; i < pieces; i++) sums.push(await sumOf(await pieceAt(i)));
    const file = await this.key.fileIdOf(id, await sumOf(joined(...sums)));
    const path = `talks/${this.id}/pieces/${id}?file=${file}${query}`;
    const size = source.size + pieces * SEAL_BYTES;
    let { n } = pieces > 1 ? await this.account.json<{ n: number }>('GET', path) : { n: 0 };
    while (n < pieces) {
      const box = await this.key.seal(pieceOf(id, file, n), await pieceAt(n));
      ({ n } = await this.account.json<{ n: number }>('PUT', `${path}&i=${n}&size=${size}`, box));
    }
    return file;
  }

  private async put(name: string, source: Source | null, query = '', about: Partial<Head> = {}): Promise<void> {
    const id = await this.key.partId(name);
    const was = this.known.get(id)?.version ?? '';
    const file = source && (await this.upload(id, source, query));
    const head: Head = file ? { ...about, name, was, file, size: source.size } : { name, was, gone: true };
    const path = `talks/${this.id}/parts/${id}?was=${was}${file ? `&file=${file}` : ''}${query}`;
    const part = await this.account.json<Omit<SealedPart, 'head'>>('PUT', path, undefined, { [HEAD]: await this.sealedHead(id, head) });
    this.take({ ...part, ...head });
  }

  private async fold(): Promise<void> {
    const { order } = this.device!;
    const size = this.sizes.reduce((sum, one) => sum + one.size, 0);
    if (order.isDoubted || this.own !== order.n || (order.n - this.upto < this.foldAfter && size < FOLD_BYTES)) return;
    this.own = 0;
    const { text, n: upto } = order;
    const source = sourceOf(deckWith(order.table(), text));
    await this.put(DECK, source, `&upto=${this.version}`, { upto, sum: checksum(text) }).catch((e) => {
      if (!(e instanceof SyncError)) throw e;
    });
  }
}

const sourceOf = (bytes: Bytes): Source => ({ size: bytes.length, read: async (start, end) => bytes.subarray(start, end) });

const countOf = (size: number): number => Math.max(1, Math.ceil(size / PIECE_BYTES));

const isContent = (content: Content | null): boolean => Array.isArray(content?.patches) && ['string', 'undefined'].includes(typeof content.sum);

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
