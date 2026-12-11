import { readdirSync, readFileSync } from 'node:fs';
import { defineConfig, mergeConfig } from 'vitest/config';
import all from './vitest.config.ts';

export const PATH_INTO_THE_SITE = /(\.\.\/\.\.\/|['"`(, ])site(\/|['"`])/;
const tests = new URL('./test/', import.meta.url);

export const siteTests = readdirSync(tests)
  .filter((name) => name.endsWith('.test.ts') && PATH_INTO_THE_SITE.test(readFileSync(new URL(name, tests), 'utf8')))
  .map((name) => `test/${name}`);

export default mergeConfig(all, defineConfig({ test: { include: siteTests } }));
