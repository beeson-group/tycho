export interface Comment {
  at: number;
  text: string;
}

const OPERAND_KEYWORDS = new Set([
  'return',
  'typeof',
  'case',
  'do',
  'else',
  'in',
  'of',
  'new',
  'delete',
  'void',
  'throw',
  'instanceof',
  'yield',
  'await',
  'extends',
]);
const STATEMENT_HEADS = new Set(['if', 'while', 'for', 'with']);
const BLOCK_KEYWORDS = new Set(['else', 'do', 'try', 'finally', 'static']);

function skipQuoted(text: string, i: number, quote: string): number {
  i++;
  while (i < text.length && text[i] !== quote && text[i] !== '\n') i += text[i] === '\\' ? 2 : 1;
  return i + 1;
}

function skipRegex(text: string, i: number): number {
  let inClass = false;
  i++;
  while (i < text.length && text[i] !== '\n') {
    if (text[i] === '\\') i++;
    else if (text[i] === '[') inClass = true;
    else if (text[i] === ']') inClass = false;
    else if (text[i] === '/' && !inClass) break;
    i++;
  }
  i++;
  while (/[a-z]/i.test(text[i] ?? '')) i++;
  return i;
}

function skipTemplateText(text: string, i: number): number {
  while (i < text.length && text[i] !== '`' && !(text[i] === '$' && text[i + 1] === '{')) i += text[i] === '\\' ? 2 : 1;
  return i;
}

function embeddedComments(text: string, from: number, to: number, offset: number): Comment[] {
  const part = text.slice(from, to);
  return [...part.matchAll(/\/\*[\s\S]*?\*\/|(?<=\n)[ \t]*\/\/.*/g)].map((m) => ({ at: offset + from + m.index + m[0].search(/\S/), text: m[0].trim() }));
}

export function scriptComments(text: string, offset = 0): Comment[] {
  const found: Comment[] = [];
  const parens: boolean[] = [];
  const braces: string[] = [];
  let last = 'start';
  let regexAllowed = true;
  let i = text.startsWith('#!') ? text.indexOf('\n') : 0;
  if (i < 0) return found;
  const enterTemplate = (from: number) => {
    i = skipTemplateText(text, from);
    found.push(...embeddedComments(text, from, i, offset));
    if (text[i] === '$') {
      braces.push('template');
      i += 2;
      last = '{';
      regexAllowed = true;
    } else {
      i++;
      last = 'value';
      regexAllowed = false;
    }
  };
  while (i < text.length) {
    const c = text[i];
    const next = text[i + 1];
    if (c === '/' && (next === '/' || next === '*')) {
      const close = next === '/' ? text.indexOf('\n', i) : text.indexOf('*/', i + 2);
      const end = close < 0 ? text.length : next === '/' ? close : close + 2;
      found.push({ at: offset + i, text: text.slice(i, end) });
      i = end;
    } else if (c === '"' || c === "'") {
      i = skipQuoted(text, i, c);
      last = 'value';
      regexAllowed = false;
    } else if (c === '`') {
      enterTemplate(i + 1);
    } else if (c === '}' && braces.at(-1) === 'template') {
      braces.pop();
      enterTemplate(i + 1);
    } else if (c === '/' && regexAllowed) {
      i = skipRegex(text, i);
      last = 'value';
      regexAllowed = false;
    } else if (/[\w$#]/.test(c)) {
      const word = /^[\w$#]+/.exec(text.slice(i, i + 64))![0];
      i += word.length;
      last = word;
      regexAllowed = OPERAND_KEYWORDS.has(word);
    } else if (/\s/.test(c)) {
      i++;
    } else if (c === '(') {
      parens.push(STATEMENT_HEADS.has(last));
      i++;
      last = '(';
      regexAllowed = true;
    } else if (c === ')') {
      regexAllowed = parens.pop() ?? false;
      i++;
      last = ')';
    } else if (c === '{') {
      const block =
        last === 'start' || last === ')' || last === '=>' || last === ';' || last === '{' || last === '}' || BLOCK_KEYWORDS.has(last) || /^[\w$]/.test(last);
      braces.push(block && !OPERAND_KEYWORDS.has(last) ? 'block' : 'object');
      i++;
      last = '{';
      regexAllowed = true;
    } else if (c === '}') {
      regexAllowed = braces.pop() === 'block';
      i++;
      last = '}';
    } else if (c === '=' && next === '>') {
      i += 2;
      last = '=>';
      regexAllowed = true;
    } else {
      regexAllowed = c !== ']';
      last = c;
      i++;
    }
  }
  return found;
}

export function styleComments(text: string, offset = 0): Comment[] {
  const found: Comment[] = [];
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

export function markupComments(text: string): Comment[] {
  const found: Comment[] = [];
  const parts = /<!--[\s\S]*?-->|<script\b([^>]*)>([\s\S]*?)<\/script\s*>|<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi;
  for (const m of text.matchAll(parts)) {
    const inner = m.index + m[0].indexOf('>') + 1;
    if (m[0].startsWith('<!--')) found.push({ at: m.index, text: m[0] });
    else if (m[2] !== undefined && !/\btype=["']?(?!module\b|text\/javascript\b)/i.test(m[1])) found.push(...scriptComments(m[2], inner));
    else if (m[3] !== undefined) found.push(...styleComments(m[3], inner));
  }
  return found;
}

export function hashComments(text: string): Comment[] {
  return [...text.matchAll(/^[ \t]*#(?!!).*|(?<=[ \t])#[ \t].*/gm)].map((m) => ({ at: m.index + m[0].search(/#/), text: m[0].trimStart() }));
}

export function docstrings(text: string): Comment[] {
  const after = String.raw`(?<=^(?:[ \t]*(?:#.*)?\n)*|(?:^|\n)[ \t]*(?:async[ \t]+)?(?:def|class)\b[^\n]*:[ \t]*\n(?:[ \t]*\n)*|\)(?:[ \t]*->[^\n]*)?:[ \t]*\n(?:[ \t]*\n)*)`;
  return [...text.matchAll(new RegExp(after + String.raw`[ \t]*[rRuU]?(?:"""|'''|"|').*`, 'g'))].map((m) => ({
    at: m.index + m[0].search(/\S/),
    text: m[0].trim(),
  }));
}

export function commentsOf(path: string, text: string): Comment[] {
  if (/\.(?:[cm]?js|ts|json|tys)$/.test(path)) return scriptComments(text);
  if (/\.css$/.test(path)) return styleComments(text);
  if (/\.(?:html|svg)$/.test(path)) return markupComments(text);
  if (/\.py$/.test(path)) return [...hashComments(text), ...docstrings(text)].sort((a, b) => a.at - b.at);
  if (/\.(?:ya?ml|toml|cff|txt)$|(?:^|\/)\.(?:gitignore|prettierignore)$/.test(path)) return hashComments(text);
  return [];
}

const DECLARATION = /^export\s+(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:function\*?|class|interface|type|const|let|enum)\s+([\w$]+)/;

function exportedNames(text: string): string[] {
  return [...text.matchAll(new RegExp(DECLARATION.source, 'gm'))].map((m) => m[1]);
}

export function publicApi(read: (path: string) => string): Map<string, Set<string>> {
  const index = read('src/index.ts');
  const api = new Map<string, Set<string>>([['src/index.ts', new Set(exportedNames(index))]]);
  const add = (from: string, names: string[]) => {
    const file = `src/${from}.ts`;
    api.set(file, new Set([...(api.get(file) ?? []), ...names]));
  };
  for (const m of index.matchAll(/export\s+(?:type\s+)?\{([^}]*)\}\s+from\s+'\.\/(.+?)\.js'/g)) {
    add(
      m[2],
      m[1].split(',').map((n) => n.trim().split(/\s+/)[0]),
    );
  }
  for (const m of index.matchAll(/export\s+type\s+\*\s+from\s+'\.\/(.+?)\.js'/g)) add(m[1], exportedNames(read(`src/${m[1]}.ts`)));
  return api;
}

function documentsPublicApi(text: string, comment: Comment, names: Set<string>): boolean {
  if (!comment.text.startsWith('/**')) return false;
  const next = text
    .slice(comment.at + comment.text.length)
    .trimStart()
    .split('\n')[0];
  const head = DECLARATION.exec(next);
  if (head) return names.has(head[1]);
  const lineStart = text.lastIndexOf('\n', comment.at) + 1;
  if (comment.at === lineStart || /^(?:private|protected|#)/.test(next)) return false;
  const outer = text
    .slice(0, lineStart)
    .split('\n')
    .reverse()
    .find((line) => /^\S/.test(line));
  const owner = outer && DECLARATION.exec(outer);
  return !!owner && names.has(owner[1]);
}

function documentsPublicPython(text: string, at: number): boolean {
  const lines = text.slice(0, at).split('\n').slice(0, -1).reverse();
  let indent = Infinity;
  for (const line of lines) {
    const m = /^([ \t]*)(?:async\s+)?(?:def|class)\s+(\w+)/.exec(line);
    if (!m || m[1].length >= indent) continue;
    if (m[2].startsWith('_')) return false;
    indent = m[1].length;
  }
  return true;
}

export function bannedComments(file: string, text: string, api: Map<string, Set<string>>): Comment[] {
  if (file === 'web/src/scene.gen.ts') return [];
  const names = api.get(file.replace(/^web\//, ''));
  const publicModule = /^src\/pytycho\/[a-z]\w*\.py$/.test(file);
  return commentsOf(file, text).filter((c) => {
    if (c.text.startsWith('# zizmor: ignore[') || /^\/\*\*?\s*\*?\s*@license\b/.test(c.text)) return false;
    if (names && documentsPublicApi(text, c, names)) return false;
    if (publicModule && !c.text.startsWith('#') && documentsPublicPython(text, c.at)) return false;
    return true;
  });
}
