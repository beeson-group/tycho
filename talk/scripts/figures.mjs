import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROLE_FOLDERS } from '../src/layout.mjs';

export const PX_PER_PT = 3.6;
const PT_PER_BP = 72.27 / 72;
const STYLES = ['..', '../..'].map((up) => join(dirname(fileURLToPath(import.meta.url)), up, 'styles', 'beeson-tikz.sty'));
export const STYLE = STYLES.find((path) => existsSync(path)) ?? STYLES[0];
const WRAPPER = 'beeson-figure';
const SOURCE = 'beeson-figure-source';
const PREAMBLE = 'beeson-figure-preamble';
const SLACK = 0.5;
const PASS_TIME = 120_000;
export const CONFINED_PASS_TIME = Number(process.env.TYCHO_TALK_TEX_TIMEOUT_MS) || 30_000;
export const TEX_ENV_KEYS = ['PATH', 'HOME', 'TMPDIR', 'TEMP', 'TMP', 'TEXMFHOME', 'TEXMFVAR', 'TEXMFCONFIG', 'TEXMFDIST', 'TEXMFLOCAL', 'LANG', 'LC_ALL'];
const SANDBOX = '/usr/bin/sandbox-exec';
const SYSTEM_READS = ['/System', '/usr/lib', '/usr/bin', '/bin', '/usr/share/locale', '/usr/share/zoneinfo', '/private/var/db/dyld', '/Library/TeX'];
const DEVICES = ['/dev/null', '/dev/random', '/dev/urandom'];
export const STAGED_MAX = 16 * 1024 * 1024;
const LOCKED_MAX = 16 * STAGED_MAX;
const FORGED = { '\xc0': '\x01', '\xc1': '\x02', '\xe0': '\x03', '\xf0': '\x04', '\xf1': '\x05', '\xf2': '\x06', '\xf3': '\x07', '\xf4': '\x08', '\xf8': '\x0b', '\xfc': '\x0e' };
const LOCK = { '/': '\x7f', '\\': '\x10', ':': '\x11', $: '\x13', '\0': '\x14', ...(process.platform === 'win32' && FORGED) };
const LETTERS = Object.fromEntries(Array.from({ length: 128 }, (_, i) => String.fromCharCode(128 + i)).map((c) => [c, c]));
const LOCK_TABLE = Object.entries({ ...LETTERS, ...LOCK }).map((pair) => pair.map((c) => c.charCodeAt(0)).reverse().join(' ')).join('\n');
const aliasesOf = (name, short = name) => [name, `tex_${short}:D`, `pdftex_${short}:D`];
const REMOVED = [...['filedump', 'mdfivesum', 'filesize', 'filemoddate', 'match', 'primitive'].flatMap((name) => aliasesOf(`pdf${name}`, name)), '__file_size:n', '__file_timestamp:n'];
const named = (names, command) => names.map((name) => `${command}\\csname ${name}\\endcsname`);
export const LOCK_LINE = [
  '\\openin15=./lock.tcx \\ifeof15 \\else\\errmessage{This TeX cannot be locked to the files of the talk}\\fi',
  ...named(REMOVED, '\\expandafter\\def').map((define) => `${define}#1{}`),
  ...named(aliasesOf('openout'), '\\expandafter\\let').map((define) => `${define}\\openin`),
  ...named(aliasesOf('pdfoutput'), '\\expandafter\\countdef').map((define) => `${define}=32767 `),
  '\\nofiles\\makeatletter\\let\\makeindex\\@empty\\let\\makeglossary\\@empty\\long\\def\\IfFileExists@#1{\\openin\\@inputcheck"#1" \\ifeof\\@inputcheck\\ifx\\input@path\\@undefined\\let\\reserved@a\\@secondoftwo\\else\\def\\reserved@a{\\@iffileonpath{#1}}\\fi\\expandafter\\reserved@a\\else\\closein\\@inputcheck\\edef\\@filef@und{"#1" }\\expandafter\\@firstoftwo\\fi}\\makeatother',
].join('');
const locked = (path) => path.replace(/[/\\:$]/g, (c) => LOCK[c]);
const UNLOCK = Object.fromEntries(Object.entries(LOCK).map(([c, code]) => [code, c]));
const unlocked = (text) => Buffer.from(text.replace(/[\x01-\x14\x7f]/g, (code) => UNLOCK[code] ?? code), 'latin1').toString();
const SHOWN_SPECIAL = /^\s*(?:color|background|papersize|html:|dvisvgm:(?!\s*img))/i;
const LINK_SPECIAL = /^\s*(?:!|header=|ps:+\s*SDict\b)/i;
const DVI_SIZES = { 132: 8, 137: 8, 139: 44 };
for (const first of [128, 133, 143, 148, 153, 157, 162, 167, 235]) for (const size of [1, 2, 3, 4]) DVI_SIZES[first + size - 1] = size;
function blankSpecials(dvi) {
  let refused = null;
  for (let at = 15 + dvi[14]; at < dvi.length && dvi[at] !== 248; ) {
    const op = dvi[at++];
    if (op >= 239 && op <= 242) {
      const start = at + op - 238;
      at = start + dvi.readUIntBE(at, op - 238);
      const text = dvi.toString('latin1', start, at);
      if (SHOWN_SPECIAL.test(text)) continue;
      if (!LINK_SPECIAL.test(text)) refused ??= text;
      dvi.fill(' ', start, at);
    } else if (op >= 243 && op <= 246) at += op - 228 + dvi[at + op - 230] + dvi[at + op - 229];
    else at += DVI_SIZES[op] ?? 0;
  }
  return refused;
}
const TIKZ = ROLE_FOLDERS.tikz;
const DATA = ROLE_FOLDERS.table;

const read = (file, encoding = 'utf8') => {
  try {
    return readFileSync(file, encoding);
  } catch {
    return null;
  }
};
const isFile = (file) => {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
};
export const realOf = (path) => {
  try {
    return realpathSync.native(path);
  } catch {
    return null;
  }
};
export const canConfine = () => process.platform === 'darwin' && isFile(SANDBOX);
export const UNCONFINED = 'TikZ figures of a project are compiled only on a host where TeX is confined, with sandbox-exec of macOS';
const isDir = (path) => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};
const encloses = (outer, inner) => inner === outer || inner.startsWith(outer.endsWith(sep) ? outer : outer + sep);
export function insideOf(dir, rel) {
  const base = realOf(dir);
  const real = base && realOf(join(base, rel));
  if (!real || !real.startsWith(base + sep)) return null;
  return relative(base, real).split(sep).some((s) => s.startsWith('.')) ? null : real;
}
export const insideReader = (dir) => (file, encoding = 'utf8') => {
  const rel = relative(dir, file);
  const real = rel && !rel.startsWith('..') && !isAbsolute(rel) ? insideOf(dir, rel) : null;
  return real ? read(real, encoding) : null;
};
const LOCK_FILE = join(ROLE_FOLDERS.tikz, 'locked.txt');
const LOCK_READS = 'LaTeX reads only tikz/, data/, your TeX folders, and the .tex, .sty, .cls, and .def files beside the deck';
export const texLocked = (dir) => existsSync(join(dir, LOCK_FILE));
export function lockTex(dir) {
  mkdirSync(join(dir, ROLE_FOLDERS.tikz), { recursive: true });
  writeFileSync(join(dir, LOCK_FILE), `A guest changed the TeX of this talk. While this file is here, ${LOCK_READS}. Commit this file with the talk. To remove the lock, end the session first, since a guest can change a file after you read it. Then read preamble.tex and the files in tikz/ and data/, and delete this file last.\n`);
}
export const unreadPreamble = (dir, lock = texLocked(dir)) =>
  lock && existsSync(join(dir, 'preamble.tex')) && insideReader(dir)(join(dir, 'preamble.tex')) === null ? 'preamble.tex is not read. While tikz/locked.txt is in the talk, preamble.tex has to be a file of the talk folder' : null;
export const printed = (line) => line.replace(/\p{Cc}/gu, ' ');
export const readerOf = (dir, isolated = false) => (isolated || texLocked(dir) ? insideReader(dir) : read);
const list = (dir) => {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
};

function usualFolders(env) {
  const folders = ['/Library/TeX/texbin', '/usr/texbin', '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin'];
  const tinies = [
    ...(env.HOME ? [join(env.HOME, 'Library', 'TinyTeX', 'bin'), join(env.HOME, '.TinyTeX', 'bin')] : []),
    ...(env.APPDATA ? [join(env.APPDATA, 'TinyTeX', 'bin')] : []),
  ];
  for (const tiny of tinies) {
    folders.push(...list(tiny).map((arch) => join(tiny, arch)));
  }
  for (const root of ['/usr/local/texlive', 'C:\\texlive', join(env.HOME ?? '', 'texlive')]) {
    for (const year of list(root).filter((name) => /^\d{4}$/.test(name)).sort().reverse()) {
      const bin = join(root, year, 'bin');
      folders.push(...list(bin).map((arch) => join(bin, arch)));
    }
  }
  if (env.LOCALAPPDATA) folders.push(join(env.LOCALAPPDATA, 'Programs', 'MiKTeX', 'miktex', 'bin', 'x64'));
  folders.push(join(env.ProgramFiles ?? 'C:\\Program Files', 'MiKTeX', 'miktex', 'bin', 'x64'));
  return folders;
}

export function findTools(env = process.env) {
  const texbin = env.TYCHO_TALK_TEXBIN ?? env.BEESON_TEXBIN;
  const folders = texbin !== undefined ? [texbin] : [...(env.PATH ?? env.Path ?? '').split(delimiter).filter(Boolean), ...usualFolders(env)];
  const extensions = process.platform === 'win32' ? ['.exe', ''] : [''];
  const find = (name) => {
    for (const folder of folders) for (const extension of extensions) if (isFile(join(folder, name + extension))) return join(folder, name + extension);
    return null;
  };
  return { latex: find('latex'), dvisvgm: find('dvisvgm') };
}

export function texEnv(env, stage) {
  const kept = {};
  for (const key of TEX_ENV_KEYS) if (env[key] !== undefined) kept[key] = env[key];
  return { ...kept, openin_any: 'p', openout_any: 'p', shell_escape: 'f', TEXMFOUTPUT: stage, max_print_line: '10000', error_line: '254', half_error_line: '238' };
}

const sbpl = (path) => JSON.stringify(path);

const trees = new Map();
function texTrees(real, personal) {
  const key = `${personal} ${real}`;
  if (trees.has(key)) return trees.get(key);
  const found = [];
  const kpsewhich = join(dirname(real), 'kpsewhich');
  if (isFile(kpsewhich)) {
    const out = spawnSync(kpsewhich, [`-expand-var=$TEXMFROOT\n$TEXMFLOCAL${personal ? '\n$TEXMFHOME\n$TEXMFVAR' : ''}`], { encoding: 'utf8', env: texEnv(process.env, tmpdir()), timeout: 10_000, windowsHide: true });
    for (const line of (out.stdout ?? '').split('\n')) {
      const path = line.trim().replace(/^!!/, '');
      if (isAbsolute(path) && !/[{},;]/.test(path) && isDir(path)) found.push(path);
    }
  }
  if (!found.length) {
    const root = resolve(dirname(real), '..', '..');
    if (isDir(join(root, 'texmf-dist'))) found.push(root);
    if (isDir(join(dirname(root), 'texmf-local'))) found.push(join(dirname(root), 'texmf-local'));
  }
  trees.set(key, found);
  return found;
}

export function sandboxProfile(stage, tools, project = null, personal = false) {
  const both = (path) => [resolve(path), realOf(path)].filter(Boolean);
  const kept = [dirname(stage), process.cwd(), process.env.HOME].filter(Boolean).flatMap(both);
  const data = project ? both(project) : [];
  const safe = (path) => !kept.some((inner) => encloses(path, inner)) && !data.some((dir) => encloses(path, dir) || encloses(dir, path));
  const reads = new Set([...SYSTEM_READS, stage]);
  for (const tool of tools) {
    const real = realOf(tool);
    for (const path of [dirname(tool), ...(real ? [dirname(real), ...texTrees(real, personal)] : [])]) if (safe(path) && safe(realOf(path) ?? path)) reads.add(path);
  }
  const paths = [...reads].flatMap((path) => [...new Set([path, realOf(path) ?? path])]);
  return [
    '(version 1)',
    '(deny default)',
    '(allow process-fork process-exec)',
    '(allow sysctl-read)',
    '(allow mach-lookup)',
    '(allow file-read-metadata)',
    `(allow file-read* (literal "/") ${DEVICES.map((path) => `(literal ${sbpl(path)})`).join(' ')} ${paths.map((path) => `(subpath ${sbpl(path)})`).join(' ')})`,
    `(allow file-write* (subpath ${sbpl(stage)}) (literal "/dev/null"))`,
  ].join('\n');
}

function run(command, args, options, signal) {
  return new Promise((done) => {
    if (signal?.aborted || options.ended?.()) {
      done({ error: new Error('the compile was stopped') });
      return;
    }
    let child;
    try {
      const { confine, project, personal, timeout, ended, ...spawnOptions } = options;
      const sandbox = confine && canConfine() ? [SANDBOX, '-p', sandboxProfile(confine, [command], project, personal)] : [];
      const [file, argv] = confine && process.platform !== 'win32' ? ['/bin/sh', ['-c', `ulimit -v 4194304 2>/dev/null; ulimit -f ${STAGED_MAX / 256} && exec "$@"`, 'sh', ...sandbox, command, ...args]] : [command, args];
      child = spawn(file, argv, { ...spawnOptions, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    } catch (error) {
      done({ error });
      return;
    }
    const out = { stdout: '', stderr: '' };
    for (const key of ['stdout', 'stderr']) {
      child[key].setEncoding('utf8');
      child[key].on('data', (chunk) => (out[key] = (out[key] + chunk).slice(-65536)));
    }
    const limit = options.timeout ?? PASS_TIME;
    const timer = setTimeout(() => {
      out.error = new Error(`it did not end within ${limit / 1000} s${options.personal ? ', the limit while tikz/locked.txt is in the talk' : ''}`);
      child.kill('SIGKILL');
    }, limit);
    const stop = () => {
      out.error ??= new Error('the compile was stopped');
      child.kill('SIGKILL');
    };
    signal?.addEventListener('abort', stop, { once: true });
    const watch = options.ended && setInterval(() => options.ended() && stop(), 20);
    child.once('error', (error) => (out.error ??= error));
    child.once('close', (status) => {
      clearTimeout(timer);
      clearInterval(watch);
      signal?.removeEventListener('abort', stop);
      done({ ...out, status });
    });
  });
}

export const attributes = (tag) => {
  const values = {};
  for (const [, name, double, single, bare] of tag.replace(/^<\w+/, '').matchAll(/([^\s=>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
    values[name.toLowerCase()] = double ?? single ?? bare ?? '';
  }
  return values;
};
const px = (style, key) => {
  const match = new RegExp(`(?:^|;)\\s*${key}\\s*:\\s*([\\d.]+)px`, 'i').exec(style);
  return match ? Number(match[1]) : null;
};

export function withoutCommentsAndScripts(html) {
  const parts = [];
  let at = 0;
  for (let open = html.indexOf('<!--'); open >= 0; open = html.indexOf('<!--', at)) {
    const close = html.indexOf('-->', open + 4);
    if (close < 0) break;
    parts.push(html.slice(at, open));
    at = close + 3;
  }
  parts.push(html.slice(at));
  const text = parts.join('');
  const open = /<script\b/gi;
  const close = /<\/script\s*>/gi;
  parts.length = 0;
  at = 0;
  for (;;) {
    open.lastIndex = at;
    const start = open.exec(text);
    if (!start) break;
    close.lastIndex = start.index + 7;
    const end = close.exec(text);
    if (!end) break;
    parts.push(text.slice(at, start.index));
    at = close.lastIndex;
  }
  parts.push(text.slice(at));
  return parts.join('');
}

export function tagsOf(text, name) {
  const tags = [];
  const open = new RegExp(`<${name}\\b`, 'gi');
  for (let at = 0; at < text.length; ) {
    open.lastIndex = at;
    const start = open.exec(text);
    if (!start) break;
    let i = open.lastIndex;
    while (i < text.length && text[i] !== '>') {
      if (text[i] !== '"' && text[i] !== "'") i++;
      else {
        const quote = text.indexOf(text[i], i + 1);
        if (quote < 0) break;
        i = quote + 1;
      }
    }
    if (text[i] === '>') tags.push(text.slice(start.index, i + 1));
    at = i + 1;
  }
  return tags;
}

export function deckFigures(html) {
  const figures = [];
  for (const tag of tagsOf(withoutCommentsAndScripts(html), 'div')) {
    const values = attributes(tag);
    if (!(values.class ?? '').split(/\s+/).includes('tikz')) continue;
    const style = values.style ?? '';
    figures.push({ name: values['data-figure'] ?? null, box: { width: px(style, 'width'), height: px(style, 'height') } });
  }
  return figures;
}

export function cutPreamble(text) {
  const lines = [];
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    const comment = /(?:^|[^\\])(?:\\\\)*%/.exec(line);
    const end = comment ? comment.index + comment[0].length - 1 : line.length;
    const code = line.slice(0, end);
    const begin = code.indexOf('\\begin{document}');
    if (begin >= 0) {
      lines.push(code.slice(0, begin));
      break;
    }
    lines.push(code.replace(/\\documentclass\s*(?:\[[^[\]]*\]\s*)?\{[^{}]*\}/, '') + line.slice(end));
  }
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  return `${lines.join('\n')}\n`;
}

const pt = (value) => `${+value.toFixed(4)}pt`;

export function wrapperOf({ mode = 'light', preamble = false, width = null, height = null, scale = 1 } = {}) {
  const lines = [
    '\\documentclass[dvisvgm]{article}',
    '\\usepackage[T1]{fontenc}\\usepackage{lmodern}\\usepackage{tikz,pgfplots}\\pgfplotsset{compat=1.18}',
    `\\usepackage[${mode}]{beeson-tikz}`,
  ];
  lines.push('\\usepackage{amsopn,amsthm}');
  if (preamble) lines.push(`\\input{${PREAMBLE}}`);
  lines.push('\\usepackage{amsmath,amssymb,bm}');
  lines.push(
    '\\pagestyle{empty}',
    '\\ifdefined\\figurewidth\\else\\newlength\\figurewidth\\fi\\ifdefined\\figureheight\\else\\newlength\\figureheight\\fi',
    `\\setlength\\figurewidth{${pt(width ?? 240)}}\\setlength\\figureheight{${pt(height ?? 207)}}`,
  );
  const size = [width !== null && 'width=\\figurewidth', height !== null && 'height=\\figureheight'].filter(Boolean);
  if (size.length) lines.push(`\\pgfplotsset{${size.join(', ')}}`);
  if (scale !== 1) lines.push(`\\tikzset{every picture/.append style={scale=${+scale.toFixed(5)}}}`);
  lines.push(`\\begin{document}\\color{ink}\\input{${SOURCE}}\\end{document}`);
  return `${lines.join('\n')}\n`;
}

export function finishSvg(svg, prefix, factor = 1) {
  let text = svg
    .slice(svg.search(/<svg\b/))
    .trim()
    .replace(/(\s)id=(['"])/g, `$1id=$2${prefix}`)
    .replace(/(\shref|\sxlink:href)=(['"])#/g, `$1=$2#${prefix}`)
    .replace(/url\(#/g, `url(#${prefix}`);
  const root = /<svg\b[^>]*>/.exec(text)[0];
  const size = (key) => Math.round(parseFloat(new RegExp(`\\s${key}=['"]([\\d.]+)`).exec(root)[1]) * PT_PER_BP * PX_PER_PT * factor * 100) / 100;
  const width = size('width');
  const height = size('height');
  text = text.replace(root, root.replace(/(\swidth=)(['"])[^'"]*\2/, `$1'${width}'`).replace(/(\sheight=)(['"])[^'"]*\2/, `$1'${height}'`));
  const parts = [...new Set([...text.matchAll(/\sdata-part=['"]([^'"]*)['"]/g)].map((match) => match[1]))];
  return { svg: text, width, height, parts };
}

const axes = (source) => source.replace(/(^|[^\\])%.*$/gm, '$1').match(/\\begin\{(axis|semilogxaxis|semilogyaxis|loglogaxis|polaraxis|ternaryaxis|smithchart)\}/g)?.length ?? 0;

const UNREAD = /not found|can't find|could not (?:read|open|find)/i;
function errorsOf(log, { name, dir, texts, lock }) {
  const located = [...log.matchAll(/^(.*?\.\w+):(\d+): (.*)$/gm)].map(([, path, line, message]) => ({ path, line: Number(line), message })).slice(-20);
  let errors = located.filter((error) => !/^Emergency stop/.test(error.message));
  if (!errors.length) {
    const stop = located.find((error) => /^Emergency stop/.test(error.message));
    errors = [{ path: stop?.path ?? `${WRAPPER}.tex`, line: stop?.line ?? null, message: /^! (.*)$/m.exec(log)?.[1] ?? 'latex failed without an error in its log' }];
  }
  const source = `${TIKZ}/${name}.tex`;
  return errors.map(({ path, line, message: said }) => {
    const message = said.trim().replace(/\.$/, '');
    const base = path.split(/[\\/]/).pop();
    let file;
    if (base === `${SOURCE}.tex`) file = source;
    else if (base === `${PREAMBLE}.tex`) file = 'preamble.tex';
    else if (base === `${WRAPPER}.tex`) {
      file = (texts[WRAPPER].split('\n')[line - 1] ?? '').includes(PREAMBLE) ? 'preamble.tex' : source;
      line = null;
    } else {
      const local = relative(dir, resolve(dir, path));
      file = local.startsWith('..') || isAbsolute(local) ? base : local.split('\\').join('/');
    }
    const missing = /File `([^']+)' not found/.exec(message)?.[1].replace(/\.\w+$/, '');
    const text = { [source]: texts[SOURCE], 'preamble.tex': texts[PREAMBLE] }[file];
    if (line === null && missing && text) {
      const at = text.split('\n').findIndex((code) => code.replace(/(^|[^\\])%[\s\S]*$/, '$1').includes(missing));
      if (at >= 0) line = at + 1;
    }
    return { file, line, message: lock && UNREAD.test(message) ? `${message}. While tikz/locked.txt is in the talk, ${LOCK_READS}` : message };
  });
}

export function figureHash({ dir, source, box = {}, inputs, texts = {}, reader = read }) {
  const hash = createHash('sha256');
  const add = (label, text) => hash.update(`${label}\0${text === null ? '\u0001' : text.replace(/\r\n/g, '\n')}\0`);
  const given = (key, file, encoding) => (Object.hasOwn(texts, key) ? texts[key] : file === STYLE ? read(file, encoding) : reader(file, encoding));
  add('source', source);
  add('style', given('style', STYLE));
  add('wrapper', wrapperOf());
  add('preamble', given('preamble', join(dir, 'preamble.tex')));
  for (const file of [...(inputs ?? [])].sort()) add(`input ${file}`, given(file, join(dir, file), 'latin1'));
  add('box', `${box.width ?? ''} ${box.height ?? ''}`);
  return hash.digest('hex').slice(0, 16);
}

const ascii = (value) => JSON.stringify(value).replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

export function figureScript(name, figure) {
  const lines = [`(window.beesonFigures ??= {})[${ascii(name)}] = {`];
  for (const [key, value] of Object.entries(figure)) lines.push(`  ${ascii(key)}: ${ascii(value)},`);
  lines.push('};');
  return `${lines.join('\n')}\n`;
}

class StagedTooLarge extends Error {}
const sizeOf = (file) => {
  try {
    return statSync(file).size;
  } catch {
    return 0;
  }
};

function stageFigures(dir, stage, lock) {
  const copied = new Set();
  let total = 0;
  const copy = (from, path) => {
    try {
      copyFileSync(from, join(stage, lock ? locked(path) : path), constants.COPYFILE_FICLONE);
      copied.add(path);
    } catch {}
  };
  const walk = (rel) => {
    const real = insideOf(dir, rel);
    if (!real) return;
    for (const name of list(real)) {
      if (name.startsWith('.')) continue;
      const path = `${rel}/${name}`;
      let info;
      try {
        info = lstatSync(join(real, name));
      } catch {
        continue;
      }
      if (info.isSymbolicLink()) continue;
      if (info.isDirectory()) {
        mkdirSync(join(stage, path), { recursive: true });
        walk(path);
      } else if (info.isFile() && !/\.(js|npy|npz|h5|mat)$/i.test(name)) {
        total += info.size;
        if (lock && total > LOCKED_MAX) throw new StagedTooLarge(`the files of ${TIKZ}/ and ${DATA}/ are larger than ${LOCKED_MAX / 1024 / 1024} MB together, the most that a figure reads while tikz/locked.txt is in the talk`);
        if (!lock && (info.size > STAGED_MAX || total > 4 * STAGED_MAX)) throw new StagedTooLarge(`${path} is larger than ${STAGED_MAX / 1024 / 1024} MB, or the files of ${TIKZ}/ and ${DATA}/ are larger than ${(4 * STAGED_MAX) / 1024 / 1024} MB together, the most that a figure of a project reads`);
        copy(join(real, name), path);
      }
    }
  };
  for (const folder of [TIKZ, DATA]) {
    mkdirSync(join(stage, folder), { recursive: true });
    walk(folder);
  }
  for (const name of lock ? list(dir) : []) {
    if (/^(?!\.|beeson-(?:figure|tikz)).*\.(?:tex|sty|cls|def)$/i.test(name) && lstatSync(join(dir, name), { throwIfNoEntry: false })?.isFile()) copy(join(dir, name), name);
  }
  return copied;
}

export async function compileFigure({ dir, name, source, box = {}, tools = findTools(), signal, isolated = false, locked: guest = false, session = false }) {
  const started = Date.now();
  dir = resolve(dir);
  const lock = !isolated && (guest || texLocked(dir));
  isolated ||= lock;
  const reader = readerOf(dir, isolated);
  source ??= isolated ? reader(join(dir, TIKZ, `${name}.tex`)) : readFileSync(join(dir, TIKZ, `${name}.tex`), 'utf8');
  if (source === null) return { errors: [{ file: `${TIKZ}/${name}.tex`, line: null, message: `${TIKZ}/${name}.tex is not read` }] };
  for (const tool of ['latex', 'dvisvgm']) {
    if (!tools[tool]) return { errors: [{ file: null, line: null, message: `${tool} is not found` }] };
  }
  if (isolated && !lock && !canConfine()) return { errors: [{ file: null, line: null, message: UNCONFINED }], unsupported: true };
  if (isolated && (Buffer.byteLength(source) > STAGED_MAX || sizeOf(join(dir, 'preamble.tex')) > STAGED_MAX)) return { errors: [{ file: null, line: null, message: `${TIKZ}/${name}.tex or preamble.tex is larger than ${STAGED_MAX / 1024 / 1024} MB` }] };
  const unread = unreadPreamble(dir, lock);
  if (unread) return { errors: [{ file: null, line: null, message: unread }] };
  const preamble = reader(join(dir, 'preamble.tex'));
  const style = readFileSync(STYLE, 'utf8');
  const used = (inputs = []) => {
    const texts = { style, preamble };
    for (const file of inputs) {
      const text = reader(join(dir, file), 'latin1');
      let changed = true;
      try {
        changed = statSync(join(dir, file)).mtimeMs >= started;
      } catch {}
      texts[file] = changed ? '\u0002changed during the compile' : text;
    }
    return figureHash({ dir, source, box, inputs, texts, reader });
  };
  const temporary = realOf(mkdtempSync(join(tmpdir(), 'beeson-figure-')));
  let copied = null;
  const env = isolated ? { ...texEnv(process.env, temporary), ...(lock && { MKTEXTFM: '0', MIKTEX_LATEX_MPM_AUTOINSTALL: '0', MIKTEX_DVISVGM_MPM_AUTOINSTALL: '0' }) } : { ...process.env, TEXINPUTS: `${temporary}${delimiter}${process.env.TEXINPUTS ?? ''}`, ...(session ? texEnv({}, temporary) : { max_print_line: '10000', error_line: '254', half_error_line: '238' }) };
  const base = isolated ? temporary : dir;
  const spawned = isolated ? { cwd: temporary, env, confine: temporary, project: dir, personal: lock, timeout: CONFINED_PASS_TIME } : { cwd: dir, env, ended: () => texLocked(dir) };
  let passes = 0;
  const bounded = (file, encoding) => (isolated && sizeOf(file) > STAGED_MAX ? false : read(file, encoding));
  const told = (file) => {
    const text = bounded(file, lock ? 'latin1' : 'utf8');
    return lock && text ? unlocked(text) : text;
  };
  const tooLarge = (what) => ({ errors: [{ file: `${TIKZ}/${name}.tex`, line: null, message: `${what} would be larger than ${STAGED_MAX / 1024 / 1024} MB` }] });
  const pass = async (mode, fit) => {
    passes += 1;
    const wrapper = (lock ? LOCK_LINE : '') + wrapperOf({ mode, preamble: preamble !== null, ...fit });
    writeFileSync(join(temporary, `${WRAPPER}.tex`), wrapper);
    const out = lock ? mkdtempSync(join(temporary, 'pass-')) : temporary;
    const latex = await run(tools.latex, ['-interaction=nonstopmode', '-halt-on-error', '-no-shell-escape', '-file-line-error', '-max-print-line=10000', '-recorder', `-output-directory=${out}`, ...(lock ? ['--strict', `-translate-file=${join(temporary, 'lock.tcx')}`, '\\input'] : []), `${WRAPPER}.tex`], spawned, signal);
    if (latex.error) return { errors: [{ file: null, line: null, message: `latex does not run: ${latex.error.message}` }] };
    const fls = told(join(out, `${WRAPPER}.fls`));
    if (fls === false) return tooLarge(`${WRAPPER}.fls`);
    const inputs = new Set();
    for (const [, path] of (fls ?? '').matchAll(/^INPUT (.+)$/gm)) {
      const local = relative(base, resolve(base, path.trim()));
      if (!local || local.startsWith('..') || isAbsolute(local)) continue;
      const named = local.split('\\').join('/');
      if (!copied || copied.has(named)) inputs.add(named);
    }
    if (latex.status !== 0) return { errors: errorsOf(told(join(out, `${WRAPPER}.log`)) || latex.stdout || '', { name, dir: base, lock, texts: { [WRAPPER]: wrapper, [SOURCE]: source, [PREAMBLE]: preamble === null ? null : cutPreamble(preamble) } }), inputs: [...inputs].sort() };
    const dvi = lock && bounded(join(out, `${WRAPPER}.dvi`), null);
    if (lock && dvi === false) return tooLarge(`${WRAPPER}.dvi`);
    const refused = dvi ? blankSpecials(dvi) : null;
    if (refused !== null) return { errors: [{ file: `${TIKZ}/${name}.tex`, line: null, message: `\\special{${unlocked(refused).trim().slice(0, 80)}} is not allowed while tikz/locked.txt is in the talk` }], inputs: [...inputs].sort() };
    if (dvi) writeFileSync(join(out, `${WRAPPER}.dvi`), dvi);
    const file = join(out, `${WRAPPER}.svg`);
    const svg = await run(tools.dvisvgm, ['--no-fonts', ...(lock ? ['--no-mktexmf', '--cache=none'] : []), '--precision=2', `--output=${file}`, join(out, `${WRAPPER}.dvi`)], spawned, signal);
    const text = bounded(file);
    if (text === false) return tooLarge(`${TIKZ}/${name}.js`);
    if (svg.error || svg.status !== 0 || text === null) {
      return { errors: [{ file: `${TIKZ}/${name}.tex`, line: null, message: `dvisvgm failed: ${(svg.error?.message ?? svg.stderr ?? '').trim().split(/\r?\n/).pop()}` }] };
    }
    const root = /<svg\b[^>]*>/.exec(text)?.[0];
    const size = (key) => parseFloat(new RegExp(`\\s${key}=['"]([\\d.]+)`).exec(root)?.[1]) * PT_PER_BP;
    if (Number.isNaN(size('width') + size('height'))) return { errors: [{ file: `${TIKZ}/${name}.tex`, line: null, message: 'dvisvgm wrote a figure without a size' }] };
    return { svg: text, width: size('width'), height: size('height'), inputs: [...inputs].sort() };
  };
  const compile = async () => {
    writeFileSync(join(temporary, 'beeson-tikz.sty'), style);
    writeFileSync(join(temporary, `${SOURCE}.tex`), source);
    if (preamble !== null) writeFileSync(join(temporary, `${PREAMBLE}.tex`), cutPreamble(preamble));
    const target = { width: box.width != null ? box.width / PX_PER_PT : null, height: box.height != null ? box.height / PX_PER_PT : null };
    const boxed = target.width !== null || target.height !== null;
    let fit = {};
    let out;
    if (boxed && axes(source) === 1) {
      fit = { ...target };
      out = await pass('light', fit);
      if (out.errors) return out;
      if (['width', 'height'].some((key) => target[key] !== null && Math.abs(out[key] - target[key]) * PX_PER_PT > SLACK)) {
        for (const key of ['width', 'height']) if (target[key] !== null) fit[key] = Math.max(10, fit[key] - (out[key] - target[key]));
        out = await pass('light', fit);
      }
    } else {
      out = await pass('light', fit);
      if (boxed && !out.errors) {
        const first = out;
        const keys = ['width', 'height'].filter((key) => target[key] !== null && first[key] > 0);
        const gaps = (out) => keys.map((key) => (target[key] - out[key]) * PX_PER_PT);
        const missed = (out) => Math.min(...gaps(out).map(Math.abs)) > SLACK || Math.min(...gaps(out)) < -SLACK;
        const scale = keys.length ? Math.min(...keys.map((key) => target[key] / first[key])) : 1;
        if (Math.abs(scale - 1) > 1e-3) {
          fit = { scale };
          out = await pass('light', fit);
          if (!out.errors && missed(out)) {
            const scales = keys
              .map((key) => {
                const b = (out[key] - first[key]) / (scale - 1);
                return b > 0 ? 1 + (target[key] - first[key]) / b : scale * (target[key] / out[key]);
              });
            const corrected = Math.max(0.01, Math.min(...scales));
            if (Math.abs(corrected - scale) > 1e-4) {
              fit = { scale: corrected };
              out = await pass('light', fit);
            }
          }
        }
      }
    }
    if (out.errors) return out;
    const shrink = ['width', 'height'].filter((key) => target[key] !== null && (out[key] - target[key]) * PX_PER_PT > SLACK).map((key) => target[key] / out[key]);
    const factor = shrink.length ? Math.floor(Math.min(...shrink) * 1e4) / 1e4 : 1;
    const dark = await pass('dark', fit);
    if (dark.errors) return dark;
    const longer = (text) => text.length + (text.match(/\sid=|=['"]#|url\(#/g)?.length ?? 0) * `tikz-${name}-light-`.length;
    if (isolated && longer(out.svg) + longer(dark.svg) > STAGED_MAX) return { ...tooLarge(`${TIKZ}/${name}.js`), inputs: out.inputs };
    const light = finishSvg(out.svg, `tikz-${name}-light-`, factor);
    const figure = {
      hash: used(out.inputs),
      width: light.width,
      height: light.height,
      scale: factor,
      parts: light.parts,
      inputs: out.inputs,
      dark: finishSvg(dark.svg, `tikz-${name}-dark-`, factor).svg,
      light: light.svg,
    };
    const text = figureScript(name, figure);
    if (isolated && Buffer.byteLength(text) > STAGED_MAX) return { ...tooLarge(`${TIKZ}/${name}.js`), inputs: out.inputs };
    return { figure, text, passes, seconds: (Date.now() - started) / 1000 };
  };
  try {
    if (isolated) copied = stageFigures(dir, temporary, lock);
    if (lock) writeFileSync(join(temporary, 'lock.tcx'), LOCK_TABLE);
    const out = await compile();
    if (!isolated && texLocked(dir)) return await compileFigure({ dir, name, source, box, tools, signal, session });
    return out.errors ? { ...out, hash: used(out.inputs) } : out;
  } catch (e) {
    if (!(e instanceof StagedTooLarge)) throw e;
    return { errors: [{ file: null, line: null, message: e.message }] };
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

export function writeFigure(dir, name, text) {
  mkdirSync(join(dir, TIKZ), { recursive: true });
  writeFileSync(join(dir, TIKZ, `${name}.js`), text);
}

export function parseFigure(text, name) {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  if (lines[0] !== `(window.beesonFigures ??= {})[${ascii(name)}] = {`) return null;
  const figure = {};
  let i = 1;
  for (; i < lines.length && lines[i] !== '};'; i++) {
    const entry = /^  ("(?:[^"\\]|\\.)*"): (.*),$/.exec(lines[i]);
    if (!entry) return null;
    try {
      figure[JSON.parse(entry[1])] = JSON.parse(entry[2]);
    } catch {
      return null;
    }
  }
  return i < lines.length && lines.slice(i + 1).every((line) => line.trim() === '') ? figure : null;
}

export function readFigure(dir, name, reader = readerOf(dir)) {
  const text = reader(join(dir, TIKZ, `${name}.js`));
  return text === null ? null : parseFigure(text, name);
}

export function figureStatus(deck) {
  return figureStates(dirname(resolve(deck)), readFileSync(deck, 'utf8')).map(({ text, output, ...figure }) => figure);
}

export function figureStates(dir, html, output = (name) => readFigure(dir, name), reader = readerOf(dir)) {
  const seen = new Set();
  const figures = [];
  for (const { name, box } of deckFigures(html)) {
    if (!name || !/^[\w-]+$/.test(name)) {
      figures.push({ name: name || null, box, state: 'invalid' });
      continue;
    }
    if (seen.has(name)) continue;
    seen.add(name);
    const entry = { name, box, file: `${TIKZ}/${name}.js`, source: `${TIKZ}/${name}.tex` };
    const source = reader(join(dir, entry.source));
    const figure = output(name);
    Object.assign(entry, { text: source, output: figure });
    if (source === null) entry.state = 'no source';
    else if (!figure) entry.state = reader(join(dir, entry.file)) === null ? 'missing' : 'stale';
    else entry.state = figure.hash === figureHash({ dir, source, box, inputs: Array.isArray(figure.inputs) ? figure.inputs : [], reader }) ? 'current' : 'stale';
    figures.push(entry);
  }
  return figures;
}

const problem = (figure, deck) =>
  ({
    stale: `${figure.file} is stale, run npm run tex`,
    missing: `${figure.file} is missing, run npm run tex`,
    'no source': `${figure.source} is not found, for the TikZ figure ${figure.name} of ${basename(deck)}`,
    invalid: `${basename(deck)}: a TikZ figure without a name in data-figure, or with a name other than letters, digits, - and _`,
  })[figure.state];

export function figureProblems(deck) {
  return figureStatus(deck)
    .filter((figure) => figure.state !== 'current')
    .map((figure) => problem(figure, deck));
}

export async function compileFigures(deck, { log = console.log, tools = findTools() } = {}) {
  const dir = dirname(resolve(deck));
  let current = true;
  for (const figure of figureStatus(deck)) {
    if (figure.state === 'current') {
      log(`${figure.file}: up to date`);
      continue;
    }
    if (figure.state === 'no source' || figure.state === 'invalid') {
      log(problem(figure, deck));
      current = false;
      continue;
    }
    const absent = ['latex', 'dvisvgm'].find((tool) => !tools[tool]);
    if (absent) {
      log(`${figure.file}: not compiled, since ${absent} is not found. install TeX Live, or put latex and dvisvgm on the PATH`);
      current = false;
      continue;
    }
    const compiled = await compileFigure({ dir, name: figure.name, box: figure.box, tools });
    if (compiled.errors) {
      for (const error of compiled.errors) log(`${error.file ?? figure.source}${error.line === null ? '' : `:${error.line}`}: ${error.message}`);
      log(`${figure.file}: not compiled${figure.state === 'stale' ? ', the last good output is kept' : ''}`);
      current = false;
      continue;
    }
    writeFigure(dir, figure.name, compiled.text);
    const { width, height, scale } = compiled.figure;
    const smaller = scale < 1 ? `, shown at ${scale} of its size, since it does not fit its box` : '';
    log(`${figure.file}: compiled in ${compiled.seconds.toFixed(1)} s, ${Math.round(width)} by ${Math.round(height)} px${smaller}`);
  }
  if (!current) process.exitCode = 1;
  return current;
}
