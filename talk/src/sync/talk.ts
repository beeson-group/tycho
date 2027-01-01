import { Authority } from '../session/authority.ts';
import { apply, checksum, diff, firstOf, mergeTexts, valid, type Patch } from '../session/patch.ts';
import { canEdit, formatVersion, parseVersion, type AppliedOp, type OpAnswer, type OpRequest, type Version } from '../session/protocol.ts';
import { Replica, type Flight } from '../session/replica.ts';
import { byWord, carried, nearOf, placeExact, placeNear, without, type Cut, type Id, type Part as Placed, type Split } from './place.ts';
import {
  BOX_MAX,
  HEAD,
  KEY,
  knows,
  NEWER_FORMAT,
  pastUntil,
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
const WAITS = 2 * RELOAD_AFTER;
const RESTORES_MAX = 10;
export const PIECE_BYTES = BOX_MAX - SEAL_BYTES;
const CHANGE_LETTERS = BOX_MAX / 8;

export type Applied = [client: string, seq: number, ...apart: number[]][];
type Content = { sum: string; patches: Patch[]; near?: string[]; after?: number; restores?: Applied; of?: Id[] };
export type Change = Omit<SealedChange, 'box'> & { size: number; content: Content | null };
type Sent = { client: string; seq: number; base: number; content: Content };
type Sending = { client: string; seq: number; after: number; isBack: boolean; from: number; change: Sent | null; stored: boolean };
type Step = { n: number; ids: Applied; of?: Id[] };
export type Start = { n: number; text: string; applied: Applied; waiting: Change[] };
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

  async setDeleted(id: string, deleted: boolean): Promise<number | null> {
    return (await this.json<Pick<TalkInfo, 'deletedAt'>>(deleted ? 'PUT' : 'DELETE', `talks/${id}/deleted`)).deletedAt;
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
  private asked = 0;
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
    this.order = new Order(start.text, start.n, start.applied, start.waiting);
    this.order.follow(changes, state.n, () => {});
    this.order.unsaved(start.n);
    this.replica = new Replica(this.client, this.order.text, this.order.version, state.flight?.seq, state.flight);
    this.sending = state.sending;
    this.doubted = state.doubted;
    this.known = new Map(state.parts.map((part) => [part.id, part]));
    this.role = state.role;
    this.past = state.past;
    this.upto = state.upto;
    this.sizes = changes.filter(({ n }) => n > state.upto).map(({ n, size }) => ({ n, size }));
  }

  unsaved(): Unsaved {
    const { order, upto, role, past, doubted, sending } = this;
    const state = { n: order.n, upto, role, past, parts: [...this.known.values()], doubted, flight: this.replica!.sent, sending };
    return { ...order.unsaved(upto), state };
  }

  get text(): string {
    return this.replica!.mine;
  }

  get confirmed(): Start {
    const { text, applied, waiting } = this.order;
    return { n: 0, text, applied: applied.list(), waiting };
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
        const request = this.replica!.outgoing(undefined, (patches, base) => firstOf(byWord(base, patches), CHANGE_LETTERS));
        if (!request) return false;
        const { client, seq } = request;
        this.sending = { client, seq, after: this.order.applied.last(client), isBack: false, from: 0, change: null, stored: false };
      }
      const { sending } = this;
      if (sending.stored || this.order.n < sending.from) return false;
      if (!sending.change && !this.replica!.flying) {
        this.refused(sending.seq, { ok: false, reason: 'conflict', v: this.order.version });
        return false;
      }
      if (!sending.change) {
        sending.change = this.changeOf(sending);
        this.onChange?.();
      }
      const { change } = sending;
      try {
        const box = await this.sealedChange(change);
        await this.post(change, formatVersion(parseVersion(this.version)!.epoch, change.base), box, sending.isBack ? '&newest' : '');
        return (sending.stored = true);
      } catch (e) {
        if (!(e instanceof SyncError) || e.status !== 409) throw e;
        if (e.code === 'removed') await this.load();
        else if (e.code !== 'stale' || this.sending !== sending) return false;
        else if (this.replica!.flying) Object.assign(sending, { from: e.n, change: null });
        else this.refused(sending.seq, { ok: false, reason: 'conflict', v: formatVersion(EPOCH, e.n) });
        return false;
      }
    });
  }

  async receive(wait = 0): Promise<void> {
    const { replica, sending } = this;
    if (!replica) return this.alone(() => this.load());
    const asked = this.version;
    const wasStored = sending?.stored;
    const { feed, changes, parts } = await this.feed(`wait=${wait}`);
    if (this.version !== asked) return;
    if (!feed.follows || parts.some((part) => this.differs(this.known.get(part.id), part, feed.past))) return this.alone(() => this.load());
    let isRestored = false;
    this.order.follow(
      changes,
      nOf(feed),
      (op, ids) => {
        if (op.client === this.client) this.own = this.order.n;
        else isRestored ||= this.sending !== null && new Table(ids).has(this.client, this.sending.seq);
        if (!isRestored) replica.receive(op);
      },
      (change, answer) => {
        if (change.client === this.client) this.refused(change.seq, answer);
      },
      () => (this.doubted = true),
    );
    if (isRestored || replica.needsResync) this.follow(this.order);
    if (!replica.inFlight) this.sending = null;
    else if (wasStored && this.sending === sending && !feed.more) sending!.stored = false;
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

  private sealedChange(change: Sent): Promise<Bytes> {
    return this.key.seal(labelOf(change), utf8(JSON.stringify(change.content)));
  }

  private post({ client, seq }: Sent, base: Version, box: Bytes, query = ''): Promise<Response> {
    return this.account.request('POST', `talks/${this.id}/changes?client=${client}&seq=${seq}&base=${base}${query}`, box);
  }

  private refused(seq: number, answer: OpAnswer): void {
    const replica = this.replica!;
    replica.answer({ client: this.client, seq, base: formatVersion(EPOCH, -1), patches: [] }, answer);
    this.sending = null;
  }

  private follow(order: Order, isRefused = false): void {
    const isThere = this.sending !== null && order.applied.has(this.client, this.sending.seq);
    this.replica!.moveTo(order.text, order.version, isThere ? 'there' : isRefused ? 'not' : 'again', carried);
    const isBack = this.sending !== null && order.waits(this.client, this.sending.seq);
    this.sending = this.replica!.inFlight ? { ...this.sending!, isBack, from: 0, change: null, stored: false } : null;
  }

  private changeOf({ client, seq, after, isBack }: Sending): Sent {
    const { base: text, flying } = this.replica!;
    if (isBack)
      return this.restoring(
        flying!.map((patch) => ({ ...patch, of: [client, seq] })),
        [[client, 0, seq]],
        this.order,
      );
    const { n } = this.order;
    const content = { sum: this.order.sumAt(n)!, patches: flying!, near: nearOf(text, flying!), after };
    return { client, seq, base: n, content };
  }

  private restoring(parts: Placed[], restores: Applied, over: Order): Sent {
    const patches = parts.map(({ start, end, text }) => ({ start, end, text }));
    const of = parts.map((part) => part.of!);
    const content = { sum: over.sumAt(over.n)!, patches, near: nearOf(over.text, patches), restores, ...(of.every(Boolean) && { of }) };
    return { client: toBase64Url(randomBytes(12)), seq: 1, base: over.n, content };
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
    let common = feed.upto === feed.common ? text : null;
    const later: { patches: Patch[]; ids: Applied }[] = [];
    const refused: Applied = [];
    next.follow(
      changes,
      nOf(feed),
      ({ patches }, ids) => {
        if (common !== null) later.push({ patches, ids });
        else if (next.n === feed.common) common = next.text;
      },
      ({ client, seq }) => refused.push([client, 0, seq]),
    );
    const isOwn = ([client]: Applied[number]) => client === this.client;
    if (!this.replica) this.replica = new Replica(this.client, next.text, next.version);
    else {
      const { order } = this;
      const known = feed.common === order.n ? null : feed.common;
      const unknown = known === null && next.applied.size >= CLIENTS ? Infinity : 0;
      const there = new Table(next.applied.list());
      there.reach(refused.filter((id) => !isOwn(id)));
      const lacking = order.applied.lackedBy(there, unknown);
      if (canEdit(feed.role) && lacking.length) {
        if (restored === RESTORES_MAX) throw differs();
        const cuts = later.map(({ patches, ids }) => patches.map((patch) => ({ ...patch, isOut: order.applied.lacks(ids) })));
        const own = order.without(there, unknown, known);
        const theirs = own || common === null ? null : without(common, cuts);
        if (!own && !theirs) throw new SyncError(0, 'apart', 'the server has an older copy of this talk, and the text that both have in common is not known');
        const missing = own
          ? carried(own.shared, next.text, own.patches)
          : carried(theirs!.shared, next.text, diff(theirs!.shared, order.text), theirs!.patches);
        await this.restore(missing, lacking, next, feed.past.at(-1)!, deck.version);
        return this.load(restored + 1);
      }
      this.follow(next, new Table(refused.filter(isOwn)).has(this.client, this.sending?.seq ?? 0));
    }
    this.doubted = false;
    this.order = next;
    this.own = 0;
    this.sizes = [];
    this.arrived(feed, changes);
    const wrong = [...this.known.values()].filter((part) => this.differs(part, parts.get(part.id), feed.past));
    this.known = new Map([...parts, ...wrong.map((part): [string, KnownPart] => [part.id, part])]);
    this.onChange?.();
    if (wrong.length) throw differs();
  }

  private async restore(parts: Placed[], restores: Applied, over: Order, version: Version, was: string): Promise<void> {
    const change = this.restoring(parts, restores, over);
    const box = await this.sealedChange(change);
    try {
      if (box.length <= BOX_MAX) await this.post(change, version, box, '&newest');
      else {
        over.applied.reach(restores);
        await this.rewrite(over.applied.list(), apply(over.text, parts), version, was);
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
    const { order } = this;
    const waits = order.waiting.length > 0 && canEdit(this.role);
    if (waits !== this.asked > 0) {
      this.asked = waits ? Date.now() : 0;
      if (waits) return this.restore([], [], order, this.version, '');
    }
    if (waits && Date.now() - this.asked < WAITS) return;
    const size = this.sizes.reduce((sum, one) => sum + one.size, 0);
    const long = this.own === order.n && (order.n - this.upto >= this.foldAfter || size >= FOLD_BYTES);
    const repairs = (waits || order.placed > this.upto) && canEdit(this.role) && Date.now() - this.repaired >= RELOAD_AFTER;
    if (!long && !repairs) return;
    this.own = 0;
    if (repairs) this.repaired = Date.now();
    const { applied, text } = order.whole();
    try {
      await this.rewrite(applied, text, this.version);
    } catch (e) {
      if (!(e instanceof SyncError)) throw e;
    }
  }
}

class Table {
  private readonly seqs: Map<string, number[]>;

  constructor(ids: Applied) {
    this.seqs = new Map(ids.map(([client, ...seqs]) => [client, seqs]));
  }

  get size(): number {
    return this.seqs.size;
  }

  list(): Applied {
    return [...this.seqs].map(([client, [seq, ...apart]]) => [client, seq, ...apart]);
  }

  last(client: string): number {
    return this.seqs.get(client)?.[0] ?? 0;
  }

  has(client: string, seq: number, unknown = 0): boolean {
    const [last, ...apart] = this.seqs.get(client) ?? [unknown];
    return seq <= last || apart.includes(seq);
  }

  lacks(ids: Applied, unknown = 0): boolean {
    return ids.some(([client, seq, ...apart]) => (this.seqs.get(client)?.[0] ?? unknown) < seq || apart.some((one) => !this.has(client, one, unknown)));
  }

  leftIn(content: Content): Content {
    const { patches, near, of } = content;
    if (!of) return content;
    const left = of.map(([client, seq]) => !this.has(client, seq));
    const isLeft = (_: unknown, i: number) => left[i];
    return { ...content, patches: patches.filter(isLeft), near: near?.filter(isLeft), of: of.filter(isLeft) };
  }

  lackedBy(other: Table, unknown: number): Applied {
    return this.list().flatMap(([client, last, ...apart]): Applied => {
      const known = other.seqs.get(client)?.[0] ?? unknown;
      if (!known && !other.seqs.has(client)) return [[client, last, ...apart]];
      const seqs = [...Array.from({ length: Math.max(0, last - known) }, (_, i) => known + i + 1), ...apart].filter((seq) => !other.has(client, seq, unknown));
      return seqs.length ? [[client, 0, ...seqs]] : [];
    });
  }

  reach(ids: Applied): void {
    for (const [client, seq, ...apart] of ids) {
      const [last, ...known] = this.seqs.get(client) ?? [0];
      const all = new Set([...known, ...apart]);
      let most = Math.max(seq, last);
      while (all.has(most + 1)) most++;
      this.seqs.delete(client);
      this.seqs.set(client, [most, ...[...all].filter((one) => one > most)]);
    }
    for (const client of [...this.seqs.keys()].slice(0, -CLIENTS)) this.seqs.delete(client);
  }
}

export class Order {
  readonly applied: Table;
  placed = 0;
  waiting: Change[];
  private start: Start | null;
  private from: number;
  private readonly first: Table;
  private followed: Omit<Step, 'of'>[] = [];
  private changes: Change[] = [];
  private readonly before: Table;
  private readonly authority: Authority;
  private readonly sums: Map<number, string>;
  private steps: Step[] = [];

  constructor(text: string, n: number, applied: Applied, waiting: Change[] = []) {
    this.start = { n, text, applied, waiting };
    this.from = n;
    this.waiting = [...waiting];
    this.applied = new Table(applied);
    this.first = new Table(applied);
    this.before = new Table(applied);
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

  unsaved(upto: number): Omit<Unsaved, 'state'> {
    const again = this.start !== null;
    const start = this.start ?? this.startAt(upto);
    this.from = start?.n ?? this.from;
    this.start = null;
    const changes = this.changes.filter(({ n }) => n > this.from);
    this.changes = [];
    return { start, again, changes };
  }

  private startAt(n: number): Start | null {
    const text = n > this.from ? this.authority.textAt(n) : null;
    if (text === null) return null;
    for (const one of this.followed) if (one.n <= n) this.first.reach(one.ids);
    this.followed = this.followed.filter((one) => one.n > n);
    return { n, text, applied: this.first.list(), waiting: this.waiting.filter((one) => one.n <= n) };
  }

  sumAt(n: number): string | undefined {
    return this.sums.get(n);
  }

  follow(
    changes: Change[],
    to: number,
    applied: (op: AppliedOp, ids: Applied) => void,
    refused: (change: Change, answer: OpAnswer) => void = () => {},
    differs: () => void = () => {},
  ): void {
    for (const change of changes) {
      const { n, client, seq, base, content, account } = change;
      this.fill(n - 1, applied);
      this.changes.push(change);
      const same = !content || content.sum === this.sumAt(base);
      if (!same) differs();
      const isKnown = this.knows(change);
      const left = same || isKnown ? content : this.applied.leftIn(content);
      const patches = same || isKnown ? content?.patches : placeExact(this.text, left!.patches, left!.near);
      if (isKnown || patches === null) {
        if (!isKnown) this.waiting.push(change);
        this.fill(n, applied);
        continue;
      }
      const request = { client, seq, base: same ? formatVersion(EPOCH, base) : this.version, patches: patches as Patch[] };
      const { op, answer } = this.authority.submit(request, String(account));
      if (op) {
        if (!same && op.patches.length) this.placed = this.n;
        const ids = content?.restores?.filter((id) => this.applied.lacks([id])) ?? [[client, 0, seq]];
        const isNext = !content?.restores && (same || this.applied.last(client) >= (content.after ?? 0));
        const reached: Applied = isNext ? [[client, seq]] : ids;
        this.applied.reach(reached);
        this.followed.push({ n, ids: reached });
        this.steps.push({ n: this.n, ids, of: left?.of?.length === op.patches.length ? left.of : undefined });
        this.waiting = this.waiting.filter((one) => !this.knows(one));
        this.follows(op, applied, ids);
      } else {
        this.fill(n, applied);
        refused(change, { ...answer, v: this.version });
      }
    }
    this.fill(to, applied);
  }

  waits(client: string, seq: number): boolean {
    return this.waiting.some((change) => change.client === client && change.seq === seq);
  }

  whole(): { applied: Applied; text: string } {
    const applied = new Table(this.applied.list());
    let { text } = this;
    for (const change of this.waiting) {
      const { patches, near, restores = [[change.client, 0, change.seq]] as Applied } = applied.leftIn(change.content!);
      if (!applied.lacks(restores)) continue;
      text = apply(text, placeNear(text, patches, near));
      applied.reach(restores);
    }
    return { applied: applied.list(), text };
  }

  without(other: Table, unknown: number, known: number | null): Split | null {
    const { oldest } = this.authority;
    if (known === null ? other.lacks(this.before.list(), unknown) : known < oldest) return null;
    const from = Math.max(oldest, known ?? 0);
    const steps = new Map(this.steps.map((step) => [step.n, step]));
    const changes = this.authority.since(formatVersion(EPOCH, from))!.map(({ patches }, i) => {
      const { ids = [], of } = steps.get(from + i + 1) ?? {};
      const [[client, , seq] = ['']] = ids;
      const isOne = ids.length === 1 && ids[0].length === 3;
      return patches.map((patch, k): Patch & Cut => {
        const one = of?.[k] ?? (isOne ? ([client, seq] as Id) : undefined);
        return { ...patch, of: one, isOut: one ? !other.has(...one, unknown) : other.lacks(ids, unknown) };
      });
    });
    return without(this.authority.textAt(from)!, changes);
  }

  private knows({ client, seq, content }: Change): boolean {
    return content?.restores?.length ? !this.applied.lacks(content.restores) : this.applied.has(client, seq);
  }

  private fill(to: number, applied: (op: AppliedOp, ids: Applied) => void): void {
    while (this.n < to) this.follows(this.authority.enter([], '').op!, applied, []);
  }

  private follows(op: AppliedOp, applied: (op: AppliedOp, ids: Applied) => void, ids: Applied): void {
    while (this.steps[0]?.n <= this.authority.oldest) this.before.reach(this.steps.shift()!.ids);
    this.sums.set(this.n, op.sum);
    this.sums.delete(this.n - WINDOW - 1);
    applied(op, ids);
  }
}

const sourceOf = (bytes: Bytes): Source => ({ size: bytes.length, read: async (start, end) => bytes.subarray(start, end) });

const countOf = (size: number): number => Math.max(1, Math.ceil(size / PIECE_BYTES));

const pieceAt = (source: Source, i: number): Promise<Bytes> => source.read(i * PIECE_BYTES, Math.min(source.size, (i + 1) * PIECE_BYTES));

const isTable = (table: unknown): table is Applied =>
  Array.isArray(table) &&
  table.every((one) => Array.isArray(one) && one.length > 1 && one.every((id, i) => (i ? Number.isSafeInteger(id) : typeof id === 'string')));

const isContent = (content: Content | null): boolean =>
  typeof content?.sum === 'string' &&
  valid(content.patches, Infinity) &&
  (content.near === undefined || (Array.isArray(content.near) && content.near.every((words) => typeof words === 'string'))) &&
  (content.after === undefined || Number.isSafeInteger(content.after)) &&
  (content.restores === undefined || isTable(content.restores)) &&
  (content.of === undefined || (isTable(content.of) && content.of.every((id) => id.length === 2)));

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
