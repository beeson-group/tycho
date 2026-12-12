import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { bannedComments, commentsOf, docstrings, hashComments, markupComments, publicApi, scriptComments, styleComments } from './comments.js';

const root = fileURLToPath(new URL('../..', import.meta.url));
const read = (path: string) => readFileSync(join(root, path), 'utf8');
const api = publicApi((path) => read(`web/${path}`));
const lineOf = (text: string, at: number) => text.slice(0, at).split('\n').length;

describe('comments', () => {
  it('are found in no tracked file outside talk/, which keeps the rules of tycho.talk, apart from the documentation of the public API, license notices, and the pragmas of zizmor', () => {
    const tracked = execFileSync('git', ['ls-files', '-z', '--', ':!talk/'], { cwd: root, encoding: 'utf8' })
      .split('\0')
      .filter((f) => f && lstatSync(join(root, f)).isFile());
    const hits = tracked.flatMap((file) => {
      const text = read(file);
      return bannedComments(file, text, api).map((c) => `${file}:${lineOf(text, c.at)}: ${c.text.slice(0, 100)}`);
    });
    expect(hits).toEqual([]);
  });

  it('are found in a script, but not in its strings, regular expressions, or template literals', () => {
    const script = [
      '#!/usr/bin/env node',
      "const a = 'http://x' + \"/* not */\" + `//${'y'}`;",
      'const b = /\\/\\/ not/g.test(a) ? x / 2 / 3 : `${{ c: `/x/` }.c}`;',
      'if (a) /re/.test(a); // one',
      '/* two */ const c = { d: 1 } / 2;',
      'const css = `',
      '  a { b: c; } /* three */',
      '  // four',
      '`;',
    ].join('\n');
    expect(scriptComments(script).map((c) => c.text)).toEqual(['// one', '/* two */', '/* three */', '// four']);
  });

  it('are found in markup, style, and a file of hash comments', () => {
    const html =
      '<p>a</p><!-- one --><script>const u = "<!-- x -->"; // two\n</script><script type="application/json">{"a": "//"}</script><style>a { b: "/*"; } /* three */</style>';
    expect(markupComments(html).map((c) => c.text)).toEqual(['<!-- one -->', '// two', '/* three */']);
    expect(styleComments('a { content: "/* x */"; } /* one */').map((c) => c.text)).toEqual(['/* one */']);
    expect(hashComments('#!/bin/sh\n# one\nrun: a "#b" # two').map((c) => c.text)).toEqual(['# one', '# two']);
  });

  it('include the docstring of a Python module, function, or class, but not a string assigned to a name', () => {
    const python = [
      '"""one',
      'more"""',
      'import a',
      'x = """not',
      '"""',
      'def f(a,',
      '      b):',
      "    'two'",
      '    return {',
      '        "k":',
      '            "not"}',
      'class C:',
      '',
      "    r'''three'''",
    ].join('\n');
    expect(docstrings(python).map((c) => c.text)).toEqual(['"""one', "'two'", "r'''three'''"]);
    expect(commentsOf('a.py', '# four\n' + python).map((c) => c.text)).toEqual(['# four', '"""one', "'two'", "r'''three'''"]);
  });

  it('may document a symbol that src/index.ts exports, and its public members, but nothing else', () => {
    const names = new Map([['src/a.ts', new Set(['A'])]]);
    const text = [
      '/** kept */',
      'export class A {',
      '  /** kept */',
      '  run(): void {}',
      '  /** banned */',
      '  private hidden(): void {}',
      '}',
      '/** banned */',
      'export function b(): void {}',
      '/** banned */',
      'function A2(): void {}',
      '// banned',
      'export const A3 = 1;',
    ].join('\n');
    expect(bannedComments('web/src/a.ts', text, names).map((c) => lineOf(text, c.at))).toEqual([5, 8, 10, 12]);
  });

  it('may document a public module of pytycho and its public names, but not a private name or a private module', () => {
    const python = [
      '"""kept"""',
      'class A:',
      '    """kept"""',
      '    def _b(self):',
      '        """banned"""',
      '    def c(self):',
      '        """kept"""',
      '# banned',
      'def _d():',
      '    """banned"""',
    ].join('\n');
    const kept = (file: string) => commentsOf(file, python).length - bannedComments(file, python, new Map()).length;
    expect(kept('src/pytycho/scene.py')).toBe(3);
    expect(kept('src/pytycho/_frames.py')).toBe(0);
    expect(kept('tests/test_scene.py')).toBe(0);
  });

  it('may be a license notice that opens with @license', () => {
    const text = '/**\n * @license Lucide, ISC License\n */\n/* the @license of x */\n';
    expect(bannedComments('web/src/runtime/icons.ts', text, new Map()).map((c) => c.text)).toEqual(['/* the @license of x */']);
  });

  it('may contain the pragmas of zizmor in a workflow', () => {
    const yaml = 'on:\n  pull_request_target: # zizmor: ignore[dangerous-triggers]\n# banned\n';
    expect(bannedComments('.github/workflows/x.yml', yaml, new Map()).map((c) => c.text)).toEqual(['# banned']);
  });
});
