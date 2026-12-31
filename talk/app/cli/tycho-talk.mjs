#!/usr/bin/env node
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, constants, existsSync, lstatSync, mkdirSync, openSync, closeSync, fstatSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, watch, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { sources } from '../../scripts/sources.mjs';
import { FOLDERS, ROOT_FILES, inLayout, isWritten, referenceKind } from '../../src/layout.mjs';
import { applyMove, describePlan, planMove } from './migrate.mjs';

const CLI_PATH = fileURLToPath(import.meta.url);
const THEME_DIRS = new Set(['theme', 'brand']);
const OWNED_DIRS = new Set([...THEME_DIRS, 'check']);
const TEX_STYLE = 'styles/beeson-tikz.sty';
const OWNED_FILES = new Set(['tex.js', 'project.json', 'AGENTS.md', TEX_STYLE]);
const VIDEO = /\.(mp4|m4v|webm|mov|ogv|avi|mkv)$/i;
const LARGE_MEDIA_BYTES = 10 * 1024 * 1024;
const MERGE_MAX_EDITS = 4000;
const REFERENCES_MAX_BYTES = 16 * 1024 * 1024;
const EARLIER_TEXTS = 1000;
const EARLIER_BYTES = 64 * 1024 * 1024;
const isText = (rel) => /\.(bib|csv|txt|md)$/i.test(rel) || referenceKind(rel) !== null;
const UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const DEFER = Symbol('defer');
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);
const NOFOLLOW = constants.O_NOFOLLOW ?? 0;
const LOCK_WAIT_MS = 10_000;
const STALE_CLAIM_KEEP_MS = 60_000;
const HOOK_TIMEOUT_MS = 1500;
const TURNS_KEPT = 32;
const HOOK_TAG = /[\\/](?:tycho-talk|slides)\.mjs['"]? hook (?:claude|codex|cursor|antigravity) \w+$/;
const HARNESSES = ['claude', 'codex', 'cursor', 'antigravity'];
const CLAUDE_WRITERS = 'Bash|PowerShell|Monitor|Edit|Write|MultiEdit|NotebookEdit|mcp__.*';
const VENDOR = { claude: 'anthropic', codex: 'openai', antigravity: 'google' };
const MODEL = { claude: 'Claude', codex: 'Codex', antigravity: 'Gemini', cursor: 'Cursor' };
const MODES = new Set(['dark', 'light']);
const SYNC_LEFT_TO_DO = 2;
const GITIGNORE_ENTRIES = ['.slides-sync/', 'theme/', 'brand/', TEX_STYLE, '.claude/settings.local.json', '.codex/hooks.json', '.cursor/hooks.json', '.agents/hooks.json', 'check/'];

class HttpError extends Error {
  constructor(status, message, data) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const delay = (ms) => new Promise((done) => setTimeout(done, ms));
const encodePath = (rel) => rel.split('/').map(encodeURIComponent).join('/');
const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');
const BOM = Buffer.from([0xef, 0xbb, 0xbf]);
const withOtherBom = (bytes) => (bytes.subarray(0, 3).equals(BOM) ? bytes.subarray(3) : Buffer.concat([BOM, bytes]));

const linesOf = (text) => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];

function hunks(a, b) {
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const n = a.length - pre - suf;
  const m = b.length - pre - suf;
  const x = (i) => a[pre + i];
  const y = (j) => b[pre + j];
  const most = Math.min(n + m, MERGE_MAX_EDITS);
  const off = most + 1;
  const v = new Int32Array(2 * most + 3);
  const trace = [];
  let found = n === 0 && m === 0;
  for (let d = 0; d <= most && !found; d++) {
    trace.push(v.slice(off - d, off + d + 1));
    for (let k = -d; k <= d; k += 2) {
      let i = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1;
      let j = i - k;
      while (i < n && j < m && x(i) === y(j)) {
        i++;
        j++;
      }
      v[off + k] = i;
      if (i >= n && j >= m) {
        found = true;
        break;
      }
    }
  }
  if (!found) return null;
  const pairs = [];
  let i = n;
  let j = m;
  for (let d = trace.length - 1; d >= 0; d--) {
    const k = i - j;
    let pi = 0;
    let pk = 0;
    if (d > 0) {
      const at = (q) => trace[d][q + d];
      pk = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1;
      pi = at(pk);
    }
    while (i > pi && j > pi - pk) pairs.push([--i, --j]);
    i = pi;
    j = pi - pk;
  }
  const out = [];
  let ai = 0;
  let bj = 0;
  for (const [pi, pj] of [...pairs.reverse(), [n, m]]) {
    if (pi > ai || pj > bj) out.push({ a0: pre + ai, a1: pre + pi, b0: pre + bj, b1: pre + pj });
    ai = pi + 1;
    bj = pj + 1;
  }
  return out;
}

const touch = (g, h) => h.a0 < g.a1 || (h.a0 === h.a1 && g.a0 === g.a1 && h.a0 === g.a0);

function lacksNewer(old, newer, mine) {
  const [missed, edited] = [newer, mine].map((text) => hunks(linesOf(old), linesOf(text)));
  return !!missed && !!edited && missed.some((g) => !edited.some((h) => (h.a0 < g.a0 || (h.a0 === g.a0 && h.a1 < g.a1) ? touch(h, g) : touch(g, h))));
}

export function mergeThree(base, ours, theirs) {
  if (ours === theirs || theirs === base) return ours;
  if (ours === base) return theirs;
  const a = linesOf(base);
  const sides = [linesOf(ours), linesOf(theirs)];
  const found = sides.map((side) => hunks(a, side));
  if (!found[0] || !found[1]) return null;
  const all = found.flatMap((list, s) => list.map((h) => ({ ...h, s }))).sort((p, q) => p.a0 - q.a0 || p.a1 - q.a1);
  const groups = [];
  for (const h of all) {
    const g = groups[groups.length - 1];
    if (g && touch(g, h)) {
      g.list.push(h);
      g.a1 = Math.max(g.a1, h.a1);
    } else groups.push({ a0: h.a0, a1: h.a1, list: [h] });
  }
  const out = [];
  let at = 0;
  for (const g of groups) {
    out.push(...a.slice(at, g.a0));
    const take = (s) => {
      const lines = [];
      let from = g.a0;
      for (const h of g.list.filter((h) => h.s === s)) {
        lines.push(...a.slice(from, h.a0), ...sides[s].slice(h.b0, h.b1));
        from = h.a1;
      }
      return [...lines, ...a.slice(from, g.a1)].join('');
    };
    const used = new Set(g.list.map((h) => h.s));
    if (used.size === 2) {
      const [mine, other] = [take(0), take(1)];
      if (mine !== other) return null;
      out.push(mine);
    } else out.push(take([...used][0]));
    at = g.a1;
  }
  out.push(...a.slice(at));
  return out.join('');
}

export function offlineBranchName({ name, login }) {
  const slug = (text) =>
    String(text ?? '')
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
  const words = String(name ?? '').trim().split(/\s+/);
  return `${slug(words[words.length - 1]) || slug(login) || 'offline'}/offline`;
}

function textOf(bytes) {
  try {
    const text = UTF8.decode(bytes);
    return text.includes('\0') ? null : text;
  } catch {
    return null;
  }
}

function mergeBytes(base, ours, theirs) {
  const texts = [base, ours, theirs].map(textOf);
  if (texts.includes(null)) return null;
  const merged = mergeThree(...texts);
  return merged === null ? null : Buffer.from(merged, 'utf8');
}

function savedSha(answer) {
  try {
    return JSON.parse(answer.toString('utf8')).sha256 ?? null;
  } catch {
    return null;
  }
}

export function configPath(env = process.env) {
  if (env.TYCHO_TALK_CLI_CONFIG) return resolve(env.TYCHO_TALK_CLI_CONFIG);
  if (process.platform === 'win32' && env.APPDATA) return join(env.APPDATA, 'tycho-talk', 'credentials.json');
  return join(homedir(), '.config', 'tycho-talk', 'credentials.json');
}

export function normalizeOrigin(raw, allowInsecureHttp = false) {
  let url;
  try {
    url = new URL(String(raw ?? ''));
  } catch {
    throw new Error(`not a server address: ${raw}`);
  }
  if (url.username || url.password) throw new Error('the server address must not contain a user name or a password');
  if (url.protocol === 'https:' || (url.protocol === 'http:' && (LOOPBACK.has(url.hostname) || allowInsecureHttp))) return url.origin;
  throw new Error(`the server address must use https, or http on localhost: ${raw}`);
}

function writeAtomic(file, bytes, mode = 0o644) {
  const tmp = join(dirname(file), `.${basename(file)}.${process.pid}.${randomBytes(4).toString('hex')}`);
  writeFileSync(tmp, bytes, { flag: 'wx', mode });
  try {
    renameSync(tmp, file);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

function readCredentials(env) {
  const file = configPath(env);
  if (!existsSync(file)) return { origins: {}, default: null };
  let data;
  try {
    data = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw new Error(`${file} is not valid JSON, fix it or delete it and sign in again`);
  }
  const origins = data && typeof data.origins === 'object' && data.origins && !Array.isArray(data.origins) ? data.origins : {};
  return { origins, default: typeof data?.default === 'string' ? data.default : null };
}

function writeCredentials(store, env) {
  const file = configPath(env);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeAtomic(file, `${JSON.stringify(store, null, 2)}\n`, 0o600);
  if (process.platform !== 'win32') chmodSync(file, 0o600);
  return file;
}

export function credentialFor(origin, env = process.env) {
  const saved = readCredentials(env).origins[origin];
  if (!saved || typeof saved.token !== 'string' || !saved.token) throw new Error(`no sign-in is saved for ${origin}, run tycho-talk login --server ${origin}`);
  return saved.token;
}

function serverOf(server, env, allowInsecureHttp) {
  if (server) return normalizeOrigin(server, allowInsecureHttp);
  const saved = readCredentials(env).default;
  if (!saved) throw new Error('run tycho-talk login first');
  return saved;
}

async function request(origin, token, path, init = {}) {
  const res = await fetch(new URL(path, origin), { ...init, redirect: 'error', headers: { Authorization: `Bearer ${token}`, ...init.headers } });
  const bytes = Buffer.from(await res.arrayBuffer());
  if (!res.ok) {
    let data = {};
    try {
      data = JSON.parse(bytes.toString('utf8'));
    } catch {}
    throw new HttpError(res.status, typeof data.error === 'string' ? data.error : `HTTP ${res.status}`, data);
  }
  return { headers: res.headers, bytes };
}

async function apiJson(origin, token, path, init = {}) {
  const { bytes } = await request(origin, token, path, init);
  return JSON.parse(bytes.toString('utf8'));
}

export async function apiRaw(origin, token, path, init = {}) {
  return request(origin, token, path, init);
}

function plainSegments(rel) {
  if (typeof rel !== 'string' || !rel || rel.includes('\0') || rel.includes('\\') || rel.startsWith('/') || /^[A-Za-z]:/.test(rel)) throw new Error(`refusing the path ${JSON.stringify(rel)}`);
  const parts = rel.split('/');
  if (parts.some((p) => !p || p === '.' || p === '..')) throw new Error(`refusing the path ${JSON.stringify(rel)}`);
  return parts;
}

export const sameName = (name) => name.normalize('NFD').toLowerCase().toUpperCase().normalize('NFD');
const nameKey = (name) => sameName(name).replace(/\p{Default_Ignorable_Code_Point}/gu, '');
const keysOf = (names) => new Set([...names].map(nameKey));
const OWNED_FILE_KEYS = keysOf(OWNED_FILES);
const OWNED_DIR_KEYS = keysOf(OWNED_DIRS);
const OBEYED_KEYS = keysOf([
  'AGENTS.md',
  'AGENTS.override.md',
  'AGENT.md',
  'CLAUDE.md',
  'CLAUDE.local.md',
  'GEMINI.md',
  'QWEN.md',
  'CRUSH.md',
  'CONVENTIONS.md',
  'opencode.json',
  'opencode.jsonc',
  'package.json',
  'package-lock.json',
  'npm-shrinkwrap.json',
]);
const MODULES_KEY = nameKey('node_modules');
const SHORT_NAME = /~\d/;

const hidden = (part) => part.startsWith('.') || part.endsWith('.') || part.endsWith(' ') || nameKey(part) === MODULES_KEY;

export function safeRel(rel) {
  const parts = plainSegments(rel);
  if (parts.some(hidden)) throw new Error(`refusing the hidden path ${JSON.stringify(rel)}`);
  if (parts.some((p) => SHORT_NAME.test(p) || p.includes(':'))) throw new Error(`refusing the path ${JSON.stringify(rel)}, an alias on Windows`);
  if (OWNED_FILE_KEYS.has(nameKey(rel)) || (parts.length > 1 && OWNED_DIR_KEYS.has(nameKey(parts[0]))) || OBEYED_KEYS.has(nameKey(parts.at(-1))))
    throw new Error(`refusing the path ${JSON.stringify(rel)} outside the synced files`);
  return rel;
}

function synced(rel) {
  try {
    return safeRel(rel) === rel;
  } catch {
    return false;
  }
}

function contained(root, rel, create = false) {
  const parts = plainSegments(rel);
  let cur = root;
  for (let i = 0; i < parts.length; i++) {
    cur = join(cur, parts[i]);
    let info;
    try {
      info = lstatSync(cur);
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
      if (i === parts.length - 1) return { abs: cur, exists: false };
      if (!create) return { abs: join(root, ...parts), exists: false };
      mkdirSync(cur);
      continue;
    }
    if (info.isSymbolicLink()) throw new Error(`refusing the symlink ${parts.slice(0, i + 1).join('/')}`);
    if (i < parts.length - 1 && !info.isDirectory()) throw new Error(`${parts.slice(0, i + 1).join('/')} is not a folder`);
    if (i === parts.length - 1 && !info.isFile()) throw new Error(`${rel} is not a file`);
  }
  return { abs: cur, exists: true };
}

function containedFolder(root, rel) {
  let cur = root;
  for (const part of plainSegments(rel)) {
    cur = join(cur, part);
    let info;
    try {
      info = lstatSync(cur);
    } catch (e) {
      if (e.code === 'ENOENT') return null;
      throw e;
    }
    if (info.isSymbolicLink()) throw new Error(`refusing the symlink ${rel}`);
    if (!info.isDirectory()) throw new Error(`${rel} is not a folder`);
  }
  return cur;
}

function readContained(root, rel) {
  const { abs, exists } = contained(root, rel);
  if (!exists) return null;
  const fd = openSync(abs, constants.O_RDONLY | NOFOLLOW);
  try {
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}

function readContainedWithInfo(root, rel) {
  const { abs, exists } = contained(root, rel);
  if (!exists) return null;
  const fd = openSync(abs, constants.O_RDONLY | NOFOLLOW);
  try {
    const before = fstatSync(fd);
    const bytes = readFileSync(fd);
    const after = fstatSync(fd);
    return { bytes, info: before.size === after.size && before.mtimeMs === after.mtimeMs ? after : null };
  } finally {
    closeSync(fd);
  }
}

function writeContained(root, rel, bytes, mode) {
  const { abs } = contained(root, rel, true);
  writeAtomic(abs, bytes, mode);
  return abs;
}

function removeContained(root, rel) {
  const { abs, exists } = contained(root, rel);
  if (exists) rmSync(abs);
}

const basePath = (rel) => `.slides-sync/base/${rel}`;

function readBase(root, rel, sha) {
  const bytes = readContained(root, basePath(rel));
  return bytes && sha256(bytes) === sha ? bytes : null;
}

const earlierPath = (rel) => `.slides-sync/earlier/${rel}`;

const earlierNames = (folder) =>
  readdirSync(folder)
    .map(Number)
    .filter((n) => n > 0)
    .sort((a, b) => a - b);

function removeEarlier(root, rel) {
  const folder = containedFolder(root, earlierPath(rel));
  if (folder) rmSync(folder, { recursive: true });
}

function moveEarlier(root, from, to) {
  removeEarlier(root, to);
  const folder = containedFolder(root, earlierPath(from));
  if (folder) renameSync(folder, contained(root, earlierPath(to), true).abs);
}

function keepEarlier(root, rel) {
  const bytes = readContained(root, basePath(rel));
  if (!bytes || textOf(bytes) === null) return;
  const before = containedFolder(root, earlierPath(rel));
  const names = before ? earlierNames(before) : [];
  names.push((names.at(-1) ?? 0) + 1);
  const folder = dirname(writeContained(root, `${earlierPath(rel)}/${names.at(-1)}`, bytes));
  const kept = names.map((n) => join(folder, String(n))).map((file) => ({ file, size: lstatSync(file).size }));
  let size = kept.reduce((sum, k) => sum + k.size, 0);
  while (kept.length > EARLIER_TEXTS || size > EARLIER_BYTES) {
    const { file, size: freed } = kept.shift();
    rmSync(file);
    size -= freed;
  }
}

function writeBase(root, rel, bytes) {
  keepEarlier(root, rel);
  writeContained(root, basePath(rel), bytes);
}

function takeText(root, rel, bytes) {
  if (!isText(rel)) return;
  removeEarlier(root, rel);
  writeContained(root, basePath(rel), bytes);
}

async function writtenFrom(root, rel, base, mine) {
  const folder = containedFolder(root, earlierPath(rel));
  const [newest, theirs] = [base, mine].map(textOf);
  if (!folder || newest === null || theirs === null) return base;
  const kept = earlierNames(folder).map((n) => textOf(readContained(root, `${earlierPath(rel)}/${n}`)));
  const [first, ...later] = [...kept, newest];
  const { EarlierTexts } = await sources(['edit/earlier']);
  const texts = new EarlierTexts(first);
  for (const text of later) texts.remember(text);
  const search = texts.nearest(theirs);
  let step = search.next();
  while (!step.done) step = search.next();
  const { text } = step.value;
  return lacksNewer(text, newest, theirs) ? Buffer.from(text, 'utf8') : base;
}

async function broughtForward(from, base, mine) {
  const { apply, diff, mergePatches } = await sources(['session/patch']);
  const [old, now, edited] = [from, base, mine].map(textOf);
  return Buffer.from(apply(old, mergePatches(diff(old, now), diff(old, edited), 'ours').patches), 'utf8');
}

function stateFilePath(root) {
  return join(root, '.slides-sync', 'state.json');
}

export function readSyncState(dir) {
  const root = resolve(dir);
  const bytes = readContained(root, '.slides-sync/state.json');
  if (!bytes) throw new Error(`not a synced slides folder (missing ${stateFilePath(root)})`);
  const state = JSON.parse(bytes.toString('utf8'));
  if (!state || typeof state.serverUrl !== 'string' || typeof state.projectId !== 'string' || !state.projectId) throw new Error(`${stateFilePath(root)} is not valid`);
  const files = state.files && typeof state.files === 'object' ? state.files : {};
  if (state.hashes && typeof state.hashes === 'object') for (const [rel, sha] of Object.entries(state.hashes)) files[rel] ??= { sha };
  delete state.hashes;
  return { ...state, files, turns: state.turns && typeof state.turns === 'object' ? state.turns : {} };
}

function writeSyncState(root, state) {
  writeContained(root, '.slides-sync/state.json', `${JSON.stringify(state, null, 2)}\n`);
}

function trusted(root, env) {
  const state = readSyncState(root);
  let url;
  try {
    url = new URL(state.serverUrl);
  } catch {
    throw new Error(`the server address in ${stateFilePath(root)} is not valid`);
  }
  if (url.origin !== state.serverUrl.replace(/\/+$/, '')) throw new Error(`the server address in ${stateFilePath(root)} is not an origin`);
  return { state, origin: url.origin, token: credentialFor(url.origin, env) };
}

const chains = new Map();

function serialized(root, work) {
  const run = (chains.get(root) ?? Promise.resolve()).then(work, work);
  const tail = run.then(
    () => {},
    () => {},
  );
  chains.set(root, tail);
  void tail.then(() => {
    if (chains.get(root) === tail) chains.delete(root);
  });
  return run;
}

function alive(pid) {
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

function claimStaleLock(dir, key) {
  try {
    writeFileSync(join(dir, `sync.lock.stale-${sha256(key).slice(0, 24)}`), '', { flag: 'wx' });
  } catch (e) {
    if (e.code === 'EEXIST') return false;
    throw e;
  }
  for (const name of readdirSync(dir)) {
    if (!name.startsWith('sync.lock.stale-')) continue;
    try {
      if (Date.now() - lstatSync(join(dir, name)).mtimeMs > STALE_CLAIM_KEEP_MS) rmSync(join(dir, name), { force: true });
    } catch {}
  }
  return true;
}

export function locked(root, work) {
  return serialized(root, async () => {
    contained(root, '.slides-sync/sync.lock', true);
    const dir = join(root, '.slides-sync');
    const file = join(dir, 'sync.lock');
    const token = `${process.pid}:${randomBytes(6).toString('hex')}`;
    const deadline = Date.now() + LOCK_WAIT_MS;
    for (;;) {
      try {
        writeFileSync(file, token, { flag: 'wx' });
        break;
      } catch (e) {
        if (e.code !== 'EEXIST') throw e;
        let cur = '';
        let info = null;
        try {
          cur = readFileSync(file, 'utf8');
          info = lstatSync(file);
        } catch {}
        const pid = Number(cur.split(':')[0]);
        const stale = !!info && (cur ? !alive(pid) : Date.now() - info.mtimeMs > 1000);
        if (stale && claimStaleLock(dir, cur || `${info.ino}:${info.mtimeMs}`)) {
          try {
            if (readFileSync(file, 'utf8') === cur) rmSync(file, { force: true });
          } catch {}
          continue;
        }
        if (Date.now() > deadline) throw new Error(`another sync of ${root} is running (process ${pid || cur})`);
        await delay(100);
      }
    }
    try {
      return await work();
    } finally {
      try {
        if (readFileSync(file, 'utf8') === token) rmSync(file, { force: true });
      } catch {}
    }
  });
}

function collectLocal(root, files, remote) {
  const found = new Map();
  const add = (rel, info) => {
    const known = files[rel];
    if (known?.local && known.local.size === info.size && known.local.mtimeMs === info.mtimeMs) {
      found.set(rel, { sha: known.sha, size: info.size, mtimeMs: info.mtimeMs });
      return;
    }
    const bytes = readContained(root, rel);
    if (bytes) found.set(rel, { sha: sha256(bytes), size: info.size, mtimeMs: info.mtimeMs });
  };
  const visit = (rel, walk) => {
    let info;
    try {
      info = lstatSync(join(root, ...rel.split('/')));
    } catch (e) {
      if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return;
      throw e;
    }
    if (info.isSymbolicLink()) throw new Error(`refusing the symlink ${rel}`);
    if (info.isDirectory()) {
      if (walk) for (const name of readdirSync(join(root, ...rel.split('/')))) if (!hidden(name)) visit(`${rel}/${name}`, true);
    } else if (info.isFile() && synced(rel) && (rel in files || remote.has(rel) || (inLayout(rel) && !isWritten(rel)))) add(rel, info);
  };
  const walked = new Set([...ROOT_FILES, ...FOLDERS]);
  for (const top of walked) visit(top, true);
  for (const rel of new Set([...Object.keys(files), ...remote.keys()])) if (!walked.has(rel.split('/')[0]) && synced(rel)) visit(rel, false);
  return found;
}

function leftOutOf(root, known) {
  const walk = (rel) => {
    let count = 0;
    const missed = [];
    for (const name of readdirSync(rel ? join(root, ...rel.split('/')) : root).sort()) {
      const path = rel ? `${rel}/${name}` : name;
      if (hidden(name) || (!rel && OWNED_DIR_KEYS.has(nameKey(name))) || OWNED_FILE_KEYS.has(nameKey(path)) || isWritten(path)) continue;
      let info;
      try {
        info = lstatSync(join(root, ...path.split('/')));
      } catch {
        continue;
      }
      if (info.isDirectory()) {
        const below = walk(path);
        count += below.count;
        missed.push(...below.missed);
      } else {
        count++;
        if (!known.has(path)) missed.push({ path, files: 1 });
      }
    }
    const all = rel && count > 0 && missed.reduce((sum, m) => sum + m.files, 0) === count;
    return { count, missed: all ? [{ path: `${rel}/`, files: count }] : missed };
  };
  return walk('').missed;
}

function agentHeaders(agent) {
  if (!agent) return {};
  return { 'x-slides-agent-session': agent.session, 'x-slides-agent-vendor': agent.vendor, 'x-slides-agent-model': agent.model, 'x-slides-agent-harness': agent.harness };
}

const remoteOf = (listed) => {
  const remote = new Map();
  for (const file of listed.files ?? []) {
    try {
      remote.set(safeRel(file.path), file);
    } catch {}
  }
  return remote;
};

const sameStat = (a, b) => (!a && !b) || (!!a && !!b && a.size === b.size && a.mtimeMs === b.mtimeMs);

async function followRenames({ root, origin, token, agent, project, files, local, listed, remote, download }) {
  const seen = (from, wanted) =>
    [...from.keys()].filter((rel) => rel.includes('/') && wanted(rel)).map((rel) => ({ path: rel, key: `${(files[rel] ?? local.get(rel)).sha} ${from.get(rel).size ? '' : basename(rel)}` }));
  const gone = seen(remote, (rel) => files[rel] && !local.has(rel));
  const fresh = seen(local, (rel) => !files[rel] && !remote.has(rel));
  if (!gone.length || !fresh.length) return { renamed: [], left: [] };
  const { apply, follow, movedPath, movesBack, movesOf, refers } = await sources(['references', 'session/patch']);
  const news = new Set(fresh.map((f) => f.path));
  const olds = new Set(gone.map((f) => f.path));
  const wanted = movesOf(gone, fresh, [...remote.keys(), ...local.keys()].filter((rel) => !news.has(rel) && !olds.has(rel)), listed.folders ?? []);
  const kind = ({ path }) => ({ path, key: extname(path).toLowerCase() });
  const edited = movesOf(gone.filter((f) => movedPath(f.path, wanted) === null).map(kind), fresh.filter((f) => movedPath(f.path, movesBack(wanted)) === null).map(kind), []);
  const left = edited.map((move) => ({ ...move, error: 'the contents differ, hence both files are kept' }));
  let answer = { moves: [], refused: [] };
  try {
    if (wanted.length) answer = await apiJson(origin, token, `${project}/files-rename`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...agentHeaders(agent) }, body: JSON.stringify({ moves: wanted }) });
  } catch (e) {
    if (!(e instanceof HttpError)) throw e;
    answer.refused = wanted.map((move) => ({ ...move, error: e.message }));
  }
  left.push(...(answer.refused ?? []));
  const moves = (answer.moves ?? []).filter((move) => synced(move.from) && synced(move.to));
  if (!moves.length) return { renamed: [], left };
  const back = movesBack(moves);
  const followed = (bytes, was) => {
    const text = textOf(bytes);
    const patches = text === null ? [] : follow(text, was, moves);
    return patches.length ? Buffer.from(apply(text, patches), 'utf8') : bytes;
  };
  for (const { from, to, folder } of moves) {
    if (folder || !local.has(from) || contained(root, to).exists) continue;
    writeContained(root, to, readContained(root, from));
    removeContained(root, from);
  }
  const mine = new Map();
  for (const [rel, info] of local) {
    const path = movedPath(rel, moves) ?? rel;
    if (!refers(path) || info.size > REFERENCES_MAX_BYTES) continue;
    const bytes = readContained(root, path);
    if (!bytes) continue;
    const next = followed(bytes, movedPath(path, back) ?? path);
    mine.set(path, { was: info.sha, next });
    if (next !== bytes) writeContained(root, path, next);
  }
  const now = remoteOf(await apiJson(origin, token, `${project}/files`));
  for (const [rel, entry] of Object.entries({ ...files })) {
    const path = movedPath(rel, moves) ?? rel;
    if (path !== rel && contained(root, rel).exists) continue;
    const base = refers(rel) ? readBase(root, rel, entry.sha) : null;
    const edited = mine.get(path);
    let next = base && followed(base, rel);
    if (!base && edited) {
      if (edited.was === entry.sha) next = edited.next;
      else if (sameStat(entry.remote, remote.get(rel)) && !sameStat(remote.get(rel), now.get(path))) next = await download(path);
    }
    const sha = next ? sha256(next) : entry.sha;
    if (path !== rel) {
      delete files[rel];
      if (isText(rel)) {
        const kept = readContained(root, basePath(rel));
        if (kept) writeContained(root, basePath(path), kept);
        removeContained(root, basePath(rel));
        moveEarlier(root, rel, path);
      }
    }
    files[path] = sha === entry.sha ? entry : { sha, remote: null, local: null };
    if (base && sha !== entry.sha) writeBase(root, path, next);
  }
  return { renamed: moves, left };
}

async function syncLocked(root, origin, token, agent, choose = null) {
  const state = readSyncState(root);
  const files = { ...state.files };
  const save = () => writeSyncState(root, { ...readSyncState(root), files });
  const project = `/api/projects/${encodeURIComponent(state.projectId)}`;
  const result = { offline: false, uploaded: [], downloaded: [], removed: [], renamed: [], left: [], earlier: [], conflicts: [], skipped: [] };
  const listed = await apiJson(origin, token, `${project}/files`);
  const linked = listed.git && typeof listed.git.repo === 'string' ? listed.git : null;
  const remote = remoteOf(listed);
  const local = collectLocal(root, files, remote);
  const offline = new Map();
  const pending = [];
  const download = async (rel) => {
    try {
      const { bytes } = await apiRaw(origin, token, `${project}/files/${encodePath(rel)}?raw=1`);
      return bytes;
    } catch (e) {
      if (e instanceof HttpError && e.status === 404) return null;
      throw e;
    }
  };
  const { renamed, left } = await followRenames({ root, origin, token, agent, project, files, local, listed, remote, download });
  result.left = left;
  if (renamed.length) {
    save();
    const after = await syncLocked(root, origin, token, agent, choose);
    return { ...after, renamed: [...renamed, ...after.renamed] };
  }
  const keepConflict = (rel, bytes) => {
    const baseStamp = stamp();
    let kept = `.slides-sync/conflicts/${baseStamp}/${rel}`;
    for (let n = 2; contained(root, kept).exists; n++) kept = `.slides-sync/conflicts/${baseStamp}-${n}/${rel}`;
    writeContained(root, kept, bytes);
    result.conflicts.push({ path: rel, kept });
  };
  const record = (rel, sha, there, bytes = null) => {
    if (sha === null) {
      delete files[rel];
      if (isText(rel)) {
        removeContained(root, basePath(rel));
        removeEarlier(root, rel);
      }
    } else {
      const now = readContainedWithInfo(root, rel);
      const same = !!now && sha256(now.bytes) === sha;
      const info = same ? now.info : null;
      files[rel] = { sha, remote: there ? { size: there.size, mtimeMs: there.mtimeMs } : null, local: info ? { size: info.size, mtimeMs: info.mtimeMs } : null };
      const kept = bytes ?? (same ? now.bytes : null);
      if (kept && isText(rel) && !readBase(root, rel, sha)) writeBase(root, rel, kept);
    }
    save();
  };
  const place = (rel, bytes, expected) => {
    const now = readContained(root, rel);
    if (now && sha256(now) !== expected) keepConflict(rel, now);
    if (bytes === null) removeContained(root, rel);
    else writeContained(root, rel, bytes);
  };
  for (const rel of [...new Set([...local.keys(), ...remote.keys(), ...Object.keys(files)])].sort()) {
    const known = files[rel];
    const base = known?.sha ?? null;
    const here = local.get(rel) ?? null;
    const there = remote.get(rel) ?? null;
    const localSha = here?.sha ?? null;
    let remoteBytes = null;
    let remoteSha = null;
    if (there) {
      const unchanged = rel !== 'index.html' && known?.remote && known.remote.size === there.size && known.remote.mtimeMs === there.mtimeMs;
      if (unchanged) {
        remoteSha = base;
      } else if (!here && VIDEO.test(rel) && there.size > LARGE_MEDIA_BYTES) {
        result.skipped.push({ path: rel, size: there.size });
        continue;
      } else {
        remoteBytes = await download(rel);
        remoteSha = remoteBytes ? sha256(remoteBytes) : null;
      }
    }
    const fetchRemote = async () => remoteBytes ?? (await download(rel));
    const takeRemote = async (expected = localSha) => {
      const bytes = remoteSha === null ? null : await fetchRemote();
      place(rel, bytes, expected);
      if (bytes === null) result.removed.push(rel);
      else result.downloaded.push(rel);
      record(rel, bytes === null ? null : sha256(bytes), there, bytes);
    };
    const upload = async (bytes, expected, was) => {
      let saved = bytes;
      try {
        const { bytes: answer } = await request(origin, token, `${project}/files/${encodePath(rel)}`, {
          method: 'PUT',
          body: bytes,
          headers: { 'x-slides-expected-sha256': expected ?? 'absent', ...(rel === 'index.html' ? agentHeaders(agent) : {}) },
        });
        const otherBom = rel === 'index.html' ? withOtherBom(bytes) : null;
        if (otherBom && sha256(otherBom) === savedSha(answer)) saved = otherBom;
      } catch (e) {
        if (e instanceof HttpError && e.status === 409) return false;
        throw e;
      }
      result.uploaded.push(rel);
      takeText(root, rel, was);
      const now = readContained(root, rel);
      if (now && now.equals(was)) {
        if (!saved.equals(was)) {
          writeContained(root, rel, saved);
          result.downloaded.push(rel);
        }
        record(rel, sha256(saved), null, saved);
      } else {
        const ancestor = bytes === was ? saved : was;
        record(rel, sha256(ancestor), null, ancestor);
      }
      return true;
    };
    const reconcile = async () => {
      const mine = readContained(root, rel);
      if (!mine) return;
      const old = base !== null && isText(rel) ? readBase(root, rel, base) : null;
      const from = old && remoteSha !== null ? await writtenFrom(root, rel, old, mine) : old;
      const stale = from !== old;
      if (stale && from.equals(mine)) {
        result.earlier.push(rel);
        return takeRemote(sha256(mine));
      }
      offline.set(rel, stale ? await broughtForward(from, old, mine) : mine);
      let sha = remoteSha;
      let theirs = remoteBytes;
      for (let tries = 0; tries < 3; tries++) {
        const alone = sha === null || (sha === base && !stale);
        if (!alone) theirs ??= sha === base ? old : await download(rel);
        const merged = alone ? mine : from && theirs ? mergeBytes(from, mine, theirs) : null;
        if (!merged) break;
        if (await upload(merged, sha, mine)) return;
        theirs = await download(rel);
        sha = theirs ? sha256(theirs) : null;
      }
      pending.push({ rel, mine, theirs, there: sha === remoteSha ? there : null });
    };
    if (localSha === remoteSha) {
      const now = localSha !== null && localSha !== base ? readContained(root, rel) : null;
      if (now && sha256(now) === localSha) takeText(root, rel, now);
      if (localSha !== base || !sameStat(known?.local, here) || !sameStat(known?.remote, there) || (localSha !== null && isText(rel) && !contained(root, basePath(rel)).exists)) record(rel, localSha, there);
    } else if (remoteSha === base) {
      if (localSha === null) await takeRemote();
      else await reconcile();
    } else if (localSha === base) {
      await takeRemote();
    } else if (localSha === null) {
      await takeRemote();
    } else {
      await reconcile();
    }
  }
  const start = state.gitHead ?? null;
  if (pending.length) {
    result.repo = linked?.repo ?? null;
    let branch = null;
    if (linked && choose) {
      if (!start) result.branchError = 'the commit that this copy started from is not known, since the copy was last synced before the project was linked';
      else {
        const { user } = await apiJson(origin, token, '/api/auth/me');
        branch = await choose({ repo: linked.repo, branch: offlineBranchName(user ?? {}), files: pending.map((p) => p.rel) });
      }
    }
    if (branch === DEFER) {
      result.deferred = pending.map((p) => p.rel);
      return result;
    }
    if (branch) {
      try {
        const made = await apiJson(origin, token, `${project}/git/offline-branch`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ branch, start, files: [...offline].map(([path, bytes]) => ({ path, base64: bytes.toString('base64') })) }),
        });
        result.offlineBranch = { repo: made.repo, branch: made.branch, sha: made.sha, into: linked.branch };
      } catch (e) {
        if (!(e instanceof HttpError)) throw e;
        result.branchError = e.message;
        if (e.status === 412) {
          result.deferred = pending.map((p) => p.rel);
          return result;
        }
      }
    }
    for (const { rel, mine, theirs, there } of pending) {
      keepConflict(rel, mine);
      const bytes = theirs ?? (await download(rel));
      const now = readContained(root, rel);
      if (now && !now.equals(mine)) keepConflict(rel, now);
      if (bytes === null) {
        removeContained(root, rel);
        result.removed.push(rel);
      } else {
        writeContained(root, rel, bytes);
        result.downloaded.push(rel);
      }
      record(rel, bytes === null ? null : sha256(bytes), there, bytes);
    }
  }
  writeSyncState(root, { ...readSyncState(root), gitHead: linked?.head ?? null });
  return result;
}

export async function syncProjectCommand(dir = process.cwd(), env = process.env, options = {}) {
  const root = resolve(dir);
  const { origin, token } = trusted(root, env);
  try {
    const choose = typeof options.branch === 'string' && options.branch ? async () => options.branch : (options.ask ?? null);
    return await locked(root, async () => {
      const result = await syncLocked(root, origin, token, options.agent ?? null, choose);
      return { ...result, leftOut: leftOutOf(root, new Set([...Object.keys(readSyncState(root).files), ...(result.deferred ?? [])])) };
    });
  } catch (e) {
    if (e instanceof TypeError) return { offline: true, error: e.cause?.message ?? e.message, uploaded: [], downloaded: [], removed: [], renamed: [], left: [], earlier: [], conflicts: [], skipped: [] };
    throw e;
  }
}

function shellQuote(text) {
  if (process.platform === 'win32') return JSON.stringify(text);
  return `'${text.replace(/'/g, `'\\''`)}'`;
}

function mergeJson(root, rel, merge) {
  const bytes = readContained(root, rel);
  let data = {};
  if (bytes) {
    try {
      data = JSON.parse(bytes.toString('utf8'));
    } catch {
      throw new Error(`${rel} is not valid JSON, the tycho-talk hooks were not added to it`);
    }
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error(`${rel} does not contain a JSON object, the tycho-talk hooks were not added to it`);
  writeContained(root, rel, `${JSON.stringify(merge(data), null, 2)}\n`);
}

const isOurs = (hook) => HOOK_TAG.test(String(hook?.command ?? ''));

function withoutOurs(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter((entry) => !isOurs(entry))
    .map((entry) => (entry && Array.isArray(entry.hooks) ? { ...entry, hooks: entry.hooks.filter((h) => !isOurs(h)) } : entry))
    .filter((entry) => !(entry && Array.isArray(entry.hooks) && entry.hooks.length === 0));
}

function eventHooks(data, events) {
  const hooks = data.hooks && typeof data.hooks === 'object' && !Array.isArray(data.hooks) ? { ...data.hooks } : {};
  for (const [event, entry] of Object.entries(events)) hooks[event] = [...withoutOurs(hooks[event]), entry];
  return { ...data, hooks };
}

export function writeHarnessHooks(dir, cliPath = CLI_PATH) {
  const root = resolve(dir);
  const command = (harness, event) => `${shellQuote(process.execPath)} ${shellQuote(cliPath)} hook ${harness} ${event}`;
  const run = (harness, event) => ({ type: 'command', command: command(harness, event) });
  const failed = [];
  const attempt = (rel, merge) => {
    try {
      mergeJson(root, rel, merge);
    } catch (e) {
      failed.push({ path: rel, error: e instanceof Error ? e.message : String(e) });
    }
  };
  attempt('.claude/settings.local.json', (data) =>
    eventHooks(data, {
      PreToolUse: { matcher: `^(Read|${CLAUDE_WRITERS})$`, hooks: [run('claude', 'PreToolUse')] },
      PostToolUse: { matcher: `^(${CLAUDE_WRITERS})$`, hooks: [run('claude', 'PostToolUse')] },
      Stop: { hooks: [run('claude', 'Stop')] },
      UserPromptSubmit: { hooks: [run('claude', 'UserPromptSubmit')] },
    }),
  );
  attempt('.codex/hooks.json', (data) =>
    eventHooks(data, {
      PreToolUse: { matcher: '.*', hooks: [run('codex', 'PreToolUse')] },
      PostToolUse: { matcher: '.*', hooks: [run('codex', 'PostToolUse')] },
      Stop: { matcher: '.*', hooks: [run('codex', 'Stop')] },
      UserPromptSubmit: { matcher: '.*', hooks: [run('codex', 'UserPromptSubmit')] },
    }),
  );
  attempt('.cursor/hooks.json', (data) => {
    const merged = eventHooks(data, {
      beforeReadFile: { command: command('cursor', 'beforeReadFile') },
      afterFileEdit: { command: command('cursor', 'afterFileEdit') },
      afterShellExecution: { command: command('cursor', 'afterShellExecution') },
      afterMCPExecution: { command: command('cursor', 'afterMCPExecution') },
      stop: { command: command('cursor', 'stop') },
    });
    return { ...merged, version: data.version ?? 1 };
  });
  attempt('.agents/hooks.json', (data) => {
    const { hooks } = eventHooks({ hooks: data['tycho-talk'] }, {
      PreToolUse: { matcher: '*', hooks: [run('antigravity', 'PreToolUse')] },
      PostToolUse: { matcher: '*', hooks: [run('antigravity', 'PostToolUse')] },
      Stop: run('antigravity', 'Stop'),
    });
    return { ...data, 'tycho-talk': { enabled: true, ...hooks } };
  });
  return failed;
}

function ensureGitignore(root) {
  const existing = readContained(root, '.gitignore')?.toString('utf8') ?? '';
  const lines = existing.split(/\r?\n/).map((l) => l.trim());
  const missing = GITIGNORE_ENTRIES.filter((entry) => !lines.includes(entry));
  if (!missing.length) return;
  const prefix = existing && !existing.endsWith('\n') ? `${existing}\n` : existing;
  writeContained(root, '.gitignore', `${prefix}${missing.join('\n')}\n`);
}

async function readAll(stream) {
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

function promptHidden(question) {
  const stdin = process.stdin;
  process.stderr.write(question);
  stdin.setRawMode(true);
  stdin.resume();
  let value = '';
  return new Promise((done, fail) => {
    const finish = () => {
      stdin.off('data', onData);
      stdin.setRawMode(false);
      stdin.pause();
      process.stderr.write('\n');
    };
    const onData = (chunk) => {
      for (const ch of chunk.toString('utf8')) {
        if (ch === '\r' || ch === '\n') {
          finish();
          done(value);
          return;
        }
        if (ch === '\u0003') {
          finish();
          fail(new Error('cancelled'));
          return;
        }
        if (ch === '\u007f' || ch === '\b') value = value.slice(0, -1);
        else value += ch;
      }
    };
    stdin.on('data', onData);
  });
}

async function askBranch({ repo, branch, files }) {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    return await new Promise((done) => {
      rl.on('SIGINT', () => done(DEFER));
      rl.question(`${files.join(', ')} changed here and in the app, and the changes overlap.\nYour offline edits will be put on a new branch of ${repo}, for you to merge there.\nBranch [${branch}], or Ctrl-C to leave the files as they are: `).then(
        (answer) => done(answer.trim() || branch),
        () => done(DEFER),
      );
    });
  } finally {
    rl.close();
  }
}

async function askYes(question) {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    return /^y(es)?$/i.test((await rl.question(question)).trim());
  } catch {
    return false;
  } finally {
    rl.close();
  }
}

export async function migrateCommand(dir = process.cwd(), { yes = false, ask = null, log = console.log } = {}) {
  const root = resolve(dir);
  if (!existsSync(join(root, 'index.html'))) throw new Error(`index.html is not in ${root}`);
  const move = async () => {
    const plan = planMove(root);
    for (const line of describePlan(plan)) log(line);
    const none = { plan, moved: [], rewritten: [] };
    if (!plan.moves.length) {
      log('Nothing to move.');
      return none;
    }
    if (!yes && !ask) {
      log('Run tycho-talk migrate --yes to move them.');
      return none;
    }
    if (!yes && !(await ask(`Move ${plan.moves.length} files? [y/N] `))) return none;
    const result = applyMove(root, plan);
    log(`Moved ${result.moved.length} files.`);
    return { plan, ...result };
  };
  return existsSync(join(root, '.slides-sync')) ? locked(root, move) : move();
}

async function tokenFrom(flags, env) {
  if (flags['token-stdin']) return (await readAll(process.stdin)).trim();
  if (env.TYCHO_TALK_CLI_TOKEN) return env.TYCHO_TALK_CLI_TOKEN.trim();
  if (typeof flags.token === 'string') {
    process.stderr.write('warning: --token leaves the token in the shell history, use --token-stdin or TYCHO_TALK_CLI_TOKEN\n');
    return flags.token;
  }
  if (process.stdin.isTTY) return (await promptHidden('Token: ')).trim();
  throw new Error('give the token with --token-stdin, TYCHO_TALK_CLI_TOKEN, or at the prompt');
}

export async function loginCommand({ serverUrl, token, allowInsecureHttp = false }, env = process.env) {
  if (!serverUrl || !token) throw new Error('a server and a token are required');
  const origin = normalizeOrigin(serverUrl, allowInsecureHttp);
  const me = await apiJson(origin, token, '/api/auth/me');
  if (!me.user) throw new Error('the token is not valid');
  const store = readCredentials(env);
  store.origins[origin] = { token, login: me.user.login };
  store.default = origin;
  return { user: me.user, origin, configFile: writeCredentials(store, env) };
}

export async function listProjectsCommand(env = process.env, server = null, allowInsecureHttp = false) {
  const origin = serverOf(server, env, allowInsecureHttp);
  const data = await apiJson(origin, credentialFor(origin, env), '/api/projects');
  return data.projects || [];
}

function findProject(projects, ref) {
  const exact = projects.find((p) => p.id === ref || p.slug === ref);
  if (exact) return exact;
  const lower = String(ref).toLowerCase();
  const found = projects.filter((p) => String(p.title ?? '').toLowerCase() === lower || String(p.slug ?? '').replace(/-[0-9a-f]{6}$/, '') === lower);
  if (found.length === 1) return found[0];
  const listed = (found.length ? found : projects).map((p) => `\n  ${p.slug}\t${p.title}`).join('');
  throw new Error(found.length ? `${ref} matches several projects, open one by its slug:${listed}` : `project not found: ${ref}${projects.length ? `, open one of these by its slug:${listed}` : ''}`);
}

export async function openProjectCommand(projectRef, targetDir, env = process.env, options = {}) {
  const origin = serverOf(options.server, env, options.allowInsecureHttp);
  const token = credentialFor(origin, env);
  const project = findProject((await apiJson(origin, token, '/api/projects')).projects || [], projectRef);
  if (!targetDir && (typeof project.slug !== 'string' || !/^[a-z0-9][a-z0-9._-]*$/i.test(project.slug) || project.slug === '.' || project.slug === '..')) {
    throw new Error(`refusing unsafe project slug ${JSON.stringify(project.slug)}`);
  }
  const root = resolve(targetDir || project.slug);
  if (existsSync(root)) {
    if (lstatSync(root).isSymbolicLink()) throw new Error(`refusing the symlink ${root}`);
    if (readdirSync(root).length && !options.force) throw new Error(`${root} is not empty, pass --force to sync into it`);
  }
  mkdirSync(root, { recursive: true });
  for (const folder of FOLDERS) if (!containedFolder(root, folder)) mkdirSync(join(root, folder));
  const previous = existsSync(stateFilePath(root)) ? readSyncState(root) : null;
  const same = previous && previous.serverUrl === origin && previous.projectId === project.id;
  writeSyncState(root, { serverUrl: origin, projectId: project.id, slug: project.slug, files: same ? previous.files : {}, turns: {} });
  const synced = await locked(root, () => syncLocked(root, origin, token, null));
  const { bytes: agents } = await apiRaw(origin, token, '/api/docs/AGENTS.md');
  const { abs, exists } = contained(root, 'AGENTS.md');
  if (exists) chmodSync(abs, 0o644);
  writeContained(root, 'AGENTS.md', agents, 0o444);
  const themeOf = `/api/projects/${encodeURIComponent(project.id)}/theme`;
  const theme = await apiJson(origin, token, themeOf);
  for (const rel of theme.files ?? []) {
    const parts = plainSegments(rel);
    if (rel !== TEX_STYLE && (!THEME_DIRS.has(parts[0]) || parts.length < 2 || parts.some((p) => p.startsWith('.')))) throw new Error(`refusing the theme path ${JSON.stringify(rel)}`);
    const { bytes } = await apiRaw(origin, token, `${themeOf}/${encodePath(rel)}`);
    writeContained(root, rel, bytes);
  }
  try {
    writeContained(root, 'tex.js', (await apiRaw(origin, token, `/api/projects/${encodeURIComponent(project.id)}/tex.js`)).bytes);
  } catch (e) {
    if (!(e instanceof HttpError && e.status === 404)) throw e;
  }
  ensureGitignore(root);
  const hooksFailed = writeHarnessHooks(root);
  return { dir: root, project, themeVersion: theme.version, downloaded: synced.downloaded, skipped: synced.skipped, conflicts: synced.conflicts, hooksFailed };
}

export async function checkProjectCommand(options = {}, dir = process.cwd(), env = process.env) {
  const root = resolve(dir);
  const { state, origin, token } = trusted(root, env);
  const synced = await syncProjectCommand(root, env);
  if (synced.offline) throw new Error(`offline: ${synced.error}`);
  const chosen = Array.isArray(options.slides) && options.slides.length ? options.slides : null;
  const result = await apiJson(origin, token, `/api/projects/${encodeURIComponent(state.projectId)}/check`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ changedOnly: !options.all && !chosen, ...(chosen ? { slides: chosen } : {}), includeImages: true }),
  });
  const savedImages = [];
  for (const img of result.images || []) {
    if (!Number.isInteger(img.slide) || img.slide < 1 || img.slide > 9999 || !MODES.has(img.mode) || typeof img.base64 !== 'string' || (img.kind !== undefined && img.kind !== 'steps')) throw new Error('the server sent a screenshot that is not valid');
    const n = String(img.slide).padStart(2, '0');
    savedImages.push(writeContained(root, img.kind === 'steps' ? `check/steps-${img.mode}-${n}.png` : `check/slide-${n}-${img.mode}.png`, Buffer.from(img.base64, 'base64')));
  }
  return { ...result, savedImages, uploaded: synced.uploaded, conflicts: synced.conflicts };
}

const label = (text, fallback) => String(text ?? '').replace(/[^A-Za-z0-9 ._()+-]/g, '').trim().slice(0, 64) || fallback;

export function parseHookPayload(harness, event, raw) {
  let data = {};
  try {
    data = JSON.parse(raw || '{}');
  } catch {}
  if (!data || typeof data !== 'object' || Array.isArray(data)) data = {};
  const name = String(event || data.hook_event_name || '').toLowerCase();
  const call = data.toolCall && typeof data.toolCall === 'object' ? data.toolCall : null;
  const tool = String(data.tool_name ?? call?.name ?? '');
  const input = data.tool_input && typeof data.tool_input === 'object' ? data.tool_input : call?.args && typeof call.args === 'object' ? call.args : {};
  const isPrompt = name === 'userpromptsubmit';
  const turnDone = name === 'stop' || isPrompt;
  const isPost = name === 'posttooluse' || name.startsWith('after');
  const editing = name === 'afterfileedit' || /edit|write|replace|patch|create/i.test(tool);
  const reading = name === 'beforereadfile' || /read|view|grep|glob|search|list|find/i.test(tool);
  const edit = Array.isArray(data.edits) ? data.edits[0] : null;
  const snippet = String(input.new_string ?? input.old_string ?? input.ReplacementContent ?? input.TargetContent ?? edit?.new_string ?? '')
    .trim()
    .slice(0, 120);
  const line = Number(input.line ?? input.start_line ?? input.StartLine);
  const model = label(typeof data.model === 'string' ? data.model : data.model?.display_name, MODEL[harness] ?? 'Agent');
  const vendor = VENDOR[harness] ?? (/claude/i.test(model) ? 'anthropic' : /gpt|codex/i.test(model) ? 'openai' : /gemini/i.test(model) ? 'google' : 'other');
  const session = String(data.session_id ?? data.conversation_id ?? data.conversationId ?? '')
    .replace(/[^A-Za-z0-9._-]/g, '-')
    .slice(0, 128);
  return {
    agentId: session || `${harness}-${process.ppid}`,
    vendor,
    model,
    harness,
    phase: turnDone ? 'done' : editing ? 'editing' : reading ? 'reading' : 'working',
    ...(snippet ? { snippet } : {}),
    ...(Number.isInteger(line) && line > 0 ? { line } : {}),
    turnDone,
    isPost,
    isPrompt,
  };
}

export async function hookCommand(harness, event, rawStdin, dir = process.cwd(), env = process.env) {
  const root = resolve(dir);
  if (!HARNESSES.includes(harness) || !existsSync(stateFilePath(root))) return { ok: false, skipped: true };
  let origin;
  let token;
  let state;
  try {
    ({ origin, token, state } = trusted(root, env));
  } catch (e) {
    return { ok: false, skipped: true, error: e instanceof Error ? e.message : String(e) };
  }
  const parsed = parseHookPayload(harness, event, rawStdin);
  const agent = { session: parsed.agentId, vendor: parsed.vendor, model: parsed.model, harness };
  try {
    return await locked(root, async () => {
      if (parsed.isPrompt && readSyncState(root).turns?.[parsed.agentId] !== true) return { ok: true, versionId: null };
      const synced = await syncLocked(root, origin, token, parsed.isPost ? agent : null).catch((e) => ({ error: e, uploaded: [] }));
      const current = readSyncState(root);
      const turns = { ...current.turns };
      const wrote = turns[parsed.agentId] === true || (parsed.isPost && (synced.uploaded.includes('index.html') || synced.renamed?.length > 0));
      delete turns[parsed.agentId];
      if (wrote && !parsed.turnDone) turns[parsed.agentId] = true;
      writeSyncState(root, { ...current, turns: Object.fromEntries(Object.entries(turns).slice(-TURNS_KEPT)) });
      const signal = AbortSignal.timeout(HOOK_TIMEOUT_MS);
      return await apiJson(origin, token, `/api/projects/${encodeURIComponent(state.projectId)}/agent-hook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal,
        body: JSON.stringify({
          agentId: parsed.agentId,
          vendor: parsed.vendor,
          model: parsed.model,
          harness,
          phase: parsed.phase,
          line: parsed.line,
          snippet: parsed.snippet,
          turnDone: parsed.turnDone,
          ...(parsed.turnDone ? { wrote } : {}),
          nudge: parsed.isPost,
        }),
      });
    });
  } catch (e) {
    return { ok: false, offline: e instanceof TypeError, error: e instanceof Error ? e.message : String(e) };
  }
}

function tellChanges({ renamed, left, earlier }) {
  for (const { from, to } of renamed) console.log(`Renamed ${from} to ${to}, with the references to it`);
  for (const { from, to, error } of left) console.error(`${from} was not renamed to ${to}: ${error}`);
  for (const rel of earlier) console.error(`${rel} was written with an earlier text of the session, and sync keeps the newer edits and writes them back`);
}

function parseFlags(argv) {
  const flags = {};
  const pos = [];
  const bare = new Set(['token-stdin', 'force', 'all', 'changed', 'allow-insecure-http', 'help', 'yes']);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      const key = eq >= 0 ? a.slice(2, eq) : a.slice(2);
      if (eq >= 0) flags[key] = a.slice(eq + 1);
      else if (!bare.has(key) && i + 1 < argv.length && !argv[i + 1].startsWith('--')) flags[key] = argv[++i];
      else flags[key] = true;
    } else {
      pos.push(a);
    }
  }
  return { flags, pos };
}

const USAGE = `Usage: tycho-talk <command>

  login --server <url> [--token-stdin]   sign in with a personal token (or TYCHO_TALK_CLI_TOKEN, or the prompt)
  list [--server <url>]                  list your projects
  open <project> [dir] [--force]         download a project, named by its slug or its title, with its theme,
                                         its docs, and the agent hooks
  sync [dir] [--branch <name>]           upload and download the changed files once, change the references
                                         to a renamed file with it, and put offline edits that conflict
                                         with the app on this branch of the repository
  watch [dir]                            sync on every change
  check [dir] [--slides 2,3] [--all]     sync, then check the changed slides in Chrome on the server
  migrate [dir] [--yes]                  move the files of an older talk into figures/, videos/, tikz/,
                                         data/, and src/, after one question
  hook <harness> <event> [dir]           run by the hooks of claude, codex, cursor, and antigravity

  --allow-insecure-http                  accept an http server that is not on localhost`;

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const { flags, pos } = parseFlags(rest);
  const insecure = flags['allow-insecure-http'] === true;
  if (!cmd || cmd === '--help' || cmd === '-h' || cmd === 'help' || flags.help) {
    console.log(USAGE);
    return;
  }
  if (cmd === 'login') {
    if (typeof flags.server !== 'string') throw new Error('Usage: tycho-talk login --server <url> [--token-stdin]');
    const res = await loginCommand({ serverUrl: flags.server, token: await tokenFrom(flags, process.env), allowInsecureHttp: insecure });
    console.log(`Signed in to ${res.origin} as ${res.user.name} (@${res.user.login}). Saved to ${res.configFile}`);
    return;
  }
  if (cmd === 'list') {
    const projects = await listProjectsCommand(process.env, typeof flags.server === 'string' ? flags.server : null, insecure);
    for (const p of projects) console.log(`${p.slug}\t${p.id}\t${p.role}\t${p.title}`);
    return;
  }
  if (cmd === 'open') {
    if (!pos[0]) throw new Error('Usage: tycho-talk open <project> [dir] [--force]');
    const res = await openProjectCommand(pos[0], pos[1], process.env, { force: flags.force === true, server: typeof flags.server === 'string' ? flags.server : null, allowInsecureHttp: insecure });
    console.log(`Opened ${res.project.title} in ${res.dir} (${res.downloaded.length} files, ${res.skipped.length} large videos skipped, theme ${res.themeVersion})`);
    for (const c of res.conflicts) console.error(`conflict: your copy of ${c.path} was kept in ${c.kept}`);
    for (const f of res.hooksFailed) console.error(`hooks not added: ${f.error}`);
    return;
  }
  if (cmd === 'sync') {
    const res = await syncProjectCommand(pos[0] || process.cwd(), process.env, { branch: typeof flags.branch === 'string' ? flags.branch : null, ask: process.stdin.isTTY ? askBranch : async () => DEFER });
    if (res.offline) console.error(`Offline (${res.error}). Local files kept untouched.`);
    tellChanges(res);
    if (!res.offline) console.log(`Synced: ${res.uploaded.length} uploaded, ${res.downloaded.length} downloaded, ${res.removed.length} removed`);
    if (res.leftOut?.length) {
      const folders = FOLDERS.map((d) => `${d}/`);
      const counted = (f) => (f.path.endsWith('/') ? ` (${f.files} ${f.files === 1 ? 'file' : 'files'})` : '');
      console.error(
        [
          'These new files were not uploaded:',
          ...res.leftOut.map((f) => `  ${f.path}${counted(f)}`),
          `A sync uploads the new files of ${folders.slice(0, -1).join(', ')}, and ${folders.at(-1)}.`,
        ].join('\n'),
      );
    }
    for (const c of res.conflicts) console.error(`conflict: ${c.path} changed on the server too, your copy was kept in ${c.kept}`);
    const branch = res.offlineBranch;
    if (res.deferred && res.branchError) {
      console.error(`${res.deferred.join(', ')} changed here and in the app, and the changes overlap. No branch was made, since ${res.branchError}. The files were left as they are.`);
    } else if (res.deferred) {
      console.error(`${res.deferred.join(', ')} changed here and in the app, and the changes overlap. The files were left as they are. Run tycho-talk sync --branch <name> to put your offline edits on a new branch of ${res.repo}.`);
    } else if (branch) {
      console.log(`The edits of the app were pushed to ${branch.into} of ${branch.repo}, and your offline edits to the new branch ${branch.branch}. Merge ${branch.branch} into ${branch.into} in ${branch.repo}, resolving the conflicts, then press Pull in the Git drawer of the app.`);
    } else if (res.conflicts.length && res.branchError) {
      console.error(`No branch was made, since ${res.branchError}. Your offline edits were set aside as listed above.`);
    } else if (res.conflicts.length && res.repo === null) {
      console.error('This project is not linked to a GitHub repository, hence your offline edits were set aside as listed above. Copy them into the deck by hand.');
    }
    if (res.offline || res.deferred || branch || res.conflicts.length) process.exitCode = SYNC_LEFT_TO_DO;
    return;
  }
  if (cmd === 'watch') {
    const dir = resolve(pos[0] || process.cwd());
    const once = () =>
      syncProjectCommand(dir).then(
        (res) => {
          tellChanges(res);
          for (const c of res.conflicts) console.error(`conflict: ${c.path} changed on the server too, your copy was kept in ${c.kept}`);
        },
        (e) => console.error(e instanceof Error ? e.message : String(e)),
      );
    await once();
    let timer = null;
    const watcher = watch(dir, { recursive: true }, (_kind, name) => {
      if (!synced(String(name ?? '').replace(/\\/g, '/'))) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void once(), 120);
    });
    const poll = setInterval(() => void once(), 5000);
    console.log(`Watching ${dir} for live sync...`);
    process.on('SIGINT', () => {
      clearInterval(poll);
      watcher.close();
      process.exit(0);
    });
    return;
  }
  if (cmd === 'check') {
    const slides = typeof flags.slides === 'string' ? flags.slides.split(',').map(Number).filter((n) => Number.isInteger(n) && n >= 1) : undefined;
    const res = await checkProjectCommand({ slides, all: flags.all === true }, pos[0] || process.cwd());
    if (res.message) console.log(res.message);
    console.log(`Checked slides [${(res.slidesChecked ?? []).join(', ')}] of ${res.totalSlides} in ${res.durationMs} ms (${res.savedImages.length} PNGs saved to check/)`);
    for (const p of res.problems) console.error(`slide ${p.slide} (${p.kind}): ${p.text}`);
    if (res.problems.length) process.exit(1);
    console.log('no problems');
    return;
  }
  if (cmd === 'migrate') {
    await migrateCommand(pos[0] || process.cwd(), { yes: flags.yes === true, ask: process.stdin.isTTY ? askYes : null });
    return;
  }
  if (cmd === 'hook') {
    const stdin = process.stdin.isTTY ? '' : await readAll(process.stdin);
    await hookCommand(pos[0], pos[1], stdin, pos[2] || process.cwd());
    return;
  }
  throw new Error(`unknown command: ${cmd}`);
}

function invokedDirectly() {
  try {
    return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(CLI_PATH);
  } catch {
    return false;
  }
}

if (invokedDirectly()) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
