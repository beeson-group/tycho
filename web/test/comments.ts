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

export function skipQuoted(text: string, i: number, quote: string): number {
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

export function scriptComments(text: string, offset = 0, inTemplates = true): Comment[] {
  const found: Comment[] = [];
  const parens: boolean[] = [];
  const braces: string[] = [];
  let last = 'start';
  let regexAllowed = true;
  let i = text.startsWith('#!') ? text.indexOf('\n') : 0;
  if (i < 0) return found;
  const enterTemplate = (from: number) => {
    i = skipTemplateText(text, from);
    if (inTemplates) found.push(...embeddedComments(text, from, i, offset));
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
