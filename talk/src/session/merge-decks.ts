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
  const gaps = new Map<string, string>();
  const seq = (text: string, slides: Slide[], codes: string[]) => {
    let k = 0;
    return around(text, slides, '\0').replace(/(\s*)\0/g, (_, gap: string) => {
      if (!gaps.has(codes[k])) gaps.set(codes[k], gap);
      return codes[k++];
    });
  };
  const [seqO, seqT, seqB] = [seq(ours, o, codeO), seq(theirs, t, codeT), seq(base, b, b.map((_, i) => code(i)))];
  const changed = (texts: string[], place: number, i: number) => place >= 0 && texts[place] !== bt[i];
  const gone = new Set(bt.flatMap((_, i) => (toOurs[i] < 0 && !changed(tt, toTheirs[i], i)) || (toTheirs[i] < 0 && !changed(ot, toOurs[i], i)) ? [code(i)] : []));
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
  const anySlide = new RegExp(`[${code(0)}-${code(total - 1)}]`, 'g');
  const put = new Set<string>();
  let merged = mergeTexts(seqB, seqT, seqO, true).replace(anySlide, (c) => {
    if (put.has(c) || gone.has(c)) return '';
    put.add(c);
    return c;
  });
  for (const [side, codes] of [[seqO, codeO], [seqT, codeT]] as const) {
    codes.forEach((c, j) => {
      if (put.has(c) || gone.has(c)) return;
      const before = codes.slice(0, j).filter((x) => put.has(x)).at(-1);
      let at = before ? merged.indexOf(before) + 1 : merged.search(anySlide);
      if (at < 0) merged = side.replace(anySlide, (x) => (x === c ? c : ''));
      else {
        while (before && put.has(merged[at]) && !codes.includes(merged[at])) at++;
        merged = merged.slice(0, at) + c + merged.slice(at);
      }
      put.add(c);
    });
  }
  const text = merged.replace(anySlide, (c) => (gaps.get(c) ?? '') + (bodyOf.get(c) ?? ''));
  return { text, conflicts: conflicts.sort((x, y) => x.ours - y.ours) };
}
