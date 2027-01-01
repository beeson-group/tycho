import { apply, byWords, conflict, diff, invert, MAX_PATCHES, shift, valid, type Patch } from '../session/patch.ts';

export function compose(first: Patch[], second: Patch[]): Patch[] {
  const out: Patch[] = [];
  let kept = 0;
  let text = '';
  const keep = (from: number, to: number) => {
    if (from === to) return;
    if (from > kept || text) out.push({ start: kept, end: from, text });
    [kept, text] = [to, ''];
  };
  let y = 0;
  let at = 0;
  let i = 0;
  let used = 0;
  const walk = (to: number, isKept: boolean) => {
    while (y < to) {
      const patch = first[i];
      const letters = Math.min(to - y, patch ? patch.start - at : Infinity);
      if (letters > 0) {
        if (isKept) keep(at, at + letters);
        at += letters;
        y += letters;
      } else if (used < patch.text.length) {
        const end = Math.min(patch.text.length, used + to - y);
        if (isKept) text += patch.text.slice(used, end);
        y += end - used;
        used = end;
      } else {
        at = patch.end;
        i++;
        used = 0;
      }
    }
  };
  for (const { start, end, text: added } of second) {
    walk(start, true);
    text += added;
    walk(end, false);
  }
  walk(Infinity, true);
  return out;
}

export function composed(lists: Patch[][]): Patch[] {
  if (lists.length < 2) return lists[0] ?? [];
  const half = lists.length >> 1;
  return compose(composed(lists.slice(0, half)), composed(lists.slice(half)));
}

export function areValid(patches: unknown, length: number): patches is Patch[] {
  if (!Array.isArray(patches)) return false;
  for (let i = 0; i < patches.length; i += MAX_PATCHES - 1) if (!valid(patches.slice(i, i + MAX_PATCHES), length)) return false;
  return true;
}

const isLetter = (letter: string | undefined) => letter !== undefined && /[\p{L}\p{M}\p{N}_]/u.test(letter);

const isJoined = (left: Patch, right: Patch, base?: string): boolean =>
  left.end === right.start &&
  ((left.start < left.end && isLetter(right.text[0]) && (base === undefined || isLetter(base[left.end - 1]) || isLetter(left.text.at(-1)))) ||
    (right.start < right.end && isLetter(left.text.at(-1)) && (base === undefined || isLetter(base[right.start]) || isLetter(right.text[0]))));

const isConflict = (a: Patch, b: Patch, base?: string): boolean => conflict(a, b) || isJoined(a, b, base) || isJoined(b, a, base);

export function shiftWhole(patches: Patch[], over: Patch[], overFirst: boolean, base?: () => string): Patch[] | null {
  let k = 0;
  for (const patch of patches) {
    while (k < over.length && over[k].end < patch.start) k++;
    for (let i = k; i < over.length && over[i].start <= patch.end; i++)
      if (isConflict(patch, over[i]) && (!base || isConflict(patch, over[i], base()))) return null;
  }
  return shift(patches, over, overFirst);
}

const isInside = (a: Patch, b: Patch): boolean => b.start <= a.start && a.end <= b.end;
const isDone = (edit: Patch, by: Patch): boolean => isInside(edit, by) && edit.text === by.text;

export type Moved = { steps: Patch[][]; undo: Patch[]; over: Patch[]; isLost: boolean };

export function moveSteps(steps: Patch[][], over: Patch[], overFirst: boolean, base: () => string, out = 0): Moved {
  const moved: Moved = { steps: [], undo: [], over, isLost: false };
  let read: PatchedText | undefined;
  let at = 0;
  for (const [i, step] of steps.entries()) {
    const before = () => {
      read ??= new PatchedText(base());
      while (at < i) read.change(steps[at++]);
      return read.now;
    };
    const { undo, over } = moved;
    const back = undo.length ? shiftWhole(step, undo, false) : step;
    const next = i < out ? null : back && shiftWhole(back, over, overFirst, () => apply(before(), undo));
    if (next) {
      moved.steps.push(next);
      moved.over = shift(over, back!, !overFirst)!;
      moved.undo = undo.length ? shift(undo, step, true)! : undo;
    } else {
      moved.isLost ||= !back?.every((patch) => over.some((by) => isDone(patch, by)));
      moved.undo = compose(invert(before(), step), undo);
    }
  }
  return moved;
}

type Line = { start: number; end: number; text: string; words: Map<string, number>; size: number };
const LINE_PAIRS = 250_000;

const linesIn = (text: string, from: number, to: number): Line[] =>
  [...text.slice(from, to).matchAll(/[^\n]*\n|[^\n]+$/g)].map(({ index, 0: line }) => {
    const words = new Map<string, number>();
    const found = line.replace(/<[^>]*>/g, ' ').match(/[\p{L}\p{M}\p{N}_]+/gu) ?? [line.trim()];
    for (const word of found) words.set(word, (words.get(word) ?? 0) + 1);
    return { start: from + index, end: from + index + line.length, text: line, words, size: found.length };
  });

function kept(line: Line, next: Line): number {
  let n = 0;
  for (const [word, times] of line.words) n += Math.min(times, next.words.get(word) ?? 0);
  return 2 * n > line.size ? n : 0;
}

function pairsOf(lines: Line[], next: Line[]): [Line, Line][] {
  const width = next.length + 1;
  if (lines.length * next.length > LINE_PAIRS) return [];
  const most = new Uint32Array((lines.length + 1) * width);
  for (let i = lines.length - 1; i >= 0; i--)
    for (let j = next.length - 1; j >= 0; j--) {
      const n = kept(lines[i], next[j]);
      most[i * width + j] = Math.max(most[(i + 1) * width + j], most[i * width + j + 1], n && n + most[(i + 1) * width + j + 1]);
    }
  const pairs: [Line, Line][] = [];
  for (let i = 0, j = 0; i < lines.length && j < next.length;) {
    const here = most[i * width + j];
    if (here === most[(i + 1) * width + j]) i++;
    else if (here === most[i * width + j + 1]) j++;
    else pairs.push([lines[i++], next[j++]]);
  }
  return pairs;
}

export function wordDiff(base: string, text: string): Patch[] {
  const places: { start: number; end: number; from: number; to: number }[] = [];
  const isStart = (i: number) => i === 0 || base[i - 1] === '\n';
  let moved = 0;
  for (const patch of diff(base, text)) {
    let { start, end } = patch;
    if (!isStart(start) || !isStart(end)) {
      if (!isStart(start)) start = base.lastIndexOf('\n', start - 1) + 1;
      end = base.indexOf('\n', end) + 1 || base.length;
    }
    const from = start + moved;
    moved += patch.text.length - (patch.end - patch.start);
    const last = places.at(-1);
    if (last && start < last.end) Object.assign(last, { end: Math.max(end, last.end), to: Math.max(end, last.end) + moved });
    else places.push({ start, end, from, to: end + moved });
  }
  return places.flatMap(({ start, end, from, to }) => {
    const patches: Patch[] = [];
    const replace = (until: number, next: number) => {
      if (start < until || from < next) patches.push({ start, end: until, text: text.slice(from, next) });
    };
    for (const [line, by] of pairsOf(linesIn(base, start, end), linesIn(text, from, to))) {
      replace(line.start, by.start);
      if (line.text !== by.text) patches.push(...byWords(base, { start: line.start, end: line.end, text: by.text }));
      [start, from] = [line.end, by.end];
    }
    replace(end, to);
    return patches;
  });
}

export class PatchedText {
  length: number;
  private text: string;
  private waiting: Patch[][] = [];

  constructor(text: string) {
    this.text = text;
    this.length = text.length;
  }

  get now(): string {
    if (this.waiting.length) this.text = apply(this.text, composed(this.waiting));
    this.waiting = [];
    return this.text;
  }

  change(patches: Patch[]): void {
    if (!patches.length) return;
    this.waiting.push(patches);
    for (const { start, end, text } of patches) this.length += text.length - (end - start);
  }
}
