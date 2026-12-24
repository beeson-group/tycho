import { createHash } from 'node:crypto';
import { Authority } from '../session/authority.ts';
import { apply, valid } from '../session/patch.ts';
import type { AppliedOp, OpAnswer, OpRequest, Patch } from '../session/protocol.ts';
import { CLOSE, NAMED, nameOf, NAMES, OPEN, type Kind } from '../embedded.ts';

const LEAST = 32 * 1024;

type Region = { start: number; end: number; from: number; to: number; text: string };

const encodedLength = (bytes: Buffer): number => Math.ceil(bytes.length / 3) * 4;

export class Files {
  private files = new Map<string, Buffer>();

  bytes(hash: string): Buffer | null {
    return this.files.get(hash) ?? null;
  }

  private embedded(kind: Kind, hash: string): string {
    return `${OPEN(kind)}${this.files.get(hash)!.toString('base64')}${CLOSE}`;
  }

  private element(text: string, at: number, kind: Kind): { end: number; bytes: Buffer } | null {
    const open = OPEN(kind);
    if (!text.startsWith(open, at)) return null;
    const close = text.indexOf(CLOSE, at + open.length);
    if (close < 0) return null;
    const encoded = text.slice(at + open.length, close);
    const bytes = Buffer.from(encoded, 'base64');
    return encodedLength(bytes) === encoded.length && bytes.toString('base64') === encoded ? { end: close + CLOSE.length, bytes } : null;
  }

  short(text: string): string {
    const open = OPEN('scene');
    let out = '';
    let from = 0;
    for (let at = text.indexOf(open); at >= 0; at = text.indexOf(open, at + 1)) {
      const scene = this.element(text, at, 'scene');
      if (!scene) continue;
      let next = scene.end;
      while (/\s/.test(text[next] ?? '')) next++;
      const data = this.element(text, next, 'data');
      if (!data || data.end - at < LEAST) continue;
      out += text.slice(from, at) + this.keep('scene', scene.bytes) + text.slice(scene.end, next) + this.keep('data', data.bytes);
      from = data.end;
      at = from - 1;
    }
    return from ? out + text.slice(from) : text;
  }

  private keep(kind: Kind, bytes: Buffer): string {
    const hash = createHash('sha256').update(bytes).digest('hex');
    if (!this.files.has(hash)) this.files.set(hash, bytes);
    return nameOf(kind, hash);
  }

  full(text: string): string {
    return text.replace(NAMES, (name, kind: Kind, hash: string) => (this.files.has(hash) ? this.embedded(kind, hash) : name));
  }

  missing(text: string): string[] {
    return [...text.matchAll(NAMES)].map((m) => m[2]).filter((hash) => !this.files.has(hash));
  }

  regions(short: string): Region[] {
    const out: Region[] = [];
    let longer = 0;
    for (const m of short.matchAll(NAMES)) {
      const bytes = this.files.get(m[2]);
      if (!bytes) continue;
      const start = m.index;
      const end = start + m[0].length;
      const length = OPEN(m[1] as Kind).length + encodedLength(bytes) + CLOSE.length;
      out.push({ start, end, from: start + longer, to: start + longer + length, text: m[0] });
      longer += length - m[0].length;
    }
    return out;
  }
}

const before = (regions: Region[], at: number, key: 'end' | 'to'): Region | undefined => {
  let lo = 0;
  let hi = regions.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (regions[mid][key] <= at) lo = mid + 1;
    else hi = mid;
  }
  return regions[lo - 1];
};

export function toFull(regions: Region[], at: number): number {
  const last = before(regions, at, 'end');
  return last ? at - last.end + last.to : at;
}

export function toShort(regions: Region[], at: number): number {
  const last = before(regions, at, 'to');
  const next = regions[last ? regions.indexOf(last) + 1 : 0];
  if (next && at > next.from) return next.start;
  return last ? at - last.to + last.end : at;
}

type Span = { start: number; end: number; formed?: boolean };

function widened(patches: Patch[], regions: Span[], slice: (start: number, end: number) => string): Patch[] {
  const out: Patch[] = [];
  let r = 0;
  for (let i = 0; i < patches.length; ) {
    let { start, end } = patches[i];
    while (r < regions.length && (regions[r].formed ? regions[r].end < start : regions[r].end <= start)) r++;
    let last = i;
    let cut = false;
    for (let k = r; k < regions.length && regions[k].start <= end; k++) {
      const { start: from, end: to, formed } = regions[k];
      const inside = (at: number) => from < at && at < to;
      if (!formed && !inside(start) && !inside(end)) continue;
      cut = true;
      start = Math.min(start, from);
      end = Math.max(end, to);
      while (last + 1 < patches.length && (formed ? patches[last + 1].start <= end : patches[last + 1].start < end)) end = Math.max(end, patches[++last].end);
    }
    if (!cut) out.push(patches[i]);
    else {
      const own = patches.slice(i, last + 1).map((p) => ({ start: p.start - start, end: p.end - start, text: p.text }));
      out.push({ start, end, text: apply(slice(start, end), own) });
    }
    i = last + 1;
  }
  return out;
}

function formed(patches: Patch[], after: Span[]): Span[] {
  const out: Span[] = [];
  let i = 0;
  let longer = 0;
  for (const region of after) {
    for (; i < patches.length; i++) {
      const p = patches[i];
      if (p.start + longer + p.text.length > region.start) break;
      longer += p.text.length - (p.end - p.start);
    }
    let shift = longer;
    let { start, end } = region;
    let touched = false;
    for (let k = i; k < patches.length; k++) {
      const p = patches[k];
      const from = p.start + shift;
      const to = from + p.text.length;
      if (from >= region.end) break;
      if (from <= region.start && region.end <= to) {
        touched = false;
        break;
      }
      if (from <= region.start) start = p.start + shift;
      shift += p.text.length - (p.end - p.start);
      if (to >= region.end) end = p.end + shift;
      touched = true;
    }
    if (touched) out.push({ start: start - longer, end: end - shift, formed: true });
  }
  return out;
}

function union(spans: Span[]): Span[] {
  const out: Span[] = [];
  for (const { start, end, formed } of spans.sort((a, b) => a.start - b.start || a.end - b.end)) {
    const last = out.at(-1);
    if (last && start < last.end) {
      last.end = Math.max(last.end, end);
      last.formed ||= formed;
    } else out.push({ start, end, formed });
  }
  return out;
}

export class Shared {
  readonly authority: Authority;
  readonly files: Files;
  private readonly full: Authority;
  private sent: Patch[] | null = null;
  private time = 0;
  private known: { text: string; regions: Region[] } | null = null;
  private plain = false;

  constructor(full: Authority, files: Files, short: string) {
    this.full = full;
    this.files = files;
    this.authority = new Authority(short, { epoch: full.epoch, now: () => this.time });
    full.observe((op, text) => this.observed(op, text));
  }

  regions(text = this.authority.text): Region[] {
    if (this.plain) return [];
    if (this.known?.text !== text) this.known = { text, regions: this.files.regions(text) };
    return this.known.regions;
  }

  submit(request: OpRequest, author: string): OpAnswer {
    const refuse = (reason: 'stale' | 'invalid'): OpAnswer => ({ ok: false, reason, v: this.full.version });
    const n = this.authority.reach(request.base);
    if (n === null) return refuse('stale');
    const text = this.authority.textAt(n)!;
    if (!valid(request.patches, text.length, text)) return refuse('invalid');
    const regions = this.regions(text);
    const cut = formed(request.patches, this.plain ? [] : this.files.regions(apply(text, request.patches)));
    const patches = widened(request.patches, cut.length ? union([...regions, ...cut]) : regions, (start, end) => text.slice(start, end)).filter(
      (p) => p.start !== p.end || p.text !== '',
    );
    if (!this.plain && patches.some((p) => this.files.missing(p.text).length)) return refuse('invalid');
    this.sent = patches;
    try {
      const own = patches.map((p) => ({ start: toFull(regions, p.start), end: toFull(regions, p.end), text: this.plain ? p.text : this.files.full(p.text) }));
      return this.full.submit({ ...request, patches: own }, author).answer;
    } finally {
      this.sent = null;
    }
  }

  private observed(op: AppliedOp, text: string): void {
    const regions = this.regions();
    const sent = this.sent?.length === op.patches.length ? this.sent : null;
    const at = (from: number) => toShort(regions, from);
    const own = sent
      ? op.patches.map((p, i) => ({ start: at(p.start), end: at(p.end), text: sent[i].text }))
      : widened(op.patches, regions.map((r) => ({ start: r.from, end: r.to })), (start, end) => this.files.full(this.authority.text.slice(at(start), at(end)))).map((p) => ({
          start: at(p.start),
          end: at(p.end),
          text: this.plain ? p.text : this.files.short(p.text),
        }));
    this.time = op.time;
    const done = this.authority.submit({ client: op.client, seq: op.seq, base: this.authority.version, patches: own }, op.author, op.moves).answer.ok;
    const last = this.regions().at(-1);
    const longer = last ? last.to - last.end : 0;
    if (done && this.authority.n === this.full.n && this.authority.text.length + longer === text.length) return;
    this.plain = text.includes(NAMED);
    this.authority.reset(this.plain ? text : this.files.short(text), this.full.n);
  }
}
