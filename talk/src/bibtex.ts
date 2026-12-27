import { plainText } from './accents.ts';

export type Entry = { type: string; key: string; fields: Record<string, string>; line: number; start: number; end: number };
export type SkippedEntry = { line: number; text: string; reason: string };
export type Bibliography = { entries: Entry[]; skipped: SkippedEntry[] };

const MONTHS: Record<string, string> = {
  jan: 'January',
  feb: 'February',
  mar: 'March',
  apr: 'April',
  may: 'May',
  jun: 'June',
  jul: 'July',
  aug: 'August',
  sep: 'September',
  oct: 'October',
  nov: 'November',
  dec: 'December',
};
const MOST_INSERTED = 16 * 1024 * 1024;
const NAME = /^[^\s,#{}()"=@]+/;

class Skip extends Error {}

const tidy = (text: string): string => text.replace(/\s+/g, ' ').trim();

export const plain = (entry: Entry, field: string): string => plainText(entry.fields[field] ?? '');

export function readBibtex(source: string): Bibliography {
  const n = source.length;
  const strings = new Map(Object.entries(MONTHS));
  const entries: Entry[] = [];
  const skipped: SkippedEntry[] = [];
  const keys = new Set<string>();
  let inserted = 0;

  const space = (i: number): number => {
    while (i < n && /\s/.test(source[i])) i++;
    return i;
  };
  const unclosed = (shut: string): Skip => new Skip(shut === '}' ? 'a brace is not closed' : 'a parenthesis is not closed');
  const name = (i: number): string => NAME.exec(source.slice(i, i + 200))?.[0] ?? '';
  let ends: Int32Array | null = null;
  const endOf = (i: number): number => {
    if (!ends) {
      const found = (ends = new Int32Array(n).fill(-1));
      const opens: number[] = [];
      const parens: number[][] = [[]];
      const quotes: number[][] = [[]];
      const close = (waiting: number[], k: number) => {
        for (const at of waiting) found[at] = k;
        waiting.length = 0;
      };
      for (let k = 0; k < n; k++) {
        const c = source[k];
        const level = opens.length;
        if (c === '{') {
          opens.push(k);
          parens[level + 1] ??= [];
          quotes[level + 1] ??= [];
        } else if (c === '}') {
          close(parens[level], k);
          close(quotes[level], k);
          if (level) found[opens.pop()!] = k;
        } else if (c === ')') close(parens[level], k);
        else if (c === '(') parens[level].push(k);
        else if (c === '"') {
          close(quotes[level], k);
          quotes[level].push(k);
        }
      }
    }
    return ends[i];
  };
  const group = (i: number): number => {
    const end = endOf(i);
    if (end < 0) throw unclosed(source[i] === '(' ? ')' : '}');
    return end + 1;
  };
  const value = (i: number, field: string): [string, number] => {
    let text = '';
    for (;;) {
      i = space(i);
      if (source[i] === '{') {
        const end = group(i);
        text += source.slice(i + 1, end - 1);
        i = end;
      } else if (source[i] === '"') {
        const k = endOf(i);
        if (source[k] !== '"') throw new Skip('a quote is not closed');
        text += source.slice(i + 1, k);
        i = k + 1;
      } else {
        const word = name(i);
        if (!word) throw new Skip(`the field ${field} does not have a value`);
        const known = /^\d+$/.test(word) ? undefined : strings.get(word.toLowerCase());
        if (inserted + (known?.length ?? 0) > MOST_INSERTED) throw new Skip('the texts of @string are longer than 16 MB together where they are used');
        inserted += known?.length ?? 0;
        text += known ?? word;
        i += word.length;
      }
      i = space(i);
      if (source[i] !== '#') return [text, i];
      i++;
    }
  };
  const field = (i: number, shut: string): [string, string, number] => {
    const named = name(i);
    if (!named) throw i >= n || source[i] === '@' ? unclosed(shut) : new Skip('the name of a field is expected');
    const equals = space(i + named.length);
    if (source[equals] !== '=') throw new Skip(`the field ${named} does not have a value`);
    const [text, end] = value(equals + 1, named);
    return [named.toLowerCase(), text, end];
  };

  const entry = (start: number, type: string, open: number, line: number): number => {
    const shut = source[open] === '{' ? '}' : ')';
    let i = space(open + 1);
    const key = /^[^\s,{}()"=#@]*/.exec(source.slice(i, i + 500))?.[0] ?? '';
    i = space(i + key.length);
    if (!key || (source[i] !== ',' && source[i] !== shut)) throw new Skip('the entry does not have a key');
    const fields: Record<string, string> = {};
    let last = '';
    while (source[i] !== shut) {
      if (i >= n || source[i] === '@') throw unclosed(shut);
      if (source[i] !== ',') throw new Skip(`a comma is missing after the field ${last}`);
      i = space(i + 1);
      if (source[i] === shut) break;
      const [named, text, end] = field(i, shut);
      if (!(named in fields)) fields[named] = text;
      last = named;
      i = space(end);
    }
    if (keys.has(key)) throw new Skip(`the key ${key} is the key of an entry above`);
    keys.add(key);
    for (const named in fields) fields[named] = tidy(fields[named]);
    entries.push({ type, key, fields, line, start, end: i + 1 });
    return i + 1;
  };

  let seen = 0;
  let line = 1;
  let i = 0;
  while ((i = source.indexOf('@', i)) >= 0) {
    const start = i;
    const head = /^@([A-Za-z]+)\s*[{(]/.exec(source.slice(i, i + 80));
    if (!head) {
      i++;
      continue;
    }
    for (; seen < start; seen++) if (source[seen] === '\n') line++;
    const type = head[1].toLowerCase();
    const open = start + head[0].length - 1;
    try {
      if (type === 'comment' || type === 'preamble') i = group(open);
      else if (type === 'string') {
        const shut = source[open] === '{' ? '}' : ')';
        const [named, text, end] = field(space(open + 1), shut);
        if (source[space(end)] !== shut) throw unclosed(shut);
        strings.set(named, text);
        i = space(end) + 1;
      } else i = entry(start, type, open, line);
    } catch (error) {
      if (!(error instanceof Skip)) throw error;
      const eol = source.indexOf('\n', start);
      i = eol < 0 ? n : eol;
      skipped.push({ line, text: source.slice(start, i).trim(), reason: error.message });
    }
  }
  return { entries, skipped };
}
