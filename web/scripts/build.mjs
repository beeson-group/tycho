// Builds the runtime into web/dist/tycho.js (IIFE), web/dist/tycho.esm.js, and src/pytycho/_static/tycho.js,
// each headed by the third-party notices. esbuild is called from JavaScript, so that no npm script depends on the shell.
import { copyFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { banner } from './notices.mjs';

const path = (relative) => fileURLToPath(new URL(relative, import.meta.url));
const common = {
  entryPoints: [path('../src/index.ts')],
  bundle: true,
  minify: true,
  target: 'es2022',
  banner: { js: await banner() },
};

await build({ ...common, format: 'iife', globalName: 'tycho', outfile: path('../dist/tycho.js') });
await build({ ...common, format: 'esm', outfile: path('../dist/tycho.esm.js') });

mkdirSync(path('../../src/pytycho/_static'), { recursive: true });
copyFileSync(path('../dist/tycho.js'), path('../../src/pytycho/_static/tycho.js'));
