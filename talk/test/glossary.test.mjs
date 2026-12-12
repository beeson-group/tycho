import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { codeTexts, deckTexts, docTexts, walk } from './helpers/texts.mjs';

const root = join(import.meta.dirname, '..');
const lines = readFileSync(join(root, 'AGENTS.md'), 'utf8').split('\n');

const HEADER = '| Term | Meaning | Avoid |';
const rows = [];
for (let i = lines.indexOf(HEADER) + 2; i < lines.length && lines[i].startsWith('|'); i++) {
  const [term, meaning, avoid] = lines[i].split('|').slice(1, -1).map((cell) => cell.trim());
  rows.push({ term, meaning, avoid: [...avoid.matchAll(/`([^`]+)`/g)].map((m) => m[1]) });
}

const AVOIDED = rows.flatMap(({ term, avoid }) => avoid.map((word) => ({ word, use: term })));

const TEXTS = [
  ...codeTexts(root, [...walk(root, 'src', ['.ts']), ...walk(root, 'scripts', ['.mjs', '.js'])]),
  ...docTexts(root, ['AGENTS.md', ...readdirSync(join(root, '.agents/skills'), { recursive: true }).filter((f) => f.endsWith('.md')).map((f) => `.agents/skills/${f.replaceAll('\\', '/')}`)]),
  ...deckTexts(root, 'index.html'),
];

const EXCEPTIONS = [
  { word: 'drawing', pattern: /Beeson\.drawing/, why: 'the function that a file of a built-in backdrop calls' },
  { word: 'picture', pattern: /^Save as Picture…$/, why: 'the command of PowerPoint' },
  { word: 'picture', pattern: /every picture\//, why: 'the key of TikZ' },
  { word: 'block', pattern: /\b(?:double )?block arrow|error-correction block|\bblock:\s*['"]|:\s*block\b/i, why: 'a shape, a QR code, scrollIntoView, and CSS' },
];

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const matcher = (word) => new RegExp(`(?<![\\w-])${escape(word)}s?(?![\\w-])`, /[A-Z]/.test(word) ? '' : 'i');

function scan() {
  const hits = [];
  const used = new Set();
  for (const { word, use } of AVOIDED) {
    const re = matcher(word);
    for (const { file, line, text } of TEXTS) {
      const plain = text.replace(/`[^`]*`/g, '');
      if (!re.test(plain)) continue;
      const excused = EXCEPTIONS.filter((x) => x.word === word && x.pattern.test(plain));
      const left = excused.reduce((s, x) => s.replace(new RegExp(x.pattern.source, x.pattern.flags.includes('g') ? x.pattern.flags : `${x.pattern.flags}g`), ''), plain);
      if (excused.length && !re.test(left)) {
        for (const x of excused) used.add(x);
        continue;
      }
      hits.push(`${file}:${line}: "${word}", write ${use}: ${text.trim().slice(0, 100)}`);
    }
  }
  return { hits, used };
}

const { hits, used } = scan();

test('the table names the avoided words of its main entries', () => {
  const words = new Set(AVOIDED.map((a) => a.word));
  assert.deepEqual(['drawing', 'picture', 'block', 'zone', 'veil', 'slide list', 'computer of the host'].filter((w) => !words.has(w)), []);
});

test('the table has at most 40 rows, and each meaning has at most 15 words', () => {
  assert.ok(rows.length <= 40, `${rows.length} rows`);
  assert.deepEqual(rows.filter((r) => !r.meaning || r.meaning.split(/\s+/).length > 15).map((r) => r.term), []);
});

test('the texts that a person reads use no word that the table says to avoid', () => {
  assert.deepEqual(hits, []);
});

test('every exception to the table still excuses a text', () => {
  assert.deepEqual(EXCEPTIONS.filter((x) => !used.has(x)).map((x) => `${x.word}: ${x.why}`), []);
});
