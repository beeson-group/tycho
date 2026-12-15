import { readdirSync, readFileSync } from 'node:fs';
import { defineConfig, mergeConfig } from 'vitest/config';
import all from './vitest.config.ts';

export const PATH_INTO_THE_OBSERVER = /(\.\.\/\.\.\/|['"`(, ])observer(\/|['"`])/;
const tests = new URL('./test/', import.meta.url);

export const observerTests = readdirSync(tests)
  .filter((name) => name.endsWith('.test.ts') && PATH_INTO_THE_OBSERVER.test(readFileSync(new URL(name, tests), 'utf8')))
  .map((name) => `test/${name}`);

export default mergeConfig(all, defineConfig({ test: { include: observerTests } }));
