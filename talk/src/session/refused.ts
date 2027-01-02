import { applyTextEdits, classesOf, LOGO_ATTRS, type Range, type TextEdit, tokenize, type Token } from '../editor/tokens.ts';
import { diff } from './patch.ts';

type Tag = Extract<Token, { type: 'start' }>;
type Unit = Range & { tags: Tag[] };
export type Former = { old: string | null; box: boolean };

export const STORAGE_FULL = 'Storage Full';

const FILES = ['src', 'srcset', 'poster', 'data-pdf', 'data-page'];
const MODES = ['for-dark', 'for-light'];
const COLORS = [...MODES, 'white-figure', 'invert'];
const NAMED = ['data-trajectories', 'data-figure'];
const DRAWN = [...NAMED, 'data-backdrop'];

const valueOf = (t: Tag, name: string): string | null => t.attrs.find((a) => a.name === name)?.value ?? null;
const sourceOf = (u: Unit): string | null => ['src', ...NAMED].map((name) => valueOf(u.tags[0], name)).find((v) => v !== null) ?? null;
const naming = (path: string) => (t: Tag): boolean => t.attrs.some((a) => a.value === path && [...FILES, ...NAMED].includes(a.name));
const overlaps = (a: Range, b: Range): boolean => a.start < b.end && b.start < a.end;

function unitsIn(text: string): Unit[] {
  const tokens = tokenize(text);
  const out: Unit[] = [];
  const modeOf = (t: Tag) => MODES.find((c) => classesOf(t).includes(c));
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type !== 'start') continue;
    const last = out.at(-1);
    if (t.name === 'img') {
      const first = last?.tags[0];
      const twin = first?.name === 'img' && last!.tags.length === 1 && modeOf(t) && modeOf(first) && modeOf(t) !== modeOf(first) && !text.slice(last!.end, t.start).trim();
      if (twin) Object.assign(last!, { end: t.end, tags: [first, t] });
      else out.push({ start: t.start, end: t.end, tags: [t] });
    } else if (t.name === 'video' || t.attrs.some((a) => DRAWN.includes(a.name))) {
      const tags = [t];
      let end = t.end;
      for (let depth = 1; depth && i + 1 < tokens.length; end = tokens[i].end) {
        const next = tokens[++i];
        if (next.type === 'start' && next.name === 'source') tags.push(next);
        if ((next.type === 'start' || next.type === 'end') && next.name === t.name) depth += next.type === 'start' ? 1 : -1;
      }
      out.push({ start: t.start, end, tags });
    }
  }
  return out;
}

function boxOf(text: string, { start, end }: Range): Range | null {
  const from = text.lastIndexOf('<', start - 1);
  const open = /^<(\w+)[^<>]*\sclass="[^"]*\bfigure-box\b[^"]*"[^<>]*>\s*$/.exec(text.slice(Math.max(0, from), start));
  const close = /^\s*<\/(\w+)>/.exec(text.slice(end, end + 1000));
  return open && close?.[1] === open[1] ? { start: from, end: end + close[0].length } : null;
}

export function formerOf(base: string, text: string, path: string): Former {
  const [before, after] = [unitsIn(base), unitsIn(text)];
  const count = (s: string) => s.split('figure-box').length;
  let by = 0;
  let box = false;
  for (const p of diff(base, text)) {
    const at = { start: p.start + by, end: p.start + by + p.text.length };
    by += p.text.length - (p.end - p.start);
    const now = after.filter((u) => overlaps(u, at));
    const unit = now.find((u) => u.tags.some(naming(path)));
    if (!unit) continue;
    const was = before.filter((u) => overlaps(u, p));
    const [sources, left] = [now, was].map((units) => units.map(sourceOf));
    const changed = now.filter((u) => !left.includes(sourceOf(u)));
    const same = was.find((u) => sourceOf(u) === sourceOf(unit)) ?? was.filter((u) => !sources.includes(sourceOf(u)))[changed.indexOf(unit)];
    if (same) return { old: base.slice(same.start, same.end), box: false };
    box ||= count(p.text) > count(base.slice(p.start, p.end));
  }
  return { old: null, box };
}

function setAttr(text: string, t: Tag, name: string, raw: string | null): TextEdit[] {
  const a = t.attrs.find((x) => x.name === name);
  if (a) return [{ start: raw ? a.start : a.start - 1, end: a.end, text: raw ?? '' }];
  const at = t.end - (t.selfClosing ? 2 : 1);
  return raw ? [{ start: at, end: at, text: ` ${raw}` }] : [];
}

const rawOf = (text: string, t: Tag, name: string): string | null => {
  const a = t.attrs.find((x) => x.name === name);
  return a ? text.slice(a.start, a.end) : null;
};

const startsIn = (text: string): Tag[] => tokenize(text).filter((t): t is Tag => t.type === 'start');

function classEdit(text: string, t: Tag, from: Tag, own: string[]): TextEdit[] {
  const [mine, theirs] = [classesOf(t), classesOf(from)];
  const wanted = [...mine.filter((c) => own.includes(c) || theirs.includes(c)), ...theirs.filter((c) => !own.includes(c) && !mine.includes(c))];
  return wanted.join(' ') === mine.join(' ') ? [] : setAttr(text, t, 'class', wanted.length ? `class="${wanted.join(' ')}"` : null);
}

function restored(old: string, text: string, unit: Unit): string {
  const now = unit.tags[0];
  const tags = startsIn(old).filter((t) => t.name === now.name);
  if (!FILES.some((name) => valueOf(now, name)) || tags[0]?.start !== 0) return old;
  return applyTextEdits(
    old,
    tags.flatMap((t) => [
      ...[...new Set([...t.attrs, ...now.attrs].map((a) => a.name))]
        .filter((name) => name !== 'class' && !FILES.includes(name))
        .flatMap((name) => (rawOf(old, t, name) === rawOf(text, now, name) ? [] : setAttr(old, t, name, rawOf(text, now, name)))),
      ...classEdit(old, t, now, COLORS),
    ]),
  );
}

function cut(text: string, { start, end }: Range): TextEdit {
  const from = text.lastIndexOf('\n', start - 1) + 1;
  const to = text.indexOf('\n', end) + 1;
  return to && !text.slice(from, start).trim() && !text.slice(end, to).trim() ? { start: from, end: to, text: '' } : { start, end, text: '' };
}

function removed(text: string, unit: Unit, path: string, box: boolean): TextEdit[] {
  const named = unit.tags.filter(naming(path));
  if (named.every((t) => valueOf(t, 'poster') === path)) return named.flatMap((t) => setAttr(text, t, 'poster', null));
  const pdf = named.map((t) => valueOf(t, 'data-pdf')).find(Boolean);
  const gone = unit.tags[0].name === 'img' ? unit.tags.filter((t) => named.includes(t) || (pdf && valueOf(t, 'data-pdf') === pdf)) : [];
  const range = gone.length ? { start: gone[0].start, end: gone.at(-1)!.end } : unit;
  const holder = boxOf(text, range);
  if (!holder) return [cut(text, range)];
  if (box) return [cut(text, holder)];
  return [{ start: text.indexOf('>', text.lastIndexOf('<', range.start - 1)) + 1, end: text.indexOf('<', range.end), text: '' }];
}

function logoEdits(base: string, text: string, path: string): TextEdit[] {
  const [now, was] = [text, base].map((s) => startsIn(s).find((t) => t.name === 'body'));
  return LOGO_ATTRS.filter((name) => now && valueOf(now, name) === path).flatMap((name) => {
    const none = name.replace('data-', 'no-');
    const classes = [...classesOf(now!).filter((c) => c !== none), ...(was && classesOf(was).includes(none) ? [none] : [])];
    return [...setAttr(text, now!, name, was ? rawOf(base, was, name) : null), ...(classes.join(' ') === classesOf(now!).join(' ') ? [] : setAttr(text, now!, 'class', classes.length ? `class="${classes.join(' ')}"` : null))];
  });
}

export function without(base: string, text: string, path: string, first: Former, sent: (path: string) => boolean): string {
  let { old } = first;
  const now = old === null ? null : formerOf(base, text, path).old;
  if (now && unitsIn(now).map(sourceOf).some((src) => src && !old!.includes(src) && !sent(src))) old = now;
  const units = unitsIn(text);
  const twins = old === null ? [] : startsIn(old).map((t) => valueOf(t, 'src'));
  const rest = (u?: Unit): boolean => !!u && twins.length > 1 && twins.includes(sourceOf(u));
  const back = (u: Unit, i: number): TextEdit => {
    const [before, after] = [units[i - 1], units[i + 1]];
    const start = rest(before) && !text.slice(before.end, u.start).trim() ? before.start : u.start;
    const end = rest(after) && !text.slice(u.end, after.start).trim() ? after.end : u.end;
    return { start, end, text: restored(old!, text, u) };
  };
  return applyTextEdits(text, [
    ...logoEdits(base, text, path),
    ...units.flatMap((u, i) => (!u.tags.some(naming(path)) ? [] : old === null ? removed(text, u, path, first.box) : [back(u, i)])),
  ]);
}
