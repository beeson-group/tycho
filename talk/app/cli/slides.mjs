#!/usr/bin/env node
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, constants, existsSync, lstatSync, mkdirSync, openSync, closeSync, fstatSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, watch, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const CLI_PATH = fileURLToPath(import.meta.url);
const ROOT_FILES = new Set(['index.html', 'preamble.tex', 'references.bib']);
const SYNC_DIRS = new Set(['figures', 'media']);
const VIDEO = /\.(mp4|m4v|webm|mov|ogv|avi|mkv)$/i;
const LARGE_MEDIA_BYTES = 10 * 1024 * 1024;
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);
const NOFOLLOW = constants.O_NOFOLLOW ?? 0;
const LOCK_WAIT_MS = 10_000;
const STALE_CLAIM_KEEP_MS = 60_000;
const HOOK_TIMEOUT_MS = 1500;
const TURNS_KEPT = 32;
const HOOK_TAG = /[\\/]slides\.mjs['"]? hook (?:claude|codex|cursor|antigravity) \w+$/;
const HARNESSES = ['claude', 'codex', 'cursor', 'antigravity'];
const CLAUDE_WRITERS = 'Bash|PowerShell|Monitor|Edit|Write|MultiEdit|NotebookEdit|mcp__.*';
const VENDOR = { claude: 'anthropic', codex: 'openai', antigravity: 'google' };
const MODEL = { claude: 'Claude', codex: 'Codex', antigravity: 'Gemini', cursor: 'Cursor' };
const MODES = new Set(['dark', 'light']);
const GITIGNORE_ENTRIES = ['.slides-sync/', '.claude/settings.local.json', '.codex/hooks.json', '.cursor/hooks.json', '.agents/hooks.json', 'check/'];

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

function savedSha(answer) {
  try {
    return JSON.parse(answer.toString('utf8')).sha256 ?? null;
  } catch {
    return null;
  }
}

export function configPath(env = process.env) {
  if (env.SLIDES_CLI_CONFIG) return resolve(env.SLIDES_CLI_CONFIG);
  if (process.platform === 'win32' && env.APPDATA) return join(env.APPDATA, 'beeson-slides', 'credentials.json');
  return join(homedir(), '.config', 'beeson-slides', 'credentials.json');
}

export function normalizeOrigin(raw, allowInsecureHttp = false) {
  let url;
  try {
    url = new URL(String(raw ?? ''));
  } catch {
    throw new Error(`not a server address: ${raw}`);
  }
  if (url.username || url.password) throw new Error('the server address must not hold a user name or a password');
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
  if (!saved || typeof saved.token !== 'string' || !saved.token) throw new Error(`no sign-in is saved for ${origin}, run slides login --server ${origin}`);
  return saved.token;
}

function serverOf(server, env, allowInsecureHttp) {
  if (server) return normalizeOrigin(server, allowInsecureHttp);
  const saved = readCredentials(env).default;
  if (!saved) throw new Error('run slides login first');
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

export function safeRel(rel) {
  const parts = plainSegments(rel);
  if (parts.some((p) => p.startsWith('.'))) throw new Error(`refusing the hidden path ${JSON.stringify(rel)}`);
  if (parts.length === 1 ? !ROOT_FILES.has(rel) : !SYNC_DIRS.has(parts[0])) throw new Error(`refusing the path ${JSON.stringify(rel)} outside the synced files`);
  return rel;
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

function collectLocal(root, files) {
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
  for (const rel of ROOT_FILES) {
    const { abs, exists } = contained(root, rel);
    if (exists) add(rel, lstatSync(abs));
  }
  const walk = (rel) => {
    const folder = containedFolder(root, rel);
    if (!folder) return;
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      const next = `${rel}/${entry.name}`;
      if (entry.isSymbolicLink()) throw new Error(`refusing the symlink ${next}`);
      if (entry.isDirectory()) walk(next);
      else if (entry.isFile()) add(next, lstatSync(join(folder, entry.name)));
    }
  };
  for (const rel of SYNC_DIRS) walk(rel);
  return found;
}

function agentHeaders(agent) {
  if (!agent) return {};
  return { 'x-slides-agent-session': agent.session, 'x-slides-agent-vendor': agent.vendor, 'x-slides-agent-model': agent.model, 'x-slides-agent-harness': agent.harness };
}

async function syncLocked(root, origin, token, agent) {
  const state = readSyncState(root);
  const files = { ...state.files };
  const save = () => writeSyncState(root, { ...readSyncState(root), files });
  const project = `/api/projects/${encodeURIComponent(state.projectId)}`;
  const result = { offline: false, uploaded: [], downloaded: [], removed: [], conflicts: [], skipped: [] };
  const listed = await apiJson(origin, token, `${project}/files`);
  const remote = new Map();
  for (const file of listed.files ?? []) {
    try {
      remote.set(safeRel(file.path), file);
    } catch {}
  }
  const local = collectLocal(root, files);
  const download = async (rel) => {
    try {
      const { bytes } = await apiRaw(origin, token, `${project}/files/${encodePath(rel)}?raw=1`);
      return bytes;
    } catch (e) {
      if (e instanceof HttpError && e.status === 404) return null;
      throw e;
    }
  };
  const keepConflict = (rel, bytes) => {
    const baseStamp = stamp();
    let kept = `.slides-sync/conflicts/${baseStamp}/${rel}`;
    for (let n = 2; contained(root, kept).exists; n++) kept = `.slides-sync/conflicts/${baseStamp}-${n}/${rel}`;
    writeContained(root, kept, bytes);
    result.conflicts.push({ path: rel, kept });
  };
  const record = (rel, sha, there) => {
    if (sha === null) {
      delete files[rel];
    } else {
      const now = readContainedWithInfo(root, rel);
      const info = now && sha256(now.bytes) === sha ? now.info : null;
      files[rel] = { sha, remote: there ? { size: there.size, mtimeMs: there.mtimeMs } : null, local: info ? { size: info.size, mtimeMs: info.mtimeMs } : null };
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
    const takeRemote = async () => {
      const bytes = remoteSha === null ? null : await fetchRemote();
      place(rel, bytes, localSha);
      if (bytes === null) result.removed.push(rel);
      else result.downloaded.push(rel);
      record(rel, bytes === null ? null : sha256(bytes), there);
    };
    const upload = async () => {
      const bytes = readContained(root, rel);
      if (!bytes) return;
      const sentHash = sha256(bytes);
      try {
        const { bytes: answer } = await request(origin, token, `${project}/files/${encodePath(rel)}`, {
          method: 'PUT',
          body: bytes,
          headers: { 'x-slides-expected-sha256': remoteSha ?? 'absent', ...(rel === 'index.html' ? agentHeaders(agent) : {}) },
        });
        result.uploaded.push(rel);
        const otherBom = rel === 'index.html' ? withOtherBom(bytes) : null;
        if (otherBom && sha256(otherBom) === savedSha(answer)) {
          const now = readContained(root, rel);
          if (now && sha256(now) === sentHash) {
            writeContained(root, rel, otherBom);
            result.downloaded.push(rel);
          }
          record(rel, sha256(otherBom), null);
        } else {
          record(rel, sentHash, null);
        }
      } catch (e) {
        if (!(e instanceof HttpError && e.status === 409)) throw e;
        keepConflict(rel, bytes);
        const fresh = await download(rel);
        place(rel, fresh, sentHash);
        if (fresh === null) result.removed.push(rel);
        else result.downloaded.push(rel);
        record(rel, fresh ? sha256(fresh) : null, null);
      }
    };
    const same = (a, b) => (!a && !b) || (!!a && !!b && a.size === b.size && a.mtimeMs === b.mtimeMs);
    if (localSha === remoteSha) {
      if (localSha !== base || !same(known?.local, here) || !same(known?.remote, there)) record(rel, localSha, there);
    } else if (remoteSha === base) {
      if (localSha === null) await takeRemote();
      else await upload();
    } else if (localSha === base) {
      await takeRemote();
    } else if (remoteSha === null) {
      await upload();
    } else if (localSha === null) {
      await takeRemote();
    } else {
      keepConflict(rel, readContained(root, rel));
      const bytes = await fetchRemote();
      if (bytes) {
        writeContained(root, rel, bytes);
        result.downloaded.push(rel);
      }
      record(rel, bytes ? sha256(bytes) : null, there);
    }
  }
  return result;
}

export async function syncProjectCommand(dir = process.cwd(), env = process.env, options = {}) {
  const root = resolve(dir);
  const { origin, token } = trusted(root, env);
  try {
    return await locked(root, () => syncLocked(root, origin, token, options.agent ?? null));
  } catch (e) {
    if (e instanceof TypeError) return { offline: true, error: e.cause?.message ?? e.message, uploaded: [], downloaded: [], removed: [], conflicts: [], skipped: [] };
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
      throw new Error(`${rel} is not valid JSON, the slides hooks were not added to it`);
    }
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error(`${rel} does not hold a JSON object, the slides hooks were not added to it`);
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
    const { hooks } = eventHooks({ hooks: data['beeson-slides'] }, {
      PreToolUse: { matcher: '*', hooks: [run('antigravity', 'PreToolUse')] },
      PostToolUse: { matcher: '*', hooks: [run('antigravity', 'PostToolUse')] },
      Stop: run('antigravity', 'Stop'),
    });
    return { ...data, 'beeson-slides': { enabled: true, ...hooks } };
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

async function tokenFrom(flags, env) {
  if (flags['token-stdin']) return (await readAll(process.stdin)).trim();
  if (env.SLIDES_CLI_TOKEN) return env.SLIDES_CLI_TOKEN.trim();
  if (typeof flags.token === 'string') {
    process.stderr.write('warning: --token leaves the token in the shell history, use --token-stdin or SLIDES_CLI_TOKEN\n');
    return flags.token;
  }
  if (process.stdin.isTTY) return (await promptHidden('Token: ')).trim();
  throw new Error('give the token with --token-stdin, SLIDES_CLI_TOKEN, or at the prompt');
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

export async function openProjectCommand(projectRef, targetDir, env = process.env, options = {}) {
  const origin = serverOf(options.server, env, options.allowInsecureHttp);
  const token = credentialFor(origin, env);
  const dash = await apiJson(origin, token, '/api/projects');
  const project = (dash.projects || []).find((p) => p.id === projectRef || p.slug === projectRef);
  if (!project) throw new Error(`project not found: ${projectRef}`);
  if (!targetDir && (typeof project.slug !== 'string' || !/^[a-z0-9][a-z0-9._-]*$/i.test(project.slug) || project.slug === '.' || project.slug === '..')) {
    throw new Error(`refusing unsafe project slug ${JSON.stringify(project.slug)}`);
  }
  const root = resolve(targetDir || project.slug);
  if (existsSync(root)) {
    if (lstatSync(root).isSymbolicLink()) throw new Error(`refusing the symlink ${root}`);
    if (readdirSync(root).length && !options.force) throw new Error(`${root} is not empty, pass --force to sync into it`);
  }
  mkdirSync(root, { recursive: true });
  for (const folder of SYNC_DIRS) if (!containedFolder(root, folder)) mkdirSync(join(root, folder));
  const previous = existsSync(stateFilePath(root)) ? readSyncState(root) : null;
  const same = previous && previous.serverUrl === origin && previous.projectId === project.id;
  writeSyncState(root, { serverUrl: origin, projectId: project.id, slug: project.slug, files: same ? previous.files : {}, turns: {} });
  const synced = await locked(root, () => syncLocked(root, origin, token, null));
  for (const name of ['AGENTS.md', 'REFERENCE.md']) {
    const { bytes } = await apiRaw(origin, token, `/api/docs/${name}`);
    const { abs, exists } = contained(root, name);
    if (exists) chmodSync(abs, 0o644);
    writeContained(root, name, bytes, 0o444);
  }
  ensureGitignore(root);
  const hooksFailed = writeHarnessHooks(root);
  return { dir: root, project, downloaded: synced.downloaded, skipped: synced.skipped, conflicts: synced.conflicts, hooksFailed };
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
    if (!Number.isInteger(img.slide) || img.slide < 1 || img.slide > 9999 || !MODES.has(img.mode) || typeof img.base64 !== 'string') throw new Error('the server sent a screenshot that is not valid');
    savedImages.push(writeContained(root, `check/slide-${String(img.slide).padStart(2, '0')}-${img.mode}.png`, Buffer.from(img.base64, 'base64')));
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
      const wrote = turns[parsed.agentId] === true || (parsed.isPost && synced.uploaded.includes('index.html'));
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

function parseFlags(argv) {
  const flags = {};
  const pos = [];
  const bare = new Set(['token-stdin', 'force', 'all', 'changed', 'allow-insecure-http', 'help']);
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

const USAGE = `Usage: slides <command>

  login --server <url> [--token-stdin]   sign in with a personal token (or SLIDES_CLI_TOKEN, or the prompt)
  list [--server <url>]                  list your projects
  open <project> [dir] [--force]         download a project, its docs, and the agent hooks
  sync [dir]                             upload and download the changed files once
  watch [dir]                            sync on every change
  check [dir] [--slides 2,3] [--all]     sync, then check the changed slides in Chrome on the server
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
    if (typeof flags.server !== 'string') throw new Error('Usage: slides login --server <url> [--token-stdin]');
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
    if (!pos[0]) throw new Error('Usage: slides open <project> [dir] [--force]');
    const res = await openProjectCommand(pos[0], pos[1], process.env, { force: flags.force === true, server: typeof flags.server === 'string' ? flags.server : null, allowInsecureHttp: insecure });
    console.log(`Opened ${res.project.title} in ${res.dir} (${res.downloaded.length} files, ${res.skipped.length} large videos skipped)`);
    for (const c of res.conflicts) console.error(`conflict: your copy of ${c.path} was kept in ${c.kept}`);
    for (const f of res.hooksFailed) console.error(`hooks not added: ${f.error}`);
    return;
  }
  if (cmd === 'sync') {
    const res = await syncProjectCommand(pos[0] || process.cwd());
    if (res.offline) console.error(`Offline (${res.error}). Local files kept untouched.`);
    else console.log(`Synced: ${res.uploaded.length} uploaded, ${res.downloaded.length} downloaded, ${res.removed.length} removed`);
    for (const c of res.conflicts) console.error(`conflict: ${c.path} changed on the server too, your copy was kept in ${c.kept}`);
    if (res.conflicts.length) process.exitCode = 1;
    return;
  }
  if (cmd === 'watch') {
    const dir = resolve(pos[0] || process.cwd());
    const once = () =>
      syncProjectCommand(dir).then(
        (res) => {
          for (const c of res.conflicts) console.error(`conflict: ${c.path} changed on the server too, your copy was kept in ${c.kept}`);
        },
        (e) => console.error(e instanceof Error ? e.message : String(e)),
      );
    await once();
    let timer = null;
    const watcher = watch(dir, { recursive: true }, (_kind, name) => {
      const first = String(name ?? '').split(/[\\/]/)[0];
      if (!ROOT_FILES.has(first) && !SYNC_DIRS.has(first)) return;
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
