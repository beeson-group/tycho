import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PATH_INTO_THE_SITE, siteTests } from '../vitest.site.config';

describe('the tests of the runtime that are run for a change of site/ alone', () => {
  it('are the test files in which a path into site/ is written, whether the built site is opened or a module of the site is imported', () => {
    expect(siteTests).toContain('test/site-page.test.ts');
    expect(siteTests).toContain('test/solar-objects.test.ts');
    expect(siteTests).toContain('test/periodic-orbit-catalog-page.test.ts');
  });

  it('miss no test that reads the site through a helper, since no helper of the tests has a path into site/', () => {
    const helpers = readdirSync(new URL('.', import.meta.url)).filter((name) => /\.(ts|js|mjs)$/.test(name) && !name.endsWith('.test.ts'));
    expect(helpers.length).toBeGreaterThan(0);
    expect(helpers.filter((name) => PATH_INTO_THE_SITE.test(readFileSync(new URL(name, import.meta.url), 'utf8')))).toEqual([]);
  });

  it('leave out the test files in which no path into site/ is written', () => {
    expect(siteTests).not.toContain('test/fit.test.ts');
    expect(siteTests).not.toContain('test/layout-shift-page.test.ts');
  });
});
