import { app, nativeTheme } from 'electron';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Desktop } from '../../app.ts';
import { chooseFile } from '../../choose-file.ts';
import { SWITCH } from '../../launch-export.ts';
import { answers, calls, chromeStarted, dir, editorOf, inDeck, inFront, inPage, makeTalk, picture, sleep, until } from '../stand-in.ts';

const ANSWER_MS = 2000;
const exportsPlace = join(dir, 'exports');
const plain = (title: string) => `<section><h2>${title}</h2><p>The words of this slide.</p></section>`;

const LIST: [string, string[]] =
  process.platform === 'win32'
    ? ['powershell.exe', ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.CommandLine)" }']]
    : ['/bin/ps', ['-axww', '-o', 'pid=,ppid=,command=']];

function exportProcesses(): number[] {
  const all = execFileSync(...LIST, { encoding: 'utf8', maxBuffer: 1 << 26 })
    .split(/\r?\n/)
    .map((line) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line))
    .filter((match) => match !== null)
    .map(([, pid, parent, command]) => ({ pid: Number(pid), parent: Number(parent), command: command! }));
  const below = (pid: number): typeof all => all.filter(({ parent }) => parent === pid).flatMap((child) => [child, ...below(child.pid)]);
  const roots = below(process.pid).filter(({ command }) => command.includes(SWITCH));
  return [...roots, ...roots.flatMap(({ pid }) => below(pid))].map(({ pid }) => pid);
}

const openTalk = async (desktop: Desktop, title: string) => {
  const id = await makeTalk(desktop.home, title);
  desktop.cached.open(id);
  await until(() => inFront(desktop) === 'talk' && desktop.window.webContents.getURL().endsWith(id), title);
  await editorOf(desktop.window);
  await until(() => inDeck(desktop.window, `document.querySelector('.beeson-session-share')?.checkVisibility() === false`), 'the editor of the app');
};

const exportTo = async ({ window }: Desktop, format: 'pdf' | 'pptx', name: string | null) => {
  answers.file = name && join(exportsPlace, name);
  const asked = calls.length;
  await inDeck(window, `void window.BeesonEditor.exec('file.export.${format}')`);
  await until(() => inDeck(window, `!!document.querySelector('dialog.export-own[open]')`), 'the dialog');
  await inDeck(window, `document.querySelector('dialog.export-own button[value=export]').click()`);
  await until(() => calls.slice(asked).some(([call]) => call === 'save'), 'the Save dialog');
  return calls.slice(asked).find(([call]) => call === 'save')![1];
};
const rows = ({ window }: Desktop) => inPage<string[]>(window, `[...document.querySelectorAll('.exports .row')].map((e) => e.textContent)`);
const toast = ({ window }: Desktop) => inPage<string | undefined>(window, `document.querySelector('.toast')?.textContent`);

const click = async ({ window }: Desktop, selector: string, count: number) => {
  const at = await inDeck<{ x: number; y: number }>(
    window,
    `(() => { const r = document.querySelector('${selector}').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
  );
  const frame = await inPage<{ x: number; y: number }>(window, `(() => { const { x, y } = document.querySelector('iframe').getBoundingClientRect(); return { x, y }; })()`);
  const { debugger: tools } = window.webContents;
  if (!tools.isAttached()) tools.attach('1.3');
  for (let n = 1; n <= count; n++)
    for (const type of ['mousePressed', 'mouseReleased'])
      await tools.sendCommand('Input.dispatchMouseEvent', { type, x: at.x + frame.x, y: at.y + frame.y, button: 'left', clickCount: n });
};

const within = async (run: () => Promise<unknown>, what: string) => {
  const at = performance.now();
  await run();
  assert.ok(performance.now() - at < ANSWER_MS, `${what} took ${Math.round(performance.now() - at)} ms`);
};

export const checks: [string, (desktop: Desktop) => Promise<void>][] = [
  [
    'the Save dialog proposes the name of the talk in Downloads, and later in the folder of the export before',
    async ({ window }) => {
      const proposed = async (name: string, last: string | null) => {
        await chooseFile(window, name, last);
        return calls.at(-1)![1];
      };
      const downloads = app.getPath('downloads');
      assert.equal(await proposed('Low Energy.pdf', null), join(downloads, 'Low Energy.pdf'));
      assert.equal(await proposed('A/B: "C"?.pptx', join(dir, 'gone', 'x.pptx')), join(downloads, 'A-B- -C--.pptx'));
      assert.equal(await proposed('Low Energy.pdf', join(dir, 'x.pptx')), join(dir, 'Low Energy.pdf'));
    },
  ],
  [
    'two exports are written to their places while the editor is used, and a canceled Save dialog starts none',
    async (desktop) => {
      const { window, cached } = desktop;
      mkdirSync(exportsPlace, { recursive: true });
      await openTalk(desktop, 'Exported');
      const index = join(dir, 'data', 'talks', 'talk-exported', 'index.html');
      const html = readFileSync(index, 'utf8');
      const [start, end] = [html.indexOf('<section'), html.lastIndexOf('</section>') + '</section>'.length];
      writeFileSync(index, `${html.slice(0, start)}${['One', 'Two', 'Three'].map(plain).join('\n')}${html.slice(end)}`);
      await until(() => inDeck(window, `document.querySelectorAll('.reveal .slides > section').length === 3`), 'the three slides');

      await exportTo(desktop, 'pdf', null);
      await sleep(300);
      assert.deepEqual([await rows(desktop), await toast(desktop)], [[], undefined]);

      assert.equal(await exportTo(desktop, 'pptx', 'one.pptx'), join(app.getPath('downloads'), 'Exported.pptx'));
      assert.equal(await exportTo(desktop, 'pdf', 'two.pdf'), join(exportsPlace, 'Exported.pdf'));
      await until(async () => (await rows(desktop)).length === 2, 'both rows');
      for (const theme of ['light', 'dark'] as const) {
        nativeTheme.themeSource = theme;
        await picture(window, `exports-${theme}`);
      }
      nativeTheme.themeSource = 'system';
      assert.ok((await rows(desktop)).length > 0);

      await within(
        () => inDeck(window, `Reveal.slide(1), new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(Reveal.getState().indexh))))`),
        'a slide change',
      );
      const words = '.reveal .slides section.present p';
      await click(desktop, words, 2);
      await until(() => inDeck(window, `document.activeElement?.isContentEditable === true`), 'the text to be edited');
      await within(async () => {
        await window.webContents.insertText('Typed meanwhile. ');
        await until(() => inDeck(window, `document.querySelector('${words}').textContent.includes('Typed meanwhile.')`), 'the typed words');
      }, 'typing');
      await until(() => readFileSync(index, 'utf8').includes('Typed meanwhile.'), 'the saved words');

      await until(async () => (await rows(desktop)).length === 0, 'the end of both exports', 60_000);
      assert.equal(await toast(desktop), undefined);
      assert.deepEqual(readdirSync(exportsPlace).sort(), ['one.pptx', 'two.pdf']);
      assert.equal(readFileSync(join(exportsPlace, 'one.pptx')).subarray(0, 2).toString(), 'PK');
      const pdf = readFileSync(join(exportsPlace, 'two.pdf')).toString('latin1');
      assert.ok(pdf.startsWith('%PDF-') && pdf.trimEnd().endsWith('%%EOF'));
      assert.ok(!existsSync(join(dir, 'data', 'exports')) || readdirSync(join(dir, 'data', 'exports')).length === 0);
      await until(() => exportProcesses().length === 0, 'the end of the processes');
      assert.ok(readdirSync(join(dir, 'data', 'talks', 'talk-exported')).every((name) => !/\.(pdf|pptx)$/.test(name)));
      assert.equal(existsSync(chromeStarted), false);
      cached.home();
    },
  ],
];

export const last: (typeof checks)[number] = [
  'an app that quits during an export leaves no process and no file behind',
  async ({ home }) => {
    mkdirSync(exportsPlace, { recursive: true });
    const file = join(exportsPlace, 'quit.pdf');
    const id = await makeTalk(home, 'Quit', 'demo');
    const asked = { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ format: 'pdf', mode: 'dark', to: file }) };
    assert.ok(await inPage(home, `fetch('/api/projects/${id}/exports', ${JSON.stringify(asked)}).then((r) => r.ok)`));
    const pids = await until(() => {
      const all = exportProcesses();
      return all.length > 1 && all;
    }, 'the processes of the export');
    writeFileSync(join(dir, 'left.json'), JSON.stringify({ pids, file }));
  },
];
