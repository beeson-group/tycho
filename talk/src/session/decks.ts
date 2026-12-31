import { childrenOf, matchSlides, slidesOf, type Slide } from './slides.ts';

export type SlideChange = { kind: 'M' | 'A' | 'D'; before: number; after: number; number: number };
export type DeckChanges = { slides: SlideChange[]; outside: boolean };

export const cut = (text: string, slides: Slide[]): string[] => slides.map((s) => text.slice(s.start, s.end));

export function around(text: string, slides: Slide[], between = ''): string {
  let out = '';
  let at = 0;
  for (const s of slides) {
    out += text.slice(at, s.start) + between;
    at = s.end;
  }
  return out + text.slice(at);
}

const bare = (text: string): string => text.replace(/\s+/g, ' ');

function aroundEqual(before: string, x: Slide[], after: string, y: Slide[]): boolean {
  if (x.length !== y.length) return false;
  let a = 0;
  let b = 0;
  for (let i = 0; i < x.length; i++) {
    if (before.slice(a, x[i].start) !== after.slice(b, y[i].start)) return false;
    a = x[i].end;
    b = y[i].end;
  }
  return before.slice(a) === after.slice(b);
}

function hasNonSpaceAround(text: string, slides: Slide[]): boolean {
  let at = 0;
  for (const s of slides) {
    if (/\S/.test(text.slice(at, s.start))) return true;
    at = s.end;
  }
  return /\S/.test(text.slice(at));
}

export function deckChanges(before: string, after: string, x?: Slide[], y?: Slide[]): DeckChanges {
  if (before === after) return { slides: [], outside: false };
  const bx = x ?? slidesOf(before);
  const ay = y ?? slidesOf(after);
  if (!before) {
    return {
      slides: ay.map((s, j) => ({ kind: 'A', before: -1, after: j, number: s.number })),
      outside: hasNonSpaceAround(after, ay),
    };
  }
  const { to, matched, past } = matchSlides(cut(before, bx), cut(after, ay));
  const from = new Map([...to].flatMap((j, i) => (j < 0 ? [] : [[j, i] as const])));
  const same = new Set(matched.filter((p) => p.same).map((p) => p.j));
  const slides: SlideChange[] = [];
  ay.forEach((s, j) => {
    const i = from.get(j);
    if (i === undefined) slides.push({ kind: 'A', before: -1, after: j, number: s.number });
    else if (!same.has(j) || past.has(j)) slides.push({ kind: 'M', before: i, after: j, number: s.number });
  });
  bx.forEach((s, i) => {
    if (to[i] < 0) slides.push({ kind: 'D', before: i, after: -1, number: s.number });
  });
  const place = (c: SlideChange) => {
    if (c.after >= 0) return c.after;
    for (let i = c.before - 1; i >= 0; i--) if (to[i] >= 0) return to[i] + 0.5;
    return -0.5;
  };
  const at = new Map(slides.map((c) => [c, place(c)]));
  slides.sort((a, b) => at.get(a)! - at.get(b)! || a.before - b.before);
  const outside = aroundEqual(before, bx, after, ay) ? false : bare(around(before, bx)) !== bare(around(after, ay));
  return { slides, outside };
}

export const placesOf = (before: string, after: string): Int32Array => matchSlides(cut(before, slidesOf(before)), cut(after, slidesOf(after))).to;

export type Path = { name: string; nth: number; of: number }[];

const WRAPPERS = new Set(['div', 'figure', 'section', 'span', 'a']);

function step(list: { name: string }[], k: number): Path[number] {
  const { name } = list[k];
  return { name, nth: list.slice(0, k).filter((c) => c.name === name).length, of: list.filter((c) => c.name === name).length };
}

export function changedElements(before: string, after: string): { before: Path[]; after: Path[] } {
  const out: { before: Path[]; after: Path[] } = { before: [], after: [] };
  const walk = (x: string, y: string, px: Path, py: Path): void => {
    const [a, b] = [childrenOf(x), childrenOf(y)];
    const { to, matched, past } = matchSlides(a.map((c) => x.slice(c.start, c.end)), b.map((c) => y.slice(c.start, c.end)));
    const same = new Set([...matched.filter((p) => p.same).map((p) => p.j), ...past]);
    const paired = new Set(to);
    const count = out.before.length + out.after.length;
    a.forEach((c, i) => {
      const at = [...px, step(a, i)];
      const j = to[i];
      if (j < 0) return void out.before.push(at);
      if (same.has(j)) return;
      const d = b[j];
      const [s, t] = [x.slice(c.start, c.end), y.slice(d.start, d.end)];
      const there = [...py, step(b, j)];
      const alike = c.name === d.name && WRAPPERS.has(c.name) && x.slice(c.start, c.open) === y.slice(d.start, d.open);
      if (alike && childrenOf(s).length && childrenOf(t).length) return walk(s, t, at, there);
      out.before.push(at);
      out.after.push(there);
    });
    b.forEach((_, j) => {
      if (!paired.has(j)) out.after.push([...py, step(b, j)]);
    });
    if (out.before.length + out.after.length === count) {
      out.before.push(px);
      out.after.push(py);
    }
  };
  const open = (s: string) => s.slice(0, s.indexOf('>') + 1);
  if (bare(before) === bare(after)) return out;
  if (open(before) !== open(after)) return { before: [[]], after: [[]] };
  walk(before, after, [], []);
  return out;
}

export function withSlide(text: string, from: string, before: number, after: number): string | null {
  const [now, was] = [slidesOf(text), slidesOf(from)];
  const old = was[before];
  if (!old) return null;
  const put = from.slice(old.start, old.end);
  const here = now[after];
  if (here) return text.slice(0, here.start) + put + text.slice(here.end);
  const { to } = matchSlides(cut(from, was), cut(text, now));
  for (let i = before - 1; i >= 0; i--) {
    if (to[i] < 0) continue;
    const at = now[to[i]].end;
    return `${text.slice(0, at)}\n\n${put}${text.slice(at)}`;
  }
  if (!now.length) return null;
  return `${text.slice(0, now[0].start)}${put}\n\n${text.slice(now[0].start)}`;
}
