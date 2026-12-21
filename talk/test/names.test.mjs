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

import { createRequire } from 'node:module';

const esbuild = createRequire(import.meta.url)('esbuild');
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
  readdirSync(join(root, dir), { recursive: true })
    .map((f) => `${dir}/${f.replaceAll('\\', '/')}`)
    .filter((f) => /\.(ts|tsx|js|mjs)$/.test(f) && !f.startsWith('src/backdrops/') && !f.includes('/test/') && !f.endsWith('.test.mjs'));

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

export function findBannedVerbs(file, source) {
  const hits = [];
  if (file.endsWith('.html')) {
    const clean = source.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, (m) => m.replace(/[^\n]/g, ' '));
    clean.replace(/<[^>]+>/g, (m) => m.replace(/[^\n]/g, ' ')).split('\n').forEach((line, i) => {
      if (BANNED_VERB.test(line)) hits.push(`${file}:${i + 1}: ${line.trim().slice(0, 120)}`);
    });
    for (const m of clean.matchAll(/\b(?:alt|title|aria-label|placeholder)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
      const value = (m[1] ?? m[2]).trim();
      if (BANNED_VERB.test(value)) hits.push(`${file}: ${value.slice(0, 120)}`);
    }
    return hits;
  }
  if (file.endsWith('.webmanifest')) {
    const strings = [];
    const walk = (v) => {
      if (typeof v === 'string') strings.push(v);
      else if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === 'object') Object.values(v).forEach(walk);
    };
    walk(JSON.parse(source));
    for (const s of strings) {
      const t = s.trim();
      if (BANNED_VERB.test(t) && !BANNED_EXACT.has(`${file}:${t}`)) hits.push(`${file}: ${t.slice(0, 120)}`);
    }
    return hits;
  }
  const loader = file.endsWith('.tsx') ? 'tsx' : file.endsWith('.ts') ? 'ts' : 'js';
  const code = esbuild.transformSync(source, { loader, jsx: 'transform', legalComments: 'none' }).code;
  const list = [];
  scanStrings(code, 0, list);
  const all = EMBEDDED_JS.has(file) ? list.flatMap((s) => (s.length > 200 ? ((inner) => (scanStrings(s.replace(/\\([`$\\])/g, '$1'), 0, inner), inner))([]) : [s])) : list;
  for (const s of all) {
    const t = s.trim();
    if (!BANNED_VERB.test(t) || BANNED_EXACT.has(`${file}:${t}`)) continue;
    if (file === 'scripts/pptx.mjs' && !BANNED_VERB.test(t.replace(/fill=\\?"hold\\?"/g, ''))) continue;
    if (!BANNED_VERB.test(t.replace(/beeson-drawing-(?:line|shape)/g, ''))) continue;
    hits.push(`${file}: ${t.slice(0, 120)}`);
  }
  return hits;
}

test('human-readable text in talk/ has neither the verb draw nor the verb hold', () => {
  const files = [...codeFiles('src'), ...codeFiles('app/cli'), ...codeFiles('app/server'), ...codeFiles('app/web/src'), ...codeFiles('app/ops'), ...codeFiles('scripts'), 'index.html', 'test-deck.html', 'app/web/index.html', 'app/web/public/manifest.webmanifest'];
  const hits = files.flatMap((file) => findBannedVerbs(file, read(file)));
  assert.deepEqual(hits, []);
});
