import { copyFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { compactStyles } from './compact-styles.mjs';
import { banner } from './notices.mjs';

const path = (relative) => fileURLToPath(new URL(relative, import.meta.url));
const common = {
  entryPoints: [path('../src/index.ts')],
  bundle: true,
  minify: true,
  target: 'es2022',
  banner: { js: await banner() },
  plugins: [compactStyles],
};

await build({ ...common, format: 'iife', globalName: 'tycho', outfile: path('../dist/tycho.js') });
await build({ ...common, format: 'esm', outfile: path('../dist/tycho.esm.js') });

mkdirSync(path('../../src/pytycho/_static'), { recursive: true });
copyFileSync(path('../dist/tycho.js'), path('../../src/pytycho/_static/tycho.js'));
