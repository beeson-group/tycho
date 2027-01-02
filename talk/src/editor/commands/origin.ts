import type { App } from '../app.ts';
import { deckMacros } from '../math.ts';
import { carryFiles, figureFiles, figuresIn, leaveFigures, listed, refsIn } from '../media/carry.ts';
import { clean, LEFT_OUT } from './clean.ts';
import { nameMacros } from './macros.ts';
import { ROLE_FOLDERS } from '../../layout.mjs';
import { applyTextEdits, classesOf, tokenize } from '../tokens.ts';
import { LOADING, shortText, unloaded } from '../scenes.ts';
import { MARK } from './slide.ts';

export type OriginMacro = { name: string; body: string; args: number; default?: string };
export type Own = { classes: string[]; styles: string[]; scripts: string[] };
export type Origin = { deck: string; version: string; macros: OriginMacro[]; session?: boolean; own?: Own; grant?: string; plots?: Record<string, string> };

const OPEN = '<!--beeson-origin ';

let served: boolean | null = null;
export const setServed = (on: boolean): void => void (served = on);
const keyed = (): boolean => served ?? new URLSearchParams(location.search).has('session');
let app = false;
export const setApp = (on: boolean): void => void (app = on);
export const inApp = (): boolean => app && served === true;

const GRANT = /^[0-9a-f]{32}$/;
const GRANT_PATHS = 200;
function grantFor(text: string): string | undefined {
  const paths = [...new Set([...refsIn(text).map((r) => r.path), ...figuresIn(text).flatMap((f) => figureFiles(f.name))])].filter((p) => p.length <= 1024).slice(0, GRANT_PATHS);
  if (!paths.length) return;
  const grant = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
  const body = JSON.stringify({ grant, paths });
  void fetch(new URL('.copy', location.href).href, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, credentials: 'same-origin', cache: 'no-store', keepalive: body.length < 60000 }).catch(() => {});
  return grant;
}

export const ownOrigin = (): string => `${OPEN}${JSON.stringify({ deck: deckAddress() })}-->`;

function hash(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36);
}

const KEY = /^[A-Za-z0-9_-]{22,128}$/;
export function deckAddress(): string {
  const address = location.href.split(/[?#]/)[0];
  const start = address.indexOf('/', address.indexOf('//') + 2);
  if (!keyed() || start < 0) return address;
  const parts = address.slice(start).split('/');
  return address.slice(0, start) + parts.map((p, i) => (i < parts.length - 1 && KEY.test(p) ? `session-${hash(p)}` : p)).join('/');
}

function usedMacros(text: string): OriginMacro[] {
  const all = new Map(deckMacros().map((m) => [m.name, m]));
  const out = new Map<string, OriginMacro>();
  const scan = (t: string) => {
    for (const [, name] of t.matchAll(/\\([a-zA-Z]+)/g)) {
      const m = all.get(name);
      if (!m || out.has(name)) continue;
      out.set(name, { name, body: m.body, args: m.args, default: m.default });
      scan(m.body);
    }
  };
  scan(text);
  return [...out.values()];
}

function ownFile(url: string | null | undefined): string | null {
  if (!url) return null;
  const base = new URL('.', location.href).href;
  const href = new URL(url, location.href).href.split(/[?#]/)[0];
  const rel = href.startsWith(base) ? href.slice(base.length) : '';
  return rel && !/^(@[0-9a-f]{12}\/)?(theme|brand)\/|^tex\.js$/.test(rel) ? decodeURIComponent(rel) : null;
}

function selectorClasses(sheet: CSSStyleSheet): Set<string> {
  const out = new Set<string>();
  const walk = (rules: CSSRuleList) => {
    for (const r of rules) {
      if (r instanceof CSSStyleRule) for (const [, c] of r.selectorText.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)) out.add(c);
      if ('cssRules' in r && r.cssRules) walk(r.cssRules as CSSRuleList);
    }
  };
  try {
    walk(sheet.cssRules);
  } catch {
    return out;
  }
  return out;
}

const loadedByTheme = (file: string): boolean => [ROLE_FOLDERS.tikz, ROLE_FOLDERS.backdrop].some((folder) => file.startsWith(`${folder}/`));
const ownScripts = (): string[] => [...document.scripts].map((s) => ownFile(s.getAttribute('src') && s.src)).filter((f): f is string => !!f && !loadedByTheme(f));

function ownOf(text: string): Own | undefined {
  const sheets = [...document.styleSheets].filter((s) => s.href);
  const own = sheets.map((s) => ({ file: ownFile(s.href), sheet: s })).filter((s): s is { file: string; sheet: CSSStyleSheet } => !!s.file);
  if (!own.length) return;
  const used = new Set([...text.matchAll(/\sclass\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].flatMap((m) => (m[1] ?? m[2]).split(/\s+/).filter(Boolean)));
  if (!used.size) return;
  const theme = new Set(sheets.filter((s) => !ownFile(s.href)).flatMap((s) => [...selectorClasses(s)]));
  const classes = new Set<string>();
  const styles: string[] = [];
  for (const { file, sheet } of own) {
    const hits = [...selectorClasses(sheet)].filter((c) => used.has(c) && !theme.has(c));
    if (!hits.length) continue;
    styles.push(file);
    for (const c of hits) classes.add(c);
  }
  return styles.length ? { classes: [...classes], styles, scripts: ownScripts() } : undefined;
}

type Plot = { at: number; start: number; end: number; id: string };
function plotsIn(text: string): Plot[] {
  const tokens = tokenize(text).flatMap((t) => (t.type === 'start' ? [t] : []));
  const ids = new Set(tokens.map((t) => t.attrs.find((a) => a.name === 'id')?.value));
  return tokens.flatMap((t) => {
    const a = classesOf(t).includes('plot') ? t.attrs.find((a) => a.name === 'data-plot') : null;
    return a?.value && !ids.has(a.value) ? [{ at: t.end, start: a.start, end: a.end, id: a.value }] : [];
  });
}
const dataOf = (id: string): string | null => document.querySelector(`script[type="application/json"][id="${CSS.escape(id)}"]`)?.textContent ?? null;
function plotsOf(text: string): Record<string, string> | undefined {
  const found = plotsIn(text).flatMap(({ id }) => (dataOf(id) === null ? [] : [[id, dataOf(id)!]]));
  return found.length ? Object.fromEntries(found) : undefined;
}
function carryPlots(_app: App, arrival: Arrival): void {
  const given = new Map(Object.entries(arrival.origin.plots ?? {}));
  arrival.texts = arrival.texts.map((text) =>
    applyTextEdits(
      text,
      plotsIn(text).flatMap(({ at, start, end, id }) => {
        const data = given.get(id);
        if (!document.getElementById(id) && data === undefined) return [];
        if (data !== undefined && data === dataOf(id)) return [];
        if (data !== undefined) return [{ start: at, end: at, text: `<script type="application/json" id="${id}">${data.replace(/</g, '\\u003c')}</script>` }];
        let free = 2;
        while (document.getElementById(`${id}-${free}`)) free++;
        return [{ start, end, text: `data-plot="${id}-${free}"` }];
      }),
    ),
  );
}

const themeVersion = (): string => (window as unknown as { Beeson?: { version?: string } }).Beeson?.version ?? '';

export function originComment(text: string): string {
  const deck = deckAddress();
  const own = ownOf(text);
  const grant = inApp() ? grantFor(text) : undefined;
  const plots = plotsOf(text);
  const json = JSON.stringify({ deck, version: themeVersion(), macros: usedMacros(text), ...(deck !== location.href.split(/[?#]/)[0] && { session: true }), ...(own && { own }), ...(grant && { grant }), ...(plots && { plots }) } satisfies Origin);
  return `${OPEN}${json.replace(/[-<>]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)}-->`;
}

function contained(t: string, bracket = false): boolean {
  if (/[\u0000-\u0008\u000a-\u001f\u007f\u2028\u2029]|\^\^/.test(t)) return false;
  let depth = 0;
  for (let i = 0; i < t.length; i++) {
    if (t[i] === '\\') {
      if (++i === t.length) return false;
    } else if (t[i] === '{') depth++;
    else if (t[i] === '}') {
      if (--depth < 0) return false;
    } else if (t[i] === '%' || (bracket && t[i] === ']' && !depth)) return false;
  }
  return !depth;
}

const FILE = /^[^<>"\\:]{1,200}$/;

const isJson = (text: string): boolean => {
  try {
    return !!JSON.parse(text);
  } catch {
    return false;
  }
};

export function originOf(text: string): Origin | null {
  const at = text.indexOf(MARK);
  if (at < 0) return null;
  const rest = text.slice(at + MARK.length).trimStart();
  const end = rest.indexOf('-->');
  if (!rest.startsWith(OPEN) || end < 0) return null;
  try {
    const o = JSON.parse(rest.slice(OPEN.length, end));
    if (typeof o.deck !== 'string' || !/^(https?|file):$/.test(new URL(o.deck).protocol)) return null;
    const macros = (Array.isArray(o.macros) ? o.macros : []).filter(
      (m: OriginMacro | null) => typeof m?.name === 'string' && /^[a-zA-Z]+$/.test(m.name) && typeof m.body === 'string' && contained(m.body) && Number.isInteger(m.args) && m.args >= 0 && m.args <= 9 && (m.default === undefined || (typeof m.default === 'string' && contained(m.default, true))),
    );
    const version = typeof o.version === 'string' && /^[\w.+-]{0,40}$/.test(o.version) ? o.version : '';
    const names = (v: unknown, pattern: RegExp): string[] => (Array.isArray(v) ? v.filter((n): n is string => typeof n === 'string' && pattern.test(n)).slice(0, 50) : []);
    const own = o.own && { classes: names(o.own.classes, /^-?[_a-zA-Z][\w-]{0,80}$/), styles: names(o.own.styles, FILE), scripts: names(o.own.scripts, FILE) };
    return {
      deck: o.deck,
      version,
      macros: macros.map(({ name, body, args, default: d }: OriginMacro) => ({ name, body, args, default: d })),
      ...(o.session === true && { session: true }),
      ...(own?.classes.length && (own.styles.length || own.scripts.length) && { own }),
      ...(o.plots && typeof o.plots === 'object' && { plots: Object.fromEntries(Object.entries(o.plots).filter((e): e is [string, string] => typeof e[1] === 'string' && isJson(e[1]))) }),
      ...(typeof o.grant === 'string' && GRANT.test(o.grant) && { grant: o.grant }),
    };
  } catch {
    return null;
  }
}

export type Arrival = { origin: Origin; texts: string[]; notes: string[] };
export type Step = (app: App, arrival: Arrival) => void | Promise<void>;

const released = (version: string): string => (version.includes('-') ? version : `${version}-zz`);

function nameTheme(_app: App, arrival: Arrival): void {
  const [there, here] = [arrival.origin.version, themeVersion()];
  if (there && here && there !== here) arrival.notes.push(`Copied from a talk with ${released(there).localeCompare(released(here), 'en', { numeric: true }) < 0 ? 'an older' : 'a newer'} theme. It may look different here.`);
}

export const BEFORE: Step[] = [carryFiles, carryPlots];
function nameOwnFiles(_app: App, arrival: Arrival): void {
  const own = arrival.origin.own;
  if (!own) return;
  const here = new Set([...[...document.styleSheets].map((s) => ownFile(s.href)), ...ownScripts()]);
  const [styles, scripts] = [own.styles.filter((f) => !here.has(f)), own.scripts.filter((f) => !here.has(f))];
  if (!styles.length && !scripts.length) return;
  const n = own.classes.length > 1;
  const shown = own.classes.length > 5 ? [...own.classes.slice(0, 5), `${own.classes.length - 5} more`] : own.classes;
  const named = `The class${n ? 'es' : ''} ${listed(shown)} of what you pasted ${n ? 'are' : 'is'}`;
  const by = (files: string[]) => `${files.length > 1 ? 'scripts' : 'script'} ${listed(files)}`;
  const text = styles.length
    ? `${named} styled by ${listed(styles)} of the deck that you copied from, which this deck does not load${scripts.length ? `, nor its ${by(scripts)}` : ''}.`
    : `${named} styled by files of the deck that you copied from, and this deck does not load its ${by(scripts)}.`;
  arrival.notes.push(`${text} Copy these files into the folder of this talk and link them in its head, or what you pasted is not displayed as in that deck.`);
}

export const AFTER: Step[] = [nameMacros, nameTheme, nameOwnFiles];

export async function arrive<T>(app: App, text: string, texts: string[], insert: (texts: string[]) => Promise<T>): Promise<T> {
  const safe = clean(texts);
  if (!safe.texts.length) throw new Error(LEFT_OUT);
  const origin = originOf(text);
  const away = !!origin && origin.deck !== deckAddress();
  if (away && safe.texts.some(unloaded)) throw new Error(LOADING);
  const arrival: Arrival = { origin: origin ?? { deck: '', version: '', macros: [] }, texts: safe.texts, notes: safe.changed ? [LEFT_OUT] : [] };
  if (away) for (const step of BEFORE) await step(app, arrival);
  else if (!origin) {
    await leaveFigures(app, arrival);
    carryPlots(app, arrival);
  }
  const out = await insert(arrival.texts.map(shortText));
  if (away) for (const step of AFTER) await step(app, arrival);
  if (arrival.notes.length)
    void app.history.settle().then(() => {
      app.note = { text: arrival.notes.join(' '), warn: true };
      app.report();
    });
  return out;
}
