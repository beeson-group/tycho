import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestProject } from 'vitest/node';
import { compactStyles } from '../scripts/compact-styles.mjs';

declare module 'vitest' {
  export interface ProvidedContext {
    tychoBundle: string;
  }
}

export default async function bundleEachRun(project: TestProject): Promise<() => void> {
  const dir = mkdtempSync(join(tmpdir(), 'tycho-bundle-'));
  const removeDir = () => rmSync(dir, { recursive: true, force: true });
  const bundle = join(dir, 'tycho.js');
  const rebuild = () =>
    build({
      entryPoints: [join(import.meta.dirname, '../src/index.ts')],
      bundle: true,
      format: 'iife',
      globalName: 'tycho',
      outfile: bundle,
      logLevel: 'error',
      plugins: [compactStyles],
    });
  try {
    await rebuild();
  } catch (error) {
    removeDir();
    throw error;
  }
  project.provide('tychoBundle', bundle);
  project.onTestsRerun(async () => {
    await rebuild();
  });
  return removeDir;
}
