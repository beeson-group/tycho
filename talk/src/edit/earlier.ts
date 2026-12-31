import { changes } from '../editor/merge.ts';
import { unsliced, type Patch } from '../session/patch.ts';

const CHAIN_TEXTS = 5000;
const CHAIN_BYTES = 64 * 1024 * 1024;
const SLICE = 15;
export const BUDGET = 5000;
const MAX_LINES = 2000;
const MAX_EDITS = 1024;
const KEPT_CHARS = 16 * 1024 * 1024;

type Search<T> = Generator<{ sleep: number }, T, unknown>;

const weight = (delta: Patch[]) => delta.reduce((n, p) => n + 2 * p.text.length + 32, 0);

function reverse(text: string, before: string): Patch[] {
  const max = Math.min(text.length, before.length);
  let pre = 0, suf = 0;
  for (let c = 65536; c >= 1; c >>= 4) while (pre + c <= max && text.slice(pre, pre + c) === before.slice(pre, pre + c)) pre += c;
  for (let c = 65536; c >= 1; c >>= 4) {
    while (suf + c <= max - pre && text.slice(text.length - suf - c, text.length - suf) === before.slice(before.length - suf - c, before.length - suf)) suf += c;
  }
  const from = pre === 0 ? 0 : text.lastIndexOf('\n', pre - 1) + 1;
  let to = text.indexOf('\n', text.length - suf);
  if (to < 0) to = text.length;
  const found = changes(text.slice(from, to), before.slice(from, before.length - text.length + to)) ?? [
    { start: pre - from, end: text.length - suf - from, text: before.slice(pre, before.length - suf) },
  ];
  return found.map((p) => ({ start: p.start + from, end: p.end + from, text: unsliced(p.text) }));
}

function stepBack(lines: string[], delta: Patch[], count?: (lines: string[], by: number) => void): string[] {
  const starts = new Array<number>(lines.length);
  for (let i = 0, at = 0; i < lines.length; i++) {
    starts[i] = at;
    at += lines[i].length + 1;
  }
  const lineOf = (at: number) => {
    let lo = 0, hi = lines.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= at) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  const out: string[] = [];
  let next = 0;
  for (let j = 0; j < delta.length; ) {
    const a = lineOf(delta[j].start);
    let k = j, b = lineOf(delta[j].end);
    while (k + 1 < delta.length && lineOf(delta[k + 1].start) <= b) b = lineOf(delta[++k].end);
    const old = lines.slice(a, b + 1), segment = old.join('\n'), at = starts[a];
    let changed = segment.slice(0, delta[j].start - at);
    for (let m = j; m <= k; m++) changed += delta[m].text + segment.slice(delta[m].end - at, m < k ? delta[m + 1].start - at : segment.length);
    const now = changed.split('\n');
    count?.(old, -1);
    count?.(now, 1);
    for (let i = next; i < a; i++) out.push(lines[i]);
    for (const line of now) out.push(line);
    next = b + 1;
    j = k + 1;
  }
  for (let i = next; i < lines.length; i++) out.push(lines[i]);
  return out;
}

type Rank = { lines: number; chars: number; steps: number };
const order = (r: Rank, s: Rank) => r.lines - s.lines || r.chars - s.chars || r.steps - s.steps;

function measure(a: string[], b: string[], cap: number): { lines: number; chars: number } | null {
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const n = a.length - pre - suf, m = b.length - pre - suf, max = Math.min(n + m, cap), off = max + 1;
  const v = new Int32Array(2 * max + 3), rows: Int32Array[] = [];
  let found = -1;
  for (let d = 0; d <= max && found < 0; d++) {
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[pre + x] === b[pre + y]) {
        x++;
        y++;
      }
      v[off + k] = x;
      if (x >= n && y >= m) {
        found = d;
        break;
      }
    }
    rows.push(v.slice(off - d, off + d + 1));
  }
  if (found < 0) return null;
  const runs: { a0: number; a1: number; b0: number; b1: number }[] = [];
  let x = n, y = m;
  for (let d = found; d > 0; d--) {
    const row = rows[d - 1], k = x - y;
    const down = k === -d || (k !== d && row[k - 1 + d - 1] < row[k + 1 + d - 1]);
    const pk = down ? k + 1 : k - 1, px = row[pk + d - 1], py = px - pk;
    const ex = down ? px : px + 1, ey = down ? py + 1 : py;
    const later = runs[runs.length - 1];
    if (later && later.a0 === ex && later.b0 === ey) [later.a0, later.b0] = [px, py];
    else runs.push({ a0: px, a1: ex, b0: py, b1: ey });
    [x, y] = [px, py];
  }
  let chars = 0;
  for (const r of runs) {
    const old = a.slice(pre + r.a0, pre + r.a1).join('\n'), now = b.slice(pre + r.b0, pre + r.b1).join('\n');
    if (r.a0 === r.a1 || r.b0 === r.b1) {
      chars += old.length + now.length + 1;
      continue;
    }
    chars += edits(old, now);
  }
  return { lines: found, chars };
}

function edits(old: string, now: string): number {
  let p = 0;
  while (p < old.length && p < now.length && old.charCodeAt(p) === now.charCodeAt(p)) p++;
  let s = 0;
  while (s < old.length - p && s < now.length - p && old.charCodeAt(old.length - 1 - s) === now.charCodeAt(now.length - 1 - s)) s++;
  const n = old.length - p - s, m = now.length - p - s;
  if (n === 0 || m === 0) return n + m;
  const max = Math.min(n + m, MAX_EDITS), off = max + 1, v = new Int32Array(2 * max + 3);
  for (let d = 0; d <= max; d++) {
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && old.charCodeAt(p + x) === now.charCodeAt(p + y)) {
        x++;
        y++;
      }
      v[off + k] = x;
      if (x >= n && y >= m) return d;
    }
  }
  return n + m;
}

export class EarlierTexts {
  private head: string;
  private back: Patch[][] = [];
  private backBytes = 0;
  private reach = 0;

  constructor(text: string) {
    this.head = text;
  }

  remember(text: string): void {
    if (text === this.head) return;
    const delta = reverse(text, this.head);
    this.back.push(delta);
    this.backBytes += weight(delta);
    this.reach++;
    this.head = text;
    while (this.back.length > CHAIN_TEXTS || this.backBytes > CHAIN_BYTES) this.backBytes -= weight(this.back.shift()!);
  }

  take(text: string): void {
    this.remember(text);
    this.reach = 0;
  }

  *nearest(theirs: string, budget = BUDGET): Search<{ text: string; cut: boolean }> {
    const back = this.back, reach = Math.min(this.reach, back.length);
    let slice = performance.now();
    const deadline = slice + budget;
    function* breathe(): Search<void> {
      if (performance.now() - slice < SLICE) return;
      yield { sleep: 0 };
      slice = performance.now();
    }
    const counts = new Map<string, number>();
    let distance = 0;
    const count = (lines: string[], by: number) => {
      for (const line of lines) {
        const was = counts.get(line) ?? 0, now = was + by;
        distance += Math.abs(now) - Math.abs(was);
        if (now) counts.set(line, now);
        else counts.delete(line);
      }
    };
    const mine = theirs.split('\n');
    let lines = this.head.split('\n'), length = this.head.length;
    count(lines, 1);
    count(mine, -1);
    const every = Math.max(1, Math.ceil((reach * Math.max(1, length)) / KEPT_CHARS));
    const kept = new Map<number, string[]>();
    const bounds: Rank[] = [];
    type Candidate = { rank: Rank; lines: string[] };
    let best: Candidate | null = null, over = false;
    const better = (current: Candidate | null, steps: number, at: string[]): Candidate | null => {
      const size = measure(at, mine, Math.min(current?.rank.lines ?? MAX_LINES, MAX_LINES));
      const rank = size && { ...size, steps };
      return rank && (!current || order(rank, current.rank) < 0) ? { rank, lines: at } : current;
    };
    for (let steps = 0; ; steps++) {
      if (steps) {
        const delta = back[back.length - steps];
        lines = stepBack(lines, delta, count);
        for (const p of delta) length += p.text.length - (p.end - p.start);
      }
      if (distance === 0 && length === theirs.length && lines.join('\n') === theirs) return { text: theirs, cut: false };
      bounds.push({ lines: distance, chars: Math.abs(length - theirs.length), steps });
      if (steps % every === 0) kept.set(steps, lines);
      if (steps === 0) best = better(best, 0, lines);
      if (steps === reach) break;
      yield* breathe();
      if ((over = performance.now() >= deadline)) break;
    }
    function* rebuild(steps: number): Search<string[]> {
      const from = steps - (steps % every);
      let at = kept.get(from)!;
      for (let s = from + 1; s <= steps; s++) {
        at = stepBack(at, back[back.length - s]);
        yield* breathe();
      }
      return at;
    }
    bounds.sort(order);
    for (const bound of bounds) {
      if (over || (best && order(bound, best.rank) > 0) || bound.lines > MAX_LINES) break;
      if (bound.steps) best = better(best, bound.steps, yield* rebuild(bound.steps));
      yield* breathe();
      over = performance.now() >= deadline;
    }
    return { text: (best?.lines ?? (yield* rebuild(bounds[0].steps))).join('\n'), cut: over };
  }
}
