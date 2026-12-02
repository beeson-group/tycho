import { existsSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { join, sep } from 'node:path';
import type { Overlays } from '../../src/edit/http.ts';
import type { ProjectMeta, ProjectSession } from '../../src/edit/project.ts';
import { tokenize } from '../../src/editor/tokens.ts';
import { diff } from '../../src/session/patch.ts';
import { deriveTex } from '../../src/edit/tex.ts';
import type { ServerConfig } from './config.ts';
import { writeSafeProjectFileSync } from './files.ts';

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

const ATTRIBUTES: Record<string, string> = {
  'data-scene': 'data-backdrop',
  'data-strands': 'data-trajectories',
  'data-surface-stage': 'data-surface-state',
  'data-surface-marks': 'data-surface-points',
  'data-plot-run': 'data-plot-once',
};

const SURFACE_STATES: Record<string, string> = { flat: 'zero', wells: 'gravitational', bowl: 'centrifugal', sum: 'effective' };

const CLASSES: Record<string, string> = {
  zone: 'figure-box',
  panel: 'text-column',
  lab: 'label',
  veil: 'fill-translucent',
  ghost: 'faint',
  paper: 'white-figure',
  block: 'title-text',
};

const PROPERTIES: [RegExp, string, string][] = [
  [/--panel(-text|-subtle)?(?![\w-])/g, '--text-column$1', 'custom property --panel to --text-column'],
  [/--paper(?![\w-])/g, '--white-figure', 'custom property --paper to --white-figure'],
  [/--strand-/g, '--trajectory-', 'custom property --strand- to --trajectory-'],
  [/--late(?![\w-])/g, '--delay', 'custom property --late to --delay'],
];

const PLOT_KEYS: Record<string, string> = { draw: 'wipe', spread: 'iris' };

const SKIPPED = new Set(['pre', 'code']);

function validVersion(config: ServerConfig, version: string): boolean {
  if (version === config.currentThemeVersion) return true;
  if (!VERSION.test(version) || version.includes('..')) return false;
  try {
    const base = realpathSync.native(config.themesDir);
    const real = realpathSync.native(join(config.themesDir, version));
    return real.startsWith(base + sep) && statSync(join(real, 'theme')).isDirectory();
  } catch {
    return false;
  }
}

export function listThemeVersions(config: ServerConfig): string[] {
  const versions = new Set<string>([config.currentThemeVersion]);
  if (existsSync(config.themesDir)) {
    for (const entry of readdirSync(config.themesDir)) if (validVersion(config, entry)) versions.add(entry);
  }
  return [...versions].sort().reverse();
}

export function themeVersionOf(config: ServerConfig, raw: unknown): string | null {
  const version = typeof raw === 'string' && raw.trim() ? raw.trim() : config.currentThemeVersion;
  return validVersion(config, version) ? version : null;
}

export function resolveTheme(config: ServerConfig, pinnedVersion?: string): ResolvedTheme {
  const version = pinnedVersion?.trim() || config.currentThemeVersion;
  if (version !== config.currentThemeVersion && validVersion(config, version)) {
    const pinned = realpathSync.native(join(config.themesDir, version));
    const brand = join(pinned, 'brand');
    return { version, overlays: { theme: join(pinned, 'theme'), brand: existsSync(brand) ? brand : join(config.repoRoot, 'brand') } };
  }
  return {
    version: config.currentThemeVersion,
    overlays: {
      theme: join(config.repoRoot, 'theme'),
      brand: join(config.repoRoot, 'brand'),
    },
  };
}

function renameProperties(css: string, offset: number, edits: Edit[]): void {
  for (const [pattern, replacement, rule] of PROPERTIES) {
    for (const m of css.matchAll(pattern)) {
      edits.push({ start: offset + m.index!, end: offset + m.index! + m[0].length, text: m[0].replace(new RegExp(pattern.source), replacement), rule });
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
    if (json[k] === ':' && PLOT_KEYS[key]) edits.push({ start: offset + i + 1, end: offset + j, text: PLOT_KEYS[key], rule: `plot key ${key} to ${PLOT_KEYS[key]}` });
    i = j + 1;
  }
}

export function previewThemeMigration(html: string): { nextHtml: string; hits: MigrationHit[] } {
  const edits: Edit[] = [];
  let skipped = 0;
  let open: { name: string; json: boolean } | null = null;
  for (const token of tokenize(html)) {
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
      const renamed = ATTRIBUTES[a.name];
      if (renamed && !names.has(renamed)) edits.push({ start: a.start, end: a.start + a.name.length, text: renamed, rule: `${a.name} to ${renamed}` });
      if (a.value === null) continue;
      const quoted = html[a.end - 1] === '"' || html[a.end - 1] === "'";
      const valueStart = quoted ? a.end - 1 - a.value.length : a.end - a.value.length;
      const value = a.value;
      if ((a.name === 'data-surface-state' || renamed === 'data-surface-state') && SURFACE_STATES[value.trim()]) {
        edits.push({ start: valueStart, end: valueStart + value.length, text: SURFACE_STATES[value.trim()], rule: `surface state ${value.trim()} to ${SURFACE_STATES[value.trim()]}` });
      }
      if (a.name === 'class') {
        for (const m of value.matchAll(/[^\s]+/g)) {
          const next = CLASSES[m[0]];
          if (next) edits.push({ start: valueStart + m.index!, end: valueStart + m.index! + m[0].length, text: next, rule: `class ${m[0]} to ${next}` });
        }
      }
      if (a.name === 'style') renameProperties(value, valueStart, edits);
    }
    const type = token.attrs.find((a) => a.name === 'type')?.value?.trim().toLowerCase();
    open = { name: token.name, json: token.name === 'script' && type === 'application/json' };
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

export async function upgradeProjectTheme(
  project: ProjectSession,
  targetVersion: string,
  personId: string,
): Promise<{ previousVersion: string; themeVersion: string; hits: MigrationHit[]; texUpdated: boolean }> {
  const currentMeta = project.meta() ?? { kind: 'talk' as const, themeVersion: targetVersion };
  const previousVersion = currentMeta.themeVersion;
  const before = project.authority.text;
  const { nextHtml, hits } = previewThemeMigration(before);

  const beforeVersion = project.history.list().versions[0];
  if (beforeVersion && !beforeVersion.name) {
    project.history.name(beforeVersion.id, `Before theme upgrade to ${targetVersion}`);
  }

  if (nextHtml !== before) {
    const { answer } = project.authority.enter(diff(before, nextHtml), personId);
    if (!answer.ok) throw new Error(`the deck changed during the theme upgrade: ${answer.reason}`);
  }

  let texUpdated = false;
  const derived = deriveTex(project.root, project.authority.text, true);
  if (derived.sources && !derived.unread.length && derived.text) {
    writeSafeProjectFileSync(project.root, 'tex.js', derived.text);
    project.tex.sourceWritten();
    texUpdated = true;
  }

  writeProjectMeta(project.root, { ...currentMeta, themeVersion: targetVersion });
  return { previousVersion, themeVersion: targetVersion, hits, texUpdated };
}
