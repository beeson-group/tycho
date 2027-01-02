import { createRequire } from 'node:module';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import { CONIC, FORMULA, closed } from './source.ts';

const here = dirname(fileURLToPath(import.meta.url));
const talk = resolve(here, '..', '..', '..');
const LOADED = ['index.html', 'tex.js', 'brand', 'figures', 'src/backdrops/broucke-sample.js', 'theme', 'tikz', 'videos'];
const EDITOR = /^theme\/(edit|session|live-show|vendor\/(agent-icons\/|codemirror\/|pdfjs\/|reveal\/notes))/;
const EMBEDDED = [
  [
    '<head>',
    `<head>
<style>.theme-switch { display: none !important; } .reveal .slides, .reveal .slides > section { perspective: none !important; }</style>
<script>
${readFileSync(join(here, 'deck.js'), 'utf8')}</script>`,
  ],
  ['<script src="theme/mathjax-config.js"></script>', ''],
  ['<script src="theme/vendor/mathjax/tex-svg.js"></script>', ''],
  ['<script src="theme/vendor/reveal/reveal.js"></script>', ''],
  ['<script src="theme/vendor/reveal/notes.js"></script>', ''],
  ['<script src="theme/vendor/reveal/highlight.js"></script>', ''],
  ['<script src="theme/vendor/tycho/tycho.js"></script>', ''],
  ['<script src="theme/beeson.js"></script>', ''],
  ['<script>Beeson.start({});</script>', '<script>startDeck();</script>'],
  ['<body>', '<body class="no-lockup no-logo">'],
];

const filesOf = (path: string): string[] =>
  statSync(join(talk, path)).isDirectory()
    ? readdirSync(join(talk, path))
        .filter((name) => !name.startsWith('.'))
        .sort()
        .flatMap((name) => filesOf(`${path}/${name}`))
    : [path];

const embed = (html: string): string =>
  EMBEDDED.reduce((text, [from, to]) => {
    if (text.split(from).length !== 2) throw new Error(`the template deck has ${from} ${text.split(from).length - 1} times`);
    return text.replace(from, to);
  }, html);

const deck = new Map(
  LOADED.flatMap(filesOf)
    .filter((path) => !EDITOR.test(path))
    .map((path) => [path, readFileSync(join(talk, path))]),
);
deck.set('index.html', Buffer.from(embed(deck.get('index.html')!.toString('utf8'))));

async function typeset(): Promise<[string, string][]> {
  const load = createRequire(join(talk, 'package.json')),
    mathjax = await load('mathjax').init({
      loader: { load: ['input/tex', 'output/svg', 'adaptors/liteDOM'], require: load },
      output: { font: 'mathjax-tex', linebreaks: { inline: false } },
      svg: { fontCache: 'local' },
    }),
    pictures = new Map<string, string>();
  for (const text of [CONIC, ...Array.from({ length: FORMULA.length + 1 }, (_, length) => FORMULA.slice(0, length))]) {
    const node = await mathjax.tex2svgPromise(closed(text), { display: true }),
      picture = mathjax.startup.adaptor.innerHTML(node).replace(/MJX-\d+-/g, 'MJX-');
    if (text !== '\\' && !/merror|data-mjx-error|fill="red"/.test(picture)) pictures.set(text, picture);
  }
  if (!pictures.has(CONIC) || !pictures.has(FORMULA)) throw new Error('a formula of the landing page has an error');
  return [...pictures];
}

const template = (): Plugin => ({
  name: 'template-deck',
  generateBundle() {
    for (const [path, source] of deck) this.emitFile({ type: 'asset', fileName: `template/${path}`, source });
  },
});

export default defineConfig({
  root: here,
  base: '/landing/',
  publicDir: false,
  plugins: [template()],
  define: { 'import.meta.env.TYPESET': JSON.stringify(await typeset()) },
  build: {
    outDir: resolve(here, '..', 'dist', 'landing'),
    emptyOutDir: true,
    assetsDir: '',
    target: 'es2022',
  },
});
