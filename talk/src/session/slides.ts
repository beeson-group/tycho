import { classesOf, decodeAttr, tokenize, type Token } from '../editor/tokens.ts';

export type Slide = {
  start: number;
  end: number;
  open: number;
  number: number;
};

export type SlideChanges = { slides: number[]; removed?: { slides: number[]; elements: number } };

type Range = { start: number; end: number };

const CELLS = 1 << 18;

export const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);

const visibility = (t: Token): string => {
  if (t.type !== 'start') return '';
  const a = t.attrs.find((x) => x.name === 'data-visibility');
  return a?.value ? decodeAttr(a.value) : '';
};

type Section = { start: number; open: number; end: number; vis: string; classes: string[]; inner: Section[] };

const SECTION_SCAN = /<(\/?)(?:section|script|style|xmp|iframe|noembed|noframes|textarea|title)(?=[\s/>]|$)|<!--/gi;
const isSpaceChar = (c: string) => c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f';

function findRawClose(html: string, name: string, from: number): number {
  const n = html.length;
  const len = name.length;
  for (let k = html.indexOf('<', from); k >= 0; k = html.indexOf('<', k + 1)) {
    if (html[k + 1] !== '/') continue;
    const after = html[k + 2 + len] ?? '>';
    if (!(isSpaceChar(after) || after === '/' || after === '>')) continue;
    if (html.slice(k + 2, k + 2 + len).toLowerCase() === name) {
      const end = html.indexOf('>', k + 2 + len);
      return end < 0 ? n : end + 1;
    }
  }
  return n;
}

function scanTagEnd(html: string, from: number): { end: number; selfClosing: boolean } {
  const n = html.length;
  let j = from;
  let quote = 0;
  let last = 0;
  while (j < n) {
    const c = html.charCodeAt(j);
    if (quote) {
      if (c === quote) quote = 0;
    } else if (c === 34 || c === 39) {
      quote = c;
    } else if (c === 62) {
      return { end: j + 1, selfClosing: last === 47 };
    } else if (c !== 32 && c !== 9 && c !== 10 && c !== 13 && c !== 12) {
      last = c;
    }
    j++;
  }
  return { end: n, selfClosing: false };
}

function scanSections(text: string): Section[] {
  const tops: Section[] = [];
  const stack: Section[] = [];
  const n = text.length;
  SECTION_SCAN.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = SECTION_SCAN.exec(text)) !== null) {
    const i = m.index;
    const prevLt = text.lastIndexOf('<', i - 1);
    const prevGt = text.lastIndexOf('>', i - 1);
    if (prevLt > prevGt) continue;
    if (m[0] === '<!--') {
      let end: number;
      if (text.startsWith('>', i + 4)) end = i + 5;
      else if (text.startsWith('->', i + 4)) end = i + 6;
      else {
        const k = text.indexOf('-->', i + 4);
        end = k < 0 ? n : k + 3;
      }
      SECTION_SCAN.lastIndex = end;
      continue;
    }
    const closing = m[1] === '/';
    const name = m[0].slice(closing ? 2 : 1).toLowerCase();
    if (closing) {
      const k = text.indexOf('>', i + m[0].length);
      const end = k < 0 ? n : k + 1;
      SECTION_SCAN.lastIndex = end;
      if (name === 'section' && stack.length) stack.pop()!.end = end;
      continue;
    }
    const { end, selfClosing } = scanTagEnd(text, i + m[0].length);
    if (name === 'section') {
      const tok = tokenize(text.slice(i, end))[0];
      const s: Section = {
        start: i,
        open: end,
        end: n,
        vis: tok ? visibility(tok) : '',
        classes: tok ? classesOf(tok) : [],
        inner: [],
      };
      if (stack.length) stack[0].inner.push(s);
      else tops.push(s);
      if (!selfClosing) stack.push(s);
      SECTION_SCAN.lastIndex = end;
    } else {
      SECTION_SCAN.lastIndex = selfClosing ? end : findRawClose(text, name, end);
    }
  }
  return tops;
}

export function slidesOf(text: string, tokens?: Token[]): Slide[] {
  let tops: Section[];
  if (!tokens) {
    tops = scanSections(text);
  } else {
    tops = [];
    const stack: Section[] = [];
    for (const t of tokens) {
      if (t.type === 'start' && t.name === 'section') {
        const s: Section = { start: t.start, open: t.end, end: text.length, vis: visibility(t), classes: classesOf(t), inner: [] };
        if (stack.length) stack[0].inner.push(s);
        else tops.push(s);
        if (!t.selfClosing) stack.push(s);
      } else if (t.type === 'end' && t.name === 'section' && stack.length) {
        stack.pop()!.end = t.end;
      }
    }
  }
  const out: Slide[] = [];
  let place = 0;
  let past = 0;
  let appendix = false;
  for (const top of tops) {
    if (top.vis !== 'hidden') place++;
    const shown = top.vis === 'hidden' ? place + 1 : place;
    const uncounted = top.vis === 'uncounted' || (!top.vis && (appendix || top.classes.some((c) => c === 'title' || c === 'section' || c === 'closing')));
    if (!appendix && top.classes.includes('closing')) appendix = true;
    if (top.inner.length === 0) {
      out.push({ start: top.start, end: top.end, open: top.open, number: shown });
      if (!uncounted && top.vis !== 'hidden') past++;
      continue;
    }
    for (let i = 0; i < top.inner.length; i++) {
      const s = top.inner[i];
      const leaf = !(i + 1 < top.inner.length && top.inner[i + 1].start < s.end);
      if (leaf) out.push({ start: s.start, end: s.end, open: s.open, number: past + 1 });
      if (s.vis !== 'uncounted') past++;
    }
  }
  return out;
}

export function childrenOf(html: string): (Range & { name: string; open: number })[] {
  const out: (Range & { name: string; open: number })[] = [];
  const stack: { name: string; start: number; open: number }[] = [];
  const opened = new Map<string, number>();
  for (const t of tokenize(html)) {
    if (t.type === 'start') {
      if (stack.length === 1 && (VOID.has(t.name) || t.selfClosing)) out.push({ start: t.start, end: t.end, name: t.name, open: t.end });
      if (!VOID.has(t.name) && !t.selfClosing) {
        stack.push({ name: t.name, start: t.start, open: t.end });
        opened.set(t.name, (opened.get(t.name) ?? 0) + 1);
      }
    } else if (t.type === 'end') {
      if (!opened.get(t.name)) continue;
      let at = stack.length - 1;
      while (stack[at].name !== t.name) at--;
      if (at === 1) out.push({ start: stack[1].start, end: t.end, name: t.name, open: stack[1].open });
      for (const s of stack.splice(at)) opened.set(s.name, opened.get(s.name)! - 1);
    }
  }
  return out;
}

export function pairs(a: string[], b: string[], half = false, mid = false): { i: number; j: number; same: boolean }[] {
  const out: { i: number; j: number; same: boolean }[] = [];
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) out.push({ i: pre, j: pre, same: true }), pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const n = a.length - pre - suf, m = b.length - pre - suf;
  const anchors = (n + 1) * (m + 1) > CELLS ? uniqueAnchors(a.slice(pre, pre + n), b.slice(pre, pre + m)) : lcsAnchors(a.slice(pre, pre + n), b.slice(pre, pre + m));
  anchors.push([n, m]);
  let i0 = 0, j0 = 0;
  for (const [ai, aj] of anchors) {
    for (const [x, y] of bestPairs(a.slice(pre + i0, pre + ai), b.slice(pre + j0, pre + aj), half, mid)) out.push({ i: pre + i0 + x, j: pre + j0 + y, same: false });
    if (ai < n) out.push({ i: pre + ai, j: pre + aj, same: true });
    i0 = ai + 1;
    j0 = aj + 1;
  }
  for (let k = suf; k > 0; k--) out.push({ i: a.length - k, j: b.length - k, same: true });
  return out;
}

function lcsAnchors(a: string[], b: string[]): [number, number][] {
  const n = a.length, m = b.length;
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
  const anchors: [number, number][] = [];
  for (let i = 0, j = 0; i < n && j < m; ) {
    if (a[i] === b[j]) anchors.push([i++, j++]);
    else if (lcs[i + 1][j] >= lcs[i][j + 1]) i++;
    else j++;
  }
  return anchors;
}

function uniqueAnchors(a: string[], b: string[]): [number, number][] {
  const once = (parts: string[]) => {
    const at = new Map<string, number>();
    parts.forEach((p, i) => at.set(p, at.has(p) ? -1 : i));
    return at;
  };
  const inA = once(a), inB = once(b);
  const both: [number, number][] = [];
  a.forEach((p, i) => {
    const j = inB.get(p);
    if (j !== undefined && j >= 0 && inA.get(p) === i) both.push([i, j]);
  });
  const tails: number[] = [];
  const prev = new Int32Array(both.length);
  both.forEach(([, j], k) => {
    let lo = 0, hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (both[tails[mid]][1] < j) lo = mid + 1;
      else hi = mid;
    }
    prev[k] = lo > 0 ? tails[lo - 1] : -1;
    tails[lo] = k;
  });
  const out: [number, number][] = [];
  for (let k = tails.length ? tails[tails.length - 1] : -1; k >= 0; k = prev[k]) out.push(both[k]);
  return out.reverse();
}

export const shared = (x: string, y: string) => {
  let p = 0;
  while (p < x.length && p < y.length && x[p] === y[p]) p++;
  let s = 0;
  while (s < x.length - p && s < y.length - p && x[x.length - 1 - s] === y[y.length - 1 - s]) s++;
  return p + s;
};

function bestPairs(a: string[], b: string[], half: boolean, mid: boolean): [number, number][] {
  const n = a.length, m = b.length;
  if (n === 0 || m === 0) return [];
  if (half) return closePairs(a, b, mid);
  if (n === m) return a.map((_, i) => [i, i]);
  const k = Math.min(n, m);
  if ((n + 1) * (m + 1) > CELLS) return Array.from({ length: k }, (_, i) => [i, i]);
  const [short, long, flip] = n < m ? [a, b, false] : [b, a, true];
  const score: number[][] = Array.from({ length: k + 1 }, () => new Array(long.length + 1).fill(-Infinity));
  for (let j = 0; j <= long.length; j++) score[0][j] = 0;
  for (let i = 1; i <= k; i++) for (let j = i; j <= long.length; j++) score[i][j] = Math.max(score[i][j - 1], score[i - 1][j - 1] + shared(short[i - 1], long[j - 1]));
  const out: [number, number][] = [];
  for (let i = k, j = long.length; i > 0; j--) {
    if (score[i][j] !== score[i][j - 1]) {
      out.push(flip ? [j - 1, i - 1] : [i - 1, j - 1]);
      i--;
    }
  }
  return out.reverse();
}

const inner = (x: string) => x.slice(x.indexOf('>') + 1, x.lastIndexOf('<')).replace(/\s+/g, ' ').trim();
const words = (x: string) => x.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();

function core(x: string, y: string) {
  if (x.length > y.length) [x, y] = [y, x];
  x = ` ${x} `;
  const h = x.length >> 1, hoistedMiddle = x[h];
  let k = y.length, b = 0, p = -1;
  while (k > 0 && ~(p = y.indexOf(hoistedMiddle, ++p))) {
    let l = h, r = h;
    while (x[--l] === y[l + p - h]);
    while (x[++r] === y[r + p - h]);
    k -= r - l;
    while (++l < r && x[l] !== ' ');
    while (--r > l && x[r] !== ' ');
    let s = r, w = 2;
    while (w && --s > l) if (x[s] === ' ') w--;
    if (!w) b = Math.max(b, r - l + 1);
  }
  return b;
}

function closePairs(a: string[], b: string[], mid: boolean): [number, number][] {
  const n = a.length, m = b.length;
  if ((n + 1) * (m + 1) > CELLS) return [];
  const wa = a.map(words), wb = b.map(words);
  const ia = a.map(inner), ib = b.map(inner);
  const gain = (i: number, j: number) => {
    const [x, y] = wa[i] || wb[j] ? [wa[i], wb[j]] : [ia[i], ib[j]];
    const s = Math.max(shared(x, y), mid && (i === j || n - i === m - j) ? core(x, y) : 0);
    return s > 0 && 2 * s >= Math.min(x.length, y.length) ? s : -1;
  };
  const score = Array.from({ length: n + 1 }, () => new Float64Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      const g = gain(i, j);
      score[i][j] = Math.max(score[i + 1][j], score[i][j + 1], g < 0 ? -1 : g + score[i + 1][j + 1]);
    }
  }
  const out: [number, number][] = [];
  for (let i = 0, j = 0; i < n && j < m; ) {
    const g = gain(i, j);
    if (g >= 0 && score[i][j] === g + score[i + 1][j + 1]) out.push([i++, j++]);
    else if (score[i][j] === score[i + 1][j]) i++;
    else j++;
  }
  return out;
}

type Key = { bare: boolean; name: string; first: string; tag: string };
function keyOf(x: string): Key {
  const c = childrenOf(x)[0];
  const first = c ? words(x.slice(c.start, c.end)) : '';
  return { bare: !words(x), name: c?.name ?? '', first, tag: c && !first ? x.slice(c.start, c.open) : '' };
}

const sameSlide = (x: Key, y: Key) => (x.bare || y.bare ? x.name === y.name : x.first ? x.first === y.first : !y.first && x.tag !== '' && x.tag === y.tag);

export function pairInPlace(to: Int32Array, m: number, textA: (i: number) => string, textB: (j: number) => string): void {
  const n = to.length;
  const used = new Uint8Array(m);
  let free = 0;
  for (let i = 0; i < n; i++) {
    if (to[i] >= 0) used[to[i]] = 1;
    else free++;
  }
  if (!free || n - free === m) return;
  const keysB = new Map<number, Key>();
  const keyB = (j: number) => keysB.get(j) ?? keysB.set(j, keyOf(textB(j))).get(j)!;
  let prev = -1;
  let after = -1;
  for (let i = 0; i < n; i++) {
    if (to[i] >= 0) {
      prev = to[i];
      after = -1;
      continue;
    }
    if (after <= i) for (after = i + 1; after < n && !(to[after] > prev); ) after++;
    const end = after < n ? to[after] : m;
    let key: Key | null = null;
    for (let j = prev + 1; j < end; j++) {
      if (used[j]) continue;
      key ??= keyOf(textA(i));
      if (!sameSlide(key, keyB(j))) continue;
      to[i] = j;
      used[j] = 1;
      prev = j;
      break;
    }
  }
}

export function matchSlides(a: string[], b: string[]): { to: Int32Array; matched: { i: number; j: number; same: boolean }[]; past: Set<number> } {
  const matched = pairs(a, b, true, true);
  const to = new Int32Array(a.length).fill(-1);
  for (const p of matched) to[p.i] = p.j;
  const free = new Map<string, number[]>();
  const paired = new Set(matched.map((p) => p.j));
  b.forEach((t, j) => {
    if (paired.has(j)) return;
    const list = free.get(t);
    if (list) list.push(j);
    else free.set(t, [j]);
  });
  const past = new Set<number>();
  a.forEach((t, i) => {
    const list = to[i] < 0 ? free.get(t) : undefined;
    if (!list?.length) return;
    let k = 0;
    for (let x = 1; x < list.length; x++) if (Math.abs(list[x] - i) < Math.abs(list[k] - i)) k = x;
    past.add((to[i] = list.splice(k, 1)[0]));
  });
  const moved = Int32Array.from(to);
  pairInPlace(to, b.length, (i) => a[i], (j) => b[j]);
  to.forEach((j, i) => {
    if (j >= 0 && moved[i] < 0) matched.push({ i, j, same: false });
  });
  return { to, matched, past };
}

export function slideChanges(before: string, beforeSlides: Slide[], after: string, afterSlides: Slide[], marks: Range[]): SlideChanges {
  const a = beforeSlides.map((s) => before.slice(s.start, s.end));
  const b = afterSlides.map((s) => after.slice(s.start, s.end));
  const { to, matched, past } = matchSlides(a, b);
  const same = new Set(matched.filter((p) => p.same).map((p) => p.j));
  const slides = new Set<number>();
  afterSlides.forEach((s, j) => {
    if (past.has(j)) slides.add(s.number);
    if (!same.has(j) && marks.some((m) => (m.start < m.end ? m.start < s.end && s.start < m.end : s.start < m.start && m.start < s.end))) slides.add(s.number);
  });
  const gone = beforeSlides.filter((_, i) => to[i] < 0).map((s) => s.number);
  let elements = 0;
  for (const p of matched) {
    if (p.same) continue;
    const x = childrenOf(a[p.i]).map((r) => a[p.i].slice(r.start, r.end));
    const y = childrenOf(b[p.j]).map((r) => b[p.j].slice(r.start, r.end));
    elements += x.length - pairs(x, y).length;
  }
  const out: SlideChanges = { slides: [...slides].sort((x, y) => x - y) };
  if (gone.length || elements) out.removed = { slides: [...new Set(gone)].sort((x, y) => x - y), elements };
  return out;
}
