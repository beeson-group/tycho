import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const own = JSON.parse(read('../package.json'));

async function bundled() {
  const { metafile } = await build({
    entryPoints: [fileURLToPath(new URL('../src/index.ts', import.meta.url))],
    bundle: true,
    write: false,
    metafile: true,
    format: 'esm',
    logLevel: 'silent',
  });
  const names = new Set();
  for (const input of Object.keys(metafile.inputs)) {
    const match = input.match(/node_modules\/((?:@[^/]+\/)?[^/]+)\//);
    if (match) names.add(match[1]);
  }
  return [...names].sort().map((name) => {
    const pkg = JSON.parse(read(`../node_modules/${name}/package.json`));
    const repo = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url;
    const source = (repo ?? pkg.homepage ?? '').replace(/^git\+/, '').replace(/\.git$/, '');
    const copyright = read(`../node_modules/${name}/LICENSE`)
      .split('\n')
      .find((line) => /copyright/i.test(line))
      ?.trim()
      .replace(/\(c\)|©/gi, '')
      .replace(/\s+/g, ' ');
    return { name, version: pkg.version, license: pkg.license, source, copyright };
  });
}

export async function banner() {
  const lines = [
    `TyCHO runtime ${own.version}, Apache-2.0, https://github.com/beeson-group/tycho`,
    'This bundle contains:',
    ...(await bundled()).map((p) => `${p.name} ${p.version}, ${p.license}, ${p.copyright}, ${p.source}`),
    'Tycho Math, a modified version of CMU Serif 0.7.0, OFL-1.1, Copyright 2003-2009 Andrey V. Panov, https://ctan.org/pkg/cm-unicode',
    'with a character of CMSY10, OFL-1.1, Copyright 1997, 2009 American Mathematical Society, https://ctan.org/pkg/amsfonts',
    'Scientific colour maps 8.0.1 (acton and batlow), MIT, Copyright 2023 Fabio Crameri, https://doi.org/10.5281/zenodo.1243862',
    'Turbo, Apache-2.0, Copyright 2019 Google LLC, https://gist.github.com/mikhailov-work/ee72ba4191942acecc03fe6da94fc73f',
    'Full license texts: https://github.com/beeson-group/tycho/blob/main/THIRD_PARTY_NOTICES.md',
  ];
  return `/*! ${lines.join('\n * ')} */`;
}

async function check() {
  const notice = read('../../NOTICE');
  const fullTexts = read('../../THIRD_PARTY_NOTICES.md');
  const missing = (await bundled()).filter(({ name, version }) => {
    const label = name === 'three' ? 'three.js' : name;
    return !notice.includes(`${label} ${version}`) || !fullTexts.includes(`## ${label} ${version}`);
  });
  if (missing.length > 0) {
    console.error(`NOTICE or THIRD_PARTY_NOTICES.md is stale for: ${missing.map((p) => `${p.name} ${p.version}`).join(', ')}`);
    process.exit(1);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  if (process.argv.includes('--check')) await check();
  else process.stdout.write(await banner());
}
