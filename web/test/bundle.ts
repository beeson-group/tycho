import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext {
    tychoBundle: string;
  }
}

export default async function bundleOnce(project: TestProject): Promise<() => void> {
  const dir = mkdtempSync(join(tmpdir(), 'tycho-bundle-'));
  await build({
    entryPoints: [join(import.meta.dirname, '../src/index.ts')],
    bundle: true,
    format: 'iife',
    globalName: 'tycho',
    outfile: join(dir, 'tycho.js'),
    logLevel: 'error',
  });
  project.provide('tychoBundle', join(dir, 'tycho.js'));
  return () => rmSync(dir, { recursive: true, force: true });
}
