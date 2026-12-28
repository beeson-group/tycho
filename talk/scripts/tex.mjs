import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { compileFigures, printed, readerOf, unreadPreamble } from './figures.mjs';
import { renderPdfFigures } from './pdf-figures.mjs';
import { sources } from './sources.mjs';

const { folderTex, preambleOf, skippedLines, texScript } = await sources(['texfile']);

export function deckTex(deck) {
  const dir = dirname(resolve(deck));
  const read = readerOf(dir);
  const text = (name) => read(join(dir, name));
  const { tex, preamble, bibliography, missing } = folderTex(text, readFileSync(deck, 'utf8'));
  return { file: join(dir, 'tex.js'), text: texScript(tex), tex, preamble, bibliography, missing };
}

export const scriptOf = (src) => new RegExp(`(<script\\b[^<>]*\\ssrc\\s*=\\s*["'])${src.replaceAll('.', '\\.')}(["'])`);

function convertMacros(deck) {
  const dir = dirname(resolve(deck));
  const file = join(dir, 'theme', 'macros.js');
  if (!existsSync(file)) return;
  if (existsSync(join(dir, 'preamble.tex'))) {
    console.log('theme/macros.js is left in place, since preamble.tex exists: move its macros into preamble.tex, and delete it');
    return;
  }
  const source = readFileSync(file, 'utf8');
  const window = {};
  vm.runInNewContext(source, { window });
  const comments = {};
  let above = [];
  for (const line of source.split(/\r?\n/)) {
    const comment = /^\s*\/\/ ?(.*)$/.exec(line);
    const key = /^\s*["']?([A-Za-z@]+)["']?\s*:/.exec(line);
    if (comment) above.push(comment[1]);
    else {
      if (key && above.length) comments[key[1]] = above;
      above = [];
    }
  }
  writeFileSync(join(dir, 'preamble.tex'), preambleOf(window.beesonMacros ?? {}, comments));
  rmSync(file);
  writeFileSync(deck, readFileSync(deck, 'utf8').replace(scriptOf('theme/macros.js'), '$1tex.js$2'));
  console.log('preamble.tex: written from theme/macros.js, which is deleted');
}

async function main() {
  const [deck = 'index.html'] = process.argv.slice(2);
  if (!existsSync(deck)) {
    console.error(`${deck} is not found`);
    process.exit(1);
  }
  const unread = unreadPreamble(dirname(resolve(deck)));
  if (unread) {
    console.error(unread);
    process.exit(1);
  }
  const log = (line) => console.log(printed(line));
  convertMacros(deck);
  const { file, text, tex, preamble, bibliography, missing } = deckTex(deck);
  writeFileSync(file, text);
  const count = (items, one, many = `${one}s`) => `${Object.keys(items).length} ${Object.keys(items).length === 1 ? one : many}`;
  console.log(`tex.js: ${count(tex.macros, 'macro')}, ${count(tex.environments, 'environment')}, ${count(tex.theorems, 'kind of theorem', 'kinds of theorem')}, and ${count(tex.references, 'reference')}`);
  await compileFigures(deck, { log });
  await renderPdfFigures(deck, { log });
  const name = basename(deck);
  for (const line of skippedLines(preamble, bibliography, missing, name)) log(line);
  if (!scriptOf('tex.js').test(readFileSync(deck, 'utf8'))) {
    console.log(`${name} does not load tex.js: put <script src="tex.js"></script> before the script of theme/mathjax-config.js`);
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) await main();
