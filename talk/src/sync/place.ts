import { balanced } from '../editor/merge.ts';
import { VOID } from '../editor/source.ts';
import { splitsPair, valid, type Patch } from '../session/patch.ts';

const BEFORE = 40;
const BEFORE_LEAST = 10;
const REMOVED_MOST = 1000;
const LETTERS_MOST = 64 * 1024;
const SEARCHED_WHOLE = 8;
const REACH = 16 * 1024;

export function nearOf(text: string, patches: Patch[]): string[] {
  let left = LETTERS_MOST;
  return patches.map(({ start, end }) => {
    const near = text.slice(Math.max(0, start - BEFORE), end - start > REMOVED_MOST ? start : end);
    left -= near.length;
    return left < 0 ? '' : near;
  });
}

function nearest(text: string, words: string, at: number, from: number, reach: number): number {
  const first = Math.max(0, from, at - reach);
  const within = text.slice(first, at + words.length + reach);
  const middle = Math.max(0, at - first);
  const before = within.lastIndexOf(words, middle);
  const after = within.indexOf(words, middle);
  if (before < 0 && after < 0) return -1;
  return first + (after < 0 || (before >= 0 && middle - before <= after - middle) ? before : after);
}

function outsideTag(text: string, at: number): number {
  if (at > 0 && text.lastIndexOf('<', at - 1) > text.lastIndexOf('>', at - 1)) return text.indexOf('>', at) + 1 || text.length;
  return splitsPair(text, at) ? at + 1 : at;
}

function wordsOf(text: string): string {
  const open = [...text.matchAll(/<([\w-]+)/g)].map(([, name]) => name.toLowerCase());
  const whole = balanced(text) && open.every((name) => VOID.has(name) || text.toLowerCase().includes(`</${name}`));
  return whole ? text : text.replace(/<[^>]*>/g, ' ');
}

export function placeNear(text: string, patches: Patch[], near: string[] = []): Patch[] {
  const out: Patch[] = [];
  let [from, moved] = [0, 0];
  patches.forEach((patch, i) => {
    const before = Math.min(BEFORE, patch.start);
    const removed = patch.end - patch.start;
    const reach = i < SEARCHED_WHOLE ? text.length : REACH;
    const whole = near[i]?.length === before + removed ? [near[i]] : [];
    const place = (): Patch => {
      for (const words of [...whole, near[i]?.slice(0, before) ?? ''])
        for (let k = before; k >= Math.min(before, BEFORE_LEAST) && words.length > before - k; k >>= 1) {
          const at = nearest(text, words.slice(before - k), patch.start + moved - k, from - k, k === before ? reach : REACH);
          if (at < 0) continue;
          const same = words.length === before + removed;
          return { start: at + k, end: at + k + (same ? removed : 0), text: same ? patch.text : wordsOf(patch.text) };
        }
      const at = outsideTag(text, Math.min(Math.max(from, patch.start + moved), text.length));
      return { start: at, end: at, text: wordsOf(patch.text) };
    };
    const placed = place();
    moved = placed.start - patch.start;
    from = placed.end;
    if (placed.text || placed.end > placed.start) out.push(placed);
  });
  return valid(out, text.length, text) ? out : [];
}
