import type { Move } from '../references.ts';
import type { AppliedOp, OpAnswer, OpRequest, Patch, RefusalReason, Version } from './protocol.ts';
import { formatVersion, parseVersion } from './protocol.ts';
import { apply, applyEach, checksum, invert, shift, unsliced, valid } from './patch.ts';

type Entry = {
  op: AppliedOp;
  inverse: Patch[];
  lengthBefore: number;
  bytes: number;
};

export type Submission = { answer: OpAnswer; op?: AppliedOp };
type Kept = { answer: OpAnswer; base: Version; patches: string };
export type Observer = (op: AppliedOp, text: string) => void;

export type AppliedSeq = [client: string, seq: number, v?: Version];

export type DeckMax = { characters: number; parts: Record<string, number> };

export type AuthorityOptions = {
  epoch?: string;
  deckMax?: DeckMax;
  maxOps?: number;
  maxBytes?: number;
  now?: () => number;
  applied?: AppliedSeq[];
  knows?: (v: Version) => boolean;
};

const ANSWERS_PER_CLIENT = 32;
const CLIENTS = 1024;
const DECK_MAX: DeckMax = { characters: 64 * 1024 * 1024, parts: {} };

function countOf(text: string, part: string): number {
  let n = 0;
  for (let i = text.indexOf(part); i >= 0; i = text.indexOf(part, i + part.length)) n++;
  return n;
}

const randomEpoch = () => {
  const bytes = new Uint8Array(6);
  globalThis.crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

export class Authority {
  readonly epoch: string;
  text: string;
  n = 0;
  private log: Entry[] = [];
  private logBytes = 0;
  private readonly maxOps: number;
  private readonly maxBytes: number;
  private readonly now: () => number;
  private readonly deckMax: DeckMax;
  private answers = new Map<string, Map<number, Kept>>();
  private observers = new Set<Observer>();
  private seqOf = new Map<string, number>();
  private kept: Map<string, { seq: number; v?: Version }>;
  private readonly knows: (v: Version) => boolean;
  private unwritten = new Map<string, { seq: number; n: number }>();

  constructor(text: string, options: AuthorityOptions = {}) {
    this.text = text;
    this.epoch = options.epoch ?? randomEpoch();
    this.maxOps = options.maxOps ?? 1000;
    this.maxBytes = options.maxBytes ?? 32 * 1024 * 1024;
    this.now = options.now ?? Date.now;
    this.deckMax = options.deckMax ?? DECK_MAX;
    this.knows = options.knows ?? (() => true);
    this.kept = new Map((options.applied ?? []).map(([client, seq, v]) => [client, { seq, v }]));
    while (this.kept.size > CLIENTS) this.kept.delete(this.kept.keys().next().value!);
  }

  get version(): Version {
    return formatVersion(this.epoch, this.n);
  }

  get oldest(): number {
    return this.n - this.log.length;
  }

  reach(v: Version): number | null {
    const at = parseVersion(v);
    return at && at.epoch === this.epoch && at.n >= this.oldest && at.n <= this.n ? at.n : null;
  }

  since(v: Version): AppliedOp[] | null {
    const n = this.reach(v);
    return n === null ? null : this.log.slice(this.log.length - (this.n - n)).map((e) => e.op);
  }

  textAt(n: number): string | null {
    if (n === this.n) return this.text;
    if (!Number.isInteger(n) || n < this.oldest || n > this.n) return null;
    const inverses: Patch[][] = [];
    for (let i = this.log.length - 1; i >= this.log.length - (this.n - n); i--) inverses.push(this.log[i].inverse);
    return applyEach(this.text, inverses);
  }

  applied(client: string): number | undefined {
    const unwritten = this.unwritten.get(client), kept = this.kept.get(client);
    return unwritten?.seq ?? (kept?.v === undefined || this.knows(kept.v) ? kept?.seq : undefined);
  }

  missing(client: string): { seq: number; v: Version } | null {
    const { seq, v } = this.kept.get(client) ?? {};
    return seq === undefined || v === undefined || this.knows(v) ? null : { seq, v };
  }

  restored(client: string): void {
    const kept = this.kept.get(client);
    if (kept) kept.v = this.version;
  }

  written(n: number): boolean {
    let changed = false;
    for (const [client, last] of this.unwritten) {
      if (last.n > n) continue;
      this.unwritten.delete(client);
      this.kept.delete(client);
      this.kept.set(client, { seq: last.seq, v: formatVersion(this.epoch, last.n) });
      changed = true;
    }
    while (this.kept.size > CLIENTS) this.kept.delete(this.kept.keys().next().value!);
    return changed;
  }

  table(): AppliedSeq[] {
    return [...this.kept].map(([client, { seq, v }]) => (v === undefined ? [client, seq] : [client, seq, v]));
  }

  observe(fn: Observer): () => void {
    this.observers.add(fn);
    return () => this.observers.delete(fn);
  }

  submit(request: OpRequest, author: string, moves?: Move[]): Submission {
    const { client, seq } = request ?? ({} as OpRequest);
    if (typeof client !== 'string' || !Number.isSafeInteger(seq) || seq < 1) return { answer: this.refuse('invalid') };
    if (!parseVersion(request.base)) return { answer: this.refuse('stale') };
    const patches = checksum(JSON.stringify(request.patches) ?? '');
    const earlier = this.answers.get(client)?.get(seq);
    if (earlier) return { answer: earlier.base === request.base && earlier.patches === patches ? earlier.answer : this.refuse('invalid') };
    const known = this.answers.get(client);
    if (known && known.size >= ANSWERS_PER_CLIENT && seq < Math.min(...known.keys())) return { answer: this.refuse('stale') };
    const submission = this.order(request);
    let answers = this.answers.get(client);
    if (!answers) {
      this.answers.set(client, (answers = new Map()));
      if (this.answers.size > CLIENTS) this.answers.delete(this.answers.keys().next().value!);
    }
    answers.set(seq, { answer: submission.answer, base: request.base, patches });
    if (answers.size > ANSWERS_PER_CLIENT) answers.delete(Math.min(...answers.keys()));
    if (submission.op) {
      submission.op.author = author;
      if (moves) submission.op.moves = moves;
      this.notify(submission.op);
    }
    return submission;
  }

  enter(patches: Patch[], author: string): Submission {
    const seq = (this.seqOf.get(author) ?? 0) + 1;
    this.seqOf.set(author, seq);
    return this.submit({ client: author, seq, base: this.version, patches }, author);
  }

  reset(text: string, n: number): void {
    this.text = text;
    this.n = n;
    this.log = [];
    this.logBytes = 0;
  }

  private refuse(reason: RefusalReason): OpAnswer {
    return { ok: false, reason, v: this.version };
  }

  private tooLarge(next: string): boolean {
    const { characters, parts } = this.deckMax;
    const over = (most: number, sizeOf: (text: string) => number) => sizeOf(next) > most && sizeOf(next) > sizeOf(this.text);
    return over(characters, (text) => text.length) || Object.entries(parts).some(([part, most]) => over(most, (text) => countOf(text, part)));
  }

  private order(request: OpRequest): Submission {
    const at = parseVersion(request.base);
    if (!at || at.epoch !== this.epoch || at.n < this.oldest) return { answer: this.refuse('stale') };
    if (at.n > this.n) return { answer: this.refuse('invalid') };
    const first = this.log.length - (this.n - at.n);
    const length = at.n === this.n ? this.text.length : this.log[first].lengthBefore;
    if (!valid(request.patches, length)) return { answer: this.refuse('invalid') };
    let patches: Patch[] | null = request.patches.map((p) => ({ start: p.start, end: p.end, text: unsliced(p.text) }));
    for (let i = first; i < this.log.length && patches; i++) patches = shift(patches, this.log[i].op.patches, true);
    if (!patches) return { answer: this.refuse('conflict') };
    if (!valid(patches, this.text.length, this.text)) return { answer: this.refuse('invalid') };
    patches = patches.filter((p) => p.start !== p.end || p.text !== '');
    const next = apply(this.text, patches);
    if (this.tooLarge(next)) return { answer: this.refuse('invalid') };
    const inverse = invert(this.text, patches);
    const lengthBefore = this.text.length;
    this.text = next;
    this.n += 1;
    const op: AppliedOp = { v: this.version, client: request.client, seq: request.seq, author: '', time: this.now(), patches, sum: checksum(this.text) };
    const bytes = 64 + patches.reduce((s, p) => s + p.text.length, 0) + inverse.reduce((s, p) => s + p.text.length, 0);
    this.log.push({ op, inverse, lengthBefore, bytes });
    this.unwritten.delete(request.client);
    this.unwritten.set(request.client, { seq: request.seq, n: this.n });
    if (this.unwritten.size > CLIENTS) this.unwritten.delete(this.unwritten.keys().next().value!);
    this.logBytes += bytes;
    while (this.log.length > 1 && (this.log.length > this.maxOps || this.logBytes > this.maxBytes)) this.logBytes -= this.log.shift()!.bytes;
    return { answer: { ok: true, v: this.version }, op };
  }

  private notify(op: AppliedOp): void {
    for (const fn of this.observers) fn(op, this.text);
  }
}
