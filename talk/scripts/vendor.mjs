import { buildSync } from 'esbuild';
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const modules = join(root, 'node_modules');
const out = join(root, 'theme', 'vendor');

function copy(from, to) {
  mkdirSync(dirname(join(out, to)), { recursive: true });
  cpSync(join(modules, from), join(out, to), { recursive: true });
}

for (const dir of ['reveal', 'fonts', 'mathjax', 'three', 'tycho']) rmSync(join(out, dir), { recursive: true, force: true });

copy('reveal.js/dist/reveal.css', 'reveal/reveal.css');
copy('reveal.js/dist/reset.css', 'reveal/reset.css');
copy('reveal.js/dist/plugin/notes.js', 'reveal/notes.js');
copy('reveal.js/dist/plugin/highlight.js', 'reveal/highlight.js');
copy('highlight.js/LICENSE', 'reveal/LICENSE-highlight.js');
copy('reveal.js/LICENSE', 'reveal/LICENSE');

const place = '[`past`,`present`,`future`]';
const revealEdits = [
  [
    't=(e,t)=>Array.from(e.querySelectorAll(t)),',
    'slideQuery=(e,t)=>{if(t===`section`)return Array.from(e.getElementsByTagName(t));' +
      'let n=/^\\.slides( |>)section([^\\s>]*)(>section)?$/.exec(t);if(!n)return Array.from(e.querySelectorAll(t));' +
      'let r=e=>Array.from(e?.children??[]).filter(e=>e.localName===`section`),i=r(e.querySelector(`.slides`));' +
      'n[1]===` `&&(i=i.flatMap(e=>[e,...e.getElementsByTagName(`section`)])),n[2]&&(i=i.filter(e=>e.matches(`section`+n[2])));' +
      'return n[3]?i.flatMap(r):i},' +
      `setPlace=(e,t)=>{for(let n of${place})e.classList.contains(n)!==(n===t)&&e.classList.toggle(n)},` +
      'setHidden=e=>{e.getAttribute(`hidden`)===``||e.setAttribute(`hidden`,``),e.getAttribute(`aria-hidden`)===`true`||e.setAttribute(`aria-hidden`,`true`)},' +
      't=slideQuery,',
  ],
  ['v=y;let i=D.wrapper.querySelectorAll(w);', 'v=y;let i=slideQuery(D.wrapper,w);'],
  ['let t=D.wrapper.querySelectorAll(w),n=D.wrapper.querySelectorAll(te),', 'let t=slideQuery(D.wrapper,w),n=slideQuery(D.wrapper,te),'],
  [
    'if(t.classList.remove(`past`),t.classList.remove(`present`),t.classList.remove(`future`),t.setAttribute(`hidden`,``),t.setAttribute(`aria-hidden`,`true`),' +
      't.querySelector(`section`)&&t.classList.add(`stack`),a){t.classList.add(`present`);continue}' +
      'e<n?(t.classList.add(i?`future`:`past`),f.fragments&&xt(t)):e>n?(t.classList.add(i?`past`:`future`),f.fragments&&St(t)):',
    'if(setPlace(t,a?`present`:e===n?``:e<n!==i?`past`:`future`),(a||e!==n)&&setHidden(t),' +
      't.getElementsByTagName(`section`).length&&!t.classList.contains(`stack`)&&t.classList.add(`stack`),a)continue;' +
      'e<n?f.fragments&&xt(t):e>n?f.fragments&&St(t):',
  ],
  [
    'n.classList.remove(`past`,`present`,`future`),r<i.h?n.classList.add(o):r>i.h?n.classList.add(s):(n.classList.add(`present`),a=n),',
    'r<i.h?setPlace(n,o):r>i.h?setPlace(n,s):(setPlace(n,`present`),a=n),',
  ],
  [
    'unload(e){e.style.display=`none`;let n=this.Reveal.getSlideBackground(e);',
    'unload(e){let n=this.Reveal.getSlideBackground(e);if(e.style.display===`none`&&(!n||n.style.display===`none`))return;e.style.display=`none`;',
  ],
  ['function Y(){if(D.wrapper&&!L.isActive()){', 'function Y(){if(D.wrapper&&!L.isActive()&&!f.disableLayout){'],
];
let reveal = readFileSync(join(modules, 'reveal.js/dist/reveal.js'), 'utf8');
for (const [from, to] of revealEdits) {
  if (reveal.split(from).length !== 2) throw new Error(`reveal.js no longer has the code that is edited: ${from.slice(0, 80)}`);
  reveal = reveal.replace(from, () => to);
}
writeFileSync(join(out, 'reveal/reveal.js'), reveal);

const fontsource = '@fontsource/stix-two-text';
const ranges = JSON.parse(readFileSync(join(modules, fontsource, 'unicode.json'), 'utf8'));
const faces = [];
for (const weight of [400, 500]) {
  for (const style of ['normal', 'italic']) {
    const file = `stix-two-text-greek-${weight}-${style}.woff2`;
    copy(`${fontsource}/files/${file}`, `fonts/${file}`);
    faces.push(`@font-face {
  font-family: 'STIX Two Text';
  font-style: ${style};
  font-weight: ${weight};
  font-display: block;
  src: url(./${file}) format('woff2');
  unicode-range: ${ranges.greek};
}
`);
  }
}
writeFileSync(
  join(out, 'fonts', 'stix-two-text.css'),
  `/* The Greek of STIX Two Text, written by scripts/vendor.mjs from ${fontsource}. */\n${faces.join('\n')}`,
);
copy(`${fontsource}/LICENSE`, 'fonts/LICENSE');

copy('mathjax/tex-svg-nofont.js', 'mathjax/tex-svg.js');
copy('mathjax/input/tex/extensions', 'mathjax/input/tex/extensions');
copy('mathjax/LICENSE', 'mathjax/LICENSE');
copy('@mathjax/mathjax-tex-font/svg.js', 'mathjax/mathjax-tex-font/svg.js');
copy('mathjax/LICENSE', 'mathjax/mathjax-tex-font/LICENSE');
copy('@mathjax/mathjax-mhchem-font-extension/svg.js', 'mathjax/mathjax-mhchem-font-extension/svg.js');
copy('mathjax/LICENSE', 'mathjax/mathjax-mhchem-font-extension/LICENSE');

const three = JSON.parse(readFileSync(join(modules, 'three/package.json'), 'utf8')).version;
buildSync({
  stdin: { contents: "export * from 'three';", resolveDir: root, loader: 'js' },
  outfile: join(out, 'three/three.js'),
  bundle: true,
  format: 'iife',
  globalName: 'THREE',
  target: 'es2020',
  minify: true,
  legalComments: 'none',
  banner: { js: `/*! three.js ${three}, https://threejs.org, MIT license, bundled by scripts/vendor.mjs. */` },
  logLevel: 'warning',
});
copy('three/LICENSE', 'three/LICENSE');

copy('@beeson-group/tycho/dist/tycho.js', 'tycho/tycho.js');
for (const file of ['LICENSE', 'NOTICE', 'AUTHORS', 'THIRD_PARTY_NOTICES.md']) copy(`@beeson-group/tycho/${file}`, `tycho/${file}`);

rmSync(join(out, 'pdfjs'), { recursive: true, force: true });
const pdfjs = JSON.parse(readFileSync(join(modules, 'pdfjs-dist/package.json'), 'utf8')).version;
buildSync({
  stdin: {
    contents: `import * as lib from 'pdfjs-dist/legacy/build/pdf.min.mjs';
import { WorkerMessageHandler } from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs';
globalThis.pdfjsWorker = { WorkerMessageHandler };
globalThis.pdfjsLib = lib;`,
    resolveDir: root,
    loader: 'js',
  },
  outfile: join(out, 'pdfjs/pdf.js'),
  bundle: true,
  format: 'iife',
  target: 'es2022',
  minify: true,
  legalComments: 'none',
  banner: { js: `/*! pdf.js ${pdfjs}, https://mozilla.github.io/pdf.js, Apache-2.0 license, bundled by scripts/vendor.mjs. */` },
  logLevel: 'warning',
});
copy('pdfjs-dist/LICENSE', 'pdfjs/LICENSE');

rmSync(join(out, 'codemirror'), { recursive: true, force: true });
const codemirror = JSON.parse(readFileSync(join(modules, '@codemirror/view/package.json'), 'utf8')).version;
buildSync({
  stdin: {
    contents: `import * as commands from '@codemirror/commands';
import * as language from '@codemirror/language';
import * as state from '@codemirror/state';
import * as view from '@codemirror/view';
import * as highlight from '@lezer/highlight';
import { stex } from '@codemirror/legacy-modes/mode/stex';
globalThis.CodeMirror6 = { commands, language, state, view, highlight, stex };`,
    resolveDir: root,
    loader: 'js',
  },
  outfile: join(out, 'codemirror/codemirror.js'),
  bundle: true,
  format: 'iife',
  target: 'es2020',
  minify: true,
  legalComments: 'none',
  banner: { js: `/*! CodeMirror ${codemirror}, https://codemirror.net, MIT license, bundled by scripts/vendor.mjs. */` },
  logLevel: 'warning',
});
copy('@codemirror/view/LICENSE', 'codemirror/LICENSE');
copy('@lezer/highlight/LICENSE', 'codemirror/LICENSE-lezer');

function size(path) {
  const stat = statSync(path);
  if (!stat.isDirectory()) return stat.size;
  return readdirSync(path).reduce((total, name) => total + size(join(path, name)), 0);
}
console.log(`theme/vendor: ${(size(out) / 2 ** 20).toFixed(2)} MiB`);
