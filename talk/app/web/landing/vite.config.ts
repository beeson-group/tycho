import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

const here = dirname(fileURLToPath(import.meta.url));
const talk = resolve(here, '..', '..', '..');
const LOADED = ['index.html', 'tex.js', 'brand', 'figures', 'src/backdrops/broucke-sample.js', 'theme', 'tikz', 'videos'];
const EDITOR = /^theme\/(edit|session|live-show|vendor\/(agent-icons\/|codemirror\/|pdfjs\/|reveal\/notes))/;
const EMBEDDED = [
  [
    '<head>',
    `<head>
<style>.theme-switch { display: none !important; }</style>
<script>
history.replaceState(null, '', location.search === '?theme=light' ? '?theme=light' : '?theme=dark');
Document.prototype.startViewTransition = undefined;
Element.prototype.requestFullscreen = async () => {};
addEventListener('keydown', (ev) => ev.key.toLowerCase() === 'e' && ev.stopPropagation(), true);
</script>`,
  ],
  ['<script src="theme/vendor/reveal/notes.js"></script>', ''],
  ['<body>', '<body class="no-lockup no-logo">'],
  ['data-duration="20"', 'data-duration="3.5"'],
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
  build: {
    outDir: resolve(here, '..', 'dist', 'landing'),
    emptyOutDir: true,
    assetsDir: '',
    target: 'es2022',
  },
});
