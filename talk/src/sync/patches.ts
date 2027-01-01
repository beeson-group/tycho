import { apply, byWords, diff, MAX_PATCHES, type Patch } from '../session/patch.ts';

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

const isPair = (text: string, i: number) => text.codePointAt(i - 1)! > 0xffff;

export function parted(patches: Patch[], letters = Infinity): [first: Patch[], rest: Patch[]] {
  const first: Patch[] = [];
  const rest: Patch[] = [];
  let moved = 0;
  for (const { start, end, text } of patches) {
    const fits = rest.length || first.length === MAX_PATCHES ? -1 : Math.min(text.length, letters);
    const most = fits > 0 && fits < text.length && isPair(text, fits) ? fits - 1 : fits;
    if (most < 0 || (most === 0 && text)) rest.push({ start: start + moved, end: end + moved, text });
    else {
      first.push({ start, end, text: text.slice(0, most) });
      moved += most - (end - start);
      letters -= most;
      if (most < text.length) rest.push({ start: end + moved, end: end + moved, text: text.slice(most) });
    }
  }
  return [first, rest];
}

const isLetter = (letter: string | undefined) => letter !== undefined && /\w/.test(letter);

export function wordDiff(base: string, text: string): Patch[] {
  const places: { start: number; end: number; from: number; to: number }[] = [];
  let moved = 0;
  for (const patch of diff(base, text)) {
    let { start, end } = patch;
    while (isLetter(base[start - 1])) start--;
    while (isLetter(base[end])) end++;
    const from = start + moved;
    moved += patch.text.length - (patch.end - patch.start);
    const last = places.at(-1);
    if (last && start <= last.end) Object.assign(last, { end, to: end + moved });
    else places.push({ start, end, from, to: end + moved });
  }
  return places.flatMap(({ start, end, from, to }) => byWords(base, { start, end, text: text.slice(from, to) }));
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
