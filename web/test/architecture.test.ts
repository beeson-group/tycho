import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { scriptComments } from './comments.js';

const root = fileURLToPath(new URL('../..', import.meta.url));
const lineOf = (text: string, at: number) => text.slice(0, at).split('\n').length;
const sources = (dir: string, kind = /\.[cm]?[jt]s$/) =>
  execFileSync('git', ['ls-files', '-z', '--', dir], { cwd: root, encoding: 'utf8' })
    .split('\0')
    .filter((f) => kind.test(f));

const code = (text: string) => scriptComments(text).reduce((t, c) => t.slice(0, c.at) + ' '.repeat(c.text.length) + t.slice(c.at + c.text.length), text);

const specifiers = (text: string) =>
  [...text.matchAll(/\b(?:import|export)\b[^'";]*?\bfrom\s*'([^']+)'|\bimport\s*\(\s*'([^']+)'\s*\)|^\s*import\s*'([^']+)'/gm)].map(
    (m) => m[1] ?? m[2] ?? m[3],
  );

const BROWSER =
  /\b(?:window|document|navigator|location)\s*[.[]|\b(?:customElements|requestAnimationFrame|cancelAnimationFrame|setTimeout|setInterval|localStorage|sessionStorage|matchMedia|getComputedStyle)\s*[.(]|\bnew\s+\w*Observer\b|\bHTML\w*Element\b/;

function reachedFrom(starts: string[]): { files: string[]; packages: string[] } {
  const files = new Set<string>();
  const packages = new Set<string>();
  const visit = (file: string) => {
    if (files.has(file)) return;
    files.add(file);
    for (const spec of specifiers(code(readFileSync(join(root, file), 'utf8')))) {
      if (!spec.startsWith('.')) packages.add(spec);
      else {
        const target = join(dirname(file), spec).replace(/\.js$/, '.ts');
        if (existsSync(join(root, target))) visit(target);
        else packages.add(`${file}: ${spec}`);
      }
    }
  };
  starts.forEach(visit);
  return { files: [...files].sort(), packages: [...packages].sort() };
}

function timerFootguns(text: string): { at: number; text: string }[] {
  const source = code(text);
  return [...source.matchAll(/(?:\bwindow\.|\bglobalThis\.)?\bset(Timeout|Interval)\(/g)].flatMap((m) => {
    const kept = source.slice(Math.max(0, m.index - 80), m.index).match(/(?:([\w$.]+)\s*(?:=|\|\|=|\?\?=)|([\w$]+)\s*:|([\w$.]+)\.push\()\s*$/);
    if (!kept) return m[1] === 'Interval' ? [{ at: m.index, text: 'an interval whose handle is dropped runs until the page is closed' }] : [];
    const name = (kept[1] ?? kept[2] ?? kept[3]).split('.').pop()!;
    const clear = '(?:window\\.)?clear(?:Timeout|Interval)';
    const cleared = new RegExp(`${clear}\\((?:[\\w$]+\\.)*${name}\\b|\\b${name}\\.forEach\\(${clear}|\\bof ${name}\\)\\s*${clear}`).test(source);
    return cleared ? [] : [{ at: m.index, text: `the timer kept in ${name} is never cleared` }];
  });
}

const NUMBER_FIELD = /<input\b[^>]*\btype\s*=\s*["']?number\b|\btype["']?\s*(?::|,|=(?!=))\s*["'`]number["'`]/gi;
const SIGN = '(?:[+\\-\u2010-\u2015\u2212\uff0b]|&(?:plus|minus|#43|#45|#8722);)';
const SIGNED = new RegExp(`(["'\`])\\s*${SIGN}\\s*\\1|>\\s*${SIGN}\\s*<|\\b(?:in|de)crease\\b|\\b(?:in|de)crement\\b`, 'i');
const DISCLOSURE = /aria-expanded/;

function steppers(text: string, html: boolean): { at: number; text: string }[] {
  const source = html ? text : code(text);
  const fields = [...source.matchAll(NUMBER_FIELD)].map((m) => ({ at: m.index, text: 'a number field' }));
  const written = [...source.matchAll(/<button\b[^>]*>[^]*?<\/button>/gi)].map((m) => ({ at: m.index, made: m[0] }));
  const made = [...source.matchAll(/(?:([\w$]+)\s*=\s*)?[\w$.]+\(\s*["'`]button["'`][^;]*/g)].map((m) => {
    const uses =
      m[1] === undefined
        ? []
        : source
            .slice(m.index + m[0].length)
            .split(new RegExp(`\\b${m[1].replaceAll('$', '\\$')}\\s*=(?!=)`))[0]!
            .matchAll(new RegExp(`(?<![\\w$.])${m[1].replaceAll('$', '\\$')}\\.[^;]*`, 'g'));
    return { at: m.index, made: [m[0], ...[...uses].map((u) => u[0])].join(';') };
  });
  const buttons = [...written, ...made]
    .filter((b) => SIGNED.test(b.made) && !DISCLOSURE.test(b.made))
    .map((b) => ({ at: b.at, text: 'a button with a plus or a minus sign' }));
  return [...fields, ...buttons].sort((a, b) => a.at - b.at);
}

describe('the evaluator', () => {
  it('reaches through its imports only modules outside web/src/runtime/ that import no package and use neither the DOM nor timers', () => {
    const { files, packages } = reachedFrom(sources('web/src/evaluate'));
    expect(files).toContain('web/src/scene.gen.ts');
    expect(packages).toEqual([]);
    expect(files.filter((f) => f.startsWith('web/src/runtime/'))).toEqual([]);
    expect(files.filter((f) => BROWSER.test(code(readFileSync(join(root, f), 'utf8'))))).toEqual([]);
  });

  it('would be caught reaching the DOM, three.js, or the renderer', () => {
    expect(BROWSER.test(code('const w = window.innerWidth;'))).toBe(true);
    expect(BROWSER.test(code('requestAnimationFrame(draw);'))).toBe(true);
    expect(BROWSER.test(code('fail("x", "the camera has no window"); // window.x'))).toBe(false);
    expect(specifiers("import * as THREE from 'three';\nimport type { R } from '../runtime/renderer.js';\nexport { a } from './a.js';")).toEqual([
      'three',
      '../runtime/renderer.js',
      './a.js',
    ]);
  });
});

describe('timers in web/src/', () => {
  it('are each cleared when kept, and an interval is always kept', () => {
    const hits = sources('web/src').flatMap((file) => {
      const text = readFileSync(join(root, file), 'utf8');
      return timerFootguns(text).map((h) => `${file}:${lineOf(text, h.at)}: ${h.text}`);
    });
    expect(hits).toEqual([]);
  });

  it('are found dropped or never cleared, but not when a one-shot timeout is dropped or a kept timer is cleared', () => {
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
    expect(timerFootguns(text).map((h) => [lineOf(text, h.at), h.text])).toEqual([
      [2, 'an interval whose handle is dropped runs until the page is closed'],
      [5, 'the timer kept in leak is never cleared'],
    ]);
  });
});

describe('steppers of numbers in web/src/ and observer/', () => {
  it('are not used, neither as a number field of the browser nor as a button with a plus or a minus sign', () => {
    const files = ['web/src', 'observer'].flatMap((dir) => sources(dir, /\.(?:[cm]?[jt]s|html)$/));
    expect(files).toEqual(expect.arrayContaining(['web/src/runtime/element.ts', 'observer/o/index.html', 'observer/o/send.js', 'observer/catalog/page.js']));
    const hits = files.flatMap((file) => {
      const text = readFileSync(join(root, file), 'utf8');
      return steppers(text, file.endsWith('.html')).map((h) => `${file}:${lineOf(text, h.at)}: ${h.text}`);
    });
    expect(hits).toEqual([]);
  });

  it.each([
    ['<input id="n" type="number" step="any">', true],
    ['<input type=number>', true],
    ['<button type="button">+</button>', true],
    ['<button type="button" aria-label="Increase the count"><svg></svg></button>', true],
    ['<button type="button"><span>\u2212</span></button>', true],
    ["field.type = 'number';", false],
    ["field.setAttribute('type', 'number');", false],
    ["el('input', { type: 'number', min: 0 });", false],
    ["el('button', { type: 'button', text: '+', onclick: more });", false],
    ["const less = el('button', 'icon');\nless.textContent = '\u2212';", false],
    ["const less = iconButton('button', 'Decrease');", false],
    ["const more = document.createElement('button');\nmore.type = 'button';\nmore.setAttribute('aria-label', 'Increase');", false],
  ])('are found in %s', (text, html) => {
    expect(steppers(text, html)).toHaveLength(1);
  });

  it.each([
    ['<input type="text" inputmode="decimal">', true],
    ['<input type="range" step="1">', true],
    ['<button type="button" aria-expanded="false">+</button>', true],
    ['<button type="button" aria-label="Zoom to rectangle (right click)"><svg></svg></button>', true],
    ["const add = el('button', 'icon add');\nadd.setAttribute('aria-label', 'Add panel');\nadd.append(icon('plus'));", false],
    ["iconButton('zoomIn', 'Zoom to rectangle (right click)');", false],
    ["const open = el('button');\nopen.setAttribute('aria-expanded', 'false');\nopen.textContent = '+';", false],
    ["if (typeof v === 'number' && input.type === 'number') take({ kind: 'number' });", false],
    ["const file = name.split(' ').join('-');", false],
  ])('are not found in %s', (text, html) => {
    expect(steppers(text, html)).toEqual([]);
  });
});
