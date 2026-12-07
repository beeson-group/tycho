import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { scriptComments } from './helpers/comments.mjs';

const root = join(import.meta.dirname, '..');
const lineOf = (text, at) => text.slice(0, at).split('\n').length;

const LIFELONG_INTERVALS = new Map([['src/editor/file/follow.ts', 'the editor watches the deck on disk for as long as its page is open']]);

const code = (text) => scriptComments(text).reduce((t, c) => t.slice(0, c.at) + ' '.repeat(c.text.length) + t.slice(c.at + c.text.length), text);

function timerFootguns(text, lifelong = false) {
  const source = code(text);
  return [...source.matchAll(/(?:\bwindow\.|\bglobalThis\.)?\bset(Timeout|Interval)\(/g)].flatMap((m) => {
    const kept = source.slice(Math.max(0, m.index - 80), m.index).match(/(?:([\w$.]+)\s*(?:=|\|\|=|\?\?=)|([\w$]+)\s*:|([\w$.]+)\.push\()\s*$/);
    if (!kept) return m[1] === 'Interval' && !lifelong ? [{ at: m.index, text: 'an interval whose handle is dropped runs until the page is closed' }] : [];
    const name = (kept[1] ?? kept[2] ?? kept[3]).split('.').pop();
    const clear = '(?:window\\.)?clear(?:Timeout|Interval)';
    const cleared = new RegExp(`${clear}\\((?:[\\w$]+\\.)*${name}\\b|\\b${name}\\.forEach\\(${clear}|\\bof ${name}\\)\\s*${clear}`).test(source);
    return cleared ? [] : [{ at: m.index, text: `the timer kept in ${name} is never cleared` }];
  });
}

test('the timers of src/ are each cleared when kept, and an interval is kept unless it lives as long as its page', () => {
  const files = execFileSync('git', ['ls-files', '-z', '--', 'src'], { cwd: root, encoding: 'utf8' })
    .split('\0')
    .filter((f) => /\.[cm]?[jt]s$/.test(f));
  const hits = files.flatMap((file) => {
    const text = readFileSync(join(root, file), 'utf8');
    return timerFootguns(text, LIFELONG_INTERVALS.has(file)).map((h) => `${file}:${lineOf(text, h.at)}: ${h.text}`);
  });
  assert.deepEqual(hits, []);
  for (const file of LIFELONG_INTERVALS.keys()) assert.match(readFileSync(join(root, file), 'utf8'), /\bsetInterval\(/, file);
});

test('a timer is found dropped or never cleared, but not when a one-shot timeout is dropped or a kept timer is cleared', () => {
  const text = [
    'setTimeout(() => URL.revokeObjectURL(u), 1000);',
    'setInterval(poll, 50);',
    'this.saveTimer = window.setTimeout(save, 300);',
    'window.clearTimeout(this.saveTimer);',
    'leak = setTimeout(run, 10);',
    'timers.push(window.setTimeout(f, 5));',
    'timers.forEach(clearTimeout);',
    'const poll = { hold: setTimeout(answer, 9) };',
    'clearTimeout(poll.hold);',
    '// setInterval(commented, 1);',
  ].join('\n');
  assert.deepEqual(
    timerFootguns(text).map((h) => [lineOf(text, h.at), h.text]),
    [
      [2, 'an interval whose handle is dropped runs until the page is closed'],
      [5, 'the timer kept in leak is never cleared'],
    ],
  );
  assert.deepEqual(timerFootguns('window.setInterval(watch, 1000);', true), []);
});
