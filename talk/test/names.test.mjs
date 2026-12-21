import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const root = join(import.meta.dirname, '..');
const read = (path) => readFileSync(join(root, path), 'utf8');
const sources = (dir) =>
  readdirSync(join(root, dir), { recursive: true })
    .filter((f) => f.endsWith('.ts'))
    .map((f) => `${dir}/${f.replaceAll('\\', '/')}`);

const FILES = ['theme/beeson.css', 'theme/beeson.js', 'theme/editor.js', 'index.html', ...sources('src')];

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

const OTHER_BLOCK = /blockquote|inline-block|display(?::\s*|\s*=\s*['"]|\s*:\s*['"])block|Block Arrow|\bblocked\b|onblocked|block:\s*['"](?:nearest|center|start|end)['"]|\bBLOCKS\b/g;

test('the editor does not call a text element a block', () => {
  const files = [...sources('src/editor'), 'theme/editor.js'];
  const hits = files.flatMap((f) =>
    read(f)
      .split('\n')
      .map((line, i) => [line, i])
      .filter(([line]) => /block/i.test(line.replace(OTHER_BLOCK, '')))
      .map(([line, i]) => `${f}:${i + 1}: ${line.trim().slice(0, 120)}`),
  );
  assert.deepEqual(hits, []);
});

test('the modules of the editor are named after the glossary', () => {
  const old = ['src/editor/model/glue.ts', 'src/editor/layers.ts', 'src/editor/text/blocks.ts'];
  assert.deepEqual(old.filter((f) => existsSync(join(root, f))), []);
});

test('a surface function does not name its heights, and its states are named after the math', async () => {
  const { surfaceFunction } = await import('../src/surfaces.ts');
  const f = surfaceFunction('effective-potential', { mu: '0.05' });
  assert.equal('layers' in f, false);
  assert.deepEqual(Object.keys(f.states), ['zero', 'gravitational', 'centrifugal', 'effective', 'extrema', 'cut']);
  assert.equal(f.initial, 'zero');
  const hits = ['src/surfaces.ts', 'src/surface.ts'].filter((s) => /layer/i.test(read(s)));
  assert.deepEqual(hits, []);
});

const PROSE = [
  /\bGhosted\b/, /marks of Markdown/, /closing mark\b/, /\bits mark\b/, /each mark is drawn/,
  /cut into layers/, /one layer at a time/, /on a layer that hides/, /\bglue/i, /(?<!dis)\bcards?\b/i,
  /JSON block/, /the paper is cut/, /paper color/, /terms and the marks/, /title block/, /class="block"/,
  /`block`/, /inline blocks/, /Format tab/, /Steps tab/, /\bblocks?\b/i,
];

test('AGENTS.md and the skills use the words of the Terms table', () => {
  const docs = ['AGENTS.md', ...readdirSync(join(root, '.agents/skills'), { recursive: true }).filter((f) => f.endsWith('.md')).map((f) => join('.agents/skills', f))];
  const hits = docs.flatMap((f) =>
    read(f)
      .replace(/error-correction block|double block arrow|block arrow/gi, '')
      .split('\n')
      .map((line, i) => [line, i])
      .filter(([line]) => !line.startsWith('|'))
      .flatMap(([line, i]) => PROSE.filter((p) => p.test(line)).map((p) => `${f}:${i + 1}: ${p}`)),
  );
  assert.deepEqual(hits, []);
});

for (const [name, pattern, now] of OLD) {
  test(`the theme, the editor, and the demo deck do not read or write ${name}, which is ${now}`, () => {
    const hits = FILES.filter((f) => !OTHER[name]?.test(f)).flatMap((f) =>
      read(f)
        .split('\n')
        .map((line, i) => [line, i])
        .filter(([line]) => !BASE64_DATA.test(line) && pattern.test(line))
        .map(([line, i]) => `${f}:${i + 1}: ${line.trim().slice(0, 120)}`),
    );
    assert.deepEqual(hits, []);
  });
}

test('the demo deck uses the new names', () => {
  const deck = read('index.html');
  const missing = ['class="figure-box"', 'data-backdrop="', 'class="label"', 'data-trajectories="', 'data-surface-state="', 'class="title-text"', 'data-surface-state="gravitational"'].filter((s) => !deck.includes(s));
  assert.deepEqual(missing, []);
});

test('the old name of tycho.talk is not written in a tracked file of talk/', () => {
  const found = spawnSync('git', ['grep', '-n', '-i', '-I', '-e', 'tycho[ ]talk', '--', '.'], { cwd: root, encoding: 'utf8' });
  assert.deepEqual([found.status, found.stdout], [1, '']);
});

const DRAW_VERB = /\b(?:draw|draws|drew|drawn|drawing)\b/i;
const DRAW_ALLOWED = /\\draw\[|Beeson\.drawing|beeson-drawing-|beeson:plot-drawn|beeson:redrawn|--run-all-compositor-stages-before-draw|\.drawn\b/;
const REGEX_BEFORE = /[\s=(,[!&|?:;{}\n]$/;
const REGEX_KEYWORD = /\b(?:return|throw|case|typeof|void|in|of|new|delete)$/;

function proseOf(content) {
  const out = [];
  let line = 1;
  let last = '';
  let word = '';
  for (let i = 0; i < content.length; i++) {
    const ch = content[i];
    if (ch === '\n') {
      line++;
      if (word) (last = word), (word = '');
      continue;
    }
    if (ch === '/' && content[i + 1] === '/') {
      while (i < content.length && content[i] !== '\n') i++;
      line++;
      continue;
    }
    if (ch === '/' && content[i + 1] === '*') {
      for (i += 2; i < content.length && !(content[i] === '*' && content[i + 1] === '/'); i++) if (content[i] === '\n') line++;
      i++;
      continue;
    }
    if (ch === '/' && (REGEX_BEFORE.test(last || ' ') || REGEX_KEYWORD.test(last))) {
      let inClass = false;
      for (i++; i < content.length && content[i] !== '\n'; i++) {
        if (content[i] === '\\') i++;
        else if (content[i] === '[') inClass = true;
        else if (content[i] === ']') inClass = false;
        else if (content[i] === '/' && !inClass) break;
      }
      last = ')';
      word = '';
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      const startLine = line;
      let text = '';
      for (i++; i < content.length; i++) {
        const c = content[i];
        if (c === '\n') line++;
        if (c === '\\') {
          text += c + (content[i + 1] ?? '');
          if (content[i + 1] === '\n') line++;
          i++;
          continue;
        }
        if (quote === '`' && c === '$' && content[i + 1] === '{') {
          if (text.trim()) out.push({ line: startLine, text });
          text = '';
          let depth = 1;
          for (i += 2; i < content.length && depth > 0; i++) {
            if (content[i] === '\n') line++;
            else if (content[i] === '{') depth++;
            else if (content[i] === '}') depth--;
          }
          i--;
          continue;
        }
        if (c === quote) break;
        text += c;
      }
      if (text.trim()) out.push({ line: startLine, text });
      last = ')';
      word = '';
      continue;
    }
    if (/[A-Za-z0-9_$]/.test(ch)) word += ch;
    else {
      if (word) (last = word), (word = '');
      if (!/\s/.test(ch)) last = ch;
    }
  }
  return out;
}

const EMBEDDED_JS = new Set(['scripts/animations.mjs', 'scripts/record.mjs', 'scripts/slide-problems.mjs', 'scripts/check-editor.mjs']);

const codeFiles = (dir) =>
  readdirSync(join(root, dir), { recursive: true })
    .map((f) => `${dir}/${f.replaceAll('\\', '/')}`)
    .filter((f) => /\.(ts|tsx|js|mjs)$/.test(f) && !f.startsWith('src/backdrops/') && !f.includes('/test/') && !f.endsWith('.test.mjs'));

test('human-readable text in talk/ uses display in place of the verb draw', () => {
  const hits = [];
  for (const file of [...codeFiles('src'), ...codeFiles('app/cli'), ...codeFiles('app/server'), ...codeFiles('app/web/src'), ...codeFiles('scripts')]) {
    const items = proseOf(read(file));
    const expanded = EMBEDDED_JS.has(file) ? items.flatMap((it) => (it.text.length > 200 ? proseOf(it.text.replace(/\\([`$\\])/g, '$1')).map((inner) => ({ line: it.line, text: inner.text })) : [it])) : items;
    for (const { line, text } of expanded) {
      const trimmed = text.trim();
      if (!trimmed.includes(' ') || !DRAW_VERB.test(trimmed) || DRAW_ALLOWED.test(trimmed)) continue;
      hits.push(`${file}:${line}: ${trimmed.slice(0, 120)}`);
    }
  }
  for (const file of ['index.html', 'test-deck.html']) {
    const stripped = read(file)
      .replace(/<script\b[\s\S]*?<\/script>/gi, (m) => m.replace(/[^\n]/g, ' '))
      .replace(/<style\b[\s\S]*?<\/style>/gi, (m) => m.replace(/[^\n]/g, ' '))
      .replace(/<[^>]+>/g, (m) => m.replace(/[^\n]/g, ' '));
    stripped.split('\n').forEach((line, i) => {
      if (DRAW_VERB.test(line)) hits.push(`${file}:${i + 1}: ${line.trim().slice(0, 120)}`);
    });
  }
  assert.deepEqual(hits, []);
});
