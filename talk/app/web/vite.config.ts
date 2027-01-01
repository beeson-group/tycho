import { defineConfig, searchForWorkspaceRoot, type Plugin } from 'vite';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const BRAND = ['favicon-32x32.png', 'favicon-192x192.png', 'apple-touch-icon-180x180.png', 'logo.png', 'lockup-dark.png', 'lockup-light.png'];

const brandIcons = (): Plugin => ({
  name: 'beeson-brand-icons',
  generateBundle() {
    for (const name of BRAND) this.emitFile({ type: 'asset', fileName: `brand/${name}`, source: readFileSync(resolve(here, '..', '..', 'brand', name)) });
  },
});

export default defineConfig({
  root: here,
  publicDir: resolve(here, 'public'),
  plugins: [brandIcons()],
  esbuild: {
    jsx: 'automatic',
  },
  build: {
    outDir: resolve(here, 'dist'),
    emptyOutDir: true,
    target: 'es2020',
    rolldownOptions: { output: { comments: { legal: true } } },
  },
  server: {
    port: 5173,
    fs: { allow: [searchForWorkspaceRoot(here), resolve(here, '..', '..', 'src', 'layout.mjs'), resolve(here, '..', '..', 'src', 'codemirror.ts'), resolve(here, '..', '..', 'src', 'shared-icons.ts'), resolve(here, '..', '..', 'src', 'files'), resolve(here, '..', '..', '..', 'web', 'src', 'runtime', 'icons.ts')] },
    proxy: {
      '/api': 'http://127.0.0.1:8787',
      '/p': 'http://127.0.0.1:8787',
      '/s': 'http://127.0.0.1:8787',
    },
  },
});
