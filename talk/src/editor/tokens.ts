export type Range = { start: number; end: number };

export type Attr = { name: string; value: string | null } & Range;

export type Token =
  | ({ type: 'start'; name: string; attrs: Attr[]; selfClosing: boolean } & Range)
  | ({ type: 'end'; name: string } & Range)
  | ({ type: 'text'; raw: boolean } & Range)
  | ({ type: 'comment' } & Range)
  | ({ type: 'other' } & Range);

export const LOGO_ATTRS = ['data-logo', 'data-lockup'];

export const RAW_TEXT = new Set(['script', 'style', 'xmp', 'iframe', 'noembed', 'noframes']);
const RCDATA = new Set(['textarea', 'title']);

export type TextEdit = { start: number; end: number; text: string };

export function applyTextEdits(html: string, edits: TextEdit[]): string {
  if (!edits.length) return html;
  const sorted = edits.slice().sort((a, b) => a.start - b.start);
  const parts: string[] = [];
  let at = 0;
  for (const e of sorted) {
    if (e.start < at) continue;
    parts.push(html.slice(at, e.start), e.text);
    at = e.end;
  }
  parts.push(html.slice(at));
  return parts.join('');
}

const isLetterCode = (c: number) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
const isSpace = (c: string) => c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f';
const opensMarkupCode = (c: number) => isLetterCode(c) || c === 33 || c === 47 || c === 63;

function findRawEnd(html: string, name: string, from: number): number {
  const n = html.length;
  const len = name.length;
  for (let k = html.indexOf('<', from); k >= 0; k = html.indexOf('<', k + 1)) {
    if (html[k + 1] !== '/') continue;
    const after = html[k + 2 + len] ?? '>';
    if (!(isSpace(after) || after === '/' || after === '>')) continue;
    if (html.slice(k + 2, k + 2 + len).toLowerCase() === name) return k;
  }
  return n;
}

export function tokenize(html: string): Token[] {
  const out: Token[] = [];
  const n = html.length;
  let i = 0;
  let rawFor: { name: string; raw: boolean } | null = null;

  const textUntilMarkup = (from: number): number => {
    let j = html.indexOf('<', from);
    while (j >= 0 && j + 1 < n && !opensMarkupCode(html.charCodeAt(j + 1))) j = html.indexOf('<', j + 1);
    return j < 0 ? n : j;
  };

  while (i < n) {
    if (rawFor) {
      const end = findRawEnd(html, rawFor.name, i);
      if (end > i) out.push({ type: 'text', raw: rawFor.raw, start: i, end });
      rawFor = null;
      i = end;
      continue;
    }
    const next = i + 1 < n ? html.charCodeAt(i + 1) : 0;
    if (html.charCodeAt(i) !== 60 || !opensMarkupCode(next)) {
      const end = textUntilMarkup(i + 1);
      out.push({ type: 'text', raw: false, start: i, end });
      i = end;
      continue;
    }
    if (html.startsWith('<!--', i)) {
      let end: number;
      if (html.startsWith('>', i + 4)) end = i + 5;
      else if (html.startsWith('->', i + 4)) end = i + 6;
      else {
        const k = html.indexOf('-->', i + 4);
        end = k < 0 ? n : k + 3;
      }
      out.push({ type: 'comment', start: i, end });
      i = end;
    } else if (next === 33 || next === 63 || (next === 47 && !(i + 2 < n && isLetterCode(html.charCodeAt(i + 2))))) {
      const k = html.indexOf('>', i);
      const end = k < 0 ? n : k + 1;
      out.push({ type: 'other', start: i, end });
      i = end;
    } else if (next === 47) {
      let j = i + 2;
      while (j < n && !isSpace(html[j]) && html[j] !== '>' && html[j] !== '/') j++;
      const name = html.slice(i + 2, j).toLowerCase();
      const k = html.indexOf('>', j);
      const end = k < 0 ? n : k + 1;
      out.push({ type: 'end', name, start: i, end });
      i = end;
    } else {
      let j = i + 1;
      while (j < n && !isSpace(html[j]) && html[j] !== '>' && html[j] !== '/') j++;
      const name = html.slice(i + 1, j).toLowerCase();
      const attrs: Attr[] = [];
      let selfClosing = false;
      for (;;) {
        while (j < n && (isSpace(html[j]) || html[j] === '/')) {
          selfClosing = html[j] === '/' && html[j + 1] === '>';
          j++;
        }
        if (j >= n || html[j] === '>') break;
        const nameStart = j;
        while (j < n && !isSpace(html[j]) && html[j] !== '>' && html[j] !== '/' && html[j] !== '=') j++;
        if (j === nameStart) { j++; continue; }
        const attrName = html.slice(nameStart, j).toLowerCase();
        let k = j;
        while (k < n && isSpace(html[k])) k++;
        if (html[k] !== '=') {
          attrs.push({ name: attrName, value: null, start: nameStart, end: j });
          continue;
        }
        k++;
        while (k < n && isSpace(html[k])) k++;
        const quote = html[k];
        if (quote === '"' || quote === "'") {
          const e = html.indexOf(quote, k + 1);
          const valueEnd = e < 0 ? n : e;
          attrs.push({ name: attrName, value: html.slice(k + 1, valueEnd), start: nameStart, end: Math.min(valueEnd + 1, n) });
          j = Math.min(valueEnd + 1, n);
        } else {
          let e = k;
          while (e < n && !isSpace(html[e]) && html[e] !== '>') e++;
          attrs.push({ name: attrName, value: html.slice(k, e), start: nameStart, end: e });
          j = e;
        }
      }
      const end = Math.min(j + 1, n);
      out.push({ type: 'start', name, attrs, selfClosing, start: i, end });
      i = end;
      if (RAW_TEXT.has(name)) rawFor = { name, raw: true };
      else if (RCDATA.has(name)) rawFor = { name, raw: false };
    }
  }
  return out;
}

export const HEAD = /<head[\s/>]/i;

export function openTag(html: string, opening: RegExp): Range | null {
  const start = html.search(opening);
  const end = start < 0 ? 0 : html.indexOf('>', start) + 1;
  return end ? { start, end } : null;
}

export function headRegion(html: string): (Range & { content: string }) | null {
  const open = openTag(html, HEAD);
  if (!open) return null;
  const length = html.slice(open.end).search(/<\/head>/i);
  if (length < 0) return null;
  return { start: open.start, end: open.end + length + '</head>'.length, content: html.slice(open.end, open.end + length) };
}

export function classesOf(token: Token): string[] {
  if (token.type !== 'start') return [];
  const value = token.attrs.find((a) => a.name === 'class')?.value ?? '';
  return value.split(/\s+/).filter(Boolean);
}

const NAMED: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ensp: ' ', emsp: ' ', thinsp: ' ',
  ndash: '–', mdash: '—', minus: '−', hellip: '…', lsquo: '‘', rsquo: '’', ldquo: '“',
  rdquo: '”', laquo: '«', raquo: '»', middot: '·', bull: '•', times: '×', deg: '°',
  copy: '©', reg: '®', trade: '™', shy: '­', zwj: '‍', zwnj: '‌',
};
const DECODED_WITHOUT_SEMICOLON = new Set(['amp', 'lt', 'gt', 'quot', 'nbsp', 'copy', 'reg', 'times', 'deg', 'laquo', 'raquo', 'middot', 'shy']);
export const REFERENCE_IN_ATTR = /&(#[xX][0-9a-fA-F]+|#[0-9]+|[A-Za-z][A-Za-z0-9]*)(;?)/g;

export function decodeAttr(raw: string): string {
  return raw.replace(REFERENCE_IN_ATTR, (m, body: string, semi: string, at: number) => {
    if (body[0] === '#') {
      const hex = body[1] === 'x' || body[1] === 'X';
      const code = parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
      const bad = !Number.isFinite(code) || code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff);
      return bad ? '�' : String.fromCodePoint(code);
    }
    const value = NAMED[body];
    if (value === undefined) return m;
    if (semi) return value;
    const next = raw[at + m.length] ?? '';
    return DECODED_WITHOUT_SEMICOLON.has(body) && !/[A-Za-z0-9=]/.test(next) ? value : m;
  });
}

export function withTheme(html: string, mode: 'dark' | 'light'): string {
  const tag = tokenize(html).find((t) => t.type === 'start' && t.name === 'html');
  if (!tag || tag.type !== 'start') return html;
  const existing = tag.attrs.find((a) => a.name === 'data-theme');
  if (existing) {
    if (existing.value === mode) return html;
    return `${html.slice(0, existing.start)}data-theme="${mode}"${html.slice(existing.end)}`;
  }
  const at = tag.selfClosing ? tag.end - 2 : tag.end - 1;
  return `${html.slice(0, at)} data-theme="${mode}"${html.slice(at)}`;
}

const VERSIONED_TAGS = new Map([
  ['link', 'href'],
  ['script', 'src'],
]);

export function versionedUrl(value: string, fp: string): string | null {
  const m = /^(\.\/)?(theme|brand)\/(?!@)/.exec(value);
  return m ? `@${fp}/${m[2]}/${value.slice(m[0].length)}` : null;
}

export function themeUrlEdit(html: string, attr: Attr, fp: string): TextEdit | null {
  const text = attr.value === null ? null : versionedUrl(attr.value, fp);
  if (text === null) return null;
  const quoted = html[attr.end - 1] === '"' || html[attr.end - 1] === "'";
  const end = attr.end - (quoted ? 1 : 0);
  return { start: end - attr.value!.length, end, text };
}

export function themeUrlEdits(html: string, token: Token, fp: string, edits: TextEdit[]): void {
  if (token.type !== 'start') return;
  const name = VERSIONED_TAGS.get(token.name);
  for (const attr of token.attrs) {
    const edit = attr.name === name ? themeUrlEdit(html, attr, fp) : null;
    if (edit) edits.push(edit);
  }
}

export function deferMediaEdits(html: string, t: Extract<Token, { type: 'start' }>, edits: TextEdit[]): void {
  if (t.name === 'img') {
    const src = t.attrs.find((a) => a.name === 'src' && a.value !== null);
    if (src) edits.push({ start: src.start, end: src.start + 3, text: 'data-defer-src' });
  } else if (t.name === 'video') {
    const poster = t.attrs.find((a) => a.name === 'poster' && a.value !== null);
    if (poster) edits.push({ start: poster.start, end: poster.start + 6, text: 'data-defer-poster' });
    if (!t.attrs.some((a) => a.name === 'preload')) {
      const at = html[t.end - 2] === '/' ? t.end - 2 : t.end - 1;
      edits.push({ start: at, end: at, text: ' preload="none" data-defer-preload' });
    }
  }
}

export function makeMediaDeferrer(): (html: string, t: Token, edits: TextEdit[]) => void {
  let inSlides = false;
  let depth = 0;
  let index = -1;
  return (html, t, edits) => {
    if (t.type === 'end' && t.name === 'section' && depth) depth--;
    if (t.type !== 'start') return;
    if (t.name === 'div' && classesOf(t).includes('slides')) inSlides = true;
    if (inSlides && t.name === 'section' && !depth++) index++;
    if (index > 0) deferMediaEdits(html, t, edits);
  };
}

const TOKENS_KEY = '__beesonNotedTokens';

export function noteTokens(text: string, tokens: Token[]): void {
  (globalThis as Record<string, unknown>)[TOKENS_KEY] = { text, tokens, lowercaseLonger: text.includes('\u0130') };
}

export function notedTokens(text: string): { tokens: Token[]; lowercaseLonger: boolean } | null {
  const hit = (globalThis as Record<string, unknown>)[TOKENS_KEY] as { text: string; tokens: Token[]; lowercaseLonger: boolean } | undefined;
  return hit && hit.text === text ? { tokens: hit.tokens, lowercaseLonger: hit.lowercaseLonger } : null;
}
