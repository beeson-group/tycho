import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { ENGINE_FOLDER } from '../src/layout.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const out = resolve(process.argv[2] ?? join(root, 'dist'));
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const MTIME = 0;
const GZIP_OS_BYTE = 9;
const GZIP_OS_UNIX = 3;
const COMMANDS = ['check', 'export-pdf', 'export-pptx', 'tex'];
const RELATIVE_IMPORT = /^\s*(?:import|export)\s+(?!type\b)(?:[^'"]*?\sfrom\s+)?'(\.[^']+)'|\bimport\(\s*'(\.[^']+)'\s*\)/gm;
const SOURCES = /\bsources\(\[([^\]]*)\]\)/g;

function fail(message) {
  console.error(`bundle: ${message}`);
  process.exit(1);
}

for (const built of ['theme/beeson.js', 'theme/vendor'])
  if (!existsSync(join(root, built))) fail(`${built} is missing. Run npm run vendor and npm run build first.`);

const files = new Map();
function add(dir, rel) {
  for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const path = `${rel}/${entry.name}`;
    if (path === ENGINE_FOLDER) continue;
    if (entry.isDirectory()) add(`${dir}/${entry.name}`, path);
    else if (entry.isFile()) files.set(path, `${dir}/${entry.name}`);
    else fail(`${dir}/${entry.name} is neither a regular file nor a directory`);
  }
}
add('theme', 'theme');
add('brand', 'brand');
add('styles', 'styles');
add('.agents/skills', 'theme/skills');
files.set('theme/AGENTS.md', 'AGENTS.md');
for (const path of tooling()) files.set(`theme/${path}`, path);
for (const license of ['LICENSE', 'NOTICE', 'AUTHORS']) if (!files.has(`theme/${license}`)) files.set(`theme/${license}`, license);

function tooling() {
  const found = new Set(['src/package.json']);
  const queue = COMMANDS.map((name) => `scripts/${name}.mjs`);
  while (queue.length) {
    const path = queue.pop();
    if (found.has(path)) continue;
    found.add(path);
    const text = readFileSync(join(root, path), 'utf8');
    for (const [, from, loaded] of text.matchAll(RELATIVE_IMPORT)) queue.push(posix.join(posix.dirname(path), from ?? loaded));
    for (const [, names] of text.matchAll(SOURCES)) for (const [, name] of names.matchAll(/'([\w-]+)'/g)) queue.push(`src/${name}.ts`);
  }
  for (const path of found) if (!/^(scripts|src)\/[^/]+$/.test(path)) fail(`${path}, which the commands load, is outside scripts/ and src/`);
  return [...found];
}

const entries = new Map();
for (const [path, source] of files) {
  entries.set(path, source);
  for (let at = path.indexOf('/'); at > 0; at = path.indexOf('/', at + 1)) entries.set(path.slice(0, at + 1), null);
}

function octal(header, start, length, value) {
  header.write(value.toString(8).padStart(length - 1, '0') + '\0', start, length, 'latin1');
}

function split(path) {
  const bytes = Buffer.byteLength(path);
  if (bytes <= 100) return ['', path];
  for (let at = path.lastIndexOf('/', path.length - 2); at > 0; at = path.lastIndexOf('/', at - 1)) {
    const prefix = path.slice(0, at);
    const name = path.slice(at + 1);
    if (Buffer.byteLength(prefix) <= 155 && Buffer.byteLength(name) <= 100) return [prefix, name];
  }
  fail(`the path ${path} does not fit a ustar header`);
}

function header(path, size, directory) {
  const block = Buffer.alloc(512);
  const [prefix, name] = split(path);
  block.write(name, 0, 100, 'utf8');
  octal(block, 100, 8, directory ? 0o755 : 0o644);
  octal(block, 108, 8, 0);
  octal(block, 116, 8, 0);
  octal(block, 124, 12, size);
  octal(block, 136, 12, MTIME);
  block.fill(' ', 148, 156);
  block.write(directory ? '5' : '0', 156, 1, 'latin1');
  block.write('ustar\x0000', 257, 8, 'latin1');
  block.write(prefix, 345, 155, 'utf8');
  const sum = block.reduce((s, b) => s + b, 0);
  block.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'latin1');
  return block;
}

const blocks = [];
for (const path of [...entries.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
  const source = entries.get(path);
  if (source === null) {
    blocks.push(header(path, 0, true));
    continue;
  }
  const data = readFileSync(join(root, source));
  blocks.push(header(path, data.length, false), data, Buffer.alloc((512 - (data.length % 512)) % 512));
}
blocks.push(Buffer.alloc(1024));

const archive = gzipSync(Buffer.concat(blocks), { level: 9 });
archive[GZIP_OS_BYTE] = GZIP_OS_UNIX;
mkdirSync(out, { recursive: true });
const target = join(out, `tycho-talk-theme-${version}.tar.gz`);
writeFileSync(target, archive);
console.log(`${target}: ${files.size} files, ${archive.length} bytes, sha256 ${createHash('sha256').update(archive).digest('hex')}`);
