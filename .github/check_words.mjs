import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const esbuild = createRequire(import.meta.url)('esbuild');
const root = join(import.meta.dirname, '..', 'talk');
const read = (path) => readFileSync(join(root, path), 'utf8');
const hits = [];
const report = (path, line, word, use, text) => hits.push(`${path}:${line}: "${word}", write ${use}: ${text.trim().slice(0, 100)}`);
const hit = (file, ...rest) => report(`talk/${file}`, ...rest);

const REGEX_BEFORE = /(?:^|[(,=:[!&|?{};+\-*%<>~^]|\breturn|\btypeof|\bcase|\bin|\bof|=>)\s*$/;

function literals(source) {
  const out = [];
  let i = 0;
  let line = 1;
  const depth = [];
  const n = source.length;
  const advance = (ch) => {
    if (ch === '\n') line++;
  };
  const readQuoted = (q) => {
    const start = line;
    let text = '';
    i++;
    while (i < n && source[i] !== q) {
      if (source[i] === '\\') {
        text += source[i + 1] === 'n' ? '\n' : source[i + 1];
        advance(source[i + 1]);
        i += 2;
        continue;
      }
      if (source[i] === '\n') break;
      text += source[i];
      i++;
    }
    i++;
    out.push({ line: start, text });
  };
  const readTemplate = () => {
    let start = line;
    let text = '';
    i++;
    while (i < n) {
      const ch = source[i];
      if (ch === '\\') {
        text += source[i + 1];
        advance(source[i + 1]);
        i += 2;
        continue;
      }
      if (ch === '`') {
        i++;
        out.push({ line: start, text });
        return;
      }
      if (ch === '$' && source[i + 1] === '{') {
        out.push({ line: start, text });
        text = '';
        i += 2;
        depth.push('template');
        return;
      }
      advance(ch);
      text += ch;
      i++;
    }
  };
  let last = '';
  while (i < n) {
    const ch = source[i];
    if (ch === '\n') {
      line++;
      i++;
      last += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      readQuoted(ch);
      last = 'x';
      continue;
    }
    if (ch === '`') {
      readTemplate();
      last = 'x';
      continue;
    }
    if (ch === '{') depth.push('brace');
    if (ch === '}') {
      const top = depth.pop();
      if (top === 'template') {
        i--;
        readTemplate();
        last = 'x';
        continue;
      }
    }
    if (ch === '/' && source[i + 1] === '/') {
      while (i < n && source[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      const end = source.indexOf('*/', i + 2);
      for (const c of source.slice(i, end)) advance(c);
      i = end + 2;
      continue;
    }
    if (ch === '/' && REGEX_BEFORE.test(last.slice(-40))) {
      let cls = false;
      i++;
      while (i < n && source[i] !== '\n') {
        if (source[i] === '\\') i++;
        else if (source[i] === '[') cls = true;
        else if (source[i] === ']') cls = false;
        else if (source[i] === '/' && !cls) break;
        i++;
      }
      i++;
      last = 'x';
      continue;
    }
    last = (last + ch).slice(-40);
    i++;
  }
  return out;
}

const ATTRS = /\b(?:title|aria-label|placeholder|alt|data-tip|label)="([^"]*)"/g;

function prose(text) {
  if (text.includes('<')) {
    const parts = [...text.matchAll(ATTRS)].map((m) => m[1]);
    const inner = text.replace(/<[^>]*>/g, '\n').split('\n').map((s) => s.trim()).filter(Boolean);
    return [...parts, ...inner].filter(isProse);
  }
  return isProse(text) ? [text] : [];
}

function isProse(text) {
  const t = text.trim();
  if (!/[A-Za-z]{2}/.test(t)) return false;
  if (/^[.#[:@]/.test(t) || /[{};]\s*$/.test(t) || /^[\w-]+:\s/.test(t) && /;/.test(t)) return false;
  if (/^(?:https?:|\.{0,2}\/|data:|M\d|var\(|rgba?\(|translate|scale|rotate|calc\()/.test(t)) return false;
  if (/^[a-z][\w-]*(?:[ ,>+~.][a-z][\w-]*)*$/.test(t) && !/ (?:a|the|of|to|is|in|and|or|on|for) /.test(` ${t} `)) return false;
  return /[A-Za-z][a-z]*\s+[A-Za-z]/.test(t) || /^[A-Z][a-z]+(?:[ .…]|$)/.test(t);
}

function walk(dir, ext) {
  return readdirSync(join(root, dir), { recursive: true })
    .map((f) => `${dir}/${f.replaceAll('\\', '/')}`)
    .filter((f) => ext.some((e) => f.endsWith(e)) && !f.endsWith('.d.ts'));
}

function codeTexts(files) {
  return files.flatMap((file) =>
    literals(read(file)).flatMap(({ line, text }) => prose(text).map((t) => ({ file, line, text: t }))),
  );
}

function docTexts(files) {
  return files.flatMap((file) => {
    let fence = false;
    return read(file)
      .split('\n')
      .flatMap((text, i) => {
        if (/^\s*```/.test(text)) fence = !fence;
        return fence || !text.trim() ? [] : [{ file, line: i + 1, text }];
      });
  });
}

function deckTexts(file) {
  const html = read(file);
  const body = html.slice(html.indexOf('<body'));
  const offset = html.slice(0, html.indexOf('<body')).split('\n').length - 1;
  return body
    .replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, (m) => m.replace(/[^\n]/g, ''))
    .split('\n')
    .flatMap((raw, i) => {
      const parts = [...raw.matchAll(ATTRS)].map((m) => m[1]);
      const text = raw.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
      return [...parts, text].filter((t) => /[A-Za-z]{2}/.test(t)).map((t) => ({ file, line: offset + i + 1, text: t }));
    });
}

const DOCS = ['AGENTS.md', ...walk('.agents/skills', ['.md'])];
const table = read('AGENTS.md').split('\n');
const start = table.indexOf('| Term | Meaning | Avoid |') + 2;
const rows = [];
for (let i = start; table[i]?.startsWith('|'); i++) {
  const [term, meaning, avoid] = table[i].split('|').slice(1, -1).map((cell) => cell.trim());
  rows.push({ line: i + 1, term, meaning, avoid: [...avoid.matchAll(/`([^`]+)`/g)].map((m) => m[1]) });
}
for (const { line, term, meaning } of rows.slice(40)) hit('AGENTS.md', line, term, 'at most 40 rows', meaning);
for (const { line, term, meaning } of rows) if (!meaning || meaning.split(/\s+/).length > 15) hit('AGENTS.md', line, term, 'a meaning of 1 to 15 words', meaning);

const EXCEPTIONS = [
  { word: 'drawing', pattern: /Beeson\.drawing/, why: 'the function that a file of a built-in backdrop calls' },
  { word: 'picture', pattern: /^Save as Picture…$/, why: 'the command of PowerPoint' },
  { word: 'picture', pattern: /every picture\//, why: 'the key of TikZ' },
  { word: 'block', pattern: /\b(?:double )?block arrow|error-correction block|\bblock:\s*['"]|:\s*block\b/i, why: 'a shape, a QR code, scrollIntoView, and CSS' },
];

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const matcher = (word) => new RegExp(`(?<![\\w-])${escape(word)}s?(?![\\w-])`, /[A-Z]/.test(word) ? '' : 'i');

const TEXTS = [...codeTexts([...walk('src', ['.ts']), ...walk('scripts', ['.mjs', '.js'])]), ...docTexts(DOCS), ...deckTexts('index.html')];
for (const { term, avoid } of rows) {
  for (const word of avoid) {
    const re = matcher(word);
    for (const { file, line, text } of TEXTS) {
      const plain = text.replace(/`[^`]*`/g, '');
      if (!re.test(plain)) continue;
      const excused = EXCEPTIONS.filter((x) => x.word === word && x.pattern.test(plain));
      const left = excused.reduce((s, x) => s.replace(new RegExp(x.pattern.source, `${x.pattern.flags}g`), ''), plain);
      if (!excused.length || re.test(left)) hit(file, line, word, term, text);
    }
  }
}

const PROSE = [
  [/\bGhosted\b/, 'faint'],
  [/marks of Markdown/, 'Markdown syntax'],
  [/closing mark\b|\bits mark\b|each mark is drawn|terms and the marks/, 'point or label'],
  [/cut into layers|one layer at a time|on a layer that hides/, 'step'],
  [/\bglue/i, 'attach'],
  [/(?<!dis)\bcards?\b/i, 'dialog, step, chooser, or scrub-heading'],
  [/JSON block/, 'JSON script'],
  [/the paper is cut|paper color/, 'white-figure'],
  [/title block|class="block"/, 'title-text'],
  [/Format tab|Steps tab/, 'pane'],
  [/`block`|inline blocks|\bblocks?\b/i, 'text element'],
];

for (const file of DOCS) {
  read(file)
    .replace(/error-correction block|double block arrow|block arrow/gi, '')
    .split('\n')
    .forEach((text, i) => {
      if (!text.startsWith('|')) for (const [pattern, use] of PROSE) if (pattern.test(text)) hit(file, i + 1, pattern.exec(text)[0], use, text);
    });
}

const OLD = [
  ['zone', /(?<![\w$}?])\.zone(?![\w-])|class="(?:[^"]* )?zone[ "]|["']zone["']/, 'figure-box'],
  ['panel', /(?<!inspector > )(?<![\w$}?])\.panel(?![\w\-.[:])|class="panel"|["']panel["']|--panel\b/, 'text-column'],
  ['data-scene', /data-scene\b|dataset\.scene\b/, 'data-backdrop'],
  ['lab', /(?<![\w$}?])\.lab(?![\w-])|class="lab"|["']lab["']/, 'label'],
  ['data-strands', /data-strands|dataset\.strands|Beeson\.strands|--strand-/, 'data-trajectories'],
  ['data-surface-stage', /data-surface-stage|surfaceStage|data-stage\b|dataset\.stage\b/, 'data-surface-state'],
  ['data-surface-marks', /data-surface-marks|surfaceMarks/, 'data-surface-points'],
  ['veil', /(?<![\w$}?])\.veil(?![\w-])|["']veil["']/, 'fill-translucent'],
  ['ghost', /(?<![\w$}?])\.ghost(?![\w-])|["']ghost["']|\|ghost\|/, 'faint'],
  ['paper', /(?<![\w$}?])\.paper(?![\w-])|["']paper["']|--paper\b|figure\.paper/, 'white-figure'],
  ['Chapters Table', /Chapters Table/, 'Slide Sorter'],
  ['glue', /glue/i, 'attach'],
  ['card', /(?<!dis)card/i, 'dialog, step, chooser, or scrub-heading'],
  ['block', /class="(?:[^"]* )?block[ "]|(?<![\w$.-])\.block(?![\w-])|cls: ["']block["']|["']block["'], ["']sec["']/, 'title-text'],
  ['layer', /beeson-layers|layers\.ts|LayerSwitch|Layer of the slide|showLayer|\b(?:last|another|first|the) layer of the slide|cut into layers|one layer at a time|layersOf\((?:slide|clone)\)/i, 'the steps shown on the slide'],
  ['JSON block', /JSON block/, 'JSON script'],
  ['the surface states flat, wells, bowl, and sum', /data-surface-state="(?:flat|wells|bowl|sum)"/, 'zero, gravitational, centrifugal, and effective'],
  ['beeson-session-sheet', /beeson-session-sheet/, 'beeson-session-fit'],
];

const BASE64_DATA = /^\s*<script [^>]*data-encoding="base64">[A-Za-z0-9+/=]+<\/script>\s*$/;

const OTHER = { ghost: /^src\/(plot|orbits|switcher)\.ts$|^theme\/beeson\.js$/ };

for (const file of ['theme/beeson.css', 'index.html', ...walk('src', ['.ts'])]) {
  const lines = read(file).split('\n');
  for (const [name, pattern, use] of OLD) {
    if (OTHER[name]?.test(file)) continue;
    lines.forEach((text, i) => {
      if (!BASE64_DATA.test(text) && pattern.test(text)) hit(file, i + 1, name, use, text);
    });
  }
}

const BANNED_VERB = /\b(?:draw|draws|drew|drawn|drawing|hold|holds|held|holding)\b/i;
const BANNED_EXACT = new Set([
  'src/bundle.ts:./drawn-text.ts',
  'src/orbits.ts:./drawn-text.ts',
  'src/plot.ts:./drawn-text.ts',
  'src/main.ts:./drawn-text.ts',
  'src/surface.ts:./drawn-text.ts',
  'src/editor/text/labels.ts:../../drawn-text.ts',
  'src/dots.ts:does not call Beeson.drawing',
  'src/main.ts:beeson:plot-drawn',
  'src/plot.ts:beeson:plot-drawn',
  'src/editor/commands/math.ts:beeson:plot-drawn',
  'src/plot.ts:hold',
  'src/plot.ts:held',
  'src/steps.ts:data-held',
  'src/steps.ts:data-autoslide-held',
  'src/edit/project.ts:hold',
  'src/editor/present.ts:.backdrop, [data-held], .faint, video, :has(video), .r-stack > *',
  'src/editor/present.ts:[data-held]',
  'src/editor/commands/backdrop.ts:drawing',
  'src/editor/commands/line.ts:draw',
  'src/editor/commands/line.ts:beeson-drawing-line',
  'src/editor/commands/shape.ts:beeson-drawing-shape',
  'src/editor/shell/shell.ts:beeson-drawing-line',
  'src/editor/commands/math.ts:math.hold',
  'src/editor/commands/math.ts:hold',
  'src/editor/inspector/formula.ts:math.hold',
  'src/editor/tex/figures.ts:\\\\begin{tikzpicture}\n\\\\draw[line] (0,0) rectangle (4,3);\n\\\\draw[accent, ->] (0.5,0.5) .. controls (1.5,2.8) and (2.5,0.2) .. (3.5,2.5);\n\\\\fill[blue] (3.5,2.5) circle (2pt);\n\\\\node[ink, above] at (2,3) {A TikZ figure};\n\\\\end{tikzpicture}',
  'app/server/themes.ts:draw',
  'app/web/src/components/DashboardView.tsx:drawn',
  'scripts/chrome.mjs:--run-all-compositor-stages-before-draw',
]);
const EMBEDDED_JS = new Set(['scripts/animations.mjs', 'scripts/record.mjs', 'scripts/slide-problems.mjs', 'scripts/check-editor.mjs']);
const codeFiles = (dir) =>
  walk(dir, ['.ts', '.tsx', '.js', '.mjs']).filter((f) => !f.startsWith('src/backdrops/') && !f.includes('/test/') && !f.endsWith('.test.mjs'));

function scanStrings(code, start = 0, out = [], stopAtBrace = false) {
  let prev = ';';
  let braces = 0;
  for (let i = start; i < code.length; i++) {
    const ch = code[i];
    if (stopAtBrace && ch === '{') braces++;
    else if (stopAtBrace && ch === '}') {
      if (braces === 0) return i;
      braces--;
    }
    if (ch === '/' && code[i + 1] === '/') {
      while (i < code.length && code[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && code[i + 1] === '*') {
      i = code.indexOf('*/', i + 2) + 1 || code.length;
      continue;
    }
    if (ch === '/' && /[=(,[!&|?:;{}\n>]/.test(prev)) {
      for (let cls = false; ++i < code.length && code[i] !== '\n'; ) {
        if (code[i] === '\\') i++;
        else if (code[i] === '[') cls = true;
        else if (code[i] === ']') cls = false;
        else if (code[i] === '/' && !cls) break;
      }
      prev = ')';
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      const q = ch;
      let text = '';
      while (++i < code.length && code[i] !== q) {
        if (code[i] === '\\') {
          text += code[i] + (code[++i] ?? '');
          continue;
        }
        if (q === '`' && code[i] === '$' && code[i + 1] === '{') {
          i = scanStrings(code, i + 2, out, true);
          text += ' ';
          continue;
        }
        text += code[i];
      }
      out.push(text);
      prev = ')';
      continue;
    }
    if (!/\s/.test(ch)) prev = ch === '>' && code[i - 1] === '=' ? '>' : ch === '>' ? 'x' : ch;
  }
  return code.length;
}

const useOf = (verb) => (/^dr/i.test(verb) ? 'show, display, or trace' : 'keep, contain, or stay');

function verbHit(file, source, text) {
  const { 0: verb, index } = BANNED_VERB.exec(text);
  const near = text.slice(Math.max(0, index - 15), index).split('\n').at(-1) + text.slice(index, index + verb.length + 15).split('\n')[0];
  const lines = source.split('\n');
  const exact = lines.findIndex((line) => line.includes(near));
  hit(file, (exact < 0 ? lines.findIndex((line) => BANNED_VERB.test(line)) : exact) + 1, verb, useOf(verb), text.slice(Math.max(0, index - 40)));
}

function markupVerbs(file) {
  const source = read(file);
  const clean = source.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, (m) => m.replace(/[^\n]/g, ' '));
  const texts = [...clean.replace(/<[^>]+>/g, (m) => m.replace(/[^\n]/g, ' ')).split('\n'), ...[...clean.matchAll(/\b(?:alt|title|aria-label|placeholder)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)].map((m) => m[1] ?? m[2])];
  for (const text of texts) if (BANNED_VERB.test(text)) verbHit(file, source, text);
}

function manifestVerbs(file) {
  const source = read(file);
  JSON.parse(source, (_, value) => {
    if (typeof value === 'string' && BANNED_VERB.test(value)) verbHit(file, source, value);
    return value;
  });
}

const UNCLEAR = /\b(?:(?:the|this|a) browser|load (?:the page )?again|hence|the paste|(?:your|their) text)\b/i;
const SHOWN = /^(?:src\/(?:editor|files|session\/client)|app\/web\/src)\//;

async function codeVerbs(file) {
  const source = read(file);
  const unclear = SHOWN.test(file) && UNCLEAR.test(source);
  if (!unclear && !BANNED_VERB.test(source)) return;
  const { code } = await esbuild.transform(source, { loader: file.endsWith('.tsx') ? 'tsx' : file.endsWith('.ts') ? 'ts' : 'js', jsx: 'transform', legalComments: 'none' });
  const list = [];
  scanStrings(code, 0, list);
  const inner = (s) => {
    const found = [];
    scanStrings(s.replace(/\\([`$\\])/g, '$1'), 0, found);
    return found;
  };
  for (const s of EMBEDDED_JS.has(file) ? list.flatMap((s) => (s.length > 200 ? inner(s) : [s])) : list) {
    const text = s.trim();
    const words = unclear && UNCLEAR.exec(text)?.[0];
    if (words) hit(file, source.split('\n').findIndex((line) => line.includes(words)) + 1, words, 'your browser, Reload, so, what you pasted, or your edits', text);
    const kept = text.replace(/beeson-drawing-(?:line|shape)/g, '').replace(file === 'scripts/pptx.mjs' ? /fill=\\?"hold\\?"/g : /$^/, '');
    if (BANNED_VERB.test(kept) && !BANNED_EXACT.has(`${file}:${text}`)) verbHit(file, source, text);
  }
}

markupVerbs('index.html');
markupVerbs('test-deck.html');
markupVerbs('app/web/index.html');
manifestVerbs('app/web/public/manifest.webmanifest');
await Promise.all(['src', 'app/cli', 'app/server', 'app/web/src', 'app/ops', 'scripts'].flatMap(codeFiles).map(codeVerbs));

try {
  const old = execFileSync('git', ['grep', '-n', '-i', '-I', '-e', 'tycho[ ]talk', '--', '.'], { cwd: root, encoding: 'utf8' });
  for (const [, file, line, text] of old.matchAll(/^([^:]+):(\d+):(.*)$/gm)) hit(file, line, 'tycho talk', 'tycho.talk', text);
} catch (error) {
  if (error.status !== 1) throw error;
}

const SCHEMA = 'spec/scene.schema.json';
readFileSync(join(root, '..', SCHEMA), 'utf8')
  .split('\n')
  .forEach((text, i) => {
    for (const [, description] of text.matchAll(/"description": ("(?:[^"\\]|\\.)*")/g)) {
      const found = /[;\u2014]/.exec(JSON.parse(description));
      if (found) report(SCHEMA, i + 1, found[0], 'two sentences, or a comma', JSON.parse(description).slice(Math.max(0, found.index - 40)));
    }
  });

if (hits.length) {
  console.error([...new Set(hits)].join('\n'));
  process.exitCode = 1;
}
