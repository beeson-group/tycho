import { randomBytes } from 'node:crypto';
import { mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { checkAnchors, checkOf, moveAnchors, slideAnchorAt, startTagAt, type Anchored, type Check, type Kept, type Moved } from '../session/anchor.ts';
import type { Authority } from '../session/authority.ts';
import { apply, checksum, unsliced, type Patch } from '../session/patch.ts';
import {
  COMMENT_MAX,
  formatVersion,
  isPersonId,
  MENTION,
  REPLIES_MAX,
  THREADS_MAX,
  type Anchor,
  type AppliedOp,
  type Comment,
  type CommentReply,
  type CommentsAnswer,
  type CommentsEvent,
} from '../session/protocol.ts';
import { slidesOf, type Slide } from '../session/slides.ts';
import { mergeOthers, mergeThreads, wordsOf } from '../session/threads.ts';
import { readOwnFile, renameRetriedSync, setAsideSync } from './disk.ts';
import { RELAY_BODY } from './relay.ts';

export type CommentsOptions = {
  now?: () => number;
  log?: (message: string) => void;
  every?: number;
  maxBytes?: number;
  maxThreads?: number;
};

export type Failure = { status: number; error: string };
export type SharedComments = { sum: string; comments: unknown[] };
type Other = { id: string };

const MENTIONS_MAX = 50;
const LOG_MAX = 4000;

export const isCommentId = (id: unknown): id is string => typeof id === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(id);
const newId = () => randomBytes(9).toString('base64url');
const isPageId = (id: unknown): id is string => typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id);
const fail = (status: number, error: string): Failure => ({ status, error });
export const isFailure = (x: unknown): x is Failure => !!x && typeof (x as Failure).error === 'string' && typeof (x as Failure).status === 'number';
const isNumber = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const isInt = (x: unknown): x is number => Number.isSafeInteger(x) && (x as number) >= 0;
const bytesOf = (x: unknown) => Buffer.byteLength(JSON.stringify(x));
const headBytes = (t: Comment) => bytesOf({ ...t, replies: [] }) + 1;
const replyBytes = (r: CommentReply) => bytesOf(r) + 1;
const othersBytes = (others: Other[]) => others.reduce((n, other) => n + bytesOf(other) + 1, 0);
const tooLarge = () => fail(413, 'the comments of the deck are too large');
const copyKept = (k: Kept): Kept => (typeof k === 'string' ? unsliced(k) : { tag: unsliced(k.tag), sum: k.sum });
const copyRemoved = (r: NonNullable<Anchored['removed']>) => (r.slide === undefined ? { text: r.text && copyKept(r.text) } : { text: r.text && copyKept(r.text), slide: copyKept(r.slide) });
const NOT_SAVED = 'The host could not save the comment';
const readOnly = () => fail(503, 'the comments could not be read at the start, hence they are read only until the edit command is started again');

function cleanText(raw: unknown): string | Failure {
  if (typeof raw !== 'string' || !raw.trim()) return fail(400, 'the text is empty');
  if (Array.from(raw).length > COMMENT_MAX) return fail(413, `the text is longer than ${COMMENT_MAX} characters`);
  return raw;
}

const mentionsIn = (text: string) => new Set([...text.matchAll(MENTION)].map((m) => m[1]));

function withMentions(raw: unknown): string | Failure {
  const text = cleanText(raw);
  if (isFailure(text)) return text;
  return mentionsIn(text).size > MENTIONS_MAX ? fail(413, `the comment has more than ${MENTIONS_MAX} mentions`) : text;
}

function mentionsOf(t: Comment): string[] {
  const all = new Set<string>();
  for (const text of [t.text, ...t.replies.map((r) => r.text)]) for (const m of mentionsIn(text)) all.add(m);
  return [...all];
}

const isAnchor = (a: unknown): a is Anchor =>
  !!a && isInt((a as Anchor).start) && isInt((a as Anchor).end) && (a as Anchor).start < (a as Anchor).end && typeof (a as Anchor).tag === 'string' && (a as Anchor).tag.length > 0;

const isCheck = (c: unknown): c is Check => !!c && typeof c === 'object' && typeof (c as Check).tag === 'string' && (c as Check).tag.length > 0 && typeof (c as Check).sum === 'string' && /^[0-9a-f]{1,8}-[0-9a-f]{8}$/.test((c as Check).sum);
const readCheck = (t: unknown): Check | null => {
  const c = (t as { check?: Check }).check;
  return isCheck(c) ? { tag: c.tag, sum: c.sum } : null;
};
const isKept = (k: unknown): k is Kept => typeof k === 'string' || isCheck(k);

const isReply = (r: unknown): r is CommentReply =>
  !!r && isCommentId((r as CommentReply).id) && isPersonId((r as CommentReply).author) && isNumber((r as CommentReply).time) && typeof (r as CommentReply).text === 'string' && ((r as CommentReply).edited === undefined || isNumber((r as CommentReply).edited));

function readThread(t: unknown): Comment | null {
  if (!t || typeof t !== 'object') return null;
  const c = t as Comment;
  if (!isCommentId(c.id) || !isPersonId(c.author) || !isNumber(c.time) || typeof c.text !== 'string') return null;
  if (!(c.anchor === null || isAnchor(c.anchor)) || !(c.slide === null || isAnchor(c.slide))) return null;
  if (!Array.isArray(c.replies) || c.replies.length > REPLIES_MAX || !c.replies.every(isReply)) return null;
  if (!Array.isArray(c.mentions) || !c.mentions.every(isPersonId)) return null;
  if (c.edited !== undefined && !isNumber(c.edited)) return null;
  if (c.resolved !== undefined && !(c.resolved && isPersonId(c.resolved.by) && isNumber(c.resolved.time))) return null;
  if (c.removed !== undefined && !(c.removed && (c.removed.text === null || isKept(c.removed.text)) && (c.removed.slide === undefined || isKept(c.removed.slide)))) return null;
  const { check: _, ...known } = c as Comment & { check?: unknown };
  const out: Comment = { ...known, replies: c.replies.map((r) => ({ ...r })), mentions: mentionsOf(c) };
  if (c.removed) out.removed = copyRemoved(c.removed);
  return out;
}

const threadsIn = (comments: unknown[]): Comment[] => comments.map(readThread).filter((t) => t !== null);
const isOther = (t: unknown): t is Other => !!t && isCommentId((t as Other).id) && !readThread(t);
const moreIn = ({ sum: _, comments: __, seen: ___, read: ____, ...more }: Record<string, unknown>) => more;

export class Comments {
  v = 0;
  private readonly file: string;
  private readonly authority: Authority;
  private readonly now: () => number;
  private readonly log: (message: string) => void;
  private readonly every: number;
  private readonly maxBytes: number;
  private readonly maxThreads: number;
  private threads = new Map<string, Comment>();
  private others: Other[] = [];
  private more: Record<string, unknown> = {};
  private seenBy = new Map<string, number>();
  private bytes = 0;
  private heads = new Map<string, number>();
  private checks = new Map<string, Check>();
  private locked = false;
  private readBy = new Map<string, Map<string, number>>();
  reads = 0;
  private readsBy = new Map<string, number>();
  private text: string;
  private sum: string;
  private slides: Slide[] | null = null;
  private changes: { v: number; id: string; gone: boolean }[] = [];
  private logStart = 0;
  private listeners = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private writing: Promise<void> | null = null;
  private lastWrite = 0;
  private writesNow = 0;
  private edits = 0;
  private saved = 0;
  private savedSum = '';
  private stopped = false;
  private failing = false;

  constructor(dir: string, authority: Authority, found: { before: string; patches: Patch[] } | null, options: CommentsOptions = {}) {
    this.file = join(dir, 'comments.json');
    this.authority = authority;
    this.now = options.now ?? Date.now;
    this.log = options.log ?? (() => {});
    this.every = options.every ?? 1000;
    this.maxBytes = options.maxBytes ?? RELAY_BODY / 2;
    this.maxThreads = options.maxThreads ?? THREADS_MAX;
    this.text = authority.text;
    this.sum = checksum(this.text);
    try {
      mkdirSync(dir, { recursive: true });
    } catch {}
    const saved = this.load();
    this.savedSum = saved?.sum ?? this.sum;
    if (saved) this.place(saved.sum, found);
    authority.observe((op, text) => this.operation(op, text));
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  list(person: string): CommentsAnswer {
    return { v: this.v, at: this.authority.version, comments: [...this.threads.values()], ...this.times(person) };
  }

  times(person: string): { seen: number; read: Record<string, number> } {
    return { seen: this.seenBy.get(person) ?? 0, read: Object.fromEntries(this.readBy.get(person) ?? []) };
  }

  readsOf(person: string): number {
    return this.readsBy.get(person) ?? 0;
  }

  since(seen: number): CommentsEvent {
    if (seen < this.logStart) return { v: this.v, changed: null, removed: null };
    const changed = new Set<string>();
    const removed = new Set<string>();
    for (let k = this.changes.length - 1; k >= 0 && this.changes[k].v > seen; k--) {
      const { id, gone } = this.changes[k];
      if (changed.has(id) || removed.has(id)) continue;
      if (gone || !this.threads.has(id)) removed.add(id);
      else changed.add(id);
    }
    return { v: this.v, changed: [...this.threads.values()].filter((t) => changed.has(t.id)), removed: [...removed] };
  }

  add(person: string, body: Record<string, unknown>): Comment | Failure {
    if (body.id !== undefined && !isPageId(body.id)) return fail(400, 'id must be made by crypto.randomUUID()');
    const held = body.id === undefined ? undefined : this.threads.get(body.id);
    if (held) return held.author === person ? held : fail(409, 'the id is taken');
    const text = withMentions(body.text);
    if (isFailure(text)) return text;
    if (this.locked) return readOnly();
    if (this.threads.size + this.others.length >= this.maxThreads) return fail(409, `a deck has at most ${this.maxThreads} threads`);
    if (this.bytes + bytesOf(text) > this.maxBytes) return tooLarge();
    const n = typeof body.base === 'string' ? this.authority.reach(body.base) : null;
    if (n === null) return fail(409, 'base is not in the log, read the deck again');
    const at = this.anchorsAt(n, body.anchor, body.slide);
    if (isFailure(at)) return at;
    const item = this.toCurrent(n, at);
    const thread: Comment = { id: (body.id as string | undefined) ?? newId(), anchor: item.anchor, slide: item.slide, author: person, time: this.now(), text, replies: [], mentions: [...mentionsIn(text)] };
    if (item.removed) thread.removed = copyRemoved(item.removed);
    if (thread.removed?.text && this.bytes + headBytes(thread) > this.maxBytes) thread.removed = { text: null };
    const head = headBytes(thread);
    if (this.bytes + head > this.maxBytes) return tooLarge();
    this.threads.set(thread.id, thread);
    this.heads.set(thread.id, head);
    this.bytes += head;
    const undo = () => {
      this.threads.delete(thread.id);
      this.heads.delete(thread.id);
      this.checks.delete(thread.id);
      this.bytes -= head;
    };
    return this.commit([thread.id], undo, NOT_SAVED) ?? thread;
  }

  reply(id: string, person: string, body: Record<string, unknown>): Comment | Failure {
    const thread = this.threads.get(id);
    if (!thread) return fail(404, 'there is no such thread');
    if (body.id !== undefined && !isPageId(body.id)) return fail(400, 'id must be made by crypto.randomUUID()');
    const held = body.id === undefined ? undefined : thread.replies.find((r) => r.id === body.id);
    if (held) return held.author === person ? thread : fail(409, 'the id is taken');
    const text = withMentions(body.text);
    if (isFailure(text)) return text;
    if (thread.replies.length >= REPLIES_MAX) return fail(409, `a thread has at most ${REPLIES_MAX} replies`);
    if (this.locked) return readOnly();
    const reply: CommentReply = { id: (body.id as string | undefined) ?? newId(), author: person, time: this.now(), text };
    const size = replyBytes(reply);
    if (this.bytes + size > this.maxBytes) return tooLarge();
    const mentioned = thread.mentions;
    thread.replies.push(reply);
    this.bytes += size;
    thread.mentions = mentionsOf(thread);
    this.recount(thread);
    const undo = () => {
      thread.replies.pop();
      this.bytes -= size;
      thread.mentions = mentioned;
      this.recount(thread);
    };
    return this.commit([id], undo, NOT_SAVED) ?? thread;
  }

  edit(id: string, person: string, body: Record<string, unknown>): Comment | Failure {
    const thread = this.threads.get(id);
    if (!thread) return fail(404, 'there is no such thread');
    const target = this.target(thread, body.reply);
    if (isFailure(target)) return target;
    if (target.author !== person) return fail(403, 'only the author may edit a comment');
    const text = withMentions(body.text);
    if (isFailure(text)) return text;
    if (this.locked) return readOnly();
    const edited = this.now();
    const grow = target === thread ? headBytes({ ...thread, text, edited }) - this.heads.get(id)! : replyBytes({ ...(target as CommentReply), text, edited }) - replyBytes(target as CommentReply);
    if (grow > 0 && this.bytes + grow > this.maxBytes) return tooLarge();
    const was = { text: target.text, edited: target.edited, mentioned: thread.mentions };
    if (target !== thread) this.bytes += grow;
    target.text = text;
    target.edited = edited;
    thread.mentions = mentionsOf(thread);
    this.recount(thread);
    const undo = () => {
      target.text = was.text;
      if (was.edited === undefined) delete target.edited;
      else target.edited = was.edited;
      if (target !== thread) this.bytes -= grow;
      thread.mentions = was.mentioned;
      this.recount(thread);
    };
    return this.commit([id], undo, NOT_SAVED) ?? thread;
  }

  remove(id: string, person: string, body: Record<string, unknown>): Comment | null | Failure {
    const thread = this.threads.get(id);
    if (!thread) return fail(404, 'there is no such thread');
    const target = this.target(thread, body.reply);
    if (isFailure(target)) return target;
    if (target.author !== person) return fail(403, 'only the author may delete a comment');
    if (this.locked) return readOnly();
    const error = 'The host could not delete the comment';
    if (target === thread) {
      const threads = [...this.threads];
      const head = this.heads.get(id)!;
      const size = head + thread.replies.reduce((n, r) => n + replyBytes(r), 0);
      const check = this.checks.get(id);
      const reads = [...this.readBy].filter(([, read]) => read.has(id)).map(([p, read]) => [p, read.get(id)!] as const);
      this.threads.delete(id);
      this.bytes -= size;
      this.heads.delete(id);
      this.checks.delete(id);
      for (const [p, read] of this.readBy) if (read.delete(id) && !read.size) this.readBy.delete(p);
      const undo = () => {
        this.threads = new Map(threads);
        this.bytes += size;
        this.heads.set(id, head);
        if (check) this.checks.set(id, check);
        for (const [p, at] of reads) this.readBy.set(p, (this.readBy.get(p) ?? new Map()).set(id, at));
      };
      return this.commit([id], undo, error, true) ?? null;
    }
    const replies = thread.replies, mentioned = thread.mentions;
    thread.replies = replies.filter((r) => r !== target);
    this.bytes -= replyBytes(target as CommentReply);
    thread.mentions = mentionsOf(thread);
    this.recount(thread);
    const undo = () => {
      thread.replies = replies;
      this.bytes += replyBytes(target as CommentReply);
      thread.mentions = mentioned;
      this.recount(thread);
    };
    return this.commit([id], undo, error) ?? thread;
  }

  resolve(id: string, person: string, resolved: boolean): Comment | Failure {
    const thread = this.threads.get(id);
    if (!thread) return fail(404, 'there is no such thread');
    if (resolved === !!thread.resolved) return thread;
    if (this.locked) return readOnly();
    const was = thread.resolved;
    if (resolved) thread.resolved = { by: person, time: this.now() };
    else delete thread.resolved;
    this.recount(thread);
    const undo = () => {
      if (was) thread.resolved = was;
      else delete thread.resolved;
      this.recount(thread);
    };
    return this.commit([id], undo, resolved ? 'The host could not resolve the thread' : 'The host could not reopen the thread') ?? thread;
  }

  shared(): SharedComments {
    return { ...this.more, sum: this.sum, comments: [...this.checked(), ...this.others] };
  }

  words(): string {
    return wordsOf([...this.threads.values()], this.others);
  }

  static wordsOf({ comments }: SharedComments): string {
    return wordsOf(threadsIn(comments), comments.filter(isOther));
  }

  merge(base: SharedComments | null, theirs: SharedComments): void {
    if (this.locked) throw new Error('the comments of this talk are read only');
    const others = mergeOthers((base?.comments ?? []).filter(isOther), this.others, theirs.comments.filter(isOther));
    const isOwn = new Set(others.map(({ id }) => id));
    const merged = mergeThreads(threadsIn(base?.comments ?? []), [...this.threads.values()], threadsIn(theirs.comments)).filter(({ id }) => !isOwn.has(id));
    const more = moreIn(theirs);
    const fresh = merged.filter((t) => !this.threads.has(t.id));
    const checks = new Map(theirs.comments.map((t) => [(t as Comment).id, readCheck(t)]));
    const placed = theirs.sum === this.sum ? fresh : checkAnchors(this.text, fresh, undefined, fresh.map((t) => checks.get(t.id))).items;
    const before = { threads: this.threads, heads: this.heads, bytes: this.bytes, others: this.others, more: this.more };
    const { threads } = this;
    const kept = new Set(merged.map((t) => t.id));
    const gone = [...threads.keys()].filter((id) => !kept.has(id));
    const changed = merged.filter((t) => threads.get(t.id) !== t);
    if (!gone.length && !changed.length && isDeepStrictEqual([others, more], [this.others, this.more])) return;
    Object.assign(this, { others, more });
    for (const t of changed) t.mentions = mentionsOf(t);
    this.threads = new Map(merged.map((t) => [t.id, t]));
    this.heads = new Map();
    this.bytes = othersBytes(others);
    for (const t of merged) {
      this.recount(t);
      for (const r of t.replies) this.bytes += replyBytes(r);
    }
    fresh.forEach((t, k) => this.setAnchors(t, placed[k]));
    const undo = () => Object.assign(this, before);
    const failed = merged.length + others.length > this.maxThreads || this.bytes > this.maxBytes ? (undo(), tooLarge()) : this.commit([...changed.map((t) => t.id), ...gone], undo, NOT_SAVED);
    if (failed) throw new Error(failed.error);
    for (const id of gone) this.checks.delete(id);
  }

  seen(person: string, time: unknown): number | Failure {
    if (!isNumber(time) || time < 0) return fail(400, 'time must be a time in ms');
    const seen = Math.max(this.seenBy.get(person) ?? 0, Math.min(time, this.now()));
    if (seen !== this.seenBy.get(person)) {
      this.seenBy.set(person, seen);
      const read = this.readBy.get(person);
      for (const [id, at] of read ?? []) if (at <= seen) read!.delete(id);
      if (read && !read.size) this.readBy.delete(person);
      this.readChanged(person);
    }
    return seen;
  }

  seenThread(person: string, id: unknown, time: unknown): number | Failure {
    if (!isNumber(time) || time < 0) return fail(400, 'time must be a time in ms');
    if (typeof id !== 'string' || !this.threads.has(id)) return fail(404, 'there is no such thread');
    const read = this.readBy.get(person) ?? new Map<string, number>();
    const at = Math.min(time, this.now());
    if (at <= (this.seenBy.get(person) ?? 0) || at <= (read.get(id) ?? 0)) return read.get(id) ?? 0;
    read.set(id, at);
    this.readBy.set(person, read);
    this.readChanged(person);
    return at;
  }

  private readChanged(person: string): void {
    this.readsBy.set(person, ++this.reads);
    this.dirty();
    for (const fn of this.listeners) fn();
  }

  stopSync(): boolean {
    if (!this.stopped) {
      this.stopped = true;
      if (this.timer) clearTimeout(this.timer);
      this.timer = null;
      if ((this.saved !== this.edits || (this.savedSum !== this.sum && this.threads.size)) && !this.locked) this.writeNow();
    }
    return this.saved === this.edits || this.locked;
  }

  private writeNow(tries?: number): boolean {
    const tmp = this.tmpName(), sum = this.sum;
    try {
      writeFileSync(tmp, this.serialize());
      renameRetriedSync(tmp, this.file, tries);
      this.saved = this.edits;
      this.savedSum = sum;
      this.writesNow++;
      return true;
    } catch (e) {
      this.log(`could not write ${this.file}: ${(e as Error).message}`);
      try {
        unlinkSync(tmp);
      } catch {}
      return false;
    }
  }

  private commit(ids: string[], undo: () => void, error: string, gone = false): Failure | null {
    if (!this.writeNow(3)) {
      undo();
      return fail(503, error);
    }
    this.changed(ids, gone, true);
    return null;
  }

  async idle(): Promise<void> {
    while (this.writing) await this.writing;
  }

  private target(thread: Comment, reply: unknown): Comment | CommentReply | Failure {
    if (reply === undefined || reply === null) return thread;
    return thread.replies.find((r) => r.id === reply) ?? fail(404, 'there is no such reply');
  }

  private anchorsAt(n: number, anchor: unknown, slide: unknown): Anchored | Failure {
    const text = this.authority.textAt(n)!;
    const range = (x: unknown) => (x === null || x === undefined ? null : x && typeof x === 'object' && isInt((x as Anchor).start) && isInt((x as Anchor).end) ? (x as { start: number; end: number }) : undefined);
    const a = range(anchor);
    const s = range(slide);
    if (a === undefined || s === undefined) return fail(400, 'anchor and slide must be ranges or null');
    const slides = slidesOf(text);
    let slideTag: Anchor | null = null;
    if (s) {
      slideTag = slideAnchorAt(slides, s.start);
      if (!slideTag || slideTag.start !== s.start || slideTag.end !== s.end) return fail(400, 'slide is not the start tag of a slide');
    }
    if (!a) return { anchor: slideTag, slide: slideTag };
    const tag = startTagAt(text, a.start);
    if (!tag || tag.end !== a.end) return fail(400, 'anchor is not a start tag');
    const holder = slideAnchorAt(slides, tag.start);
    if (s && (holder?.start !== slideTag!.start)) return fail(400, 'slide does not contain the anchor');
    return { anchor: tag, slide: holder };
  }

  private toCurrent(n: number, item: Anchored): Anchored {
    let text = this.authority.textAt(n)!;
    let slides: Slide[] | null = null;
    for (const op of this.authority.since(formatVersion(this.authority.epoch, n)) ?? []) {
      const after = apply(text, op.patches);
      const r = moveAnchors(text, op.patches, after, [item], slides);
      item = r.items[0];
      slides = r.slides;
      text = after;
    }
    return item;
  }

  private load(): { sum: string } | null {
    let data: unknown;
    try {
      data = JSON.parse(readOwnFile(this.file));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
      return this.unreadable();
    }
    const d = data as { sum?: unknown; comments?: unknown; seen?: unknown };
    if (!d || typeof d !== 'object' || typeof d.sum !== 'string' || !Array.isArray(d.comments) || d.comments.length > Math.max(THREADS_MAX, this.maxThreads) || !d.seen || typeof d.seen !== 'object') return this.unreadable();
    let bad = 0;
    this.more = moreIn(d as Record<string, unknown>);
    for (const raw of d.comments) {
      const t = readThread(raw);
      if (!t) {
        if (isOther(raw)) this.others.push(raw);
        else bad++;
        continue;
      }
      this.threads.set(t.id, t);
      const check = readCheck(raw);
      if (check) this.checks.set(t.id, check);
      else this.checks.delete(t.id);
    }
    this.bytes = othersBytes(this.others);
    for (const t of this.threads.values()) {
      this.recount(t);
      for (const r of t.replies) this.bytes += replyBytes(r);
    }
    for (const [person, time] of Object.entries(d.seen as Record<string, unknown>)) if (isPersonId(person) && isNumber(time)) this.seenBy.set(person, time);
    const read = (data as { read?: unknown }).read;
    for (const [person, times] of Object.entries(read && typeof read === 'object' ? read : {})) {
      if (!isPersonId(person) || !times || typeof times !== 'object') continue;
      const seen = this.seenBy.get(person) ?? 0;
      const kept = new Map(Object.entries(times as Record<string, unknown>).filter((e): e is [string, number] => this.threads.has(e[0]) && isNumber(e[1]) && e[1] > seen));
      if (kept.size) this.readBy.set(person, kept);
    }
    if (bad) this.setAside(false, `${bad} of the threads could not be read, hence they were left out`);
    return { sum: d.sum };
  }

  private unreadable(): null {
    this.setAside(true, 'the comments could not be read');
    return null;
  }

  private setAside(move: boolean, why: string): void {
    const aside = join(this.file, '..', `comments-unreadable-${Date.now()}.json`);
    if (setAsideSync(this.file, aside, move)) {
      this.log(`${why}, and the file was set aside as ${aside}`);
      this.dirty();
    } else {
      this.locked = true;
      this.log(`${why}, and the file could not be set aside, hence the comments are read only until the next start`);
    }
  }

  private recount(t: Comment): void {
    const head = headBytes(t);
    this.bytes += head - (this.heads.get(t.id) ?? 0);
    this.heads.set(t.id, head);
  }

  private place(sum: string, found: { before: string; patches: Patch[] } | null): void {
    const threads = [...this.threads.values()];
    let items: Anchored[] = threads;
    let moved: boolean[] = threads.map(() => false);
    const movable = sum !== this.sum && !!found && found.patches.length > 0 && checksum(found.before) === sum;
    if (movable) {
      const r = moveAnchors(found!.before, found!.patches, this.text, items);
      items = r.items;
      moved = r.changed;
    }
    const checks = sum === this.sum || movable ? [] : threads.map((t) => this.checks.get(t.id));
    this.checks.clear();
    const checked = checkAnchors(this.text, items, undefined, checks);
    this.slides = checked.slides;
    threads.forEach((t, k) => this.setAnchors(t, checked.items[k]));
    const ids = threads.filter((_, k) => moved[k] || checked.changed[k]).map((t) => t.id);
    if (ids.length || sum !== this.sum) this.changed(ids);
  }

  private setAnchors(t: Comment, item: Anchored): void {
    t.anchor = item.anchor;
    t.slide = item.slide;
    if (item.removed === t.removed) return;
    if (item.removed) t.removed = copyRemoved(item.removed);
    else delete t.removed;
    this.recount(t);
    if (t.removed?.text && this.bytes > this.maxBytes) {
      t.removed = { text: null };
      this.recount(t);
    }
  }

  private operation(op: AppliedOp, after: string): void {
    const threads = [...this.threads.values()];
    let r: Moved;
    try {
      r = moveAnchors(this.text, op.patches, after, threads, this.slides);
    } catch (e) {
      this.log(`the anchors of the comments could not be moved, hence they were checked: ${(e as Error).message}`);
      r = checkAnchors(after, threads);
      this.checks.clear();
    }
    this.text = after;
    this.sum = op.sum;
    this.slides = r.slides;
    const ids: string[] = [];
    threads.forEach((t, k) => {
      if (r.changed[k] || this.near(t, op.patches)) this.checks.delete(t.id);
      this.setAnchors(t, r.items[k]);
      if (r.changed[k]) ids.push(t.id);
    });
    if (ids.length) this.changed(ids);
  }

  private changed(ids: string[], gone = false, written = false): void {
    for (const id of ids) this.changes.push({ v: ++this.v, id, gone });
    if (this.changes.length > LOG_MAX) {
      const cut = this.changes.length - LOG_MAX;
      this.logStart = this.changes[cut - 1].v;
      this.changes = this.changes.slice(cut);
    }
    if (!written) this.dirty();
    if (ids.length) for (const fn of this.listeners) fn();
  }

  private near(t: Comment, patches: Patch[]): boolean {
    const c = this.checks.get(t.id);
    if (!c || !t.anchor) return false;
    const start = t.anchor.start;
    let lo = 0;
    let hi = patches.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (patches[mid].end < start) lo = mid + 1;
      else hi = mid;
    }
    return lo < patches.length && patches[lo].start <= start + parseInt(c.sum, 16);
  }

  private checked(): (Comment & { check?: Check })[] {
    const checked = (t: Comment) => {
      let c = this.checks.get(t.id);
      if (!c) this.checks.set(t.id, (c = checkOf(this.text, t.anchor!)));
      return c;
    };
    return [...this.threads.values()].map((t) => (t.anchor ? { ...t, check: checked(t) } : t));
  }

  private serialize(): string {
    const read = Object.fromEntries([...this.readBy].map(([person, times]) => [person, Object.fromEntries(times)]));
    return JSON.stringify({ ...this.shared(), seen: Object.fromEntries(this.seenBy), read });
  }

  private tmpName(): string {
    return join(this.file, '..', `.comments.json.${randomBytes(6).toString('hex')}.tmp`);
  }

  private dirty(): void {
    this.edits++;
    this.schedule();
  }

  private schedule(): void {
    if (this.stopped || this.locked || this.timer || this.writing) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.writing = this.write().finally(() => {
        this.writing = null;
        if (this.saved !== this.edits) this.schedule();
      });
    }, Math.max(0, this.lastWrite + this.every - Date.now()));
    this.timer.unref?.();
  }

  private async write(): Promise<void> {
    if (this.stopped) return;
    const edits = this.edits;
    const writesNow = this.writesNow, sum = this.sum;
    this.lastWrite = Date.now();
    const tmp = this.tmpName();
    try {
      await writeFile(tmp, this.serialize());
      if (this.stopped || this.writesNow !== writesNow) {
        await unlink(tmp).catch(() => {});
        return;
      }
      renameRetriedSync(tmp, this.file, 1);
      this.saved = Math.max(this.saved, edits);
      this.savedSum = sum;
      if (this.failing) this.log(`wrote ${this.file} again`);
      this.failing = false;
    } catch (e) {
      if (!this.stopped && !this.failing) this.log(`could not write ${this.file}, trying again: ${(e as Error).message}`);
      this.failing = true;
      await unlink(tmp).catch(() => {});
    }
  }
}
