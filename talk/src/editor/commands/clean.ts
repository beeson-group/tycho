import { VOID } from '../source.ts';
import { decodeAttr, RAW_TEXT, tokenize } from '../tokens.ts';

const DROPPED = new Set(['script', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'base', 'meta', 'link', 'noscript', 'portal']);
const INERT = /^(application\/(json|octet-stream|[\w.+-]+\+json)|text\/plain)$/;
const RUNS = /(java|vb)script:/i;
const SPACE = /[\u0000-\u0020\u007f-\u00a0\u1680\u180e\u2000-\u200f\u2028\u2029\u202f\u205f\u3000\ufeff]/g;

export const LEFT_OUT = 'Scripts, frames, and event handlers of the paste were left out, since they could run code in this deck.';

let scratch: Document | null = null;
const blank = (): Document => (scratch ??= document.implementation.createHTMLDocument(''));

function decoded(raw: string): string {
  const t = blank().createElement('textarea');
  t.innerHTML = raw;
  return t.value;
}

const runs = (raw: string): boolean => [raw, decodeAttr(raw), decoded(raw)].some((v) => RUNS.test(v.replace(SPACE, '')));
const badAttr = (name: string, raw: string | null): boolean => /^on/i.test(name) || name === 'srcdoc' || name === 'data-background-iframe' || (raw !== null && runs(raw));
const kept = (name: string, type: string | null): boolean => !DROPPED.has(name) || (name === 'script' && type !== null && INERT.test(decoded(type).trim().toLowerCase()));

function cut(text: string): string {
  const tokens = tokenize(text);
  const gone: [number, number][] = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type !== 'start') continue;
    if (!kept(t.name, t.attrs.find((a) => a.name === 'type')?.value ?? null)) {
      let end = text.length;
      let skip = i;
      if (VOID.has(t.name) || t.name === 'frame' || (t.selfClosing && !RAW_TEXT.has(t.name))) end = t.end;
      else
        for (let depth = 0, j = i + 1; j < tokens.length; j++) {
          const u = tokens[j];
          if (u.type === 'start' && u.name === t.name && !u.selfClosing) depth++;
          else if (u.type === 'end' && u.name === t.name && depth-- === 0) {
            end = u.end;
            skip = j;
            break;
          }
          skip = j;
        }
      gone.push([t.start, end]);
      i = skip;
      continue;
    }
    for (const a of t.attrs) {
      if (!badAttr(a.name, a.value)) continue;
      let start = a.start;
      while (start > t.start && /\s/.test(text[start - 1])) start--;
      gone.push([start, a.end]);
    }
  }
  let out = '';
  let at = 0;
  for (const [start, end] of gone) {
    out += text.slice(at, start);
    at = end;
  }
  return out + text.slice(at);
}

function safe(text: string): boolean {
  const t = blank().createElement('template');
  t.innerHTML = text;
  const ok = (root: DocumentFragment): boolean =>
    [...root.querySelectorAll('*')].every(
      (el) => kept(el.localName, el.getAttribute('type')) && ![...el.attributes].some((a) => badAttr(a.name, a.value)) && (!(el instanceof HTMLTemplateElement) || ok(el.content)),
    );
  return ok(t.content);
}

export function clean(texts: string[]): { texts: string[]; changed: boolean } {
  const out = texts.map(cut).filter(safe);
  return { texts: out, changed: out.length !== texts.length || out.some((t, i) => t !== texts[i]) };
}
