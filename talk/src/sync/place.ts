import { balanced, myers } from '../editor/merge.ts';
import { VOID } from '../editor/source.ts';
import { tokenize, type Range, type Token } from '../editor/tokens.ts';
import { apply, conflict, coreOf, diff, shift, spaceFirst, tokensOf, valid, type Patch } from '../session/patch.ts';

const BEFORE = 40;
const BEFORE_LEAST = 10;
const REMOVED_MOST = 1000;
const LETTERS_MOST = 64 * 1024;
const SEARCHED_WHOLE = 8;
const EXACT_MOST = 100;
const REACH = 16 * 1024;
const WORD_MOST = 100;
const WORDS_APART_MOST = 2000;
const TEXT = new Set('h1 h2 h3 h4 h5 h6 p li td th dt dd figcaption caption blockquote pre aside summary label'.split(' '));
const INLINE = new Set('a abbr b bdi bdo br cite code data dfn em i img kbd mark q s samp small span strong sub sup time u var wbr'.split(' '));

type Stretch = Range & { words: boolean };
type Open = { name: string; from: number; words: boolean; stretches: Stretch[] };
export type Id = [client: string, seq: number];
export type Part = Patch & { of?: Id; isJoined?: boolean };
type Wanted = { at: number; found: Part | null; exact: boolean; text: string; before: string };

export function nearOf(text: string, patches: Patch[]): string[] {
  let left = LETTERS_MOST;
  return patches.map(({ start, end }) => {
    const near = text.slice(Math.max(0, start - BEFORE), end - start > REMOVED_MOST ? start : end);
    left -= near.length;
    return left < 0 ? '' : near;
  });
}

const hasWords = (text: string, { start, end }: Range): boolean => /\S/.test(text.slice(start, end));

function stretchesOf(text: string, tokens: Token[]): Stretch[] {
  const out: Stretch[] = [];
  const open: Open[] = [];
  let words = false;
  const cut = (end: number) => {
    const top = open.at(-1);
    top?.stretches.push({ start: top.from, end, words });
    if (top) top.words ||= words;
    words = false;
  };
  const close = (end: number) => {
    cut(end);
    const { name, words: own, stretches } = open.pop()!;
    if (stretches.length === 1) stretches[0].words = true;
    if (TEXT.has(name) || (name === 'div' && own)) out.push(...stretches);
  };
  for (const token of tokens) {
    if (token.type === 'text') words ||= !token.raw && hasWords(text, token);
    if ((token.type !== 'start' && token.type !== 'end') || INLINE.has(token.name)) continue;
    if (token.type === 'start') {
      cut(token.start);
      if (!VOID.has(token.name) && !token.selfClosing) open.push({ name: token.name, from: token.end, words: false, stretches: [] });
    } else if (open.some(({ name }) => name === token.name)) {
      while (open.at(-1)!.name !== token.name) close(token.start);
      close(token.start);
    } else cut(token.start);
    const top = open.at(-1);
    if (top) top.from = token.end;
  }
  while (open.length) close(text.length);
  return out.sort((a, b) => a.start - b.start);
}

function lastFrom(list: Range[], at: number): number {
  let [low, high] = [0, list.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if (list[middle].start > at) high = middle;
    else low = middle + 1;
  }
  return low - 1;
}

class Elements {
  private readonly text: string;
  private readonly tokens: Token[];
  private readonly stretches: Stretch[];

  constructor(text: string, tokens = tokensOf(text)) {
    this.text = text;
    this.tokens = tokens;
    this.stretches = stretchesOf(text, tokens);
  }

  takes({ start, end, text }: Patch, exact: boolean): boolean {
    const i = lastFrom(this.tokens, start);
    const around = this.tokens.slice(Math.max(0, i - 1), i + 1).filter((token) => start <= token.end);
    if (around.some((token) => (token.type === 'text' ? token.raw : token.start < start && start < token.end))) return exact;
    if (this.holds({ start, end })) return true;
    if (!exact) return false;
    return (
      this.holds({ start, end: start }) ||
      around.some((token) => token.type === 'text' && hasWords(this.text, token)) ||
      !new Elements(text, tokenize(text)).loose
    );
  }

  endNear(at: number): number | null {
    let before = lastFrom(this.stretches, at);
    let after = before + 1;
    while (before >= 0 && !this.stretches[before].words) before--;
    while (after < this.stretches.length && !this.stretches[after].words) after++;
    const [one, other] = [this.stretches[before], this.stretches[after]];
    const near = !one || (other && other.start - at < at - one.end) ? other : one;
    return near ? near.start + this.text.slice(near.start, near.end).trimEnd().length : null;
  }

  private get loose(): boolean {
    return this.tokens.some((token) => token.type === 'text' && !token.raw && !this.holds(token) && hasWords(this.text, token));
  }

  private holds({ start, end }: Range): boolean {
    return end <= this.stretches[lastFrom(this.stretches, start)]?.end;
  }
}

function wordsOf(text: string, plain = false): string {
  if (!text.includes('<')) return text;
  const tokens = tokenize(text);
  const closed = new Set(tokens.map((token) => token.type === 'end' && token.name));
  const inline = (token: Token) => token.type === 'text' || ((token.type === 'start' || token.type === 'end') && INLINE.has(token.name));
  const whole = (token: Token) => token.type !== 'start' || VOID.has(token.name) || closed.has(token.name);
  if (!plain && tokens.every((token) => inline(token) && whole(token)) && balanced(text)) return text;
  return tokens
    .map((token) => (token.type !== 'text' ? ' ' : token.raw ? '' : text.slice(token.start, token.end)))
    .join('')
    .replace(/\s+/g, ' ');
}

function inOrder(text: string, patches: Part[]): Part[] {
  const out: Part[] = [];
  for (const patch of patches.sort((a, b) => a.start - b.start)) {
    const start = Math.max(patch.start, out.at(-1)?.end ?? 0);
    const end = Math.max(start, patch.end);
    if (patch.text || end > start) out.push({ ...patch, start, end });
  }
  return valid(out, text.length, text) ? out : [];
}

const CJK = '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}';
const LETTER = new RegExp(`(?![${CJK}])[\\p{L}\\p{M}\\p{N}_]`, 'u');
const UNIT = new RegExp(`</?[A-Za-z](?:[^<>"']|"[^"]*"|'[^']*')*>|&#?\\w+;|(?:(?![${CJK}])[\\p{L}\\p{M}\\p{N}_])+|[^]`, 'gu');

function lettersTo(text: string, at: number, step: 1 | -1): number {
  let k = 0;
  while (k <= WORD_MOST && LETTER.test(text[step > 0 ? at + k : at - k - 1] ?? '')) k++;
  return k > WORD_MOST ? 0 : k;
}

function afterWord(text: string, patch: Patch): Patch {
  const isApart = patch.start === patch.end && !LETTER.test(patch.text[0] ?? '') && LETTER.test(text[patch.start - 1] ?? '');
  const at = patch.start + (isApart ? lettersTo(text, patch.start, 1) : 0);
  return isApart ? { ...patch, start: at, end: at } : patch;
}

function spacedOut(text: string, patches: Part[]): Part[] {
  const out: Part[] = [];
  for (const [i, patch] of patches.entries()) {
    const [, first, words, last] = (patch.start === patch.end && /^( ?)(\S|\S[^]*\S)( ?)$/.exec(patch.text)) || [];
    if (!first && !last) {
      out.push(patch);
      continue;
    }
    const before = out.at(-1)?.end === patch.start && out.at(-1)!.text ? out.at(-1)!.text : text.slice(Math.max(0, patch.start - 1), patch.start);
    const after = patches[i + 1]?.start === patch.end && patches[i + 1].text ? patches[i + 1].text : text.slice(patch.end, patch.end + 2);
    const lead = patch.isJoined ? first : /\s$/.test(before) || (!first && /(^|>)$/.test(before)) ? '' : ' ';
    const isApart = LETTER.test(after[0] ?? '') || (last && /^(?!<\/)[^\s.,;:!?]/.test(after));
    out.push({ ...patch, text: lead + words + (patches[i + 1]?.isJoined ? last : isApart ? ' ' : '') });
  }
  return out;
}

function placed(text: string, wanted: Wanted[]): Part[] {
  if (!wanted.length) return [];
  const elements = new Elements(text);
  const isMarked = (found: Patch) => found.text.includes('<') || text.slice(found.start, found.end).includes('<');
  const atEnd = ({ at, found, before }: Wanted, words: string): Part[] => {
    const end = /\S/.test(words) ? elements.endNear(at) : null;
    if (end === null) return [];
    const last = /\S+$/.exec(before)?.[0];
    const apart = !found?.isJoined && /^\S/.test(words) && /\S/.test(text[end - 1]) && !(last && text.endsWith(last, end));
    return [{ ...found, start: end, end, text: apart ? ` ${words}` : words }];
  };
  const groups: Wanted[][] = [];
  for (const want of wanted) {
    const last = groups.at(-1)?.at(-1);
    const isNext = want.found?.isJoined && last?.found?.end === want.found.start && want.found.start === want.found.end && last.exact === want.exact;
    if (isNext) groups.at(-1)!.push(want);
    else groups.push([want]);
  }
  const put = (plain: boolean) =>
    groups.flatMap((group): Part[] => {
      const { exact } = group[0];
      const ones = group.flatMap(({ found }) =>
        found && plain && isMarked(found) ? { ...found, end: found.start, text: wordsOf(found.text, true) } : (found ?? []),
      );
      if (ones.length && elements.takes({ ...ones[0], text: ones.map(({ text: words }) => words).join('') }, exact)) return ones;
      return group.flatMap((want, i) => [...(exact && ones[i] ? [{ ...ones[i], text: '' }] : []), ...atEnd(want, wordsOf(want.text, plain))]);
    });
  const all = inOrder(text, put(false));
  const isWhole = !wanted.some(({ found }) => found && isMarked(found)) || !balanced(text) || balanced(apply(text, all));
  return spacedOut(text, isWhole ? all : inOrder(text, put(true)));
}

function nearest(text: string, words: string, at: number, reach: number): number {
  const first = Math.max(0, at - reach);
  const within = text.slice(first, at + words.length + reach);
  const middle = Math.max(0, at - first);
  const before = within.lastIndexOf(words, middle);
  const after = within.indexOf(words, middle);
  if (before < 0 && after < 0) return -1;
  return first + (after < 0 || (before >= 0 && middle - before <= after - middle) ? before : after);
}

export function placeExact(text: string, patches: Patch[], near: string[] = []): Patch[] | null {
  if (patches.length > EXACT_MOST) return null;
  const wanted: Wanted[] = [];
  for (const [i, patch] of patches.entries()) {
    const before = Math.min(BEFORE, patch.start);
    const length = before + patch.end - patch.start;
    const at = near[i]?.length === length && length >= BEFORE_LEAST ? text.indexOf(near[i]) : -1;
    if (at < 0 || text.includes(near[i], at + 1) || (before < BEFORE && at > 0)) return null;
    const isJoined = patch.start === patches[i - 1]?.start;
    const found = { ...afterWord(text, { ...patch, start: at + before, end: at + length }), isJoined };
    wanted.push({ at: found.start, found, exact: true, text: patch.text, before: near[i].slice(0, before) });
  }
  return placed(text, wanted);
}

export function placeNear(text: string, patches: Patch[], near: string[] = []): Patch[] {
  let moved = 0;
  const wanted = patches.map((patch, i): Wanted => {
    const before = Math.min(BEFORE, patch.start);
    const removed = patch.end - patch.start;
    const reach = i < SEARCHED_WHOLE ? text.length : REACH;
    const lead = near[i]?.slice(0, before) ?? '';
    const find = (): { found: Patch; exact: boolean } | null => {
      for (const words of near[i]?.length === before + removed ? [near[i], lead] : [lead])
        for (let k = before; k >= Math.min(before, BEFORE_LEAST) && words.length > before - k; k >>= 1) {
          const at = nearest(text, words.slice(before - k), patch.start + moved - k, k === before ? reach : REACH);
          if (at < 0) continue;
          const same = words.length === before + removed;
          const found = afterWord(text, { start: at + k, end: at + k + (same ? removed : 0), text: same ? patch.text : wordsOf(patch.text) });
          return { found, exact: same && k === before };
        }
      return null;
    };
    const { found, exact } = find() ?? { found: null, exact: false };
    if (found) moved = found.start - patch.start;
    const isInTag = lead.lastIndexOf('<') > lead.lastIndexOf('>');
    return { at: patch.start + moved, found, exact, text: isInTag ? '' : patch.text, before: lead };
  });
  return placed(text, wanted);
}

function apartFrom(patch: Part, others: Patch[]): Part[] {
  const hits = others.filter((other) => conflict(patch, other));
  if (!hits.length) return [patch];
  const at = hits.find(({ start, end }) => start < patch.start && patch.start < end)?.end ?? patch.start;
  const out: Part[] = [{ ...patch, start: at, end: at }];
  let from = at;
  for (const { start, end } of [...hits, { start: patch.end, end: patch.end }]) {
    if (start > from) out.push({ of: patch.of, start: from, end: start, text: '' });
    from = Math.max(from, end);
  }
  return out;
}

function wordsIn(base: string, { start, end, text }: Patch): Patch[] {
  if (start === end || !text) return [{ start, end, text }];
  const [old, now] = [base.slice(start, end).match(UNIT) ?? [], text.match(UNIT) ?? []];
  const places = [start];
  for (const unit of old) places.push(places.at(-1)! + unit.length);
  const hunks = myers(old, now, WORDS_APART_MOST);
  return hunks ? hunks.map(({ a0, a1, b0, b1 }) => ({ start: places[a0], end: places[a1], text: now.slice(b0, b1).join('') })) : [{ start, end, text }];
}

export function byWord(base: string, patches: Patch[], isWhole = false): Patch[] {
  const wide: Patch[] = [];
  for (const patch of patches) {
    const isInWord = LETTER.test(base[patch.start - 1] ?? '') && LETTER.test(base[patch.end] ?? '');
    if (!isInWord && !isWhole && (patch.start === patch.end || !patch.text)) {
      wide.push({ ...patch });
      continue;
    }
    const start = patch.start - lettersTo(base, patch.start, -1);
    const end = patch.end + lettersTo(base, patch.end, 1);
    const last = wide.at(-1);
    if (last && start < last.end) {
      last.text =
        last.text.slice(0, last.text.length - Math.max(0, last.end - patch.start)) +
        base.slice(last.end, patch.start) +
        patch.text +
        base.slice(patch.end, end);
      last.end = end;
    } else wide.push({ start, end, text: base.slice(start, patch.start) + patch.text + base.slice(patch.end, end) });
  }
  const words = wide.flatMap((patch) => wordsIn(base, patch));
  return spaceFirst(base, isWhole ? words : words.map((patch) => coreOf(base, patch) ?? patch));
}

function wordBefore(text: string, { start, end, text: words }: Patch): string {
  return start === end && LETTER.test(words[0] ?? '') ? text.slice(start - lettersTo(text, start, -1), start) : '';
}

function withWord(text: string, word: string, found: Part): Part {
  if (!word || text.endsWith(word, found.start)) return found;
  const places = [...text.matchAll(new RegExp(`(?<!${LETTER.source})${word}(?!${LETTER.source})`, 'gu'))];
  const at = places[0]?.index + word.length;
  return places.length === 1 ? { ...found, start: at, end: at } : found;
}

export function carried(from: string, text: string, patches: Part[], others = byWord(from, diff(from, text), true)): Part[] {
  if (!patches.length) return [];
  const list = patches[0].of ? patches : byWord(from, patches);
  const apart = list.flatMap((patch) => apartFrom(patch, others).map((part) => ({ part, word: wordBefore(from, patch) })));
  const moved = shift(
    apart.map(({ part }) => part),
    others,
  )!;
  const wanted = apart.map(({ part, word }, i): Wanted => {
    const found = withWord(text, word, { ...part, ...moved[i] });
    return { at: found.start, found, exact: true, text: part.text, before: from.slice(Math.max(0, part.start - BEFORE), part.start) };
  });
  return placed(text, wanted);
}

export type Cut = { of?: Id; isOut: boolean };
type Piece = Cut & { text: string; isCut: boolean; cut?: Cut };
export type Split = { shared: string; patches: Part[] };

export function without(text: string, changes: (Patch & Cut)[][]): Split {
  let pieces: Piece[] = [{ text, isOut: false, isCut: false }];
  for (const patches of changes) {
    if (!patches.length) continue;
    const next: Piece[] = [];
    let [i, offset, at] = [0, 0, 0];
    const take = (to: number, cut?: Cut) => {
      while (at < to) {
        const piece = pieces[i];
        const end = piece.isCut ? piece.text.length : Math.min(offset + to - at, piece.text.length);
        next.push({ ...piece, text: piece.text.slice(offset, end), ...(!piece.isCut && cut && { isCut: true, cut }) });
        if (!piece.isCut) at += end - offset;
        [i, offset] = end === piece.text.length ? [i + 1, 0] : [i, end];
      }
    };
    for (const [k, { start, end, text: added, of, isOut }] of patches.entries()) {
      const from = at;
      take(start);
      const split = start === end && at > from && offset && pieces[i].isOut ? pieces[i].text : '';
      let words = added;
      if (/^\S[^]* $/.test(added) && split[0] === ' ' && split[offset - 1] === ' ') {
        next.at(-1)!.text = next.at(-1)!.text.slice(0, -1);
        [offset, at] = [offset - 1, at - 1];
        words = ` ${added.slice(0, -1)}`;
      } else if (/^ [^]*\S$/.test(added) && /^\S[^]* $/.test(split) && split[offset] === ' ' && patches[k + 1]?.start !== start) {
        take(start + 1);
        words = `${added.slice(1)} `;
      } else take(end, { of, isOut });
      if (words) next.push({ text: words, of, isOut, isCut: false });
    }
    if (offset) next.push({ ...pieces[i], text: pieces[i++].text.slice(offset) });
    pieces = [...next, ...pieces.slice(i)];
  }
  const shared: string[] = [];
  const patches: Part[] = [];
  let at = 0;
  for (const { text: words, of, isOut, isCut, cut } of pieces) {
    if (!words || (isCut && (isOut || !cut!.isOut))) continue;
    const last = patches.at(-1);
    const isAt = last?.end === at;
    if (isOut && isAt && String(last.of) === String(of)) last.text += words;
    else if (isOut) patches.push({ start: at, end: at, text: words, of, isJoined: isAt && last.text !== '' });
    if (isOut) continue;
    shared.push(words);
    at += words.length;
    if (isCut) patches.push({ start: at - words.length, end: at, text: '', of: cut!.of });
  }
  return { shared: shared.join(''), patches };
}
