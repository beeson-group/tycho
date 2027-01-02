import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';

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
  rsfs: '1afec0c5e9711f652675e38b7cd7e88101c44aa0d0ff317ad6ac06f1d2cc7043',
  siunitx: '4d086f43a39f82d5281ec7bdf45ea1d8e274910a9f46dda44c90424cde020076',
  translations: '92ee72f9a2e074bc53cf343f79524982e032398b4ffd899cfd365f2ffdce0b4d',
  xfrac: '03948d82d5080ec9af1c9745e344d82d344242b8ade37cf730f5686938003efe',
  xstring: '02f71cefc2bc50481f6aac7ef2faf60eeb6656cc19f9dff000e8f559b5635e85',
};
const BUNDLES = ['core', 'latex-core', 'latex-extra', 'latex-doc', 'tex-plain', 'lm-fonts', 'cm-tfm', 'cm-type1', 'ps-fonts'];
const READ = /^(?:tex\/(?:generic|latex)\/|fonts\/(?:enc|tfm|type1|vf)\/|fonts\/map\/ps2pk\.map$|web2c\/(?:latex\.fmt|texmf\.cnf)$)/;
const MAP = 'fonts/map/ps2pk.map';
const MAPS = /^fonts\/map\/dvips\/(fontawesome5|libertine|rsfs)\/\1\.map$/;
const LEFT_OUT = [
  /\/(?:graphdrawing|hyph-utf8|lua)\/|\.(?:lua|png)$|pgfmanual|\/pgfplotsoldpgfsupp_(?!loader|pgfutil-common-lists)/,
  /\/(?:expl3-code\.tex|latex\.ltx|latexrelease\.sty|siunitx-v2\.sty)$|\d{4}-\d\d-\d\d\.sty$|\/(?!article\.)[^/]+\.cls$/,
  /\/(?:cs|l7x|qx|t5|texnansi)-lm\w+\.tfm$|\/(?:\w+-)?lm(?:bo10|dun|ss(?:do|q)|tl|vt)\w*\.(?:pfb|tfm)$/,
  /\/(?:(?:ec|tc)(?!(?:b[ilx]|cc|it|r[bm]|s[cilostx]|t[cit]|ui)\d)|i[cel]|lcm|logo|manfnt)\w*\.(?:pfb|tfm)$/,
  /\/(?:[pu](?:ag|bk|nc)\w+|phv\w+n|uhv\w+(?:8ac|-105))\.(?:pfb|tfm|vf)$/,
];
const MATHRSFS = `\\ProvidesPackage{mathrsfs}
\\DeclareFontFamily{U}{rsfs}{\\skewchar\\font127 }
\\DeclareFontShape{U}{rsfs}{m}{n}{<-6.5>rsfs5<6.5-7.5>rsfs7<7.5->rsfs10}{}
\\DeclareSymbolFont{rsfs}{U}{rsfs}{m}{n}
\\DeclareSymbolFontAlphabet{\\mathscr}{rsfs}
`;
const LATIN_MODERN = {
  rm: ['r', 5, 6, 7, 8, 9, 10, 12, 17],
  sl: ['ro', 8, 9, 10, 12, 17],
  ti: ['ri', 7, 8, 9, 10, 12],
  ui: ['u', 10],
  cc: ['csc', 10],
  sc: ['csco', 10],
  rb: ['b', 10],
  bx: ['bx', 5, 6, 7, 8, 9, 10, 12],
  bi: ['bxi', 10],
  bl: ['bxo', 10],
  ss: ['ss', 8, 9, 10, 12, 17],
  si: ['sso', 8, 9, 10, 12, 17],
  sx: ['ssbx', 10],
  so: ['ssbo', 10],
  tt: ['tt', 8, 9, 10, 12],
  it: ['tti', 10],
  st: ['tto', 10],
  tc: ['tcsc', 10],
};

function outlinesOfEc(tree, map) {
  const lines = new Map(map.split('\n').map((line) => [line.split(' ')[0], line]));
  return [...tree.keys()].flatMap((path) => {
    const [, metric, encoding, cut, size] = /\/((ec|tc)(\w\w)(\d{4}))\.tfm$/.exec(path) ?? [];
    if (!metric) return [];
    const [name, ...designs] = LATIN_MODERN[cut];
    const latin = `${encoding === 'ec' ? 'ec' : 'ts1'}-lm${name}${designs.findLast((design) => design * 100 <= Number(size) + 50) ?? designs[0]}`;
    return lines.get(latin).replace(latin, metric);
  });
}

const FIRST = /^(?:fonts\/(?:enc|map)|web2c)\/|^fonts\/tfm\/(?:\w+-lm|lm|ms[ab]m|ecrm1000)|^tex\/(?:generic|latex)\/(?:ams\w+|base|graphics[\w-]*|l3backend|lm|pgf|pgfplots|tools|xcolor)\//;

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

const CHECKSUM = 'checksum.txt';
function checksumOf(folder) {
  const sum = createHash('sha256').update(readFileSync(fileURLToPath(import.meta.url)));
  for (const path of filesBelow(folder).sort()) if (path !== 'LICENSE' && path !== CHECKSUM) sum.update(`\0${path}\0`).update(readFileSync(join(folder, path)));
  return sum.digest('hex');
}

export async function vendorEngine(root) {
  const to = join(root, 'vendor', 'mp-tikz-wasm');
  const kept = join(to, CHECKSUM);
  if (existsSync(kept) && readFileSync(kept, 'utf8') === checksumOf(to)) return;
  mkdirSync(to, { recursive: true });
  for (const name of readdirSync(to)) if (name !== 'LICENSE') rmSync(join(to, name), { recursive: true, force: true });
  const dir = mkdtempSync(join(tmpdir(), 'tycho-talk-vendor-'));
  try {
    const [release, ...packages] = await Promise.all([ENGINE, ...Object.entries(TEX_PACKAGES).map(([name, sha256]) => ({ urls: TEX_LIVE.map((mirror) => `${mirror}/${name}.tar.xz`), sha256 }))].map((archive) => download(archive, dir)));
    const from = join(release, 'mp-tikz-wasm-0.5.1');
    const tree = new Map();
    for (const folder of [...BUNDLES.map((name) => join(from, 'dist/bundles', name, 'files')), ...packages]) {
      for (const path of filesBelow(folder)) if (READ.test(path) && !LEFT_OUT.some((left) => left.test(path)) && !tree.has(path)) tree.set(path, readFileSync(join(folder, path)));
    }
    const maps = packages.flatMap((folder) => filesBelow(folder).filter((path) => MAPS.test(path)).map((path) => readFileSync(join(folder, path), 'utf8')));
    const map = tree.get(MAP).toString();
    tree.set(MAP, Buffer.from([map, ...maps, ...outlinesOfEc(tree, map)].join('\n')));
    tree.set('tex/latex/mathrsfs/mathrsfs.sty', Buffer.from(MATHRSFS));
    tree.set('web2c/latex.fmt', gunzipSync(tree.get('web2c/latex.fmt')));

    const packOf = (path) => (path.endsWith('.pfb') ? `fonts/${basename(path, '.pfb')}` : path.includes('/libertine/') ? 'libertine' : FIRST.test(path) ? 'tex' : path.startsWith('fonts/') ? 'metrics' : 'packages');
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
    cpSync(join(root, 'theme/vendor/latin-modern/LICENSE'), join(to, 'licenses/GUST-FONT-LICENSE.txt'));
    cpSync(join(root, 'theme/vendor/pdfjs/LICENSE'), join(to, 'licenses/Apache-2.0.txt'));
    writeFileSync(kept, checksumOf(to));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
