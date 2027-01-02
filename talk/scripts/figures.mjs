import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { copyFile, lstat, mkdir, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { blankSpecials, cutPreamble, DVISVGM_ARGS, errorsOf, finishSvg, fitFigure, LATEX_ARGS, LONG_LINES, PREAMBLE, PX_PER_PT, refusedSpecial, SOURCE, sizeOfSvg, STYLE_FILE, WRAPPER, wrapperOf } from '../src/figure-passes.mjs';
import { ROLE_FOLDERS } from '../src/layout.mjs';

export { cutPreamble, finishSvg, PX_PER_PT, wrapperOf };
const STYLES = ['..', '../..'].map((up) => join(dirname(fileURLToPath(import.meta.url)), up, 'styles', STYLE_FILE));
export const STYLE = STYLES.find((path) => existsSync(path)) ?? STYLES[0];
const PASS_TIME = 120_000;
export const CONFINED_PASS_TIME = Number(process.env.TYCHO_TALK_TEX_TIMEOUT_MS) || 30_000;
export const TEX_ENV_KEYS = ['PATH', 'HOME', 'TMPDIR', 'TEMP', 'TMP', 'TEXMFHOME', 'TEXMFVAR', 'TEXMFCONFIG', 'TEXMFDIST', 'TEXMFLOCAL', 'LANG', 'LC_ALL'];
const SANDBOX = '/usr/bin/sandbox-exec';
const SYSTEM_READS = ['/System', '/usr/lib', '/usr/bin', '/bin', '/usr/share/locale', '/usr/share/zoneinfo', '/private/var/db/dyld', '/Library/TeX'];
const DEVICES = ['/dev/null', '/dev/random', '/dev/urandom'];
export const STAGED_MAX = 16 * 1024 * 1024;
const LOCKED_MAX = 16 * STAGED_MAX;
const FIELDS_MAX = 100;
const LISTS_MAX = 64 * 1024;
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
  return { ...kept, openin_any: 'p', openout_any: 'p', shell_escape: 'f', TEXMFOUTPUT: stage, ...LONG_LINES };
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

const VERSION = typeof __VERSION__ === 'string' ? __VERSION__ : JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'package.json'), 'utf8')).version;
const VERSIONS = new Intl.Collator('en', { numeric: true });
const FADINGS = /^ *\\def\\pgfsys@fadingfrombox[\s\S]*?(?=^\\else\r?$)/m;

function unixBytes(text) {
  const bytes = Buffer.from(text);
  let to = bytes.indexOf('\r\n');
  if (to < 0) return bytes;
  for (let from = to; from < bytes.length; from++) if (bytes[from] !== 13 || bytes[from + 1] !== 10) bytes[to++] = bytes[from];
  return bytes.subarray(0, to);
}

export function figureHash({ dir, source, box = {}, inputs, texts = {}, reader = read, styled = true }) {
  const hash = createHash('sha256');
  const add = (label, text) => hash.update(`${label}\0`).update(text === null ? '\u0001' : unixBytes(text)).update('\0');
  const given = (key, file, encoding) => (Object.hasOwn(texts, key) ? texts[key] : file === STYLE ? read(file, encoding) : reader(file, encoding));
  add('source', source);
  if (styled) {
    add('style', given('style', STYLE).replace(FADINGS, ''));
    add('wrapper', wrapperOf());
  }
  add('preamble', given('preamble', join(dir, 'preamble.tex')));
  for (const file of [...(inputs ?? [])].sort()) add(`input ${file}`, given(file, join(dir, file), 'latin1'));
  add('box', `${box.width ?? ''} ${box.height ?? ''}`);
  return hash.digest('hex').slice(0, 16);
}

const figureHashes = (of) => ({ hash: figureHash(of), content: figureHash({ ...of, styled: false }) });

export function rehashed(figure, of) {
  const { hash, content } = figureHashes(of);
  return { ...figure, hash, ...(figure.content && { content }) };
}

export function isCurrent(figure, of) {
  return figure.hash === figureHash(of) || (figure.content && VERSIONS.compare(`${figure.version}~`, `${VERSION}~`) >= 0 && figure.content === figureHash({ ...of, styled: false }));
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

export const sourceTooLarge = (name) => ({ file: null, line: null, message: `${TIKZ}/${name}.tex or preamble.tex is larger than ${STAGED_MAX / 1024 / 1024} MB` });

async function figureFiles(dir, lock) {
  const files = new Map();
  let total = 0;
  const walk = async (rel) => {
    const real = insideOf(dir, rel);
    if (!real) return;
    for (const name of await readdir(real).catch(() => [])) {
      if (name.startsWith('.')) continue;
      const path = `${rel}/${name}`;
      const info = await lstat(join(real, name)).catch(() => null);
      if (!info || info.isSymbolicLink()) continue;
      if (info.isDirectory()) await walk(path);
      else if (info.isFile() && !/\.(js|npy|npz|h5|mat)$/i.test(name)) {
        total += info.size;
        if (lock && total > LOCKED_MAX) throw new StagedTooLarge(`the files of ${TIKZ}/ and ${DATA}/ are larger than ${LOCKED_MAX / 1024 / 1024} MB together, the most that a figure reads while tikz/locked.txt is in the talk`);
        if (!lock && (info.size > STAGED_MAX || total > 4 * STAGED_MAX)) throw new StagedTooLarge(`${path} is larger than ${STAGED_MAX / 1024 / 1024} MB, or the files of ${TIKZ}/ and ${DATA}/ are larger than ${(4 * STAGED_MAX) / 1024 / 1024} MB together, the most that a figure of a project reads`);
        files.set(path, { from: join(real, name), size: info.size });
      }
    }
  };
  for (const folder of [TIKZ, DATA]) await walk(folder);
  for (const name of lock ? list(dir) : []) {
    const info = /^(?!\.|beeson-(?:figure|tikz)).*\.(?:tex|sty|cls|def)$/i.test(name) && lstatSync(join(dir, name), { throwIfNoEntry: false });
    if (info && info.isFile()) files.set(name, { from: join(dir, name), size: info.size });
  }
  return files;
}

async function stageFigures(dir, stage, lock) {
  const copied = new Set();
  for (const folder of [TIKZ, DATA]) mkdirSync(join(stage, folder), { recursive: true });
  for (const [path, { from }] of await figureFiles(dir, lock)) {
    const to = join(stage, lock ? locked(path) : path);
    try {
      await mkdir(dirname(to), { recursive: true });
      await copyFile(from, to, constants.COPYFILE_FICLONE);
      copied.add(path);
    } catch {}
  }
  return copied;
}

export async function compileFigure({ dir, name, source, box = {}, tools = findTools(), signal, isolated = false, locked: guest = false, session = false, engine = null, turn = (work) => work() }) {
  const started = Date.now();
  dir = resolve(dir);
  const lock = !isolated && (guest || texLocked(dir));
  isolated ||= lock;
  const reader = readerOf(dir, isolated);
  source ??= isolated ? reader(join(dir, TIKZ, `${name}.tex`)) : readFileSync(join(dir, TIKZ, `${name}.tex`), 'utf8');
  if (source === null) return { errors: [{ file: `${TIKZ}/${name}.tex`, line: null, message: `${TIKZ}/${name}.tex is not read` }] };
  const absent = ['latex', 'dvisvgm'].find((tool) => !tools[tool]);
  const missing = absent
    ? { errors: [{ file: null, line: null, message: `${absent} is not found` }] }
    : isolated && !lock && !canConfine()
      ? { errors: [{ file: null, line: null, message: UNCONFINED }], unsupported: true }
      : null;
  if (missing && !engine) return missing;
  if (isolated && (Buffer.byteLength(source) > STAGED_MAX || sizeOf(join(dir, 'preamble.tex')) > STAGED_MAX)) return { errors: [sourceTooLarge(name)] };
  const unread = unreadPreamble(dir, lock);
  if (unread) return { errors: [{ file: null, line: null, message: unread }] };
  const preamble = reader(join(dir, 'preamble.tex'));
  const style = readFileSync(STYLE, 'utf8');
  const used = async (inputs = []) => {
    const texts = { style, preamble };
    for (const file of inputs) {
      const text = reader(join(dir, file), 'latin1');
      let changed = true;
      try {
        changed = (await stat(join(dir, file))).mtimeMs >= started;
      } catch {}
      texts[file] = changed ? '\u0002changed during the compile' : text;
    }
    return figureHashes({ dir, source, box, inputs, texts, reader });
  };
  let passes = 0;
  const tooLarge = (what) => ({ errors: [{ file: `${TIKZ}/${name}.tex`, line: null, message: `${what} would be larger than ${STAGED_MAX / 1024 / 1024} MB` }] });
  const compiled = async (out) => (out.errors ? { ...out, hash: (await used(out.inputs)).hash } : finish(out));
  const again = () => compileFigure({ dir, name, source, box, tools, signal, session, engine, turn });
  const reads = `While tikz/locked.txt is in the talk, ${LOCK_READS}`;
  if (engine) {
    let answer = null;
    try {
      const files = await figureFiles(dir, lock || !isolated);
      answer = await engine({ name, source, box, style, preamble: preamble === null ? null : cutPreamble(preamble), lock: lock ? reads : null, files: Object.fromEntries([...files].map(([path, { size }]) => [path, size])) });
    } catch (e) {
      if (!(e instanceof StagedTooLarge)) throw e;
      if (isolated) return { errors: [{ file: null, line: null, message: e.message }] };
    }
    if (signal?.aborted) return { errors: [{ file: null, line: null, message: 'the compile was stopped' }] };
    if (!isolated && texLocked(dir)) return again();
    if (answer && (!answer.incomplete || (missing && answer.errors))) {
      const { incomplete, ...out } = answer;
      return await compiled(out);
    }
    if (missing) return answer ? await compiled({ ...missing, inputs: answer.inputs }) : { ...missing, untried: true };
  }
  const temporary = realOf(mkdtempSync(join(tmpdir(), 'beeson-figure-')));
  let copied = null;
  const env = isolated ? { ...texEnv(process.env, temporary), ...(lock && { MKTEXTFM: '0', MIKTEX_LATEX_MPM_AUTOINSTALL: '0', MIKTEX_DVISVGM_MPM_AUTOINSTALL: '0' }) } : { ...process.env, TEXINPUTS: `${temporary}${delimiter}${process.env.TEXINPUTS ?? ''}`, ...(session ? texEnv({}, temporary) : LONG_LINES) };
  const base = isolated ? temporary : dir;
  const localOf = (path) => {
    const local = relative(base, resolve(base, path));
    return !local || local.startsWith('..') || isAbsolute(local) ? null : local.split('\\').join('/');
  };
  const spawned = isolated ? { cwd: temporary, env, confine: temporary, project: dir, personal: lock, timeout: CONFINED_PASS_TIME } : { cwd: dir, env, ended: () => texLocked(dir) };
  const native = (tool, args) => turn(() => run(tool, args, spawned, signal));
  const bounded = (file, encoding) => (isolated && sizeOf(file) > STAGED_MAX ? false : read(file, encoding));
  const told = (file) => {
    const text = bounded(file, lock ? 'latin1' : 'utf8');
    return lock && text ? unlocked(text) : text;
  };
  const pass = async (mode, fit) => {
    passes += 1;
    const wrapper = (lock ? LOCK_LINE : '') + wrapperOf({ mode, preamble: preamble !== null, ...fit });
    writeFileSync(join(temporary, `${WRAPPER}.tex`), wrapper);
    const out = lock ? mkdtempSync(join(temporary, 'pass-')) : temporary;
    const latex = await native(tools.latex, [...LATEX_ARGS, '-max-print-line=10000', `-output-directory=${out}`, ...(lock ? ['--strict', `-translate-file=${join(temporary, 'lock.tcx')}`, '\\input'] : []), `${WRAPPER}.tex`]);
    if (latex.error) return { errors: [{ file: null, line: null, message: `latex does not run: ${latex.error.message}` }] };
    const fls = told(join(out, `${WRAPPER}.fls`));
    if (fls === false) return tooLarge(`${WRAPPER}.fls`);
    const inputs = new Set();
    for (const [, path] of (fls ?? '').matchAll(/^INPUT (.+)$/gm)) {
      const local = localOf(path.trim());
      if (local && (!copied || copied.has(local))) inputs.add(local);
    }
    if (latex.status !== 0) return { errors: errorsOf(told(join(out, `${WRAPPER}.log`)) || latex.stdout || '', { name, localOf, lock: lock ? reads : null, texts: { [WRAPPER]: wrapper, [SOURCE]: source, [PREAMBLE]: preamble === null ? null : cutPreamble(preamble) } }), inputs: [...inputs].sort() };
    const dvi = lock && bounded(join(out, `${WRAPPER}.dvi`), null);
    if (lock && dvi === false) return tooLarge(`${WRAPPER}.dvi`);
    const refused = dvi ? blankSpecials(dvi) : null;
    if (refused !== null) return { errors: [{ file: `${TIKZ}/${name}.tex`, line: null, message: refusedSpecial(unlocked(refused)) }], inputs: [...inputs].sort() };
    if (dvi) writeFileSync(join(out, `${WRAPPER}.dvi`), dvi);
    const file = join(out, `${WRAPPER}.svg`);
    const svg = await native(tools.dvisvgm, [...DVISVGM_ARGS, ...(lock ? ['--no-mktexmf', '--cache=none'] : []), `--output=${file}`, join(out, `${WRAPPER}.dvi`)]);
    const text = bounded(file);
    if (text === false) return tooLarge(`${TIKZ}/${name}.js`);
    if (svg.error || svg.status !== 0 || text === null) {
      return { errors: [{ file: `${TIKZ}/${name}.tex`, line: null, message: `dvisvgm failed: ${(svg.error?.message ?? svg.stderr ?? '').trim().split(/\r?\n/).pop()}` }] };
    }
    const { width, height } = sizeOfSvg(text);
    if (Number.isNaN(width + height)) return { errors: [{ file: `${TIKZ}/${name}.tex`, line: null, message: 'dvisvgm wrote a figure without a size' }] };
    return { svg: text, width, height, inputs: [...inputs].sort() };
  };
  const compile = async () => {
    writeFileSync(join(temporary, STYLE_FILE), style);
    writeFileSync(join(temporary, `${SOURCE}.tex`), source);
    if (preamble !== null) writeFileSync(join(temporary, `${PREAMBLE}.tex`), cutPreamble(preamble));
    return fitFigure({ source, box, pass });
  };
  async function finish({ light: lightSvg, dark: darkSvg, factor, inputs }) {
    const longer = (text) => text.length + (text.match(/\sid=|=['"]#|url\(#/g)?.length ?? 0) * `tikz-${name}-light-`.length;
    if (isolated && longer(lightSvg) + longer(darkSvg) > STAGED_MAX) return { ...tooLarge(`${TIKZ}/${name}.js`), inputs };
    const light = finishSvg(lightSvg, `tikz-${name}-light-`, factor);
    const figure = {
      ...(await used(inputs)),
      version: VERSION,
      width: light.width,
      height: light.height,
      scale: factor,
      parts: light.parts,
      inputs,
      dark: finishSvg(darkSvg, `tikz-${name}-dark-`, factor).svg,
      light: light.svg,
    };
    const text = figureScript(name, figure);
    if (isolated && Buffer.byteLength(text) > STAGED_MAX) return { ...tooLarge(`${TIKZ}/${name}.js`), inputs };
    return { figure, text, passes, seconds: (Date.now() - started) / 1000 };
  }
  try {
    if (isolated) copied = await stageFigures(dir, temporary, lock);
    if (lock) writeFileSync(join(temporary, 'lock.tcx'), LOCK_TABLE);
    const out = await compile();
    if (!isolated && texLocked(dir)) return await again();
    return await compiled(out);
  } catch (e) {
    if (!(e instanceof StagedTooLarge)) throw e;
    return { errors: [{ file: null, line: null, message: e.message }] };
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

export function writeFigure(dir, name, text) {
  mkdirSync(join(dir, TIKZ), { recursive: true });
  writeFileSync(join(dir, TIKZ, `${name}.js`), text);
}

export function parseFigure(text, name) {
  let at = 0;
  const nextLine = () => {
    const end = text.indexOf('\n', at);
    const line = text.slice(at, end < 0 ? text.length : end);
    at = end < 0 ? text.length : end + 1;
    return line.endsWith('\r') ? line.slice(0, -1) : line;
  };
  if (nextLine() !== `(window.beesonFigures ??= {})[${ascii(name)}] = {`) return null;
  const figure = {};
  let lists = 0;
  for (let fields = 0; fields <= FIELDS_MAX; fields++) {
    const line = nextLine();
    if (line === '};') return text.slice(at).trim() === '' && [figure.inputs ?? []].flat().every((input) => typeof input === 'string') ? figure : null;
    const entry = /^  ("(?:[^"\\]|\\.){0,99}"): (.*),$/.exec(line);
    if (!entry || (!entry[2].startsWith('"') && (lists += entry[2].length) > LISTS_MAX)) return null;
    try {
      figure[JSON.parse(entry[1])] = JSON.parse(entry[2]);
    } catch {
      return null;
    }
  }
  return null;
}

export function readFigure(dir, name, reader = readerOf(dir)) {
  const text = reader(join(dir, TIKZ, `${name}.js`));
  return text === null ? null : parseFigure(text, name);
}

export function figureStatus(deck) {
  return figureStates(dirname(resolve(deck)), readFileSync(deck, 'utf8')).map(({ text, output, ...figure }) => figure);
}

export function figureState(dir, { name, box }, reader = readerOf(dir), output = readFigure(dir, name, reader)) {
  const file = `${TIKZ}/${name}.js`;
  const source = `${TIKZ}/${name}.tex`;
  const text = reader(join(dir, source));
  let state;
  if (text === null) state = 'no source';
  else if (!output) state = reader(join(dir, file)) === null ? 'missing' : 'stale';
  else state = isCurrent(output, { dir, source: text, box, inputs: Array.isArray(output.inputs) ? output.inputs : [], reader }) ? 'current' : 'stale';
  return { name, box, file, source, text, output, state };
}

export function figureStates(dir, html, stateOf) {
  stateOf ??= (figure) => figureState(dir, figure);
  const seen = new Set();
  const figures = [];
  for (const { name, box } of deckFigures(html)) {
    if (!name || !/^[\w-]+$/.test(name)) {
      figures.push({ name: name || null, box, state: 'invalid' });
      continue;
    }
    if (seen.has(name)) continue;
    seen.add(name);
    figures.push(stateOf({ name, box }));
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
