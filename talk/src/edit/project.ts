import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { lstat, mkdir, readdir, readFile, realpath, stat, unlink, writeFile } from 'node:fs/promises';
import { createHash, randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { basename, join, relative, resolve, sep } from 'node:path';
import { MOST_TEXT, readPreamble } from '../preamble.ts';
import { Authority, type DeckCheck } from '../session/authority.ts';
import { apply, checksum, valid } from '../session/patch.ts';
import { FOLDER, NAMED } from '../embedded.ts';
import { canEdit, formatVersion, FULL, isToken, parseVersion, PAST_MAX, type Comment, type HelloRequest, type NameRequest, type Newer, type OpPost, type OpRequest, type Role, type Version } from '../session/protocol.ts';
import { NOT_TRAJECTORIES, trajectoryText } from '../session/trajectory.ts';
import { classesOf, decodeAttr, deferMediaEdits, themeUrlEdit, tokenize, type Attr, type TextEdit } from '../editor/tokens.ts';
import { AppliedTable, readApplied } from './applied.ts';
import { coldLoader, coldRun, coldScript, coldTail, warmTheme } from './cold.ts';
import { Comments, isCommentId, isFailure, type CommentsOptions, type Failure } from './comments.ts';
import { AUTHOR, Disk, readOwnFile, readText, renameRetried } from './disk.ts';
import { Files, Shared, toFull, toShort } from './embedded.ts';
import { deckFigures, UNCONFINED } from '../../scripts/figures.mjs';
import { FigureWatcher, type Box, type FigureOptions } from './figures.ts';
import { assertSafeProjectPath, deleteProjectFile, deleteProjectSubfolder, editablePath, listProjectTree, makeProjectFolder, normalizeRelPath, ProjectPathError, writeProjectFile, writtenFile } from './files.ts';
import { MoveWatcher } from './moves.ts';
import { followMoves, renameInProject } from './rename.ts';
import { ENGINE_FOLDER, ENGINE_WORKER, isWritten, ROLE_FOLDERS, writtenRefusal } from '../layout.mjs';
import { History, operationOf, type HistoryOptions } from './history.ts';
import { Journal, type EditJournal } from './journal.ts';
import { isEarlier, Lineage, merged, type Fork } from './lineage.ts';
import { error, fileInside, hiddenSegment, json, paramNames, reasonOf, segmentsOf, servedSegment, serveFile, withParam, type Overlays, type Request, type Response } from './http.ts';
import { hostPolicy, refusedScripts, workerPolicy } from './policy.ts';
import { MediaWatcher } from './media.ts';
import { MAX_STATE, People, personIdOf, type AuthIdentity } from './people.ts';
import { engineIn, FigureOffers } from './figure-offers.ts';
import { RELAY_BODY } from './relay.ts';
import { externalOf, Single, singleOf, SingleTooLarge } from './single.ts';
import { deriveTex, TexWriter } from './tex.ts';
import { copyFigure, figureFiles, figureSource, namesIn, revert, undoLog } from './transfer.ts';
import { Changed, MOST_FILES, TooLarge, zipOf, type Zip } from './zip.ts';

export const MEDIA_MAX = 64 * 1024 * 1024;
export const GUEST_MEDIA_MAX = 16 * 1024 * 1024;
const MEDIA_ROLES: Record<string, keyof typeof ROLE_FOLDERS> = {
  ...Object.fromEntries(['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'svg', 'bmp'].map((ext) => [ext, 'image'])),
  ...Object.fromEntries(['mp4', 'm4v', 'webm', 'mov', 'ogv'].map((ext) => [ext, 'video'])),
  pdf: 'pdf',
  csv: 'table',
  json: 'table',
  js: 'backdrop',
};
const WINDOWS_DEVICES = /^(con|prn|aux|nul|com\d|lpt\d)$/i;
const WITH_JOURNAL = { quiet: 800, latest: 30_000 };
const DEVICE_EXPORT = /^(con|prn|aux|nul|clock\$|conin\$|conout\$|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])(?= *\.|$)/i;
const FIGURE_NAME = /^[\w-]+$/;
const SOURCES = ['preamble.tex', 'references.bib'];
const SHOWN_FOLDERS = new Set(['theme', 'brand', 'styles', ROLE_FOLDERS.image, ROLE_FOLDERS.video]);
const SHOWN_SRC = new Set<string>([ROLE_FOLDERS.backdrop, ROLE_FOLDERS.scene, ROLE_FOLDERS.demo, ROLE_FOLDERS.vendor]);
const MANAGED_EXCLUDED = ['project.json'];
const MB = 1024 * 1024;
const DEFAULT_MEDIA_MAX = Number(process.env.TYCHO_TALK_MEDIA_MAX_BYTES) || MEDIA_MAX;
const DEFAULT_UPLOADS_MAX = Number(process.env.TYCHO_TALK_UPLOADS_MAX) || 1000;
const DEFAULT_UPLOADS_MAX_BYTES = Number(process.env.TYCHO_TALK_UPLOADS_MAX_BYTES) || 2048 * 1024 * 1024;
const DEFAULT_ZIP_MAX = Number(process.env.TYCHO_TALK_ZIP_MAX_BYTES) || 0xffffffff;
const DEFAULT_ZIP_HELD = Number(process.env.TYCHO_TALK_ZIP_HELD_BYTES) || 512 * 1024 * 1024;
const DEFAULT_ZIP_KEPT_MS = Number(process.env.TYCHO_TALK_ZIP_KEPT_MS) || 120_000;

export type ProjectKind = 'talk' | 'poster';

export type ProjectMeta = {
  kind: ProjectKind;
  themeVersion: string;
  title?: string;
};

export type Caller = {
  userId: string;
  name: string;
  role: Role;
  avatarUrl?: string;
  direct?: boolean;
};

export type ProjectLimits = {
  mediaMax?: number;
  guestMediaMax?: number;
  uploadsMax?: number;
  uploadsMaxBytes?: number;
  zipMax?: number;
  zipHeld?: number;
  zipKeptMs?: number;
  sourceMax?: number;
  checkDeck?: DeckCheck;
};

export type ProjectOptions = {
  root: string;
  name?: string;
  overlays?: Overlays;
  themeFingerprint?: string;
  engine?: string | null;
  managed?: boolean;
  limits?: ProjectLimits;
  history?: Omit<HistoryOptions, 'now' | 'clock' | 'log'>;
  comments?: Omit<CommentsOptions, 'now' | 'log'>;
  log?: (message: string) => void;
  onShare?: (request: Request) => Promise<Response>;
  liveShow?: string;
  journal?: EditJournal;
  cannotWrite?: (error: NodeJS.ErrnoException['code']) => string | null;
  room?: FigureOptions['room'];
  turn?: FigureOptions['turn'];
};

export type CloseOptions = {
  afterFlush?: () => Promise<void>;
  closeWaitMs?: number;
  toldWaitMs?: number;
};

export type ProjectSession = {
  root: string;
  authority: Authority;
  shared: Authority;
  people: People;
  disk: Disk;
  history: History;
  comments: Comments;
  tex: TexWriter;
  figures: FigureWatcher;
  mediaWatcher: MediaWatcher;
  handle: (request: Request, rest: string, caller?: Caller) => Promise<Response>;
  saved: () => Promise<void>;
  short: (text: string) => string;
  disconnectUser: (userId: string, by?: string | null) => Promise<void>;
  activeClients: () => number;
  lastActiveAt: () => number;
  meta: () => ProjectMeta | null;
  unwritten: Promise<number>;
  close: (options?: CloseOptions) => Promise<number>;
};

export const LOGO_CSP = "default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'; sandbox";

const shortList = (names: string[]): string => {
  const shown = names.slice(0, 3).map((name) => (name.length > 80 ? `${name.slice(0, 79)}…` : name));
  return [...shown, ...(names.length > 3 ? [`and ${names.length - 3} more`] : [])].join(', ');
};

export function cleanName(raw: string): string | null {
  let name: string;
  try {
    name = decodeURIComponent(raw);
  } catch {
    return null;
  }
  const parts = name.split(/[\\/]/);
  name = (parts.pop() ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
  const dot = name.lastIndexOf('.');
  if (dot < 0) return null;
  const ext = name.slice(dot + 1).toLowerCase();
  const role = MEDIA_ROLES[ext];
  if (!role) return null;
  const folder = [ROLE_FOLDERS.poster, ROLE_FOLDERS.logo].find((f) => role === 'image' && parts.join('/') === f) ?? ROLE_FOLDERS[role];
  return `${folder}/${cleanStem(name.slice(0, dot), 'media')}.${ext}`;
}

export function cleanStem(raw: string, fallback: string): string {
  let stem = raw
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/-{2,}/g, '-');
  let from = 0;
  let to = stem.length;
  while (from < to && (stem[from] === '-' || stem[from] === '_')) from++;
  while (to > from && (stem[to - 1] === '-' || stem[to - 1] === '_')) to--;
  stem = stem.slice(from, Math.min(to, from + 80));
  if (!stem) stem = fallback;
  if (WINDOWS_DEVICES.test(stem)) stem = `${stem}-file`;
  return stem;
}

export function readProjectMeta(root: string): ProjectMeta | null {
  try {
    const raw = JSON.parse(readOwnFile(join(realpathSync.native(root), 'project.json')));
    if (!raw || typeof raw !== 'object') return null;
    const kind: ProjectKind = raw.kind === 'poster' ? 'poster' : 'talk';
    const themeVersion = typeof raw.themeVersion === 'string' && raw.themeVersion.trim() ? raw.themeVersion.trim() : '';
    if (!themeVersion) return null;
    const title = typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim() : undefined;
    return title ? { kind, themeVersion, title } : { kind, themeVersion };
  } catch {
    return null;
  }
}

function fitName(name: string): string {
  let out = '';
  for (const c of name) {
    if (out.length + c.length > 64) break;
    out += c;
  }
  return out.replace(/[\s.]+$/, '');
}

function exportName(raw: string): string {
  return fitName(fitName(raw.normalize('NFC').replace(/[<>:"/\\|?*\p{Cc}\p{Cf}]/gu, '-').replace(/^[\s.~]+/, '')).replace(DEVICE_EXPORT, '$1-')) || 'talk';
}

function keepUnwritten(root: string, text: string): string | null {
  const name = `unwritten-${new Date().toISOString().replace(/[:.]/g, '-')}.html`;
  for (const dir of [join(root, '.session'), tmpdir()]) {
    try {
      const file = join(dir, name);
      writeFileSync(file, text, { flag: 'wx' });
      return file;
    } catch {}
  }
  return null;
}

function isLink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

export function forShowLink(html: string): string {
  const tokens = tokenize(html);
  let out = '';
  let from = 0;
  for (let i = 0; i < tokens.length; i++) {
    const open = tokens[i];
    if (open.type !== 'start') continue;
    const classes = classesOf(open);
    const hidden = open.name === 'section' && decodeAttr(open.attrs.find((a) => a.name === 'data-visibility')?.value ?? '') === 'hidden';
    if (!hidden && !(open.name === 'aside' && classes.includes('notes'))) continue;
    let depth = 0;
    let end = html.length;
    for (; i < tokens.length; i++) {
      const token = tokens[i];
      if (token.type === 'start' && token.name === open.name) depth++;
      else if (token.type === 'end' && token.name === open.name && --depth === 0) {
        end = token.end;
        break;
      }
    }
    out += html.slice(from, open.start);
    if (hidden) out += `<section${classes.includes('closing') ? ' class="closing"' : ''} data-visibility="hidden"></section>`;
    from = end;
  }
  return out + html.slice(from);
}

export function shownToShowLink(segments: string[]): boolean {
  const first = segments[0].toLowerCase();
  if (segments.length === 1) return first === 'tex.js';
  if (SHOWN_FOLDERS.has(first)) return true;
  if (first === ROLE_FOLDERS.tikz) return segments.length === 2 && /\.js$/i.test(segments[1]);
  return segments.length > 2 && SHOWN_SRC.has(`${first}/${segments[1].toLowerCase()}`);
}

function loadedBy(html: string): Set<string> {
  const paths = new Set<string>();
  for (const t of tokenize(html)) {
    if (t.type !== 'start') continue;
    const value = (name: string) => decodeAttr(t.attrs.find((a) => a.name === name)?.value ?? '');
    const url = t.name === 'script' ? value('src') : t.name === 'link' && /(^|\s)stylesheet(\s|$)/i.test(value('rel')) ? value('href') : '';
    const path = url.trim().replace(/[?#].*$/s, '').replace(/^(\.\/)+/, '');
    const segments = /\.(css|js)$/i.test(path) ? segmentsOf(path) : null;
    if (segments) paths.add(segments.join('/'));
  }
  return paths;
}

function boxOf(value: unknown): Box | null {
  if (!value || typeof value !== 'object') return null;
  const box: Box = { width: null, height: null };
  for (const key of ['width', 'height'] as const) {
    const size = (value as Record<string, unknown>)[key] ?? null;
    if (size !== null && !(typeof size === 'number' && size > 0 && size <= 100_000)) return null;
    box[key] = size;
  }
  return box;
}

const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

async function sameFile(dir: string, name: string, size: number, hash: string): Promise<string | null> {
  const dot = name.lastIndexOf('.');
  const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const family = new RegExp(`^${escape(name.slice(0, dot))}(?:-(\\d+))?${escape(name.slice(dot))}$`);
  const found = (await readdir(dir, { withFileTypes: true })).flatMap((d) => {
    const m = d.isFile() ? family.exec(d.name) : null;
    return m ? [{ name: d.name, n: Number(m[1] ?? 1) }] : [];
  });
  for (const f of found.sort((a, b) => a.n - b.n)) {
    const file = join(dir, f.name);
    try {
      if ((await stat(file)).size === size && sha256(await readFile(file)) === hash) return f.name;
    } catch {}
  }
  return null;
}

const isJson = (request: Request) => (request.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase() === 'application/json';

function bodyOf(request: Request): Record<string, unknown> | Response {
  if (!isJson(request)) return error(415, 'the body must be application/json');
  try {
    const body = JSON.parse(request.body.toString('utf8'));
    if (body && typeof body === 'object' && !Array.isArray(body)) return body;
  } catch {}
  return error(400, 'the body is not a JSON object');
}

const isResponse = (x: unknown): x is Response => !!x && typeof (x as Response).status === 'number' && typeof (x as Response).headers === 'object';

type TransformOptions = {
  rewriteFp: string | null;
  defer: boolean;
  editing: boolean;
  cold: boolean;
  overlays: Overlays | undefined;
  editorUrls: string[];
};

type TransformedHtml = {
  beforeHead: string;
  between: string;
  afterBody: string;
  hasHeadAt: boolean;
  hasBody: boolean;
  injectDefer: string;
  coldEditor: string;
};

type EditSpan = TextEdit & { cold?: boolean };

async function transformIndexHtml(html: string, root: string, opts: TransformOptions): Promise<TransformedHtml> {
  const tokens = tokenize(html);
  const loader = opts.cold && opts.rewriteFp ? coldLoader(opts.rewriteFp, root, opts.overlays) : null;
  const edits: EditSpan[] = [];
  const coldLinks: { start: number; end: number; url: string; rewriteEdit: EditSpan | null }[] = [];
  const scripts: { start: number; end: number; rewritten: string; srcEdit: EditSpan | null; attrs: Attr[]; emptyBody: boolean }[] = [];
  const backdrops = new Set<string>();
  let inSlides = false;
  let slideDepth = 0;
  let slideIndex = -1;
  let firstStart = -1;
  let firstEnd = -1;
  let headEnd = 0;
  let htmlEnd = 0;
  let doctypeEnd = 0;
  let bodyAt = -1;

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type === 'end') {
      if (t.name === 'section' && slideDepth > 0) {
        slideDepth--;
        if (slideDepth === 0 && slideIndex === 0) firstEnd = t.end;
      } else if (t.name === 'body') {
        bodyAt = t.start;
      }
      continue;
    }
    if (t.type === 'other') {
      if (!doctypeEnd && /^<!doctype/i.test(html.slice(t.start, t.start + 9))) doctypeEnd = t.end;
      continue;
    }
    if (t.type !== 'start') continue;
    if (t.name === 'head' && !headEnd) headEnd = t.end;
    else if (t.name === 'html' && !htmlEnd) htmlEnd = t.end;
    if (t.name === 'div' && classesOf(t).includes('slides')) inSlides = true;
    if (inSlides && t.name === 'section') {
      if (slideDepth === 0) {
        slideIndex++;
        if (slideIndex === 0) firstStart = t.start;
      }
      slideDepth++;
    }
    if (loader && slideIndex === 0 && slideDepth > 0) {
      const data = t.attrs.find((a) => a.name === 'data-trajectories')?.value ?? '';
      if (/\.js$/.test(data)) backdrops.add(/^(theme|brand)\//.test(data) ? `@${opts.rewriteFp}/${data}` : data);
    }
    if (opts.defer && slideIndex > 0 && (t.name === 'img' || t.name === 'video')) {
      deferMediaEdits(html, t, edits);
      continue;
    }
    if (t.name === 'link' && opts.rewriteFp) {
      const href = t.attrs.find((a) => a.name === 'href' && a.value !== null) ?? null;
      const rewriteEdit = href ? themeUrlEdit(html, href, opts.rewriteFp) : null;
      const url = rewriteEdit ? rewriteEdit.text : (href?.value ?? '');
      const rel = t.attrs.find((a) => a.name === 'rel')?.value ?? '';
      if (loader && /\bstylesheet\b/i.test(rel) && loader.versioned.test(url)) coldLinks.push({ start: t.start, end: t.end, url, rewriteEdit });
      else if (rewriteEdit) edits.push(rewriteEdit);
      continue;
    }
    if (t.name === 'script') {
      const srcAttr = t.attrs.find((a) => a.name === 'src' && a.value !== null) ?? null;
      const srcEdit = srcAttr && opts.rewriteFp ? themeUrlEdit(html, srcAttr, opts.rewriteFp) : null;
      const rewritten = srcEdit ? srcEdit.text : (srcAttr?.value ?? '');
      const nextToken = tokens[i + 1];
      const emptyBody = nextToken?.type === 'end' && nextToken.name === 'script';
      let endToken = t.end;
      for (let j = i + 1; j < tokens.length; j++) {
        const next = tokens[j];
        if (next.type === 'end' && next.name === 'script') {
          endToken = next.end;
          i = j;
          break;
        }
      }
      if (opts.defer || srcEdit || (loader && emptyBody)) scripts.push({ start: t.start, end: endToken, rewritten, srcEdit, attrs: t.attrs, emptyBody });
    }
  }

  const firstSlide = firstStart >= 0 && firstEnd > firstStart ? html.slice(firstStart, firstEnd) : '';
  const firstClean = opts.defer ? firstSlide.replace(/<(code|pre|aside)\b[\s\S]*?<\/\1>/gi, '') : '';
  const needsMath = /\\\(|\\\[/.test(firstClean);
  const needsThree = /<tycho-viewer\b|\bclass\s*=\s*["'][^"']*\bsurface\b/i.test(firstSlide);
  const defer: { tycho?: string; mathjaxConfig?: string; mathjax?: string; rest: string[] } = { rest: [] };
  let texRead = false;
  let texInline: string | null = null;
  const readTex = () => {
    if (!texRead) {
      texRead = true;
      try {
        texInline = readFileSync(join(root, 'tex.js'), 'utf8').replace(/<\/script/gi, '<\\/script');
      } catch {}
    }
    return texInline;
  };

  const warm: string[] = [];
  let faces = '';
  let beeson = false;
  for (const link of coldLinks) {
    const got = await loader!.piece(link.url);
    if (got) {
      faces += got.faces ?? '';
      warm.push(...got.urls);
      edits.push({ start: link.start, end: link.end, text: `<style>${got.text}</style>`, cold: true });
    } else if (link.rewriteEdit) {
      edits.push(link.rewriteEdit);
    }
  }
  for (const s of scripts) {
    if (opts.defer && s.rewritten) {
      if (/^(?:\.\/)?tex\.js$/.test(s.rewritten)) {
        const inline = readTex();
        if (inline !== null) {
          edits.push({ start: s.start, end: s.end, text: `<script data-slides-tex>${inline}</script>` });
          continue;
        }
      } else if (opts.editing && /(?:^|\/)(?:highlight|notes)\.js$/.test(s.rewritten)) {
        defer.rest.push(s.rewritten);
        edits.push({ start: s.start, end: s.end, text: '' });
        continue;
      } else if (!needsThree && /(?:^|\/)tycho\.js$/.test(s.rewritten)) {
        defer.tycho = s.rewritten;
        edits.push({ start: s.start, end: s.end, text: '' });
        continue;
      } else if (!needsMath && /(?:^|\/)mathjax-config\.js$/.test(s.rewritten)) {
        defer.mathjaxConfig = s.rewritten;
        edits.push({ start: s.start, end: s.end, text: '' });
        continue;
      } else if (!needsMath && /(?:^|\/)tex-svg\.js$/.test(s.rewritten)) {
        defer.mathjax = s.rewritten;
        edits.push({ start: s.start, end: s.end, text: '' });
        continue;
      }
    }
    if (loader && s.emptyBody && loader.versioned.test(s.rewritten)) {
      const got = await loader.piece(s.rewritten);
      if (got) {
        const attrs = s.attrs.filter((a) => a.name !== 'src' && a.name !== 'defer').map((a) => ` ${a.name}${a.value === null ? '' : `="${a.value}"`}`).join('');
        warm.push(...got.urls);
        beeson ||= /\/theme\/beeson\.js$/.test(s.rewritten);
        edits.push({ start: s.start, end: s.end, text: coldScript(s.rewritten, got.text, attrs), cold: true });
        continue;
      }
    }
    if (s.srcEdit) edits.push(s.srcEdit);
  }

  let coldEditor = '';
  let coldCount = 0;
  for (const e of edits) if (e.cold) coldCount++;
  const editorParts: string[] = [];
  if (loader && opts.editorUrls.length) {
    for (const url of opts.editorUrls) {
      const got = await loader.piece(url);
      if (got) {
        warm.push(...got.urls);
        editorParts.push(coldScript(url, got.text, ' defer'));
        coldCount++;
      } else {
        editorParts.push(`<script defer src="${url}"></script>\n`);
      }
    }
  }

  edits.sort((a, b) => a.start - b.start);
  if (loader && coldCount > 0) {
    const late: string[] = [];
    let data = `<style>${faces}</style>`;
    for (const url of beeson ? backdrops : new Set<string>()) {
      const file = await loader.piece(url);
      if (!file) continue;
      data += coldScript(url, file.text);
      late.push(url);
      if (loader.versioned.test(url)) warm.push(url);
    }
    const runTag = coldRun(late);
    const tailTag = `${data}${coldTail(opts.rewriteFp!, warm)}`;
    const firstCold = edits.find((e) => e.cold);
    if (firstCold) firstCold.text = runTag + firstCold.text;
    else if (editorParts.length) editorParts[0] = runTag + editorParts[0];
    if (editorParts.length) editorParts[editorParts.length - 1] += tailTag;
    else {
      const lastCold = [...edits].reverse().find((e) => e.cold);
      if (lastCold) lastCold.text += tailTag;
    }
    coldEditor = editorParts.join('');
  }

  const headAt = headEnd || htmlEnd || doctypeEnd || 0;
  const hasBody = bodyAt >= 0;
  const splitBody = hasBody ? bodyAt : html.length;
  const beforeHeadParts: string[] = [];
  const betweenParts: string[] = [];
  const afterBodyParts: string[] = [];
  const pushSlice = (from: number, to: number) => {
    if (to <= from) return;
    if (from < headAt) {
      const end = Math.min(to, headAt);
      beforeHeadParts.push(html.slice(from, end));
      from = end;
    }
    if (to > from && from < splitBody) {
      const end = Math.min(to, splitBody);
      betweenParts.push(html.slice(from, end));
      from = end;
    }
    if (to > from) afterBodyParts.push(html.slice(from, to));
  };
  const pushText = (at: number, text: string) => {
    if (!text) return;
    if (at < headAt) beforeHeadParts.push(text);
    else if (at < splitBody) betweenParts.push(text);
    else afterBodyParts.push(text);
  };
  let cursor = 0;
  for (const e of edits) {
    if (e.start > cursor) pushSlice(cursor, e.start);
    pushText(e.start, e.text);
    cursor = e.end;
  }
  pushSlice(cursor, html.length);
  const injectDefer = opts.defer ? `<script>window.__slidesDefer=${JSON.stringify(defer).replace(/</g, '\\u003c')};</script>\n` : '';
  return { beforeHead: beforeHeadParts.join(''), between: betweenParts.join(''), afterBody: afterBodyParts.join(''), hasHeadAt: headAt > 0, hasBody, injectDefer, coldEditor };
}

function isRecent(overlays: Overlays | undefined): boolean {
  try {
    return !!overlays?.theme && readFileSync(join(overlays.theme, 'beeson.js'), 'utf8').includes(NAMED);
  } catch {
    return false;
  }
}

export function openProject(options: ProjectOptions): ProjectSession {
  const log = options.log ?? ((m: string) => process.stderr.write(`${m}\n`));
  const root = realpathSync.native(resolve(options.root));
  const managed = options.managed === true;
  const overlays: Overlays | undefined = options.overlays
    ? Object.fromEntries(
        Object.entries(options.overlays).map(([k, dir]) => {
          try {
            return [k, realpathSync.native(resolve(dir))];
          } catch {
            return [k, resolve(dir)];
          }
        }),
      )
    : undefined;
  const limits = {
    mediaMax: options.limits?.mediaMax ?? (Number(process.env.TYCHO_TALK_MEDIA_MAX_BYTES) || DEFAULT_MEDIA_MAX),
    guestMediaMax: options.limits?.guestMediaMax ?? GUEST_MEDIA_MAX,
    uploadsMax: options.limits?.uploadsMax ?? (Number(process.env.TYCHO_TALK_UPLOADS_MAX) || DEFAULT_UPLOADS_MAX),
    uploadsMaxBytes: options.limits?.uploadsMaxBytes ?? (Number(process.env.TYCHO_TALK_UPLOADS_MAX_BYTES) || DEFAULT_UPLOADS_MAX_BYTES),
    zipMax: options.limits?.zipMax ?? (Number(process.env.TYCHO_TALK_ZIP_MAX_BYTES) || DEFAULT_ZIP_MAX),
    zipHeld: options.limits?.zipHeld ?? (Number(process.env.TYCHO_TALK_ZIP_HELD_BYTES) || DEFAULT_ZIP_HELD),
    zipKeptMs: options.limits?.zipKeptMs ?? (Number(process.env.TYCHO_TALK_ZIP_KEPT_MS) || DEFAULT_ZIP_KEPT_MS),
    sourceMax: options.limits?.sourceMax ?? RELAY_BODY,
  };
  const ZIP_PIECE = 2 * 1024 * 1024;
  const sessionDir = join(root, '.session');
  if (managed && [sessionDir, join(sessionDir, 'aside'), join(root, 'index.html')].some(isLink)) throw new Error('index.html, .session, or .session/aside is a link, which a managed project does not follow');
  mkdirSync(sessionDir, { recursive: true });
  try {
    writeFileSync(join(sessionDir, '.gitignore'), '*\n', { flag: 'wx' });
  } catch {}
  const index = join(root, 'index.html');
  const { text: onDisk, bom } = readText(index, options.limits?.checkDeck);
  const journalFile = new Journal(join(sessionDir, 'journal.jsonl'), onDisk, log);
  const journal: EditJournal = options.journal ?? journalFile;
  const emptyJournals = () => {
    journal.empty();
    if (journal !== journalFile) journalFile.empty();
  };
  const lineageFile = join(sessionDir, 'lineage.jsonl');
  let unwrittenEdits = journal.read(onDisk, (text) => disk.fileWith(text));
  if (journal !== journalFile) unwrittenEdits ??= journalFile.read();
  if (unwrittenEdits && unwrittenEdits.base !== onDisk && isEarlier(lineageFile, onDisk)) {
    const kept = keepUnwritten(root, bom ? `\ufeff${unwrittenEdits.text}` : unwrittenEdits.text);
    if (kept) emptyJournals();
    log(kept ? `the text of the session is kept in ${kept}` : 'the text of the session could not be kept in any file, hence it is written into index.html');
    unwrittenEdits = kept ? null : { ...unwrittenEdits, base: onDisk, ops: [operationOf(onDisk, unwrittenEdits.text)] };
  }
  const text = unwrittenEdits?.text ?? onDisk;
  const zipName = exportName(options.name ?? basename(root));
  const appliedFile = join(sessionDir, 'applied.json');
  const authority = new Authority(text, {
    check: options.limits?.checkDeck,
    applied: [...readApplied(appliedFile), ...(unwrittenEdits?.applied ?? [])],
    knows: (v) => lineage.knows(v),
  });
  authority.observe((op, after) => journal.record(op, after));
  const files = new Files();
  const recent = managed && isRecent(overlays);
  const short = recent && !text.includes(NAMED) ? files.short(text) : text;
  const split = short === text ? null : new Shared(authority, files, short);
  const shared = split?.authority ?? authority;
  const appliedTable = new AppliedTable(appliedFile, log);
  const lineage = new Lineage(lineageFile, authority.version, text, short, log, unwrittenEdits !== null);
  let lastActive = Date.now();
  const touch = () => {
    lastActive = Date.now();
  };
  const tex = new TexWriter(root, onDisk, { log, check: options.limits?.checkDeck, onChange: () => people.texChanged(), onWriteError: (m) => people.texFailed(m) });
  const onWritten = (n: number, written: string) => {
    touch();
    if (authority.written(n)) appliedTable.write(authority.table());
    lineage.written(formatVersion(authority.epoch, n), written);
    journal.written(written, authority.text);
    if (journal !== journalFile) journalFile.written(written, authority.text);
    tex.written(written);
    figures.written(written);
  };
  const disk = new Disk(index, authority, bom, {
    ...(options.journal && WITH_JOURNAL),
    log,
    onWritten,
    onTaken: (taken) => journal.taken(taken, authority.text),
    onPoll: () => {
      tex.poll();
      figures.poll();
      lookForMoves();
    },
    onWriteError: (e) => {
      const sentence = e && options.cannotWrite?.(e.code);
      people.writeFailed(sentence ? { ...e, message: sentence, isSentence: true } : e);
    },
  });
  const people = new People(shared, join(sessionDir, 'people.json'), log);
  const ownEngine = managed ? null : engineIn(root);
  const engine = options.engine ?? (ownEngine && `${ENGINE_FOLDER}/${ownEngine}`);
  const offers = new FigureOffers({ present: (client) => people.present(client), trusted: (client) => people.isHost(client), changed: () => figures.offered() });
  const figures = new FigureWatcher(root, onDisk, { log, isolated: managed, offers, room: options.room, turn: options.turn, check: options.limits?.checkDeck, onChange: () => people.news() });
  const mediaWatcher = new MediaWatcher(root, () => people.news());
  people.feed({
    rev: () => mediaWatcher.rev,
    write: (answer) => {
      answer.media = mediaWatcher.snapshot();
    },
  });
  const history = new History(sessionDir, authority, { ...options.history, log });
  history.onChange(() => {
    touch();
    people.news();
  });
  people.feed({
    rev: () => history.rev,
    write: (answer) => {
      answer.history = history.rev;
    },
  });
  people.feed({
    rev: () => history.restores,
    write: (answer, _seen, since) => {
      const restored = history.restoredAfter(since);
      if (restored) answer.restored = restored;
    },
  });
  people.feed({
    rev: () => history.overwritten,
    write: (answer, _seen, since) => {
      if (history.overwrittenAfter(since)) answer.overwritten = true;
    },
  });
  people.feed({
    rev: () => figures.rev,
    write: (answer) => {
      answer.figures = figures.state();
    },
  });
  const comments = new Comments(sessionDir, authority, history.found, { ...options.comments, log });
  comments.onChange(() => {
    touch();
    people.news();
  });
  people.feed({
    rev: () => comments.v,
    write: (answer, seen) => {
      const event = comments.since(seen);
      answer.comments = event.changed ? { ...event, changed: event.changed.map(placedComment) } : event;
    },
  });
  people.feed({
    rev: () => comments.reads,
    of: (person) => comments.readsOf(person),
    write: (answer, _seen, _since, person) => {
      answer.comments = { ...(answer.comments ?? { v: comments.v, changed: [], removed: [] }), ...comments.times(person) };
    },
  });
  const placedComment = (c: Comment): Comment => {
    const regions = split?.regions() ?? [];
    const placed = <T extends { start: number; end: number } | null>(a: T): T => a && { ...a, start: toShort(regions, a.start), end: toShort(regions, a.end) };
    return regions.length ? { ...c, anchor: placed(c.anchor), slide: placed(c.slide) } : c;
  };
  const shortOf = (full: string): string => (split && !full.includes(NAMED) ? files.short(full) : full);
  const recall = (hashes: string[]): void => {
    if (!split || !hashes.length) return;
    for (const v of history.list().versions) {
      if (!hashes.some((hash) => !files.bytes(hash))) return;
      files.short(history.textOf(v.id) ?? '');
    }
  };
  const restore = (fork: Fork, past: Version[], { patches, sent }: Newer, person: string, was: string): boolean => {
    if (!valid(patches, fork.text.length, fork.text)) return false;
    const newer = apply(fork.text, patches);
    const lost = sent ? authority.missing(was) : null;
    if (lost && !valid(sent, newer.length, newer)) return false;
    recall([...patches, ...(lost ? sent! : [])].flatMap((p) => files.missing(p.text)));
    const text = merged(shared.version, fork.text, lost ? apply(newer, sent!) : newer, shared.text);
    if (split && files.missing(text).length) return false;
    const ours = operationOf(authority.text, split ? files.full(text) : text);
    try {
      if (ours.length && !authority.enter(ours, person).answer.ok) return false;
    } catch {
      return false;
    }
    lineage.learn(past, newer, fork.v, lost ? { v: lost.v, patches: sent! } : undefined);
    if (lost) authority.restored(was);
    return true;
  };
  if (unwrittenEdits) {
    appliedTable.write(authority.table());
    if (text === onDisk) emptyJournals();
    else disk.recover(unwrittenEdits.base, unwrittenEdits.ops);
  }
  disk.start();
  const saved = async (): Promise<void> => {
    if (options.journal?.failed) await disk.flush();
  };

  let closed = false;
  const zips = new Map<string, { id: string; zip: Zip | Single; timer: ReturnType<typeof setTimeout> }>();
  const dropZip = (client: string) => {
    clearTimeout(zips.get(client)?.timer);
    zips.delete(client);
  };
  const dropAfter = (client: string, id: string, ms: number) => {
    const timer = setTimeout(() => zips.get(client)?.id === id && zips.delete(client), ms);
    timer.unref();
    return timer;
  };
  let building = 0;
  const zipsFull = (bytes: number) => {
    let held = building;
    for (const z of zips.values()) held += z.zip.held;
    return held + bytes > limits.zipHeld;
  };

  const clientFor = (token: unknown, caller?: Caller): string | null => {
    const client = people.clientOf(token);
    if (client === null) return null;
    if (managed && caller && people.personOf(client) !== personIdOf(caller.userId)) return null;
    return client;
  };

  const requireEditor = (caller?: Caller): Response | null => {
    if (!managed) return null;
    if (!caller) return error(401, 'sign in to edit this project');
    if (!canEdit(caller.role)) return error(403, 'viewers cannot edit this project');
    return null;
  };

  function folderBelow(path: string): { full: string; name: string } | Response {
    const rel = editablePath(path);
    if (!rel) return error(400, 'invalid file path');
    try {
      const { full, parts } = assertSafeProjectPath(root, rel);
      return lstatSync(full).isDirectory() ? { full, name: parts.at(-1)! } : error(404, 'folder not found');
    } catch (e) {
      if (!(e instanceof ProjectPathError)) throw e;
      return error(e.status, e.message);
    }
  }

  async function zipApi(route: string, request: Request, caller?: Caller): Promise<Response> {
    const query = new URLSearchParams(request.query);
    const client = clientFor(query.get('token'), caller);
    if (client === null || !people.present(client)) return error(404, 'say hello first');
    const folder = route === 'zip' && request.method === 'POST' ? query.get('folder') : null;
    if (folder === null && request.method === 'POST' && (route === 'zip' || route === 'single')) {
      const external = await externalOf(root, authority.text, overlays, authority.check);
      if (external.length) return json(422, { error: `The deck needs the network at show time, for ${external.join(', ')}.`, external });
    }
    if (route === 'zip') {
      if (request.method !== 'POST') return error(405, 'POST');
      if (closed) return error(503, 'the edit command is stopping');
      dropZip(client);
      const below = folder === null ? null : folderBelow(folder);
      if (isResponse(below)) return below;
      const texOut = deriveTex(root, authority.text, authority.check);
      const deck = { html: authority.text, bom: disk.bom, tex: texOut.sources && !texOut.unread.length ? texOut.text : null };
      let reserved = 0;
      let zip: Zip | null;
      try {
        const admit = (most: number) => !zipsFull(most) && ((building += reserved = most), true);
        zip = below ? await zipOf(below.full, below.name, null, limits.zipMax, admit) : await zipOf(root, zipName, deck, limits.zipMax, admit, overlays, managed ? MANAGED_EXCLUDED : []);
      } catch (e) {
        if (!(e instanceof TooLarge)) throw e;
        if (e.files > MOST_FILES) return error(413, `The zip of the talk folder would contain more than ${MOST_FILES.toLocaleString('en-US')} files, the most that a zip allows.`);
        const size = (Math.ceil((e.bytes / MB) * 10) / 10).toFixed(1);
        return error(413, `The talk folder is ${size} MB, over the limit of ${Math.floor(limits.zipMax / MB)} MB for a download.`);
      } finally {
        building -= reserved;
      }
      dropZip(client);
      if (closed) return error(503, 'the edit command is stopping');
      if (!zip || zipsFull(zip.held)) return error(503, 'The edit command is busy with other downloads of the talk folder. Try again in a minute.');
      const id = randomBytes(8).toString('hex');
      zips.set(client, { id, zip, timer: dropAfter(client, id, limits.zipKeptMs / 4) });
      return json(200, { id, size: zip.size, name: `${below?.name ?? zipName}.zip`, external: [] });
    }
    if (route === 'single') {
      if (request.method !== 'POST') return error(405, 'POST');
      if (closed) return error(503, 'the edit command is stopping');
      const asked = query.get('mode');
      if (asked !== null && asked !== 'dark' && asked !== 'light') return error(400, 'mode must be dark or light');
      dropZip(client);
      const texOut = deriveTex(root, authority.text, authority.check);
      let built;
      let reserved = 0;
      try {
        built = await singleOf(root, authority.text, texOut.sources && !texOut.unread.length ? texOut.text : null, limits.zipMax, overlays, (more) => !zipsFull(more) && ((building += more), (reserved += more), true), asked ?? undefined, authority.check);
      } catch (e) {
        if (!(e instanceof SingleTooLarge)) throw e;
        const size = (Math.ceil((e.bytes / MB) * 10) / 10).toFixed(1);
        return error(413, `The single web page would be ${size} MB, over the limit of ${Math.floor(limits.zipMax / MB)} MB for a download.`);
      } finally {
        building -= reserved;
      }
      dropZip(client);
      if (closed) return error(503, 'the edit command is stopping');
      if (!built || zipsFull(built.single.held)) return error(503, 'The edit command is busy with other downloads. Try again in a minute.');
      const id = randomBytes(8).toString('hex');
      zips.set(client, { id, zip: built.single, timer: dropAfter(client, id, limits.zipKeptMs / 4) });
      return json(200, { id, size: built.single.size, name: `${zipName}.html`, missing: built.missing, external: built.external });
    }
    const held = zips.get(client);
    if (!held || held.id !== route.slice(route.indexOf('/') + 1)) return error(404, 'the zip is not kept any more');
    if (request.method === 'DELETE') {
      dropZip(client);
      return json(200, {});
    }
    if (request.method !== 'GET') return error(405, 'GET or DELETE');
    const at = Number(query.get('at') ?? 0);
    if (!Number.isInteger(at) || at < 0 || at >= held.zip.size) return error(416, 'at is not a byte of the zip');
    clearTimeout(held.timer);
    held.timer = dropAfter(client, held.id, limits.zipKeptMs);
    try {
      return { status: 200, headers: { 'Content-Type': held.zip instanceof Single ? 'application/octet-stream' : 'application/zip', 'Cache-Control': 'no-store' }, body: await held.zip.piece(at, ZIP_PIECE) };
    } catch (e) {
      if (!(e instanceof Changed)) throw e;
      dropZip(client);
      return error(409, e.message);
    }
  }

  const uploads = { files: 0, bytes: 0 };
  const uploadsFull = (bytes: number, files = 1): Response | null => {
    if (uploads.files + files > limits.uploadsMax) return error(413, `the session took ${limits.uploadsMax} new files already, the most that it takes until the host starts it again`);
    if (uploads.bytes + bytes > limits.uploadsMaxBytes) return error(413, `the session took ${Math.round(uploads.bytes / MB)} MB of new files already, and it takes at most ${Math.round(limits.uploadsMaxBytes / MB)} MB until the host starts it again`);
    return null;
  };
  const uploaded = (bytes: number, files = 1) => {
    uploads.files += files;
    uploads.bytes += bytes;
  };
  async function media(name: string, request: Request, caller?: Caller): Promise<Response> {
    if (request.method !== 'PUT') return error(405, 'PUT');
    const denied = requireEditor(caller);
    if (denied) return denied;
    const client = clientFor(new URLSearchParams(request.query).get('token'), caller);
    if (client === null || !people.present(client)) return error(404, 'say hello first');
    const path = cleanName(name);
    if (!path) return error(415, 'the file must be an image, a video, a PDF, a CSV or JSON file, or a trajectory file');
    const folder = path.slice(0, path.lastIndexOf('/'));
    const clean = path.slice(folder.length + 1);
    if (request.body.length > limits.mediaMax) return error(413, `the file is larger than ${Math.round(limits.mediaMax / MB)} MB`);
    if (!managed && !request.direct && request.body.length > limits.guestMediaMax) return error(413, 'the file is larger than 16 MB, the limit of an upload through the relay');
    const dir = join(root, folder);
    await mkdir(dir, { recursive: true });
    const real = await realpath(dir);
    if (!real.startsWith(root + sep)) return error(403, 'the path is outside the talk folder');
    const sent = request.headers['x-content-sha256'];
    if (sent !== undefined && sent.toLowerCase() !== sha256(request.body)) return error(400, 'the file does not have the SHA-256 of x-content-sha256');
    let body = request.body;
    if (clean.endsWith('.js')) {
      const text = trajectoryText(body.toString('utf8'));
      if (text === null) return error(415, `${clean} is not taken, since ${NOT_TRAJECTORIES}`);
      body = Buffer.from(text, 'utf8');
    }
    if (sent !== undefined) {
      const same = await sameFile(real, clean, body.length, sha256(body));
      if (same) return json(200, { path: `${folder}/${same}` });
    }
    const full = uploadsFull(body.length);
    if (full) return full;
    if (!managed && !request.direct && folder === ROLE_FOLDERS.table) figures.lock();
    uploads.files++;
    uploads.bytes += body.length;
    const dot = clean.lastIndexOf('.');
    let kept = false;
    try {
      for (let i = 1; i < 1000; i++) {
        const candidate = i === 1 ? clean : `${clean.slice(0, dot)}-${i}${clean.slice(dot)}`;
        try {
          await writeFile(join(real, candidate), body, { flag: 'wx' });
          kept = true;
          return json(200, { path: `${folder}/${candidate}` });
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
        }
      }
    } finally {
      if (!kept) {
        uploads.files--;
        uploads.bytes -= body.length;
      }
    }
    return error(409, 'too many files of this name');
  }

  let figureWrites: Promise<unknown> = Promise.resolve();
  const oneAtATime = <T>(task: () => Promise<T>): Promise<T> => {
    const run = figureWrites.then(task, task);
    figureWrites = run.catch(() => {});
    return run;
  };

  const told = { authority, tex, figures, mediaWatcher };
  const moves = managed ? null : new MoveWatcher(root, (found) => disk.nudge().then(() => followMoves(root, found, told, { person: AUTHOR }, true)));
  let looking = false;
  function lookForMoves(): void {
    if (!moves || looking || closed) return;
    looking = true;
    void moves
      .changed()
      .then((changed) => (changed ? oneAtATime(() => moves.look()) : undefined))
      .catch((e) => log(`the references to a renamed file were not changed: ${(e as Error).message}`))
      .finally(() => (looking = false));
  }

  async function transferFigure(body: Record<string, unknown>, guest: boolean): Promise<Response> {
    const { name, files } = body;
    if (typeof name !== 'string' || !FIGURE_NAME.test(name) || typeof body.tag !== 'string' || !files || typeof files !== 'object') return error(400, 'name, tag, or files is not valid');
    const box: Box = deckFigures(body.tag)[0]?.box ?? { width: null, height: null };
    const given = new Map(Object.entries(files).map(([path, bytes]) => [path, typeof bytes === 'string' ? Buffer.from(bytes, 'base64') : null]));
    const read = async (rel: string) => given.get(rel) ?? null;
    const undo = undoLog();
    try {
      const needs = (await figureFiles(read, name)).filter((rel) => !given.has(rel));
      if (needs.length) return json(200, { needs });
      return await oneAtATime(async () => {
        const source = await figureSource(read, name);
        if (!source) return json(200, { name: null });
        const sizes = [...given.values()].flatMap((bytes) => bytes?.length ?? []);
        const size = sizes.reduce((sum, bytes) => sum + bytes, 0);
        const full = guest ? uploadsFull(size, sizes.length) : null;
        if (full) return full;
        if (guest) figures.lock();
        const copied = await copyFigure(read, root, name, source, box, namesIn(authority.text), undo);
        if (undo.created.length) {
          if (guest) uploaded(size, undo.created.length);
          figures.changed();
        }
        return json(200, { name: copied.name });
      });
    } catch (e) {
      await revert(root, undo);
      return error(409, reasonOf(e));
    }
  }

  async function figuresApi(route: string, request: Request, caller?: Caller): Promise<Response> {
    if (!['preview', 'source', 'data', 'transfer', 'job', 'answer'].includes(route)) return error(404, 'not found');
    if (request.method !== 'POST') return error(405, 'POST');
    if (closed) return error(503, 'the edit command is stopping');
    const denied = requireEditor(caller);
    if (denied) return denied;
    const body = bodyOf(request);
    if (isResponse(body)) return body;
    const client = clientFor(body.token, caller);
    if (client === null) return error(404, 'say hello first');
    const guest = !managed && !request.direct;
    if (route === 'job') {
      const job = offers.take(client, body.id);
      return job ? json(200, { ...job, engine }) : error(404, 'the figure is not offered any more');
    }
    if (route === 'answer') return offers.answer(client, body.id, body.answer ?? null) ? json(200, {}) : error(409, 'the answer is not taken');
    if (route === 'preview') {
      const box = boxOf(body.box);
      if (typeof body.name !== 'string' || !FIGURE_NAME.test(body.name) || typeof body.source !== 'string' || !box) return error(400, 'name, source, or box is not valid');
      const compiler = figures.state().compiler;
      if (compiler === 'missing') return error(503, 'latex or dvisvgm is not found on the host machine');
      if (compiler === 'unsupported') return error(503, UNCONFINED);
      return json(200, await figures.preview(client, body.name, body.source, box, guest));
    }
    if (route === 'transfer') return transferFigure(body, guest);
    const textBody = route === 'data' ? body.text : body.source;
    if (typeof textBody !== 'string') return error(400, `${route === 'data' ? 'text' : 'source'} is missing`);
    if (Buffer.byteLength(textBody) > limits.sourceMax) return error(413, 'the file is larger than 16 MB');
    const folder = route === 'data' ? ROLE_FOLDERS.table : ROLE_FOLDERS.tikz;
    const dir = join(root, folder);
    await mkdir(dir, { recursive: true });
    const real = await realpath(dir);
    if (!real.startsWith(root + sep) || relative(root, real).split(sep).some(hiddenSegment)) return error(403, 'the path is outside the talk folder');
    if (route === 'data') {
      if (typeof body.stem !== 'string') return error(400, 'stem is missing');
      const clean = `${cleanStem((body.stem.split(/[\\/]/).pop() ?? '').replace(/\.csv$/i, ''), 'data')}.csv`;
      const bytes = Buffer.from(textBody, 'utf8');
      return oneAtATime(async () => {
        const same = await sameFile(real, clean, bytes.length, sha256(bytes));
        if (same) return json(200, { path: `${folder}/${same}` });
        const full = guest ? uploadsFull(bytes.length) : null;
        if (full) return full;
        if (guest) figures.lock();
        for (let i = 1; i < 1000; i++) {
          const candidate = i === 1 ? clean : `${clean.slice(0, -4)}-${i}.csv`;
          try {
            await writeFile(join(real, candidate), bytes, { flag: 'wx' });
            if (guest) uploaded(bytes.length);
            figures.changed();
            return json(200, { path: `${folder}/${candidate}` });
          } catch (e) {
            if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
          }
        }
        return error(409, 'too many files of this name');
      });
    }
    if (body.base !== null && typeof body.base !== 'string') return error(400, 'base is missing');
    if (body.name === undefined) {
      if (typeof body.stem !== 'string') return error(400, 'name or stem is missing');
      const stem = cleanStem(body.stem.replace(/\.tex$/i, ''), 'figure');
      return oneAtATime(async () => {
        const full = guest ? uploadsFull(Buffer.byteLength(textBody)) : null;
        if (full) return full;
        if (guest) figures.lock();
        const named = namesIn(authority.text);
        for (let i = 1; i < 1000; i++) {
          const name = i === 1 ? stem : `${stem}-${i}`;
          if (named.has(name) && (await stat(join(real, `${name}.tex`)).catch(() => null)) === null) continue;
          if ((await stat(join(real, `${name}.js`)).catch(() => null)) !== null) continue;
          try {
            await writeFile(join(real, `${name}.tex`), textBody, { flag: 'wx' });
            if (guest) uploaded(Buffer.byteLength(textBody));
            figures.changed();
            return json(200, { name });
          } catch (e) {
            if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
          }
        }
        return error(409, 'too many figures of this name');
      });
    }
    const name = body.name;
    if (typeof name !== 'string' || !FIGURE_NAME.test(name) || WINDOWS_DEVICES.test(name)) return error(400, 'the name of a figure is letters, digits, - and _');
    return oneAtATime(async () => {
      const file = join(real, `${name}.tex`);
      if ((managed || guest) && (await lstat(file).then((info) => !info.isFile(), () => false))) return error(403, `${folder}/${name}.tex is not a file of the talk folder`);
      const current = await readFile(file, 'utf8').catch((e) => {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw e;
      });
      const bomMark = current?.startsWith('\ufeff') ? '\ufeff' : '';
      const unmarked = bomMark ? current!.slice(1) : current;
      if (unmarked !== body.base) return json(409, { error: `${folder}/${name}.tex changed since it was read`, text: unmarked });
      const added = Math.max(0, Buffer.byteLength(textBody) - Buffer.byteLength(current ?? ''));
      const files = current === null ? 1 : 0;
      const full = guest ? uploadsFull(added, files) : null;
      if (full) return full;
      if (guest) figures.lock();
      const tmp = join(real, `.${name}.tex.${randomBytes(6).toString('hex')}.tmp`);
      try {
        await writeFile(tmp, bomMark + textBody.replace(/^\ufeff/, ''));
        await renameRetried(tmp, file);
      } catch (e) {
        await unlink(tmp).catch(() => {});
        return error(500, `could not write ${folder}/${name}.tex: ${reasonOf(e)}`);
      }
      if (guest) uploaded(added, files);
      figures.changed();
      return json(200, { name });
    });
  }

  async function filesApi(route: string, request: Request): Promise<Response> {
    if (managed) return error(404, 'not found');
    if (request.method === 'GET' && route === 'files') {
      const client = clientFor(new URLSearchParams(request.query).get('token'));
      if (client === null) return error(404, 'say hello first');
      return json(200, await listProjectTree(root, isWritten));
    }
    const write = request.method === 'PUT' && route !== 'files';
    if (!write && (request.method !== 'POST' || route !== 'files')) return error(405, 'GET, POST, or PUT');
    if (closed) return error(503, 'the edit command is stopping');
    const query = new URLSearchParams(request.query);
    const body = write ? { token: query.get('token'), path: segmentsOf(route.slice('files/'.length))?.join('/') } : bodyOf(request);
    if (isResponse(body)) return body;
    const client = clientFor(body.token);
    if (client === null || !people.present(client)) return error(404, 'say hello first');
    if (!request.direct) return error(403, 'only the host changes the files of the talk');
    const { path, to, op, folder } = body as Record<string, unknown>;
    const named = op === 'rename' ? [path, to] : [path];
    for (const name of named) {
      const rel = typeof name === 'string' ? normalizeRelPath(name) : null;
      if (rel === null) return error(400, 'invalid file path');
      if (writtenFile(folder === true ? `${rel}/_` : rel)) return error(403, writtenRefusal(rel));
    }
    return oneAtATime(async () => {
      if (write) {
        const fresh = !existsSync(join(root, path as string));
        if (!fresh && query.has('new')) return error(409, `${path} exists`);
        const full = fresh ? uploadsFull(request.body.length) : null;
        if (full) return full;
        const written = await writeProjectFile(root, path as string, request.body, limits.mediaMax, told, people.personOf(client) ?? undefined);
        if (!written.ok) return error(written.status, written.error);
        if (fresh) uploaded(request.body.length);
        return json(200, { path: written.path });
      }
      const from = path as string;
      const done =
        op === 'make'
          ? await makeProjectFolder(root, from)
          : op === 'rename'
            ? await renameInProject(root, { from, to: to as string, folder: folder === true }, told, { person: people.personOf(client) ?? AUTHOR }).finally(() => moves?.reset())
            : op === 'delete'
              ? await (folder === true ? deleteProjectSubfolder : deleteProjectFile)(root, from, told)
              : ({ ok: false, status: 400, error: 'op must be make, rename, or delete' } as const);
      return done.ok ? json(200, done) : error(done.status, done.error);
    });
  }

  async function sourceApi(name: string, request: Request, caller?: Caller): Promise<Response> {
    if (!SOURCES.includes(name)) return error(404, 'only preamble.tex and references.bib are written');
    if (request.method !== 'PUT') return error(405, 'PUT');
    if (closed) return error(503, 'the edit command is stopping');
    const denied = requireEditor(caller);
    if (denied) return denied;
    const body = bodyOf(request);
    if (isResponse(body)) return body;
    const client = clientFor(body.token, caller);
    if (client === null || !people.present(client)) return error(404, 'say hello first');
    const { base, text: sourceText } = body;
    if (typeof base !== 'string' || typeof sourceText !== 'string') return error(400, 'base or text is missing');
    if (Buffer.byteLength(sourceText) > limits.sourceMax) return error(413, 'the file is larger than 16 MB');
    if (name === 'preamble.tex' && sourceText.length > MOST_TEXT) return error(413, 'preamble.tex is larger than 1 MB, the most that is read');
    if ((managed || !request.direct) && name === 'preamble.tex') {
      const outside: string[] = [];
      readPreamble(sourceText, {
        resolve: (input, kind) => {
          const file = kind === 'input' ? input : `${input}.${kind === 'package' ? 'sty' : 'cls'}`;
          if (!file.replace(/^(\.\/)+/, '').split('/').every(servedSegment)) outside.push(input);
          return null;
        },
      });
      if (outside.length) return error(403, `a guest inputs only files of the talk folder in preamble.tex, not ${shortList(outside)}`);
    }
    return oneAtATime(async () => {
      let file = join(root, name);
      if (managed && (await lstat(file).then((info) => !info.isFile(), () => false))) return error(403, `${name} is not a file of the talk folder`);
      const real = await realpath(file).catch(() => null);
      if (real !== null && (!real.startsWith(root + sep) || relative(root, real).split(sep).some(hiddenSegment))) return error(403, `${name} is a link out of the talk folder`);
      file = real ?? file;
      const current = await readFile(file, 'utf8').catch((e) => {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return '';
        throw e;
      });
      const bomMark = current.startsWith('\ufeff') ? '\ufeff' : '';
      const unmarked = current.slice(bomMark.length);
      if (unmarked !== base) return json(409, { error: `${name} changed since it was read`, text: unmarked });
      if (sourceText === unmarked) return json(200, {});
      if (!managed && !request.direct && name === 'preamble.tex') figures.lock();
      const tmp = join(root, `.${name}.${randomBytes(6).toString('hex')}.tmp`);
      try {
        await writeFile(tmp, bomMark + sourceText.replace(/^\ufeff/, ''));
        await renameRetried(tmp, file);
      } catch (e) {
        await unlink(tmp).catch(() => {});
        return error(500, `could not write ${name}: ${reasonOf(e)}`);
      }
      tex.sourceWritten();
      return json(200, {});
    });
  }

  function historyApi(route: string, request: Request, caller?: Caller): Response {
    const parts = route.split('/');
    if (request.method === 'GET') {
      if (clientFor(new URLSearchParams(request.query).get('token'), caller) === null) return error(404, 'say hello first');
      if (route === 'history') return json(200, history.list());
      const v = parts.length === 2 && parts[0] === 'history' ? history.get(parts[1]) : null;
      if (v && split) {
        const regions = files.regions(shortOf(history.textOf(v.id)!));
        const at = (i: number) => toShort(regions, i);
        return json(200, { ...v, marks: v.marks.map((m) => ({ ...m, start: at(m.start), end: at(m.end) })), removals: v.removals.map((r) => ({ ...r, at: at(r.at) })) });
      }
      return v ? json(200, v) : error(404, 'there is no such version');
    }
    if (request.method !== 'POST') return error(405, 'GET or POST');
    if (closed) return error(503, 'the edit command is stopping');
    const denied = requireEditor(caller);
    if (denied) return denied;
    const body = bodyOf(request);
    if (isResponse(body)) return body;
    const client = clientFor(body.token, caller);
    const person = client === null ? null : people.personOf(client);
    if (person === null) return error(404, 'say hello first');
    if (route === 'aside') {
      if (typeof body.text !== 'string') return error(400, 'text is missing');
      const aside = history.setAside(files.full(body.text), person);
      return aside ? json(200, aside) : error(413, 'the text is larger than 8 MB');
    }
    if (route === 'history/replace') {
      if (typeof body.text !== 'string' || typeof body.time !== 'number' || !Number.isFinite(body.time)) return error(400, 'text and time are required');
      if (body.v !== shared.version) return json(409, { error: 'the deck changed since it was read', v: shared.version });
      const added = history.replace(files.full(body.text), person, { time: body.time, ...(body.slide === true ? { slide: true } : {}) });
      return json(200, { id: added?.id ?? null, v: shared.version });
    }
    if (parts.length !== 3 || parts[0] !== 'history') return error(404, 'not found');
    if (parts[2] === 'name') {
      const named = history.name(parts[1], body.name);
      if (named === 'long') return error(400, 'the tag must be a text of at most 80 characters');
      return named ? json(200, named) : error(404, 'there is no such version');
    }
    if (parts[2] === 'restore') {
      const restored = history.restore(parts[1], person);
      return restored ? json(200, { id: restored.id, v: authority.version }) : error(404, 'there is no such version');
    }
    return error(404, 'not found');
  }

  function listed(person: string): object {
    const all = comments.list(person);
    return { ...all, comments: all.comments.map(placedComment) };
  }

  function placedBody(body: Record<string, unknown>): Record<string, unknown> {
    const n = split && typeof body.base === 'string' ? shared.reach(body.base) : null;
    if (!split) return body;
    if (n === null) return { ...body, base: null };
    const regions = split.regions(shared.textAt(n)!);
    const placed = (a: unknown) => {
      const { start, end } = (a ?? {}) as { start?: unknown; end?: unknown };
      return Number.isInteger(start) && Number.isInteger(end) ? { ...(a as object), start: toFull(regions, start as number), end: toFull(regions, end as number) } : a;
    };
    return { ...body, anchor: placed(body.anchor), slide: placed(body.slide) };
  }

  function commentsApi(route: string, request: Request, caller?: Caller): Response {
    const parts = route.split('/');
    if (request.method === 'GET') {
      const client = clientFor(new URLSearchParams(request.query).get('token'), caller);
      const person = client === null ? null : people.personOf(client);
      if (route !== 'comments') return error(404, 'not found');
      return person === null ? error(404, 'say hello first') : json(200, listed(person));
    }
    if (request.method !== 'POST') return error(405, 'GET or POST');
    if (closed) return error(503, 'the edit command is stopping');
    const body = bodyOf(request);
    if (isResponse(body)) return body;
    const client = clientFor(body.token, caller);
    const person = client === null ? null : people.personOf(client);
    if (person === null) return error(404, 'say hello first');
    const answer = (x: unknown) => (isFailure(x) ? error((x as Failure).status, (x as Failure).error) : json(200, x && typeof x === 'object' && 'anchor' in x ? placedComment(x as Comment) : x));
    if (route === 'comments') return answer(comments.add(person, placedBody(body)));
    if (route === 'comments/seen') {
      const seen = body.thread === undefined ? comments.seen(person, body.time) : comments.seenThread(person, body.thread, body.time);
      return isFailure(seen) ? answer(seen) : json(200, comments.times(person));
    }
    if (parts.length !== 3 || !isCommentId(parts[1])) return error(404, 'not found');
    const id = parts[1];
    switch (parts[2]) {
      case 'reply':
        return answer(comments.reply(id, person, body));
      case 'edit':
        return answer(comments.edit(id, person, body));
      case 'delete':
        return answer(comments.remove(id, person, body) ?? {});
      case 'resolve':
        return answer(comments.resolve(id, person, true));
      case 'reopen':
        return answer(comments.resolve(id, person, false));
    }
    return error(404, 'not found');
  }

  async function api(route: string, request: Request, caller?: Caller): Promise<Response> {
    if (managed) {
      if (!caller) return error(401, 'sign in to open this project');
      if (route === 'live-show.js') {
        if (request.method !== 'GET' && request.method !== 'HEAD') return error(405, 'GET or HEAD');
        return options.liveShow ? serveFile(options.liveShow, request, Infinity) : error(404, 'not found');
      }
      if (route === 'live') {
        if (request.method !== 'GET') return error(405, 'GET');
        const query = new URLSearchParams(request.query);
        const since = query.get('since') ?? '';
        const wantBase = query.has('base');
        const media = mediaWatcher.snapshot();
        if (since && since === shared.version) {
          if (!wantBase) return json(200, { v: shared.version, mediaRev: mediaWatcher.rev, media, unchanged: true });
          const base = caller.role === 'show' ? strippedText() : shared.text;
          return json(200, { v: shared.version, mediaRev: mediaWatcher.rev, media, unchanged: true, base });
        }
        const text = caller.role === 'show' ? strippedText() : shared.text;
        const at = since && wantBase && caller.role !== 'show' ? shared.reach(since) : null;
        const base = at === null ? null : shared.textAt(at);
        return json(200, { v: shared.version, mediaRev: mediaWatcher.rev, media, text, ...(base === null ? {} : { base }) });
      }
      if (caller.role === 'show') return error(403, 'this show link is view only');
    }
    if (route.startsWith('media/')) return media(route.slice(6), request, caller);
    if (route === 'history' || route.startsWith('history/') || route === 'aside') {
      const answer = historyApi(route, request, caller);
      if (request.method === 'POST') await saved();
      return answer;
    }
    if (route === 'comments' || route.startsWith('comments/')) return commentsApi(route, request, caller);
    if (route === 'share') return options.onShare ? options.onShare(request) : error(404, 'not found');
    if (/^(zip|single)(\/|$)/.test(route)) return zipApi(route, request, caller);
    if (route === 'files' || route.startsWith('files/')) return filesApi(route, request);
    if (route.startsWith('figures/')) return figuresApi(route.slice('figures/'.length), request, caller);
    if (route.startsWith('source/')) return sourceApi(route.slice('source/'.length), request, caller);
    if (route === 'events') {
      if (request.method !== 'GET') return error(405, 'GET');
      const query = new URLSearchParams(request.query);
      const hold = Number(query.get('hold') ?? NaN);
      const client = clientFor(query.get('token'), caller) ?? '';
      const waiting = people.events(client, query.get('since') ?? '', hold >= 0 ? hold : undefined);
      if (waiting) offers.polled(client, engine !== null && query.get('tex') === '1' && !requireEditor(caller));
      return waiting ? json(200, await waiting) : error(404, 'say hello first');
    }
    if (!['hello', 'name', 'op', 'presence', 'bye'].includes(route)) return error(404, 'not found');
    if (request.method !== 'POST') return error(405, 'POST');
    if (closed && (route === 'op' || route === 'hello')) return error(503, 'the edit command is stopping');
    if (!isJson(request)) return error(415, 'the body must be application/json');
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(request.body.toString('utf8'));
      if (!body || typeof body !== 'object') throw new Error();
    } catch {
      return error(400, 'the body is not a JSON object');
    }
    if (route === 'hello') {
      const hello = body as Partial<HelloRequest>;
      if (Array.isArray(hello.retire)) {
        for (const token of hello.retire.slice(0, 16)) {
          if (!managed || clientFor(token, caller) !== null) people.retire(token);
        }
      }
      const auth: AuthIdentity | undefined = managed && caller ? { userId: caller.userId, name: caller.name, role: caller.role, host: canEdit(caller.role), avatarUrl: caller.avatarUrl } : undefined;
      const joined = people.hello(hello.name, hello.person, hello.token, request.direct, hello.claim === true, auth);
      if ('taken' in joined) return json(200, { taken: joined.taken });
      if ('empty' in joined) return error(400, 'the name is empty');
      if ('full' in joined) return error(503, FULL);
      const { member, token } = joined;
      const past = Array.isArray(hello.past) && hello.past.length <= PAST_MAX && hello.past.every(parseVersion) ? hello.past : [];
      const was = typeof hello.was === 'string' ? hello.was : '';
      const editing = past.length > 0 && !requireEditor(caller);
      const behind = editing && !lineage.knows(past[past.length - 1]);
      const lost = editing ? authority.missing(was) : null;
      let fork = behind || lost ? lineage.fork(past) : null;
      let apart = behind && !fork && !unwrittenEdits;
      if (fork && hello.newer?.fork === fork.v && hello.newer.sum === checksum(fork.text)) {
        apart = !restore(fork, past, hello.newer, member.person, was);
        fork = null;
        await saved();
      }
      const applied = fork ? lost?.seq : authority.applied(was);
      const answer = {
        client: member.client,
        token,
        person: member.person,
        name: member.name,
        color: member.color,
        host: member.host,
        ...(managed && caller ? { role: caller.role, managed: true as const } : {}),
        v: shared.version,
        people: people.list(),
        known: people.known(),
        tex: people.tex(),
        figures: figures.state(),
        media: mediaWatcher.snapshot(),
        ...(applied === undefined ? {} : { applied }),
        past: lineage.past,
        ...(apart ? { apart } : {}),
      };
      if (fork) return json(200, { ...answer, fork: fork.v, text: fork.text });
      const ops = typeof hello.v === 'string' ? shared.since(hello.v) : null;
      return json(200, ops ? { ...answer, ops } : { ...answer, text: shared.text });
    }
    const client = clientFor(body.token, caller);
    if (route === 'op') {
      const denied = requireEditor(caller);
      if (denied) return denied;
      const person = client === null ? null : people.personOf(client);
      if (client === null || person === null) return json(200, { ok: false, reason: 'unknown', v: authority.version });
      if (Array.isArray(body.patches) && body.patches.length > 100_000) return json(200, { ok: false, reason: 'invalid', v: authority.version });
      const { seq, base, patches } = body as Partial<OpPost>;
      const post = { client, seq, base, patches } as OpRequest;
      if (split && Array.isArray(patches)) recall(patches.flatMap((p) => files.missing(String(p?.text ?? ''))));
      const answer = split ? split.submit(post, person) : authority.submit(post, person).answer;
      await saved();
      return json(200, answer);
    }
    if (!isToken(body.token)) return error(400, 'token is missing');
    if (route === 'bye') {
      if (client !== null) people.bye(client);
      return json(200, {});
    }
    if (client === null) return error(404, 'say hello first');
    if (route === 'name') {
      if (managed) return error(403, 'account names are managed by your login');
      const renamed = people.rename(client, (body as Partial<NameRequest>).name);
      if (!renamed) return error(404, 'say hello first');
      if ('empty' in renamed) return error(400, 'the name is empty');
      return json(200, renamed);
    }
    if (route === 'presence') {
      if ((JSON.stringify(body.state ?? null) ?? '').length > MAX_STATE) return error(413, 'the presence is too large');
      return people.presence(client, body.state ?? null) ? json(200, {}) : error(404, 'say hello first');
    }
    return error(404, 'not found');
  }

  const refused = new Set<string>();
  let ready = { of: '', pages: new Map<string, TransformedHtml>() };
  let strippedCache = { version: '', text: '' };
  const strippedText = () => (strippedCache.version === shared.version ? strippedCache.text : (strippedCache = { version: shared.version, text: forShowLink(shared.text) }).text);
  async function indexHtml(request: Request, caller?: Caller): Promise<Response> {
    const names = paramNames(request.query);
    let version = shared.version;
    const mode = request.headers['sec-fetch-mode'];
    const navigation = mode ? mode === 'navigate' : (request.headers.accept ?? '').includes('text/html');
    const whole = names.has('print-pdf') || (!names.has('session') && (names.has('edit') || !navigation));
    let html = whole ? authority.text : shared.text;
    const stripped = managed && caller?.role === 'show';
    if (stripped && (names.has('edit') || names.has('session') || names.has('version') || names.has('aside'))) {
      return error(403, 'this show link is view only');
    }
    if (stripped) html = whole ? forShowLink(html) : strippedText();
    const extra: Record<string, string> = managed && caller ? { 'x-slides-managed': '1', 'x-slides-role': caller.role } : {};
    const guard = (text: string): Record<string, string> => {
      if (managed) return {};
      for (const script of refusedScripts(text)) {
        const line = script.replace(/\s+/g, ' ').trim().slice(0, 60);
        if (refused.has(line)) continue;
        refused.add(line);
        log(`an inline script of index.html does not run while the session runs: ${line}. Move it into a file of the talk folder, and load it with src`);
      }
      return { 'Content-Security-Policy': hostPolicy(text) };
    };
    if (names.has('version') || names.has('aside')) {
      if (names.has('edit') || names.has('session')) return error(400, 'a version is shown without edit and session');
      const query = new URLSearchParams(request.query);
      const full = names.has('version') ? history.textOf(query.get('version')) : history.asideText(query.get('aside'));
      const found = full === null ? null : shortOf(full);
      if (found === null) return error(404, 'there is no such version');
      return { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store, no-transform', ...extra, ...guard(found) }, body: Buffer.from(disk.bom ? `\ufeff${found}` : found, 'utf8') };
    }
    let bootJson: string | null = null;
    let injectHead = '';
    let editorScripts = '';
    let editorUrls: string[] = [];
    const cold = names.has('far') && !!options.themeFingerprint && warmTheme(request.headers.cookie) !== options.themeFingerprint;
    if (names.has('session')) {
      const v = new URLSearchParams(request.query).get('v');
      if (navigation && v !== shared.version) {
        if (!managed) {
          return { status: 302, headers: { Location: `index.html?${withParam(request.query, 'v', shared.version)}`, 'Cache-Control': 'no-store, no-transform', ...extra } };
        }
      } else if (v !== null) {
        const n = shared.reach(v);
        if (n === null) return error(409, `version ${v} is not in the log, the current version is ${shared.version}`);
        html = shared.textAt(n)!;
        version = v;
      }
      if (managed && caller && names.has('edit') && navigation) {
        const vJson = JSON.stringify(version);
        const themePrefix = options.themeFingerprint ? `@${options.themeFingerprint}/theme` : 'theme';
        editorUrls = [`${themePrefix}/editor-session.js`, `${themePrefix}/session.js`, `${themePrefix}/editor.js`];
        injectHead = `<script>try{const u=new URL(location.href);if(u.searchParams.has('ticket')||u.searchParams.get('v')!==${vJson}){u.searchParams.delete('ticket');u.searchParams.set('v',${vJson});history.replaceState(null,'',u.pathname+u.search.replace(/=(?=&|$)/g,'')+u.hash);}}catch{}</script>\n`;
        editorScripts = `<script defer src="${editorUrls[0]}"></script>\n`
          + `<script defer src="${editorUrls[1]}" data-slides-session></script>\n`
          + `<script defer src="${editorUrls[2]}" data-slides-editor></script>\n`;
        const places = await fileInside(root, ['theme', 'editor-places.js'], overlays);
        if (places) injectHead += `<script data-slides-places data-role="${caller.role}">${await readFile(places, 'utf8')}</script>\n`;
        injectHead += cold ? '<script type="text/plain" data-slides-editor></script>\n' : editorScripts;
        const auth: AuthIdentity = { userId: caller.userId, name: caller.name, role: caller.role, host: canEdit(caller.role), avatarUrl: caller.avatarUrl };
        const joined = people.hello('', undefined, undefined, request.direct, false, auth);
        if (!('taken' in joined) && !('empty' in joined) && !('full' in joined)) {
          const { member, token } = joined;
          const boot = {
            v: version,
            role: caller.role,
            managed: true,
            text: html,
            hello: {
              client: member.client,
              token,
              person: member.person,
              name: member.name,
              color: member.color,
              host: member.host,
              role: caller.role,
              managed: true as const,
              v: version,
              people: people.list(),
              known: people.known(),
              tex: people.tex(),
              figures: figures.state(),
              media: mediaWatcher.snapshot(),
              ops: [],
            },
          };
          bootJson = JSON.stringify(boot).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
        }
      }
    }
    const shown = managed && !!options.liveShow && !names.has('edit') && !names.has('session') && !names.has('print-pdf') && !names.has('version') && !names.has('aside');
    const rewriteFp = managed && options.themeFingerprint && ((shown && navigation) || names.has('print-pdf') || names.has('session') || names.has('from-editor')) ? options.themeFingerprint : null;
    const defer = Boolean(injectHead || (recent && shown && navigation));
    const useCold = Boolean(cold && editorUrls.length && rewriteFp);
    const liveTag = shown ? `<script defer src=".session/live-show.js" data-slides-version="${version.replace(/[^A-Za-z0-9._-]/g, '')}" data-slides-media-rev="${mediaWatcher.rev}"></script>` : '';
    if (!rewriteFp && !defer && !useCold) {
      if (liveTag) {
        const closeBody = html.lastIndexOf('</body>');
        html = closeBody >= 0 ? `${html.slice(0, closeBody)}${liveTag}\n${html.slice(closeBody)}` : `${html}\n${liveTag}\n`;
      }
      const tag = `${bootJson ? `<script type="application/json" id="beeson-session-boot">${bootJson}</script>\n` : ''}`;
      if (tag) {
        const closeBody = html.lastIndexOf('</body>');
        html = closeBody >= 0 ? `${html.slice(0, closeBody)}${tag}${html.slice(closeBody)}` : `${html}\n${tag}`;
      }
      const body = Buffer.from(disk.bom ? `\ufeff${html}` : html, 'utf8');
      return { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store, no-transform', 'x-session-version': version, ...extra, ...guard(html) }, body };
    }
    const tex = statSync(join(root, 'tex.js'), { throwIfNoEntry: false });
    const of = `${version} ${tex?.mtimeMs} ${tex?.size}`;
    if (ready.of !== of) ready = { of, pages: new Map() };
    const { pages } = ready;
    const kind = `${whole} ${stripped} ${rewriteFp} ${defer} ${!!injectHead}`;
    let prepared = useCold ? undefined : pages.get(kind);
    if (!prepared) {
      prepared = await transformIndexHtml(html, root, { rewriteFp, defer, editing: !!injectHead, cold: useCold, overlays, editorUrls: useCold ? editorUrls : [] });
      if (!useCold) pages.set(kind, prepared);
    }
    const headChunk = defer ? `${prepared.hasHeadAt ? '\n' : ''}${injectHead}${prepared.injectDefer}` : '';
    const bodyLead = liveTag ? `${liveTag}\n` : '';
    const bodyTail = `${bootJson ? `<script type="application/json" id="beeson-session-boot">${bootJson}</script>\n` : ''}${useCold ? prepared.coldEditor : ''}`;
    const out = `${prepared.beforeHead}${headChunk}${prepared.between}${bodyLead}${bodyTail}${prepared.afterBody}`;
    const body = Buffer.from(disk.bom ? `\ufeff${out}` : out, 'utf8');
    return { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store, no-transform', 'x-session-version': version, ...extra, ...guard(out) }, body };
  }

  let loaded = { version: '', paths: new Set<string>() };
  const shownToViewer = (segments: string[]): boolean => {
    if (shownToShowLink(segments)) return true;
    if (loaded.version !== shared.version) loaded = { version: shared.version, paths: loadedBy(strippedText()) };
    return loaded.paths.has(segments.join('/'));
  };

  async function handle(request: Request, rest: string, caller?: Caller): Promise<Response> {
    touch();
    if (managed && !caller) return error(401, 'sign in to open this project');
    if (rest.startsWith('.session/')) return api(rest.slice('.session/'.length), request, caller);
    if (request.method !== 'GET' && request.method !== 'HEAD') return error(405, 'GET or HEAD');
    if (rest === '') return { status: 302, headers: { Location: 'index.html' } };
    const segments = segmentsOf(rest);
    if (!segments) return error(404, 'not found');
    if (segments.length === 1 && segments[0].toLowerCase() === 'index.html') return indexHtml(request, caller);
    if (segments.length === 2 && segments[0] === FOLDER) {
      const bytes = files.bytes(segments[1]);
      if (!bytes) return error(404, 'not found');
      return { status: 200, headers: { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'private, max-age=31536000, immutable, no-transform', 'X-Content-Type-Options': 'nosniff' }, body: bytes };
    }
    const versioned = !!options.themeFingerprint && segments.length >= 3 && segments[0] === `@${options.themeFingerprint}` && (segments[1] === 'theme' || segments[1] === 'brand');
    const effective = versioned ? segments.slice(1) : segments;
    if (managed && caller?.role === 'show' && !shownToViewer(effective)) return error(404, 'not found');
    const file = await fileInside(root, effective, overlays);
    if (!file) return error(404, 'not found');
    if (managed && caller?.role === 'show' && file.startsWith(root + sep) && !shownToViewer(relative(root, file).split(sep))) return error(404, 'not found');
    const mountDir = overlays?.[effective[0]];
    const immutable = Boolean(versioned && mountDir && file.startsWith(mountDir + sep));
    const served = await serveFile(file, request, managed || request.direct ? Infinity : RELAY_BODY, immutable);
    if (relative(root, file).split(sep).join('/').toLowerCase().startsWith(`${ROLE_FOLDERS.logo}/`)) return { ...served, headers: { ...served.headers, 'Content-Security-Policy': LOGO_CSP } };
    if (effective.join('/') === ENGINE_WORKER) return { ...served, headers: { ...served.headers, 'Content-Security-Policy': workerPolicy(engine) } };
    if (managed || !/\.html?$/i.test(file)) return served;
    return { ...served, headers: { ...served.headers, 'Content-Security-Policy': hostPolicy(await readFile(file, 'utf8'), true) } };
  }

  let closing: Promise<number> | null = null;
  let written!: (unwritten: number) => void;
  const unwritten = new Promise<number>((done) => (written = done));

  return {
    root,
    authority,
    shared,
    people,
    disk,
    history,
    comments,
    tex,
    figures,
    mediaWatcher,
    handle,
    saved,
    short: shortOf,
    disconnectUser: (userId, by = null) => people.disconnectPerson(userId, by),
    activeClients: () => people.activeCount(),
    lastActiveAt: () => Math.max(lastActive, people.lastActivity()),
    meta: () => readProjectMeta(root),
    unwritten,
    close: (closeOptions?: CloseOptions) =>
      (closing ??= (async () => {
        closed = true;
        for (const client of [...zips.keys()]) dropZip(client);
        const told = people.end();
        mediaWatcher.stop();
        const figuresStopped = figures.stop();
        const unwrittenCount = await disk.stop();
        await tex.stop();
        await appliedTable.stop();
        if (unwrittenCount && (options.journal?.failed ?? true)) {
          const kept = keepUnwritten(root, disk.bom ? `\ufeff${authority.text}` : authority.text);
          if (kept) emptyJournals();
          log(kept ? `the text of the session is kept in ${kept}` : 'the text of the session could not be kept in any file');
        }
        history.stopSync();
        const all = unwrittenCount + (comments.stopSync() ? 0 : 1);
        written(all);
        await figuresStopped;
        if (closeOptions?.afterFlush) await closeOptions.afterFlush();
        const waitMs = closeOptions?.closeWaitMs ?? 0;
        const toldMs = closeOptions?.toldWaitMs ?? 200;
        if (waitMs > 0) await Promise.all([new Promise((done) => setTimeout(done, waitMs)), Promise.race([told, new Promise((done) => setTimeout(done, toldMs))])]);
        else await Promise.race([told, new Promise((done) => setTimeout(done, toldMs))]);
        return all;
      })()),
  };
}
