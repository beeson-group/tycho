import { checksum, type Patch } from '../session/patch.ts';
import { parseVersion, type Version } from '../session/protocol.ts';
import { Device, type Aside, type Flight, type Unsent } from './device.ts';
import { compose } from './patches.ts';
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

export type Arrived = Change & { account: number; time: number; size: number };
type Sent = { seq: number; base: Version; box: Bytes | null };
type Head = { name: string; was: string; file?: string; size?: number; gone?: true; upto?: number; sum?: string };
export type Source = { size: number; read: (start: number, end: number) => Promise<Bytes> };
type Fetch = (url: string, init: RequestInit) => Promise<Response>;
export type AccountOptions = { url: string; session: string; key: PersonKey; fetch?: Fetch; renew?: () => Promise<string> };
type Stored = { version: Version } & Partial<Head>;
type KnownPart = Omit<SealedPart, 'head'> & Partial<Head>;

export type Part = Omit<SealedPart, 'head'> & Head;
export type Start = { n: number; text: string; applied: Applied };
export type TalkState = Unsent & {
  client: string;
  base: Version | null;
  n: number;
  upto: number;
  role: SyncRole;
  past: Version[];
  isDoubted: boolean;
  parts: KnownPart[];
};
export type SavedTalk = { start: Start; changes: Arrived[]; state: TalkState | null };

export class SyncError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }

  static async of(response: Response): Promise<Error> {
    const { code, error } = await response.json().catch(() => ({}));
    if (code === NEWER_FORMAT) return new NewerFormat();
    return new SyncError(response.status, code ?? 'failed', error ?? response.statusText);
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
  private renewal: Promise<string> | null = null;

  constructor({ url, session, key, fetch = (to, init) => globalThis.fetch(to, init), renew }: AccountOptions) {
    this.url = url;
    this.session = session;
    this.key = key;
    this.fetch = fetch;
    this.renew = renew;
  }

  static async signIn(url: string, token: string, session?: string): Promise<string> {
    const headers: Record<string, string> = session ? { authorization: `Bearer ${session}` } : {};
    const response = await fetch(`${url}${SYNC_PATH}sign-in`, { method: 'POST', headers, body: JSON.stringify({ token }) });
    if (!response.ok) throw await SyncError.of(response);
    return (await response.json()).session;
  }

  async request(method: string, path: string, body?: BodyInit, headers: Record<string, string> = {}, again = false): Promise<Response> {
    const { session } = this;
    const response = await this.fetch(`${this.url}${SYNC_PATH}${path}`, { method, body, headers: { ...headers, authorization: `Bearer ${session}` } });
    if (response.ok) return response;
    const failed = await SyncError.of(response);
    if (!(failed instanceof SyncError) || failed.code !== 'signed-out' || !this.renew || again) throw failed;
    if (this.session === session) await this.renewSession();
    return this.request(method, path, body, headers, true);
  }

  async renewSession(): Promise<void> {
    this.renewal ??= this.renew!().finally(() => (this.renewal = null));
    this.session = await this.renewal;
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

  async setDeleted(id: string, deleted: boolean): Promise<number | null> {
    return (await this.json<Pick<TalkInfo, 'deletedAt'>>(deleted ? 'PUT' : 'DELETE', `talks/${id}/deleted`)).deletedAt;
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
  beforePatches: () => void = () => {};
  onPatches: (patches: Patch[]) => void = () => {};
  onSave: (changes: Arrived[], start?: Start) => void = () => {};
  private readonly account: SyncAccount;
  private known = new Map<string, KnownPart>();
  private device: Device | null = null;
  private past: Version[] = [];
  private upto = 0;
  private sizes: { n: number; size: number }[] = [];
  private own = 0;
  private reloaded = 0;
  private sent: Sent | null = null;
  private turn: Promise<unknown> = Promise.resolve();

  constructor(account: SyncAccount, key: TalkKey, saved?: SavedTalk) {
    this.account = account;
    this.key = key;
    this.id = key.id;
    if (saved) this.resume(saved);
  }

  private resume({ start, changes, state }: SavedTalk): void {
    const order = new Order(start.text, start.n, start.applied);
    if (!state) return void (this.device = new Device(newClient(), order));
    order.follow(changes, state.n);
    order.isDoubted = state.isDoubted;
    this.device = new Device(state.client, order, state);
    this.sent = state.flight && state.base ? { seq: state.flight.seq, base: state.base, box: null } : null;
    this.known = new Map(state.parts.map((part) => [part.id, part]));
    this.role = state.role;
    this.past = state.past;
    this.upto = state.upto;
    this.sizes = changes.filter(({ n }) => n > state.upto).map(({ n, size }) => ({ n, size }));
  }

  get state(): TalkState {
    const { role, past } = this;
    const { client, order, unsent } = this.device!;
    const upto = Math.min(this.upto, order.n);
    return { ...unsent, client, base: this.sent?.base ?? null, n: order.n, upto, role, past, isDoubted: order.isDoubted, parts: [...this.known.values()] };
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

  get isStored(): boolean {
    return this.past.length > 0;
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
      const flight = device!.takeOff();
      if (!flight || flight.answer) return false;
      if (this.sent?.seq !== flight.seq) {
        this.sent = { seq: flight.seq, base: this.version, box: null };
        this.onSave([]);
      }
      const { sent } = this;
      sent.box ??= await this.sealed(flight);
      try {
        const path = `talks/${this.id}/changes?client=${device!.client}&seq=${flight.seq}&base=${sent.base}`;
        flight.answer = (await this.account.json<{ n: number }>('POST', path, sent.box)).n;
        return true;
      } catch (e) {
        if (e instanceof SyncError && e.status === 413) flight.answer = 'refused';
        if (!(e instanceof SyncError) || e.status !== 409) throw e;
        flight.answer = 'late';
        return false;
      }
    });
  }

  async receive(wait = 0): Promise<void> {
    const { device } = this;
    if (!device) return this.alone(() => this.load());
    const asked = this.version;
    const answered = device.flight?.answer ? device.flight : null;
    const { feed, changes, parts } = await this.feed(`wait=${wait}`);
    if (this.version !== asked) return;
    if (!feed.follows || parts.some((part) => this.differs(this.known.get(part.id), part, feed.past))) return this.alone(() => this.load());
    if (changes.length || device.flight?.answer) this.beforePatches();
    const patches = device.follow(changes, nOf(feed));
    if (answered && answered === device.flight) device.sendAgain();
    this.own = changes.filter(({ client }) => client === device.client).at(-1)?.n ?? this.own;
    const { upto, sum } = parts.find(({ id }) => id === feed.deck) ?? {};
    if (sum !== undefined) device.order.isDoubted ||= (device.order.sumAt(upto!) ?? sum) !== sum;
    for (const part of parts) this.take(part);
    this.arrived(feed, changes, patches);
    if (this.version !== asked || changes.length || parts.length || patches.length) this.onSave(changes);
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

  async fileOf(name: string, source: Source): Promise<string> {
    return this.fileIn(await this.key.partId(name), source);
  }

  async write(name: string, content: Bytes | Source | null, over?: string): Promise<void> {
    await this.put(name, content instanceof Uint8Array ? sourceOf(content) : content, '', {}, over);
  }

  async share(account: number, role: SyncRole, publicKey: string): Promise<void> {
    await this.account.request('PUT', `talks/${this.id}/people/${account}?role=${role}`, undefined, { [KEY]: toBase64Url(await this.key.wrapFor(publicKey)) });
  }

  async unshare(account: number): Promise<void> {
    await this.account.request('DELETE', `talks/${this.id}/people/${account}`);
  }

  async begin(deck = this.device!.order.text): Promise<void> {
    const id = await this.key.partId(DECK);
    const source = sourceOf(deckWith(this.device?.order.table() ?? [], deck));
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

  private sealed({ seq, base, patches }: Flight): Promise<Bytes> {
    const { client, order } = this.device!;
    const content: Content = { patches, sum: order.sumFor(base) };
    return this.key.seal(labelOf({ client, seq, base }), utf8(JSON.stringify(content)));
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
    if (device) this.beforePatches();
    const n = device?.order.n ?? 0;
    const known = changes.filter((change) => change.n <= n);
    next.follow(known, Math.max(next.n, Math.min(n, nOf(feed))));
    const isLost = feed.common !== n || (n >= feed.upto && next.text !== device?.order.text);
    const isOpen = !isLost && (device?.flight?.base ?? 0) >= feed.upto;
    const rest = changes.slice(known.length);
    if (isLost) next.follow(rest.splice(0), nOf(feed));
    this.own = 0;
    this.sizes = [];
    this.device ??= new Device(newClient(), next);
    const patches = device?.moveTo(next, isLost, isOpen) ?? [];
    const later = this.device.follow(rest, nOf(feed));
    next.isDoubted = false;
    this.arrived(feed, changes, compose(patches, later));
    const wrong = [...this.known.values()].filter((part) => this.differs(part, parts.get(part.id), feed.past));
    this.known = new Map([...parts, ...wrong.map((part): [string, KnownPart] => [part.id, part])]);
    this.onSave(changes, { n: feed.upto, text, applied });
    if (wrong.length) throw differs();
  }

  private arrived(feed: Feed, changes: Arrived[], patches: Patch[]): void {
    this.role = feed.role;
    this.past = feed.past;
    this.upto = feed.upto;
    this.sizes = [...this.sizes, ...changes].filter(({ n }) => n > feed.upto).map(({ n, size }) => ({ n, size }));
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

  private async put(name: string, source: Source | null, query = '', about: Partial<Head> = {}, over?: string): Promise<void> {
    const id = await this.key.partId(name);
    const was = over ?? this.known.get(id)?.version ?? '';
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

export function startAt(n: number, { start, changes }: Pick<SavedTalk, 'start' | 'changes'>): Start {
  const order = new Order(start.text, start.n, start.applied);
  order.follow(
    changes.filter((change) => change.n <= n),
    n,
  );
  return { n, text: order.text, applied: order.table() };
}

const sourceOf = (bytes: Bytes): Source => ({ size: bytes.length, read: async (start, end) => bytes.subarray(start, end) });

const newClient = (): string => toBase64Url(randomBytes(12));

const pieceAt = (source: Source, i: number): Promise<Bytes> => source.read(i * PIECE_BYTES, Math.min(source.size, (i + 1) * PIECE_BYTES));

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
