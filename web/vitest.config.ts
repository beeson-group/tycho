import { readdirSync, readFileSync } from 'node:fs';
import { defineConfig } from 'vitest/config';

const PATH_INTO_THE_OBSERVER = /(\.\.\/\.\.\/|['"`(, ])observer(\/|['"`])/;
const tests = new URL('./test/', import.meta.url);
const readsTheObserver = (name: string) => PATH_INTO_THE_OBSERVER.test(readFileSync(new URL(name, tests), 'utf8'));
const files = readdirSync(tests).filter((name) => name.endsWith('.test.ts'));
const project = (name: string, include: string[]) => ({ extends: true as const, test: { name, include: include.map((file) => `test/${file}`) } });

export default defineConfig({
  test: {
    globalSetup: ['test/bundle.ts'],
    hookTimeout: 30_000,
    maxWorkers: process.env.CI ? undefined : 4,
    projects: [
      project(
        'runtime',
        files.filter((name) => !readsTheObserver(name)),
      ),
      project('observer', files.filter(readsTheObserver)),
    ],
  },
});
