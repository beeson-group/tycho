import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { scriptComments, skipQuoted } from '../web/test/comments.ts';

const root = join(import.meta.dirname, '..');
const read = (file) => readFileSync(join(root, file), 'utf8');
const matches = (text, pattern) => [...text.matchAll(pattern)].map((m) => ({ at: m.index + m[0].search(/\S/), text: m[0].trim() }));

function styleComments(text, offset = 0) {
  const found = [];
  let i = 0;
  while (i < text.length) {
    if (text[i] === '"' || text[i] === "'") {
      i = skipQuoted(text, i, text[i]);
    } else if (text.startsWith('/*', i)) {
      const close = text.indexOf('*/', i + 2);
      const end = close < 0 ? text.length : close + 2;
      found.push({ at: offset + i, text: text.slice(i, end) });
      i = end;
    } else {
      i++;
    }
  }
  return found;
}

function markupComments(text) {
  const parts = /<!--[\s\S]*?-->|<script\b([^>]*)>([\s\S]*?)<\/script\s*>|<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi;
  return [...text.matchAll(parts)].flatMap((m) => {
    const inner = m.index + m[0].indexOf('>') + 1;
    if (m[0].startsWith('<!--')) return [{ at: m.index, text: m[0] }];
    if (m[3] !== undefined) return styleComments(m[3], inner);
    return /\btype=["']?(?!module\b|text\/javascript\b)/i.test(m[1]) ? [] : scriptComments(m[2], inner);
  });
}

const hashComments = (text) => matches(text, /^[ \t]*#(?!!).*|(?<=[ \t])#[ \t].*/gm);
const texComments = (text) => matches(text, /(?<=^|[^\\](?:\\\\)*)%.*/gm);
const batchComments = (text) => matches(text, /^[ \t]*(?:rem\b|::).*/gim);

const BEFORE_DOCSTRING = String.raw`(?<=^(?:[ \t]*(?:#.*)?\n)*|(?:^|\n)[ \t]*(?:async[ \t]+)?(?:def|class)\b[^\n]*:[ \t]*\n(?:[ \t]*\n)*|\)(?:[ \t]*->[^\n]*)?:[ \t]*\n(?:[ \t]*\n)*)`;
const DOCSTRING = new RegExp(BEFORE_DOCSTRING + String.raw`[ \t]*[rRuU]?(?:"""|'''|"|').*`, 'g');

const TEST = /(?:^|\/)tests?\/|\.test\.[cm]?[jt]s$/;
const KINDS = [
  [/\.(?:[cm]?[jt]sx?|json|tys|webmanifest)$/, (text, file) => scriptComments(text, 0, !TEST.test(file))],
  [/\.css$/, (text) => styleComments(text)],
  [/\.(?:html|svg)$/, markupComments],
  [/\.py$/, (text) => [...hashComments(text), ...matches(text, DOCSTRING)]],
  [/\.(?:tex|sty|bib)$/, texComments],
  [/\.cmd$/, batchComments],
  [/\.(?:ya?ml|toml|cff|txt|mplstyle|sh|command|example)$|(?:^|\/)\.(?:gitignore|gitattributes|prettierignore)$/, hashComments],
];

const DECLARATION = /^export\s+(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:function\*?|class|interface|type|const|let|enum)\s+([\w$]+)/;
const exportedNames = (text) => [...text.matchAll(new RegExp(DECLARATION, 'gm'))].map((m) => m[1]);

const index = read('web/src/index.ts');
const api = new Map([['web/src/index.ts', new Set(exportedNames(index))]]);
const addToApi = (module, names) => {
  const file = `web/src/${module}.ts`;
  api.set(file, new Set([...(api.get(file) ?? []), ...names]));
};
for (const [, names, module] of index.matchAll(/export\s+(?:type\s+)?\{([^}]*)\}\s+from\s+'\.\/(.+?)\.js'/g)) {
  addToApi(
    module,
    names.split(',').map((name) => name.trim().split(/\s+/)[0]),
  );
}
for (const [, module] of index.matchAll(/export\s+type\s+\*\s+from\s+'\.\/(.+?)\.js'/g)) addToApi(module, exportedNames(read(`web/src/${module}.ts`)));

function documentsPublicApi(text, comment, names) {
  if (!comment.text.startsWith('/**')) return false;
  const next = text
    .slice(comment.at + comment.text.length)
    .trimStart()
    .split('\n')[0];
  const head = DECLARATION.exec(next);
  if (head) return names.has(head[1]);
  const lineStart = text.lastIndexOf('\n', comment.at) + 1;
  if (comment.at === lineStart || /^(?:private|protected|#)/.test(next)) return false;
  const owner = DECLARATION.exec(
    text
      .slice(0, lineStart)
      .split('\n')
      .findLast((line) => /^\S/.test(line)) ?? '',
  );
  return !!owner && names.has(owner[1]);
}

function documentsPublicPython(text, comment) {
  if (comment.text.startsWith('#')) return false;
  let indent = Infinity;
  for (const line of text.slice(0, comment.at).split('\n').slice(0, -1).reverse()) {
    const m = /^([ \t]*)(?:async\s+)?(?:def|class)\s+(\w+)/.exec(line);
    if (!m || m[1].length >= indent) continue;
    if (m[2].startsWith('_')) return false;
    indent = m[1].length;
  }
  return true;
}

const TYPE = String.raw`\s*\{(?:[^{}]|\{[^{}]*\})*\}`;
const ONLY_TYPES = new RegExp(String.raw`^/\*\*(?:[\s*]*@(?:(?:type|satisfies|returns)${TYPE}|param${TYPE}\s*[\w$.=[\]]+))+[\s*]*\*/$`);

function allowed(file, text, comment) {
  if (/^\/\*\*?\s*\*?\s*@license\b/.test(comment.text) || comment.text.startsWith('# zizmor: ignore[')) return true;
  if (ONLY_TYPES.test(comment.text)) return true;
  if (api.has(file)) return documentsPublicApi(text, comment, api.get(file));
  return /^src\/pytycho\/[a-z]\w*\.py$/.test(file) && documentsPublicPython(text, comment);
}

const files = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' })
  .split('\0')
  .filter((file) => file && file !== 'web/src/scene.gen.ts' && !file.startsWith('talk/theme/vendor/') && lstatSync(join(root, file)).isFile());

const hits = files.flatMap((file) => {
  const commentsOf = KINDS.find(([name]) => name.test(file))?.[1];
  if (!commentsOf) return [];
  const text = read(file);
  return commentsOf(text, file)
    .filter((comment) => !allowed(file, text, comment))
    .map((comment) => `${file}:${text.slice(0, comment.at).split('\n').length}: remove the comment: ${comment.text.split('\n')[0].slice(0, 100)}`);
});

if (hits.length) {
  console.error(hits.join('\n'));
  process.exitCode = 1;
}
