import { describe, expect, it } from 'vitest';
import { siteTests } from '../vitest.site.config';

describe('the tests of the runtime that are run for a change of site/ alone', () => {
  it('are the test files in which a path into site/ is written, whether the built site is opened or a module of the site is imported', () => {
    expect(siteTests).toContain('test/site-page.test.ts');
    expect(siteTests).toContain('test/solar-objects.test.ts');
    expect(siteTests).toContain('test/periodic-orbit-catalog-page.test.ts');
  });

  it('leave out the test files in which no path into site/ is written', () => {
    expect(siteTests).not.toContain('test/fit.test.ts');
    expect(siteTests).not.toContain('test/layout-shift-page.test.ts');
  });
});
