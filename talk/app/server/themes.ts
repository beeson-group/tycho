import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream } from 'node:stream/web';
import type { Overlays } from '../../src/edit/http.ts';
import type { ProjectMeta, ProjectSession } from '../../src/edit/project.ts';
import { tokenize } from '../../src/editor/tokens.ts';
import { diff } from '../../src/session/patch.ts';
import { deriveTex } from '../../src/edit/tex.ts';
import type { ServerConfig } from './config.ts';
import { assertSafeProjectPath, writeSafeProjectFileSync } from './files.ts';

export type ResolvedTheme = {
  version: string;
  overlays: Overlays;
};

export type MigrationHit = {
  rule: string;
  count: number;
};

type Edit = { start: number; end: number; text: string; rule: string };

const VERSION = /^[0-9A-Za-z][0-9A-Za-z._+-]{0,63}$/;

const ATTRIBUTES = new Map([
  ['data-scene', 'data-backdrop'],
  ['data-strands', 'data-trajectories'],
  ['data-surface-stage', 'data-surface-state'],
  ['data-surface-marks', 'data-surface-points'],
  ['data-plot-run', 'data-plot-once'],
]);

const SURFACE_STATES = new Map([
  ['flat', 'zero'],
  ['wells', 'gravitational'],
  ['bowl', 'centrifugal'],
  ['sum', 'effective'],
]);

const CLASSES = new Map([
  ['zone', 'figure-box'],
  ['panel', 'text-column'],
  ['lab', 'label'],
  ['veil', 'fill-translucent'],
  ['ghost', 'faint'],
  ['paper', 'white-figure'],
  ['block', 'title-text'],
]);

const PROPERTIES: [RegExp, string, string][] = [
  [/(?<![\w-])--panel(-text|-subtle)?(?![\w-])/g, '--text-column$1', 'custom property --panel to --text-column'],
  [/(?<![\w-])--paper(?![\w-])/g, '--white-figure', 'custom property --paper to --white-figure'],
  [/(?<![\w-])--strand-/g, '--trajectory-', 'custom property --strand- to --trajectory-'],
  [/(?<![\w-])--late(?![\w-])/g, '--delay', 'custom property --late to --delay'],
];

const DECLARED = /[\w-]*\s*:/y;

const PLOT_KEYS = new Map([
  ['draw', 'wipe'],
  ['spread', 'iris'],
]);

const SKIPPED = new Set(['pre', 'code']);

const inside = (root: string, path: string) => path.startsWith(root + sep);

function releaseOf(config: ServerConfig, version: string): { theme: string; brand: string | null } | null {
  if (!VERSION.test(version) || version.includes('..')) return null;
  try {
    const base = realpathSync.native(config.themesDir);
    const real = realpathSync.native(join(config.themesDir, version));
    if (!inside(base, real)) return null;
    const theme = realpathSync.native(join(real, 'theme'));
    if (!inside(real, theme) || !statSync(theme).isDirectory()) return null;
    if (!existsSync(join(real, 'brand'))) return { theme, brand: null };
    const brand = realpathSync.native(join(real, 'brand'));
    return inside(real, brand) && statSync(brand).isDirectory() ? { theme, brand } : null;
  } catch {
    return null;
  }
}

function validVersion(config: ServerConfig, version: string): boolean {
  return version === config.currentThemeVersion || releaseOf(config, version) !== null;
}

function broughtTheme(config: ServerConfig, version: string, dir: string): ResolvedTheme | null {
  if (!VERSION.test(version)) return null;
  const folder = (name: string) => (lstatSync(join(dir, name), { throwIfNoEntry: false })?.isDirectory() ? join(dir, name) : null);
  const theme = folder('theme');
  if (!theme) return null;
  const pin = join(theme, '.version');
  if (!lstatSync(pin, { throwIfNoEntry: false })?.isFile() || readFileSync(pin, 'utf8').trim() !== version) return null;
  return { version, overlays: { theme, brand: folder('brand') ?? join(config.repoRoot, 'brand') } };
}

export function listThemeVersions(config: ServerConfig): string[] {
  const versions = new Set<string>([config.currentThemeVersion]);
  if (existsSync(config.themesDir)) {
    for (const entry of readdirSync(config.themesDir)) if (validVersion(config, entry)) versions.add(entry);
  }
  return [...versions].sort().reverse();
}

export function themeVersionOf(config: ServerConfig, raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const version = raw.trim();
  return validVersion(config, version) ? version : null;
}

export function resolveTheme(config: ServerConfig, pinnedVersion?: string, broughtIn: string | null = null): ResolvedTheme {
  const version = pinnedVersion?.trim() || config.currentThemeVersion;
  if (version !== config.currentThemeVersion) {
    const release = releaseOf(config, version);
    const brought = release || !broughtIn ? null : broughtTheme(config, version, broughtIn);
    if (brought) return brought;
    if (!release) throw new Error(`theme ${version} of this project is not installed on the server`);
    return { version, overlays: { theme: release.theme, brand: release.brand ?? join(config.repoRoot, 'brand') } };
  }
  return {
    version: config.currentThemeVersion,
    overlays: {
      theme: join(config.repoRoot, 'theme'),
      brand: join(config.repoRoot, 'brand'),
    },
  };
}

const DOWNLOAD_MS = 300_000;
const downloads = new Map<string, Promise<void>>();

const ordered = (version: string): string => (version.includes('-') ? version : `${version}-released`);
const isOlder = (a: string, b: string): boolean => ordered(a).localeCompare(ordered(b), 'en', { numeric: true }) < 0;

async function download(config: ServerConfig, version: string): Promise<void> {
  const staging = join(config.themesDir, `.${randomBytes(6).toString('hex')}`);
  try {
    const answer = await fetch(`${config.githubHost}/beeson-group/tycho/releases/download/talk-v${version}/tycho-talk-theme-${version}.tar.gz`, {
      signal: AbortSignal.timeout(DOWNLOAD_MS),
    });
    if (!answer.ok || !answer.body) return;
    await mkdir(staging, { recursive: true });
    const tar = spawn('tar', ['-xzf', '-'], { cwd: staging, stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
    const [ended, sent] = await Promise.allSettled([once(tar, 'close'), pipeline(Readable.fromWeb(answer.body as ReadableStream), tar.stdin)]);
    const unpacked = ended.status === 'fulfilled' && ended.value[0] === 0 && sent.status === 'fulfilled';
    if (unpacked && existsSync(join(staging, 'theme'))) await rename(staging, join(config.themesDir, version));
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

export async function installOlderTheme(config: ServerConfig, version: string): Promise<void> {
  if (!VERSION.test(version) || version.includes('..') || !isOlder(version, config.currentThemeVersion)) return;
  const to = join(config.themesDir, version);
  const running = downloads.get(to) ?? download(config, version).catch(() => {});
  downloads.set(to, running);
  await running;
  downloads.delete(to);
}

const themeListings = new Map<string, Promise<Map<string, string>>>();
const themeFingerprints = new Map<string, Promise<string>>();

export function themeFingerprint(overlays: Overlays): Promise<string> {
  const key = `${overlays.theme}\0${overlays.brand}`;
  const known = themeFingerprints.get(key);
  if (known) return known;
  const computed = (async () => {
    const files = await themeFiles(overlays);
    const hash = createHash('sha256');
    for (const [rel, full] of files) {
      const content = await readFile(full);
      hash.update(`${rel}\0${content.length}\n`).update(content);
    }
    return hash.digest('hex').slice(0, 12);
  })();
  computed.catch(() => themeFingerprints.delete(key));
  themeFingerprints.set(key, computed);
  return computed;
}

export function themeFiles(overlays: Overlays): Promise<Map<string, string>> {
  const key = `${overlays.theme}\0${overlays.brand}`;
  const known = themeListings.get(key);
  if (known) return known;
  const listing = (async () => {
    const out = new Map<string, string>();
    const walk = async (dir: string, rel: string): Promise<void> => {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
        const next = `${rel}/${entry.name}`;
        if (entry.isDirectory()) await walk(join(dir, entry.name), next);
        else if (entry.isFile()) out.set(next, join(dir, entry.name));
      }
    };
    for (const name of ['theme', 'brand'] as const) if (existsSync(overlays[name])) await walk(overlays[name], name);
    return new Map([...out].sort(([a], [b]) => (a < b ? -1 : 1)));
  })();
  listing.catch(() => themeListings.delete(key));
  themeListings.set(key, listing);
  return listing;
}

function codeRuns(css: string): [number, number][] {
  const runs: [number, number][] = [];
  let start = 0;
  let i = 0;
  while (i < css.length) {
    const c = css[i];
    if (c === '"' || c === "'") {
      runs.push([start, i]);
      i++;
      while (i < css.length && css[i] !== c && css[i] !== '\n') i += css[i] === '\\' ? 2 : 1;
      start = ++i;
    } else if (c === '/' && css[i + 1] === '*') {
      runs.push([start, i]);
      const end = css.indexOf('*/', i + 2);
      start = i = end < 0 ? css.length : end + 2;
    } else i++;
  }
  runs.push([start, Math.min(i, css.length)]);
  return runs.filter(([a, b]) => b > a);
}

function renameProperties(css: string, offset: number, edits: Edit[]): void {
  for (const [from, to] of codeRuns(css)) {
    const code = css.slice(from, to);
    for (const [pattern, replacement, rule] of PROPERTIES) {
      for (const m of code.matchAll(pattern)) {
        const at = from + m.index!;
        DECLARED.lastIndex = at + m[0].length;
        if (!DECLARED.test(css) && !/var\(\s*$/.test(css.slice(Math.max(0, at - 16), at))) continue;
        const start = offset + at;
        edits.push({ start, end: start + m[0].length, text: m[0].replace(new RegExp(pattern.source), replacement), rule });
      }
    }
  }
}

function renamePlotKeys(json: string, offset: number, edits: Edit[]): void {
  let i = 0;
  while (i < json.length) {
    if (json[i] !== '"') {
      i++;
      continue;
    }
    let j = i + 1;
    while (j < json.length && json[j] !== '"') j += json[j] === '\\' ? 2 : 1;
    const key = json.slice(i + 1, j);
    let k = j + 1;
    while (k < json.length && /\s/.test(json[k])) k++;
    const renamed = PLOT_KEYS.get(key);
    if (json[k] === ':' && renamed) edits.push({ start: offset + i + 1, end: offset + j, text: renamed, rule: `plot key ${key} to ${renamed}` });
    i = j + 1;
  }
}

export function previewThemeMigration(html: string): { nextHtml: string; hits: MigrationHit[] } {
  const edits: Edit[] = [];
  let skipped = 0;
  let open: { name: string; json: boolean } | null = null;
  const tokens = tokenize(html);
  const plots = new Set<string>();
  for (const token of tokens) {
    if (token.type !== 'start') continue;
    for (const a of token.attrs) if (a.name === 'data-plot' && a.value?.trim()) plots.add(a.value.trim());
  }
  for (const token of tokens) {
    if (token.type === 'end') {
      if (SKIPPED.has(token.name) && skipped > 0) skipped--;
      open = null;
      continue;
    }
    if (token.type === 'text') {
      if (token.raw && open?.name === 'style') renameProperties(html.slice(token.start, token.end), token.start, edits);
      if (token.raw && open?.json) renamePlotKeys(html.slice(token.start, token.end), token.start, edits);
      continue;
    }
    if (token.type !== 'start') continue;
    open = null;
    if (SKIPPED.has(token.name)) {
      if (!token.selfClosing) skipped++;
      continue;
    }
    if (skipped > 0) continue;
    const names = new Set(token.attrs.map((a) => a.name));
    for (const a of token.attrs) {
      const renamed = ATTRIBUTES.get(a.name);
      if (renamed && !names.has(renamed)) edits.push({ start: a.start, end: a.start + a.name.length, text: renamed, rule: `${a.name} to ${renamed}` });
      if (a.value === null) continue;
      const quoted = html[a.end - 1] === '"' || html[a.end - 1] === "'";
      const valueStart = quoted ? a.end - 1 - a.value.length : a.end - a.value.length;
      const value = a.value;
      const state = SURFACE_STATES.get(value.trim());
      if ((a.name === 'data-surface-state' || renamed === 'data-surface-state') && state) {
        edits.push({ start: valueStart, end: valueStart + value.length, text: state, rule: `surface state ${value.trim()} to ${state}` });
      }
      if (a.name === 'class') {
        for (const m of value.matchAll(/[^\s]+/g)) {
          const next = CLASSES.get(m[0]);
          if (next) edits.push({ start: valueStart + m.index!, end: valueStart + m.index! + m[0].length, text: next, rule: `class ${m[0]} to ${next}` });
        }
      }
      if (a.name === 'style') renameProperties(value, valueStart, edits);
    }
    const type = token.attrs.find((a) => a.name === 'type')?.value?.trim().toLowerCase();
    const id = token.attrs.find((a) => a.name === 'id')?.value?.trim();
    open = { name: token.name, json: token.name === 'script' && type === 'application/json' && !!id && plots.has(id) };
  }
  const counts = new Map<string, number>();
  let nextHtml = html;
  for (const e of edits.sort((a, b) => b.start - a.start)) {
    nextHtml = nextHtml.slice(0, e.start) + e.text + nextHtml.slice(e.end);
    counts.set(e.rule, (counts.get(e.rule) ?? 0) + 1);
  }
  return { nextHtml, hits: [...counts].map(([rule, count]) => ({ rule, count })) };
}

export function writeProjectMeta(root: string, meta: ProjectMeta): void {
  writeSafeProjectFileSync(root, 'project.json', JSON.stringify(meta, null, 2) + '\n', { allowMeta: true });
}

const upgrading = new WeakSet<ProjectSession>();

export async function upgradeProjectTheme(
  project: ProjectSession,
  targetVersion: string,
  personId: string,
  commit: (version: string) => Promise<unknown> = async () => {},
): Promise<{ previousVersion: string; themeVersion: string; hits: MigrationHit[]; texUpdated: boolean }> {
  if (upgrading.has(project)) throw new Error('a theme upgrade of this project is already running');
  upgrading.add(project);
  try {
    const currentMeta = project.meta() ?? { kind: 'talk' as const, themeVersion: targetVersion };
    const previousVersion = currentMeta.themeVersion;
    await commit(targetVersion);
    const before = project.authority.text;
    const { nextHtml, hits } = previewThemeMigration(before);
    const beforeVersion = project.history.list().versions[0];
    const named = beforeVersion && !beforeVersion.name ? beforeVersion.id : null;
    const texBefore = readTex(project.root);
    let texUpdated = false;
    try {
      if (named) project.history.name(named, `Before theme upgrade to ${targetVersion}`);
      if (nextHtml !== before) {
        const { answer } = project.authority.enter(diff(before, nextHtml), personId);
        if (!answer.ok) throw new Error(`the deck changed during the theme upgrade: ${answer.reason}`);
      }
      const derived = deriveTex(project.root, project.authority.text);
      if (derived.sources && !derived.unread.length && derived.text) {
        texUpdated = true;
        writeSafeProjectFileSync(project.root, 'tex.js', derived.text);
        project.tex.sourceWritten();
      }
      writeProjectMeta(project.root, { ...currentMeta, themeVersion: targetVersion });
    } catch (e) {
      try {
        if (project.authority.text !== before) project.authority.enter(diff(project.authority.text, before), personId);
        if (named) project.history.name(named, '');
        if (texUpdated) {
          if (texBefore === null) {
            await project.tex.idle();
            rmSync(assertSafeProjectPath(project.root, 'tex.js').full, { force: true });
          } else {
            writeSafeProjectFileSync(project.root, 'tex.js', texBefore);
            project.tex.sourceWritten();
          }
        }
        writeProjectMeta(project.root, currentMeta);
      } finally {
        await commit(previousVersion);
      }
      throw e;
    }
    return { previousVersion, themeVersion: targetVersion, hits, texUpdated };
  } finally {
    upgrading.delete(project);
  }
}

function readTex(root: string): string | null {
  try {
    const { full } = assertSafeProjectPath(root, 'tex.js');
    return lstatSync(full).isFile() ? readFileSync(full, 'utf8') : null;
  } catch {
    return null;
  }
}
