#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, watch, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const CLI_PATH = fileURLToPath(import.meta.url);
const SYNC_ROOT_FILES = ['index.html', 'preamble.tex', 'references.bib'];
const SYNC_DIRS = ['figures', 'media'];
const VIDEO_EXTS = new Set(['.mp4', '.m4v', '.webm', '.mov', '.ogv']);
const LARGE_MEDIA_BYTES = 10 * 1024 * 1024;
const GITIGNORE_ENTRIES = [
  '.slides-sync/',
  '.claude/settings.local.json',
  '.codex/hooks.json',
  '.cursor/hooks.json',
  '.agents/hooks.json',
  'check/',
];

export function configPath(env = process.env) {
  if (env.SLIDES_CLI_CONFIG) return resolve(env.SLIDES_CLI_CONFIG);
  if (process.platform === 'win32' && env.APPDATA) return join(env.APPDATA, 'beeson-slides', 'config.json');
  return join(homedir(), '.config', 'beeson-slides', 'config.json');
}

export function readAuthConfig(env = process.env) {
  const file = configPath(env);
  let saved = {};
  if (existsSync(file)) {
    try {
      saved = JSON.parse(readFileSync(file, 'utf8'));
    } catch {}
  }
  const serverUrl = (env.SLIDES_SERVER || saved.serverUrl || '').replace(/\/+$/, '');
  const token = env.SLIDES_TOKEN || saved.token || '';
  return { serverUrl, token, file };
}

export function writeAuthConfig(serverUrl, token, env = process.env) {
  const file = configPath(env);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify({ serverUrl: serverUrl.replace(/\/+$/, ''), token }, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  if (process.platform !== 'win32') {
    try {
      chmodSync(file, 0o600);
    } catch {}
  }
  return file;
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

async function apiFetch(serverUrl, token, path, init = {}) {
  const res = await fetch(`${serverUrl}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(init.headers || {}),
    },
  });
  const contentType = res.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (!res.ok) throw new Error(buf.toString('utf8') || `HTTP ${res.status}`);
  return buf;
}

function ensureGitignore(dir) {
  const file = join(dir, '.gitignore');
  const existing = existsSync(file) ? readFileSync(file, 'utf8') : '';
  const lines = existing.split(/\r?\n/).map((l) => l.trim());
  const missing = GITIGNORE_ENTRIES.filter((entry) => !lines.includes(entry));
  if (!missing.length) return;
  const prefix = existing && !existing.endsWith('\n') ? `${existing}\n` : existing;
  writeFileSync(file, `${prefix}${missing.join('\n')}\n`, 'utf8');
}

export function writeHarnessHooks(dir, cliPath = CLI_PATH) {
  const cmd = (harness) => `${JSON.stringify(process.execPath)} ${JSON.stringify(cliPath)} hook ${harness}`;
  const writeJsonFile = (rel, data) => {
    const abs = join(dir, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  };
  writeJsonFile('.claude/settings.local.json', {
    hooks: {
      PreToolUse: [{ matcher: 'Read|Edit|Write|MultiEdit', hooks: [{ type: 'command', command: cmd('claude') }] }],
      PostToolUse: [{ matcher: 'Edit|Write|MultiEdit', hooks: [{ type: 'command', command: cmd('claude') }] }],
      Stop: [{ hooks: [{ type: 'command', command: cmd('claude') }] }],
    },
  });
  writeJsonFile('.codex/hooks.json', {
    hooks: {
      pre_tool: [{ command: cmd('codex') }],
      post_tool: [{ command: cmd('codex') }],
      turn_complete: [{ command: cmd('codex') }],
    },
  });
  writeJsonFile('.cursor/hooks.json', {
    version: 1,
    hooks: {
      beforeFileEdit: [{ command: cmd('cursor') }],
      afterFileEdit: [{ command: cmd('cursor') }],
      stop: [{ command: cmd('cursor') }],
    },
  });
  writeJsonFile('.agents/hooks.json', {
    hooks: {
      pre_tool_use: [{ command: cmd('antigravity') }],
      post_tool_use: [{ command: cmd('antigravity') }],
      turn_end: [{ command: cmd('antigravity') }],
    },
  });
}

function stateFilePath(dir) {
  return join(dir, '.slides-sync', 'state.json');
}

export function readSyncState(dir) {
  const file = stateFilePath(dir);
  if (!existsSync(file)) throw new Error(`not a synced slides folder (missing ${file})`);
  return JSON.parse(readFileSync(file, 'utf8'));
}

function writeSyncState(dir, state) {
  const file = stateFilePath(dir);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
}

function collectLocalFiles(dir) {
  const found = new Map();
  for (const name of SYNC_ROOT_FILES) {
    const abs = join(dir, name);
    if (existsSync(abs) && statSync(abs).isFile()) found.set(name, readFileSync(abs));
  }
  const walk = (absDir, relDir) => {
    if (!existsSync(absDir)) return;
    for (const entry of readdirSync(absDir, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      const abs = join(absDir, entry.name);
      const rel = `${relDir}/${entry.name}`;
      if (entry.isDirectory()) walk(abs, rel);
      else if (entry.isFile()) found.set(rel, readFileSync(abs));
    }
  };
  for (const d of SYNC_DIRS) walk(join(dir, d), d);
  return found;
}

export async function loginCommand({ serverUrl, token }, env = process.env) {
  if (!serverUrl || !token) throw new Error('both --server and --token are required');
  const cleanUrl = serverUrl.replace(/\/+$/, '');
  const me = await apiFetch(cleanUrl, token, '/api/auth/me');
  if (!me.user) throw new Error('invalid token');
  const saved = writeAuthConfig(cleanUrl, token, env);
  return { user: me.user, configFile: saved };
}

export async function listProjectsCommand(env = process.env) {
  const { serverUrl, token } = readAuthConfig(env);
  if (!serverUrl || !token) throw new Error('run slides login first');
  const data = await apiFetch(serverUrl, token, '/api/projects');
  return data.projects || [];
}

export async function openProjectCommand(projectRef, targetDir, env = process.env) {
  const { serverUrl, token } = readAuthConfig(env);
  if (!serverUrl || !token) throw new Error('run slides login first');
  const dash = await apiFetch(serverUrl, token, '/api/projects');
  const projects = dash.projects || [];
  const project = projects.find((p) => p.id === projectRef || p.slug === projectRef);
  if (!project) throw new Error(`project not found: ${projectRef}`);
  const dir = resolve(targetDir || project.slug);
  mkdirSync(join(dir, 'figures'), { recursive: true });
  mkdirSync(join(dir, 'media'), { recursive: true });
  const listed = await apiFetch(serverUrl, token, `/api/projects/${encodeURIComponent(project.id)}/files`);
  const hashes = {};
  const skipped = [];
  for (const file of listed.files || []) {
    const ext = extname(file.path).toLowerCase();
    if (VIDEO_EXTS.has(ext) && file.size > LARGE_MEDIA_BYTES) {
      skipped.push({ path: file.path, size: file.size });
      continue;
    }
    const encoded = file.path.split('/').map(encodeURIComponent).join('/');
    const bytes = await apiFetch(serverUrl, token, `/api/projects/${encodeURIComponent(project.id)}/files/${encoded}?raw=1`);
    const abs = join(dir, file.path);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, bytes);
    hashes[file.path] = sha256(bytes);
  }
  for (const docName of ['AGENTS.md', 'REFERENCE.md']) {
    try {
      const bytes = await apiFetch(serverUrl, token, `/api/docs/${docName}`);
      const abs = join(dir, docName);
      if (existsSync(abs)) {
        try {
          chmodSync(abs, 0o644);
        } catch {}
      }
      writeFileSync(abs, bytes);
      if (process.platform !== 'win32') {
        try {
          chmodSync(abs, 0o444);
        } catch {}
      }
    } catch {}
  }
  if (skipped.length) {
    mkdirSync(join(dir, '.slides-sync'), { recursive: true });
    writeFileSync(join(dir, '.slides-sync', 'skipped.json'), `${JSON.stringify(skipped, null, 2)}\n`, 'utf8');
  }
  ensureGitignore(dir);
  writeHarnessHooks(dir);
  writeSyncState(dir, { serverUrl, projectId: project.id, slug: project.slug, hashes });
  return { dir, project, downloaded: Object.keys(hashes), skipped };
}

export async function syncProjectCommand(dir = process.cwd(), env = process.env) {
  const root = resolve(dir);
  const state = readSyncState(root);
  const { serverUrl: cfgUrl, token } = readAuthConfig(env);
  const serverUrl = state.serverUrl || cfgUrl;
  if (!serverUrl || !token) throw new Error('run slides login first');
  const local = collectLocalFiles(root);
  const uploaded = [];
  const downloaded = [];
  const nextHashes = { ...(state.hashes || {}) };

  try {
    for (const [rel, bytes] of local.entries()) {
      const h = sha256(bytes);
      if (nextHashes[rel] === h) continue;
      const encoded = rel.split('/').map(encodeURIComponent).join('/');
      await apiFetch(serverUrl, token, `/api/projects/${encodeURIComponent(state.projectId)}/files/${encoded}`, {
        method: 'PUT',
        body: bytes,
      });
      nextHashes[rel] = h;
      uploaded.push(rel);
    }

    const remote = await apiFetch(serverUrl, token, `/api/projects/${encodeURIComponent(state.projectId)}/files`);
    for (const file of remote.files || []) {
      if (uploaded.includes(file.path)) continue;
      const ext = extname(file.path).toLowerCase();
      if (VIDEO_EXTS.has(ext) && file.size > LARGE_MEDIA_BYTES && !local.has(file.path)) continue;
      const encoded = file.path.split('/').map(encodeURIComponent).join('/');
      const bytes = await apiFetch(serverUrl, token, `/api/projects/${encodeURIComponent(state.projectId)}/files/${encoded}?raw=1`);
      const rh = sha256(bytes);
      if (nextHashes[file.path] !== rh) {
        const abs = join(root, file.path);
        mkdirSync(dirname(abs), { recursive: true });
        writeFileSync(abs, bytes);
        nextHashes[file.path] = rh;
        downloaded.push(file.path);
      }
    }
    writeSyncState(root, { ...state, hashes: nextHashes });
    return { offline: false, uploaded, downloaded };
  } catch (e) {
    return { offline: true, error: e instanceof Error ? e.message : String(e), uploaded, downloaded };
  }
}

export async function checkProjectCommand(options = {}, dir = process.cwd(), env = process.env) {
  const root = resolve(dir);
  const state = readSyncState(root);
  const { serverUrl: cfgUrl, token } = readAuthConfig(env);
  const serverUrl = state.serverUrl || cfgUrl;
  if (!serverUrl || !token) throw new Error('run slides login first');
  const synced = await syncProjectCommand(root, env);
  if (synced.offline) throw new Error(`offline: ${synced.error}`);
  const payload = {
    changedOnly: options.all ? false : !(options.slides && options.slides.length),
    ...(options.slides && options.slides.length ? { slides: options.slides } : {}),
    includeImages: true,
  };
  const result = await apiFetch(serverUrl, token, `/api/projects/${encodeURIComponent(state.projectId)}/check`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const outDir = join(root, 'check');
  mkdirSync(outDir, { recursive: true });
  const savedImages = [];
  for (const img of result.images || []) {
    const file = join(outDir, `slide-${String(img.slide).padStart(2, '0')}-${img.mode}.png`);
    writeFileSync(file, Buffer.from(img.base64, 'base64'));
    savedImages.push(file);
  }
  return { ...result, savedImages, uploaded: synced.uploaded };
}

export function parseHookPayload(harness, raw) {
  let data = {};
  try {
    data = JSON.parse(raw || '{}');
  } catch {}
  const event = String(data.hook_event_name || data.event || data.type || '').toLowerCase();
  const toolName = String(data.tool_name || data.tool || '');
  const input = data.tool_input && typeof data.tool_input === 'object' ? data.tool_input : data;
  const file = String(input.file_path || input.path || input.file || '');
  const snippet = String(input.new_string || input.old_string || input.replacement || input.target || '').slice(0, 120);
  const line = Number(input.line || input.start_line || input.StartLine || 0) || undefined;
  const model = String(data.model || process.env.ANTHROPIC_MODEL || process.env.OPENAI_MODEL || process.env.GEMINI_MODEL || (harness === 'claude' ? 'Claude' : harness === 'codex' ? 'Codex' : harness === 'antigravity' ? 'Gemini' : 'Agent'));
  const vendor =
    harness === 'claude' || /claude/i.test(model)
      ? 'anthropic'
      : harness === 'codex' || /gpt|codex|o[134]/i.test(model)
        ? 'openai'
        : harness === 'antigravity' || /gemini/i.test(model)
          ? 'google'
          : 'other';
  const turnDone = event === 'stop' || event === 'turn_complete' || event === 'turn_end';
  const isPost = event.includes('post') || event.includes('after') || turnDone;
  const phase = turnDone ? 'done' : /read|grep|glob/i.test(toolName) ? 'reading' : /edit|write/i.test(toolName) || event.includes('edit') ? 'editing' : 'working';
  const agentId = String(data.session_id || data.conversation_id || `${harness}-${process.ppid}`);
  return { agentId, vendor, model, harness, phase, file, line, snippet, turnDone, isPost };
}

export async function hookCommand(harness, rawStdin, dir = process.cwd(), env = process.env) {
  const root = resolve(dir);
  if (!existsSync(stateFilePath(root))) return { ok: false, skipped: true };
  const state = readSyncState(root);
  const { serverUrl: cfgUrl, token } = readAuthConfig(env);
  const serverUrl = state.serverUrl || cfgUrl;
  if (!serverUrl || !token) return { ok: false, skipped: true };
  const parsed = parseHookPayload(harness, rawStdin);
  if (parsed.isPost) await syncProjectCommand(root, env).catch(() => {});
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1500);
    try {
      return await apiFetch(serverUrl, token, `/api/projects/${encodeURIComponent(state.projectId)}/agent-hook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          agentId: parsed.agentId,
          vendor: parsed.vendor,
          model: parsed.model,
          harness: parsed.harness,
          phase: parsed.phase,
          file: parsed.file,
          line: parsed.line,
          snippet: parsed.snippet,
          turnDone: parsed.turnDone,
          nudge: parsed.isPost,
        }),
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return { ok: false, offline: true };
  }
}

async function readStdinQuick(timeoutMs = 200) {
  if (process.stdin.isTTY) return '';
  return new Promise((done) => {
    const chunks = [];
    const timer = setTimeout(() => done(Buffer.concat(chunks).toString('utf8')), timeoutMs);
    process.stdin.on('data', (c) => chunks.push(c));
    process.stdin.on('end', () => {
      clearTimeout(timer);
      done(Buffer.concat(chunks).toString('utf8'));
    });
    process.stdin.on('error', () => {
      clearTimeout(timer);
      done('');
    });
  });
}

function parseFlags(argv) {
  const flags = {};
  const pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq >= 0) flags[a.slice(2, eq)] = a.slice(eq + 1);
      else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) flags[a.slice(2)] = argv[++i];
      else flags[a.slice(2)] = true;
    } else {
      pos.push(a);
    }
  }
  return { flags, pos };
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const { flags, pos } = parseFlags(rest);
  if (!cmd || cmd === '--help' || cmd === '-h') {
    console.log('Usage: slides <login|list|open|sync|watch|check|hook>');
    return;
  }
  if (cmd === 'login') {
    const res = await loginCommand({ serverUrl: String(flags.server || ''), token: String(flags.token || '') });
    console.log(`Signed in as ${res.user.name} (@${res.user.login}). Saved to ${res.configFile}`);
    return;
  }
  if (cmd === 'list') {
    const projects = await listProjectsCommand();
    for (const p of projects) console.log(`${p.slug}\t${p.id}\t${p.role}\t${p.title}`);
    return;
  }
  if (cmd === 'open') {
    if (!pos[0]) throw new Error('Usage: slides open <project> [dir]');
    const res = await openProjectCommand(pos[0], pos[1]);
    console.log(`Opened ${res.project.title} in ${res.dir} (${res.downloaded.length} files, ${res.skipped.length} large videos skipped)`);
    return;
  }
  if (cmd === 'sync') {
    const res = await syncProjectCommand(pos[0] || process.cwd());
    if (res.offline) console.error(`Offline (${res.error}). Local files kept untouched.`);
    else console.log(`Synced: ${res.uploaded.length} uploaded, ${res.downloaded.length} downloaded`);
    return;
  }
  if (cmd === 'watch') {
    const dir = resolve(pos[0] || process.cwd());
    await syncProjectCommand(dir);
    let timer = null;
    const kick = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void syncProjectCommand(dir), 120);
    };
    const watchers = [dir, join(dir, 'figures'), join(dir, 'media')].filter(existsSync).map((d) => watch(d, kick));
    const poll = setInterval(() => void syncProjectCommand(dir), 5000);
    console.log(`Watching ${dir} for live sync...`);
    process.on('SIGINT', () => {
      clearInterval(poll);
      for (const w of watchers) w.close();
      process.exit(0);
    });
    return;
  }
  if (cmd === 'check') {
    const slides = typeof flags.slides === 'string' ? flags.slides.split(',').map(Number).filter((n) => Number.isInteger(n) && n >= 1) : undefined;
    const res = await checkProjectCommand({ slides, all: flags.all === true }, pos[0] || process.cwd());
    console.log(`Checked slides [${res.slidesChecked.join(', ')}] of ${res.totalSlides} in ${res.durationMs} ms (${res.savedImages.length} PNGs saved to check/)`);
    for (const p of res.problems) console.error(`slide ${p.slide} (${p.kind}): ${p.text}`);
    if (res.problems.length) process.exit(1);
    console.log('no problems');
    return;
  }
  if (cmd === 'hook') {
    const harness = pos[0] || 'agent';
    const stdin = await readStdinQuick();
    await hookCommand(harness, stdin, pos[1] || process.cwd());
    return;
  }
  throw new Error(`unknown command: ${cmd}`);
}

const invoked = process.argv[1] && resolve(process.argv[1]) === resolve(CLI_PATH);
if (invoked) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
