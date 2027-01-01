import { buildSync } from 'esbuild';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const modules = join(root, 'node_modules');
const out = join(root, 'theme', 'vendor');

function copy(from, to) {
  mkdirSync(dirname(join(out, to)), { recursive: true });
  cpSync(join(modules, from), join(out, to), { recursive: true });
}

for (const dir of ['reveal', 'fonts', 'mathjax', 'three', 'tycho']) rmSync(join(out, dir), { recursive: true, force: true });

copy('reveal.js/dist/reveal.js', 'reveal/reveal.js');
copy('reveal.js/dist/reveal.css', 'reveal/reveal.css');
copy('reveal.js/dist/reset.css', 'reveal/reset.css');
const SENDER = 'if( window.location.origin !== event.origin &&';
const notes = readFileSync(join(modules, 'reveal.js/dist/plugin/notes.js'), 'utf8').split(SENDER);
if (notes.length !== 2) {
  throw new Error(`the check of the sender is found ${notes.length - 1} times in the notes plugin of reveal.js instead of once. Without it, a page on a slide can write into the speaker view. Change SENDER in scripts/vendor.mjs to the check of the new version.`);
}
writeFileSync(join(out, 'reveal/notes.js'), notes.join(SENDER.replace('if(', 'if( ( event.source !== window.opener && event.source?.parent !== window ) ||')));
copy('reveal.js/dist/plugin/highlight.js', 'reveal/highlight.js');
copy('highlight.js/LICENSE', 'reveal/LICENSE-highlight.js');
copy('reveal.js/LICENSE', 'reveal/LICENSE');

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

const ENGINE = {
  urls: ['https://github.com/jmckalex/mp-tikz-wasm/releases/download/v0.5.1/mp-tikz-wasm-0.5.1.tar.gz'],
  sha256: 'af79f8cab30248a36e0ac88a859a8f733d8eb02443c7f66d75a716fd08cdb077',
};
const TEX_LIVE = [
  'https://ftp.math.utah.edu/pub/tex/historic',
  'https://ftp.tu-chemnitz.de/pub/tug/historic',
  'https://mirrors.tuna.tsinghua.edu.cn/tex-historic-archive',
  'https://texlive.info/historic',
].map((mirror) => `${mirror}/systems/texlive/2025/tlnet-final/archive`);
const TEX_PACKAGES = {
  cancel: 'cafcfd7cd2474146d44c56d14bf075acf59c5745d0cafe09e873c0bb36f79c64',
  fontawesome5: '1af05661507967ed1eb952187fa1bcd59f1d7e23d9aa8e4362bfde27570c1143',
  libertine: 'ac0e5f04203a61a8c119cd3c7268cc4c2d3eb7d6d5f78d16588497bd245ecbc1',
  listingsutf8: '8b87e920a918c7e4a43cf599dea5ca8523154a5f4ac20ed4dbe2d50d6b4f4a2f',
  mweights: '1e8862b120eca1e05de7a85809ca405c1facc7709a8d69b6a0172906b6247738',
  physics: 'f68d3c7af9989d448e87e49525358c7b9ae0c32376e8f3e71be9c73b0bca040f',
  siunitx: '4d086f43a39f82d5281ec7bdf45ea1d8e274910a9f46dda44c90424cde020076',
  translations: '92ee72f9a2e074bc53cf343f79524982e032398b4ffd899cfd365f2ffdce0b4d',
  xfrac: '03948d82d5080ec9af1c9745e344d82d344242b8ade37cf730f5686938003efe',
};
const BUNDLES = ['core', 'latex-core', 'latex-extra', 'latex-doc', 'tex-plain', 'lm-fonts', 'cm-tfm', 'cm-type1', 'ps-fonts'];
const UNUSED = /^(?:bibtex|makeindex|metapost)|^web2c\/(?:etex|plain)\.fmt$|^fonts\/(?:opentype|source)\/|^tex\/(?:context|generic\/hyph-utf8)\/|pgfmanual/;
const MAPS = ['pdftex', 'psfonts', 'ps2pk'].map((name) => `fonts/map/${name}.map`);
const RARE = /^tex\/(?:generic\/(?:babel|circuitikz|chemfig|hyphen|pdftex|soul)|latex\/(?:adjustbox|attachfile|babel|caption|carlisle|chemfig|cleveref|csquotes|enumitem|fancy|fp|fvextra|greek|hyperref|lineno|mathtools|microtype|natbib|spath3|thmtools|titlesec|titling))/;

async function download({ urls, sha256 }, dir) {
  const refused = [];
  for (const url of [...urls, ...urls]) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(180_000) });
      if (!response.ok) throw new Error(`the server answered ${response.status}`);
      const bytes = Buffer.from(await response.arrayBuffer());
      const found = createHash('sha256').update(bytes).digest('hex');
      if (found !== sha256) throw new Error(`the sha256 is ${found} in place of ${sha256}`);
      const folder = mkdtempSync(join(dir, 'archive-'));
      const archive = `${folder}-${basename(url)}`;
      writeFileSync(archive, bytes);
      const out = spawnSync('tar', ['-xf', basename(archive), '-C', basename(folder)], { cwd: dir, encoding: 'utf8' });
      if (out.status !== 0) throw new Error(`tar failed: ${out.error?.message ?? out.stderr.trim()}`);
      return folder;
    } catch (e) {
      refused.push(`  ${url}: ${e.cause?.message ?? e.message}`);
    }
  }
  throw new Error(`vendor: a file of the TikZ engine could not be downloaded:\n${refused.join('\n')}`);
}

function filesBelow(dir, rel = '') {
  return readdirSync(join(dir, rel), { withFileTypes: true }).flatMap((entry) => {
    const path = rel ? `${rel}/${entry.name}` : entry.name;
    return entry.isDirectory() ? filesBelow(dir, path) : entry.isFile() ? [path] : [];
  });
}

async function vendorEngine() {
  const to = join(root, 'vendor', 'mp-tikz-wasm');
  const stamp = createHash('sha256').update(JSON.stringify([ENGINE, TEX_PACKAGES, BUNDLES, String(UNUSED), MAPS, String(RARE), String(vendorEngine)])).digest('hex');
  const stamped = join(to, 'stamp.txt');
  if (existsSync(stamped) && readFileSync(stamped, 'utf8') === stamp) return;
  mkdirSync(to, { recursive: true });
  for (const name of readdirSync(to)) if (name !== 'LICENSE') rmSync(join(to, name), { recursive: true, force: true });
  const dir = mkdtempSync(join(tmpdir(), 'tycho-talk-vendor-'));
  try {
    const [release, ...packages] = await Promise.all([ENGINE, ...Object.entries(TEX_PACKAGES).map(([name, sha256]) => ({ urls: TEX_LIVE.map((mirror) => `${mirror}/${name}.tar.xz`), sha256 }))].map((archive) => download(archive, dir)));
    const from = join(release, 'mp-tikz-wasm-0.5.1');
    const tree = new Map();
    const take = (root, paths) => {
      for (const path of paths) if (!UNUSED.test(path) && !tree.has(path)) tree.set(path, readFileSync(join(root, path)));
    };
    for (const name of BUNDLES) take(join(from, 'dist/bundles', name, 'files'), filesBelow(join(from, 'dist/bundles', name, 'files')));
    for (const folder of packages) take(folder, filesBelow(folder).filter((path) => /^(?:tex|fonts)\//.test(path)));
    const added = [...tree].flatMap(([path, bytes]) => (/^fonts\/map\/dvips\/(?:libertine|fontawesome5)\//.test(path) ? [Buffer.from('\n'), bytes] : []));
    for (const path of MAPS) tree.set(path, Buffer.concat([tree.get(path), ...added]));

    const packOf = (path) => (path.endsWith('.pfb') ? `fonts/${basename(path, '.pfb')}` : path.includes('/libertine/') ? 'libertine' : /^fonts\/(?:tfm|vf)\/(?!.*(?:lm|ms[ab]m|line|ecrm|fontawesome))/.test(path) ? 'metrics' : RARE.test(path) ? 'rare' : 'tex');
    const packs = Map.groupBy([...tree.keys()].sort(), packOf);
    const names = [...packs.keys()].sort();
    const files = {};
    const write = (name, bytes) => {
      mkdirSync(dirname(join(to, name)), { recursive: true });
      writeFileSync(join(to, name), bytes);
      return name;
    };
    const writeHashed = (name, extension, bytes) => write(`${name}.${createHash('sha256').update(bytes).digest('hex').slice(0, 16)}${extension}`, bytes);
    const pressed = (name, bytes) => writeHashed(name, '.gz', gzipSync(bytes, { level: 9 }));
    const packed = [];
    for (const [pack, name] of names.entries()) {
      let at = 0;
      for (const path of packs.get(name)) {
        files[path] = [pack, at, tree.get(path).length];
        at += tree.get(path).length;
      }
      packed.push(pressed(name, Buffer.concat(packs.get(name).map((path) => tree.get(path)))));
    }
    const [tex, dvisvgm] = ['tex', 'dvisvgm'].map((name) => ({
      start: writeHashed(name, '.mjs', readFileSync(join(from, 'dist', `${name}.mjs`))),
      wasm: pressed(`${name}.wasm`, readFileSync(join(from, 'dist', `${name}.wasm`))),
    }));
    pressed('index', JSON.stringify({ names: packed, files, tex, dvisvgm }));
    for (const name of ['GPL-3.0.txt', 'LGPL-3.0.txt', 'OFL-1.1.txt']) write(`licenses/${name}`, readFileSync(join(from, 'licenses', name)));
    write('licenses/LPPL-1.3c.txt', tree.get('tex/latex/base/lppl.tex'));
    cpSync(join(out, 'latin-modern/LICENSE'), join(to, 'licenses/GUST-FONT-LICENSE.txt'));
    writeFileSync(stamped, stamp);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
await vendorEngine();
cpSync(join(out, 'pdfjs/LICENSE'), join(root, 'vendor/mp-tikz-wasm/licenses/Apache-2.0.txt'));

function size(path) {
  const stat = statSync(path);
  if (!stat.isDirectory()) return stat.size;
  return readdirSync(path).reduce((total, name) => total + size(join(path, name)), 0);
}
for (const dir of ['theme/vendor', 'vendor']) console.log(`${dir}: ${(size(join(root, dir)) / 2 ** 20).toFixed(2)} MiB`);
