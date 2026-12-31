import { around, cut } from './decks.ts';
import { mergeTexts } from './patch.ts';
import { matchSlides, slidesOf, type Slide } from './slides.ts';

export type SlideConflict = { ours: number; theirs: number; number: number };

function freeCodes(texts: string[], count: number): number | null {
  const used = texts.join('');
  for (let start = 0xe000; start + count <= 0xf900; start += count) {
    if (!new RegExp(`[\\u${start.toString(16)}-\\u${(start + count - 1).toString(16)}]`).test(used)) return start;
  }
  return null;
}

export function mergeDecks(base: string, ours: string, theirs: string, kept: (slide: string) => boolean = () => false): { text: string; conflicts: SlideConflict[] } {
  if (ours === theirs || base === theirs) return { text: ours, conflicts: [] };
  if (base === ours) return { text: theirs, conflicts: [] };
  const [b, o, t] = [base, ours, theirs].map((text) => slidesOf(text));
  const [bt, ot, tt] = [cut(base, b), cut(ours, o), cut(theirs, t)];
  const toOurs = matchSlides(bt, ot).to, toTheirs = matchSlides(bt, tt).to;
  const total = Math.max(1, b.length + o.length + t.length);
  const first = freeCodes([base, ours, theirs], total);
  if (first === null) throw new Error('index.html has no free characters for the merge');
  const code = (n: number) => String.fromCharCode(first + n);
  const codeO: string[] = [], codeT: string[] = [];
  toOurs.forEach((j, i) => j >= 0 && (codeO[j] = code(i)));
  toTheirs.forEach((j, i) => j >= 0 && (codeT[j] = code(i)));
  const added = new Map<string, string[]>();
  ot.forEach((s, j) => {
    if (codeO[j]) return;
    codeO[j] = code(b.length + j);
    added.set(s, [...(added.get(s) ?? []), codeO[j]]);
  });
  tt.forEach((s, j) => (codeT[j] ??= added.get(s)?.shift() ?? code(b.length + o.length + j)));
  const seq = (text: string, slides: Slide[], codes: string[]) => {
    let k = 0;
    return around(text, slides, '\0').replace(/\0/g, () => codes[k++]);
  };
  const keep = (text: string, mine: Int32Array, other: Int32Array, texts: string[]) => {
    for (let i = 0; i < b.length; i++) {
      if (mine[i] >= 0 || other[i] < 0 || texts[other[i]] === bt[i]) continue;
      let at = -1;
      for (let k = i - 1; k >= 0 && at < 0; k--) at = text.indexOf(code(k));
      if (at < 0) at = Math.max(0, text.search(new RegExp(`[${code(0)}-${code(total - 1)}]`)) - 1);
      text = text.slice(0, at + 1) + code(i) + text.slice(at + 1);
    }
    return text;
  };
  const merged = mergeTexts(
    seq(base, b, b.map((_, i) => code(i))),
    keep(seq(theirs, t, codeT), toTheirs, toOurs, ot),
    keep(seq(ours, o, codeO), toOurs, toTheirs, tt),
    true,
  );
  const conflicts: SlideConflict[] = [];
  const bodyOf = new Map<string, string>();
  ot.forEach((s, j) => bodyOf.set(codeO[j], s));
  tt.forEach((s, j) => {
    const mine = codeO.indexOf(codeT[j]);
    const was = codeT[j].charCodeAt(0) - first;
    if (mine < 0) return void bodyOf.set(codeT[j], s);
    if (was >= b.length || ot[mine] === s || bt[was] === s) return;
    if (ot[mine] === bt[was]) return void bodyOf.set(codeT[j], s);
    if (!kept(s)) conflicts.push({ ours: mine, theirs: j, number: o[mine].number });
  });
  const put = new Set<string>();
  const text = merged.replace(new RegExp(`[${code(0)}-${code(total - 1)}]`, 'g'), (c) => {
    if (put.has(c)) return '';
    put.add(c);
    return bodyOf.get(c) ?? '';
  });
  return { text, conflicts: conflicts.sort((x, y) => x.ours - y.ours) };
}
