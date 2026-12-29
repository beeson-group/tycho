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

const isLetter = (c: string) => /^[A-Za-z]$/.test(c);
const isSpace = (c: string) => c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f';
const opensMarkup = (c: string) => /^[A-Za-z!/?]$/.test(c);

export function tokenize(html: string): Token[] {
  const out: Token[] = [];
  const lower = html.toLowerCase();
  const n = html.length;
  let i = 0;
  let rawFor: { name: string; raw: boolean } | null = null;

  const textUntilMarkup = (from: number): number => {
    let j = from;
    while (j < n && !(html[j] === '<' && j + 1 < n && opensMarkup(html[j + 1]))) j++;
    return j;
  };

  while (i < n) {
    if (rawFor) {
      let end = n;
      for (let k = lower.indexOf(`</${rawFor.name}`, i); k >= 0; k = lower.indexOf(`</${rawFor.name}`, k + 1)) {
        const after = html[k + 2 + rawFor.name.length] ?? '>';
        if (isSpace(after) || after === '/' || after === '>') { end = k; break; }
      }
      if (end > i) out.push({ type: 'text', raw: rawFor.raw, start: i, end });
      rawFor = null;
      i = end;
      continue;
    }
    const next = html[i + 1] ?? '';
    if (html[i] !== '<' || !opensMarkup(next)) {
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
    } else if (next === '!' || next === '?' || (next === '/' && !isLetter(html[i + 2] ?? ''))) {
      const k = html.indexOf('>', i);
      const end = k < 0 ? n : k + 1;
      out.push({ type: 'other', start: i, end });
      i = end;
    } else if (next === '/') {
      let j = i + 2;
      while (j < n && !isSpace(html[j]) && html[j] !== '>' && html[j] !== '/') j++;
      const name = lower.slice(i + 2, j);
      const k = html.indexOf('>', j);
      const end = k < 0 ? n : k + 1;
      out.push({ type: 'end', name, start: i, end });
      i = end;
    } else {
      let j = i + 1;
      while (j < n && !isSpace(html[j]) && html[j] !== '>' && html[j] !== '/') j++;
      const name = lower.slice(i + 1, j);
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
        const attrName = lower.slice(nameStart, j);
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

export function rewriteThemeUrls(html: string, fp: string): string {
  const edits: { start: number; end: number; text: string }[] = [];
  for (const token of tokenize(html)) {
    if (token.type !== 'start') continue;
    const attr = VERSIONED_TAGS.get(token.name);
    if (!attr) continue;
    for (const a of token.attrs) {
      if (a.name !== attr || a.value === null) continue;
      const m = /^(\.\/)?(theme|brand)\/(?!@)/.exec(a.value);
      if (!m) continue;
      const quoted = html[a.end - 1] === '"' || html[a.end - 1] === "'";
      const valueStart = a.end - (quoted ? 1 : 0) - a.value.length;
      const next = `@${fp}/${m[2]}/${a.value.slice(m[0].length)}`;
      edits.push({ start: valueStart, end: valueStart + a.value.length, text: next });
    }
  }
  let out = html;
  for (const e of edits.sort((a, b) => b.start - a.start)) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  return out;
}

export function deferMedia(html: string): string {
  const edits: { start: number; end: number; text: string }[] = [];
  let inSlides = false;
  let depth = 0;
  let index = -1;
  for (const t of tokenize(html)) {
    if (t.type === 'end' && t.name === 'section' && depth) depth--;
    if (t.type !== 'start') continue;
    if (t.name === 'div' && classesOf(t).includes('slides')) inSlides = true;
    if (inSlides && t.name === 'section' && !depth++) index++;
    if (index <= 0 || (t.name !== 'img' && t.name !== 'video')) continue;
    if (t.name === 'img') {
      const src = t.attrs.find((a) => a.name === 'src' && a.value !== null);
      if (src) edits.push({ start: src.start, end: src.start + 3, text: 'data-defer-src' });
      continue;
    }
    const poster = t.attrs.find((a) => a.name === 'poster' && a.value !== null);
    if (poster) edits.push({ start: poster.start, end: poster.start + 6, text: 'data-defer-poster' });
    if (!t.attrs.some((a) => a.name === 'preload')) {
      const at = html[t.end - 2] === '/' ? t.end - 2 : t.end - 1;
      edits.push({ start: at, end: at, text: ' preload="none" data-defer-preload' });
    }
  }
  let out = html;
  for (const e of edits.sort((a, b) => b.start - a.start)) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  return out;
}
