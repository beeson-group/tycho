import { createHash } from 'node:crypto';
import { PREVIEW_SCRIPT } from '../session/protocol.ts';

const RUN_TYPES = new Set(['', 'text/javascript', 'application/javascript', 'text/ecmascript', 'application/ecmascript', 'module']);

const THEME_MODE = [
  "try { const t = new URLSearchParams(location.search).get('theme') || localStorage.getItem('beeson-theme');",
  "if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t; } catch (e) {}",
].join(' ');

type Inline = { type: string; text: string };

function tagEnd(html: string, from: number): number {
  let quote = '';
  for (let i = from; i < html.length; i++) {
    const c = html[i];
    if (quote) {
      if (c === quote) quote = '';
    } else if (c === '"' || c === "'") quote = c;
    else if (c === '>') return i;
  }
  return -1;
}

function attribute(tag: string, name: string): string | null {
  const found = new RegExp(`[\\s"']${name}(?:\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]*)))?(?=[\\s>]|$)`, 'i').exec(tag);
  return found ? (found[1] ?? found[2] ?? found[3] ?? '') : null;
}

export function inlineScripts(html: string): Inline[] {
  const lower = html.toLowerCase();
  const out: Inline[] = [];
  let at = 0;
  for (;;) {
    const open = lower.indexOf('<script', at);
    if (open < 0) return out;
    const after = lower[open + 7];
    if (after !== '>' && after !== '/' && (after === undefined || !/\s/.test(after))) {
      at = open + 7;
      continue;
    }
    const end = tagEnd(html, open + 7);
    if (end < 0) return out;
    const close = lower.indexOf('</script', end + 1);
    const stop = close < 0 ? html.length : close;
    const tag = html.slice(open + 7, end);
    if (attribute(tag, 'src') === null) out.push({ type: (attribute(tag, 'type') ?? '').trim().toLowerCase(), text: html.slice(end + 1, stop) });
    at = stop + 8;
  }
}

const TOKEN = /\s+|[{}[\],:]|"(?:[^"\\\n]|\\["\\/bfnrtu0-9a-fA-F])*"|'(?:[^'\\\n]|\\['\\/bfnrtu0-9a-fA-F])*'|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|[A-Za-z_$][\w$]*/y;

export function plainLiteral(text: string): boolean {
  const tokens: string[] = [];
  TOKEN.lastIndex = 0;
  let at = 0;
  while (at < text.length) {
    TOKEN.lastIndex = at;
    const found = TOKEN.exec(text);
    if (!found) return false;
    at = TOKEN.lastIndex;
    if (found[0].trim()) tokens.push(found[0]);
  }
  return tokens.every((token, i) => !/^[A-Za-z_$]/.test(token) || tokens[i + 1] === ':' || token === 'true' || token === 'false' || token === 'null');
}

const squeezed = (text: string) => text.replace(/\s+/g, ' ').trim();

const LINE_END = /[\n\r\u2028\u2029]/g;

function afterComments(text: string): string {
  let at = 0;
  for (;;) {
    while (at < text.length && /\s/.test(text.charAt(at))) at++;
    if (text.startsWith('//', at)) {
      LINE_END.lastIndex = at;
      const end = LINE_END.exec(text);
      if (!end) return '';
      at = end.index + 1;
    } else if (text.startsWith('/*', at)) {
      const end = text.indexOf('*/', at + 2);
      if (end < 0) return text.slice(at);
      at = end + 2;
    } else return text.slice(at);
  }
}

const START = 'Beeson.start(';

export function runsInSession(text: string): boolean {
  if (squeezed(afterComments(text)) === THEME_MODE) return true;
  let call = text.trim();
  if (call.endsWith(';')) call = call.slice(0, -1).trimEnd();
  if (!call.startsWith(START) || !call.endsWith(')')) return false;
  const options = call.slice(START.length, -1).trim();
  return options === '' || (options.startsWith('{') && options.endsWith('}') && plainLiteral(options));
}

const REST = "object-src 'none'; base-uri 'self'; frame-ancestors 'self'";

const hashOf = (text: string) => `'sha256-${createHash('sha256').update(text.replace(/\r\n?/g, '\n'), 'utf8').digest('base64')}'`;

const runs = (html: string) => inlineScripts(html).filter((script) => RUN_TYPES.has(script.type));

export function hostPolicy(html = '', ofHost = false): string {
  const hashes = new Set<string>([hashOf(PREVIEW_SCRIPT)]);
  for (const script of runs(html)) if (ofHost || runsInSession(script.text)) hashes.add(hashOf(script.text));
  return `script-src 'self' ${[...hashes].join(' ')}; ${REST}`;
}

export function workerPolicy(engine: string | null): string {
  const from = engine && URL.canParse(engine) ? `'self' ${new URL(engine).origin}` : "'self'";
  return `default-src 'none'; script-src ${from} 'wasm-unsafe-eval'; connect-src ${from}`;
}

export function refusedScripts(html: string): string[] {
  return runs(html)
    .filter((script) => !runsInSession(script.text))
    .map((script) => script.text);
}
