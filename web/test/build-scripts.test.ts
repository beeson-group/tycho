import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const web = fileURLToPath(new URL('..', import.meta.url));
const read = (path: string) => readFileSync(`${web}${path}`, 'utf8');

describe('the build does not depend on the shell', () => {
  it('has no npm script with a shell substitution or a quoted -e program', () => {
    const { scripts } = JSON.parse(read('package.json')) as { scripts: Record<string, string> };
    for (const [name, command] of Object.entries(scripts)) {
      expect(command, name).not.toMatch(/\$\(|`|--banner/);
      expect(command, name).not.toMatch(/\bnode -e\b/);
    }
  });

  it('gives esbuild file paths, not the pathname of a URL', () => {
    for (const path of ['scripts/notices.mjs', 'scripts/build.mjs']) {
      expect(read(path), path).not.toMatch(/\.pathname/);
    }
  });

  it('runs the command line of notices.mjs when the script is called through a symlink', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tycho-notices-'));
    try {
      const link = join(dir, 'web');
      symlinkSync(web, link, 'junction');
      const out = execFileSync(process.execPath, [join(link, 'scripts', 'notices.mjs')], { encoding: 'utf8' });
      expect(out).toMatch(/^\/\*! TyCHO runtime /);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30000);

  it('gives the banner as a comment that heads the bundles', async () => {
    const { banner } = (await import('../scripts/notices.mjs')) as { banner: () => Promise<string> };
    const text = await banner();
    expect(text).toMatch(/^\/\*! TyCHO runtime \d+\.\d+\.\d+, Apache-2\.0, /);
    expect(text).toMatch(/\*\/$/);
    expect(text).toContain('three ');
    expect(text).toContain('mp4-muxer ');
  });
});
