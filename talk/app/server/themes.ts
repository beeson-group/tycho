import { existsSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Overlays } from '../../src/edit/http.ts';
import type { ProjectMeta, ProjectSession } from '../../src/edit/project.ts';
import { diff } from '../../src/session/patch.ts';
import { deriveTex } from '../../src/edit/tex.ts';
import type { ServerConfig } from './config.ts';

export type ResolvedTheme = {
  version: string;
  overlays: Overlays;
};

export type MigrationHit = {
  rule: string;
  count: number;
};

type MigrationRule = {
  name: string;
  pattern: RegExp;
  replace: string | ((match: string, ...args: string[]) => string);
};

const MIGRATIONS: MigrationRule[] = [
  { name: 'data-scene to data-backdrop', pattern: /\bdata-scene=/g, replace: 'data-backdrop=' },
  { name: 'data-strands to data-trajectories', pattern: /\bdata-strands=/g, replace: 'data-trajectories=' },
  { name: 'data-surface-stage to data-surface-state', pattern: /\bdata-surface-stage=/g, replace: 'data-surface-state=' },
  { name: 'data-surface-marks to data-surface-points', pattern: /\bdata-surface-marks=/g, replace: 'data-surface-points=' },
  { name: 'surface state flat to zero', pattern: /\bdata-surface-state="flat"/g, replace: 'data-surface-state="zero"' },
  { name: 'surface state wells to gravitational', pattern: /\bdata-surface-state="wells"/g, replace: 'data-surface-state="gravitational"' },
  { name: 'surface state bowl to centrifugal', pattern: /\bdata-surface-state="bowl"/g, replace: 'data-surface-state="centrifugal"' },
  { name: 'surface state sum to effective', pattern: /\bdata-surface-state="sum"/g, replace: 'data-surface-state="effective"' },
  {
    name: 'legacy theme classes in class attributes',
    pattern: /\bclass="([^"]*)"/g,
    replace: (_m, cls) => {
      const map: Record<string, string> = {
        zone: 'figure-box',
        panel: 'text-column',
        lab: 'label',
        veil: 'fill-translucent',
        ghost: 'faint',
        paper: 'white-figure',
        block: 'title-text',
      };
      const next = cls
        .split(/\s+/)
        .map((token: string) => map[token] ?? token)
        .join(' ');
      return `class="${next}"`;
    },
  },
  { name: 'CSS custom property --panel to --text-column', pattern: /--panel(-text|-subtle)?\b/g, replace: '--text-column$1' },
  { name: 'CSS custom property --paper to --white-figure', pattern: /--paper\b/g, replace: '--white-figure' },
  { name: 'CSS custom property --strand- to --trajectory-', pattern: /--strand-/g, replace: '--trajectory-' },
];

export function listThemeVersions(config: ServerConfig): string[] {
  const versions = new Set<string>([config.currentThemeVersion]);
  if (existsSync(config.themesDir)) {
    for (const entry of readdirSync(config.themesDir)) {
      const dir = join(config.themesDir, entry);
      try {
        if (statSync(dir).isDirectory() && existsSync(join(dir, 'theme'))) versions.add(entry);
      } catch {}
    }
  }
  return [...versions].sort().reverse();
}

export function resolveTheme(config: ServerConfig, pinnedVersion?: string): ResolvedTheme {
  const version = pinnedVersion?.trim() || config.currentThemeVersion;
  if (version !== config.currentThemeVersion) {
    const pinnedTheme = join(config.themesDir, version, 'theme');
    const pinnedBrand = join(config.themesDir, version, 'brand');
    if (existsSync(pinnedTheme)) {
      return {
        version,
        overlays: {
          theme: pinnedTheme,
          brand: existsSync(pinnedBrand) ? pinnedBrand : join(config.repoRoot, 'brand'),
        },
      };
    }
  }
  return {
    version: config.currentThemeVersion,
    overlays: {
      theme: join(config.repoRoot, 'theme'),
      brand: join(config.repoRoot, 'brand'),
    },
  };
}

export function previewThemeMigration(html: string): { nextHtml: string; hits: MigrationHit[] } {
  let nextHtml = html;
  const hits: MigrationHit[] = [];
  for (const rule of MIGRATIONS) {
    let count = 0;
    const updated = nextHtml.replace(rule.pattern, (...args) => {
      const original = args[0];
      const replacement = typeof rule.replace === 'function' ? rule.replace(original, ...args.slice(1)) : original.replace(rule.pattern, rule.replace);
      if (replacement !== original) count += 1;
      return replacement;
    });
    if (count > 0) {
      hits.push({ rule: rule.name, count });
      nextHtml = updated;
    }
  }
  return { nextHtml, hits };
}

export function writeProjectMeta(root: string, meta: ProjectMeta): void {
  writeFileSync(join(root, 'project.json'), JSON.stringify(meta, null, 2) + '\n', 'utf8');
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
    const patches = diff(before, nextHtml);
    project.authority.submit({ client: 'theme-upgrade', seq: Date.now(), base: project.authority.version, patches }, personId);
  }

  let texUpdated = false;
  const derived = deriveTex(project.root, project.authority.text);
  if (derived.sources && !derived.unread.length && derived.text) {
    writeFileSync(join(project.root, 'tex.js'), derived.text, 'utf8');
    project.tex.sourceWritten();
    texUpdated = true;
  }

  writeProjectMeta(project.root, { ...currentMeta, themeVersion: targetVersion });
  return { previousVersion, themeVersion: targetVersion, hits, texUpdated };
}
