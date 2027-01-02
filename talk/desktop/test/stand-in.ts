import { app, dialog, utilityProcess, type SaveDialogOptions } from 'electron';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Update } from '../../app/web/src/desktop.ts';
import { startDesktop, type Desktop, type System } from '../app.ts';
import { chooseFile } from '../choose-file.ts';
import { updateSession } from '../update.ts';

app.setActivationPolicy?.('accessory');
const fork = utilityProcess.fork.bind(utilityProcess);
utilityProcess.fork = (path, args, options) => {
  const child = fork(path, args, { ...options, stdio: 'pipe' });
  for (const output of [child.stdout, child.stderr]) output?.on('data', (text: Buffer) => process.stderr.write(text));
  return child;
};
export const dir = process.env.TYCHO_DESKTOP_TEST_DIR!;
export const pictures = process.env.TYCHO_DESKTOP_TEST_PICTURES;
app.setPath('userData', join(dir, 'data'));
app.setPath('sessionData', join(dir, 'session'));

export const place = join(dir, 'place');
mkdirSync(place, { recursive: true });
export const chromeStarted = join(dir, 'chrome-started');
const chrome = join(dir, 'chrome.sh');
writeFileSync(chrome, `#!/bin/sh\necho started > '${chromeStarted}'\n`);
chmodSync(chrome, 0o755);
process.env.CHROME_PATH = chrome;
export const calls: unknown[][] = [];
export const answers: { login: boolean; folder: string | null; file: string | null; second: { id: number; bounds: Electron.Rectangle } | null } = {
  login: false,
  folder: place,
  file: null,
  second: null,
};
export const updates: { changed: (update: Update) => void; found: Update | null } = { changed: () => {}, found: { status: 'none' } };
export const trustReleaseServer = () => updateSession().setCertificateVerifyProc(({ hostname }, answer) => answer(hostname === '127.0.0.1' ? 0 : -3));
dialog.showSaveDialog = async (_window: unknown, options?: SaveDialogOptions) => {
  calls.push(['save', options?.defaultPath]);
  return { canceled: !answers.file, filePath: answers.file ?? '' };
};
export const system: System = {
  visible: false,
  chooseFolder: async (_window, from) => (calls.push(['choose', from]), answers.folder),
  chooseFile,
  showInFinder: (folder) => void calls.push(['show', folder]),
  openExternal: (url) => void calls.push(['external', url]),
  keychain: {
    seal: async (text) => Buffer.from(text).toString('base64'),
    open: async (sealed) => Buffer.from(sealed, 'base64').toString(),
  },
  openAtLogin: () => answers.login,
  setOpenAtLogin: (on) => void (answers.login = on),
  secondDisplay: () => answers.second,
  updates: (changed) => {
    updates.changed = changed;
    return {
      check: async () => {
        if (!updates.found) throw new Error('offline');
        changed(updates.found);
        return updates.found;
      },
      download: async () => void calls.push(['download']),
      install: async () => void calls.push(['install']),
    };
  },
};

const PROBE_MS = 2000;
export const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
export async function until<T>(read: () => Promise<T> | T, what: string, ms = 15_000): Promise<T> {
  for (const end = Date.now() + ms; ; await sleep(30)) {
    const value = await Promise.race([
      Promise.resolve()
        .then(read)
        .catch(() => null as T),
      sleep(PROBE_MS) as Promise<T>,
    ]);
    if (value) return value;
    assert.ok(Date.now() < end, `timed out waiting for ${what}`);
  }
}

export type Page = { webContents: Electron.WebContents };
export const inPage = <T>(window: Page, code: string): Promise<T> => window.webContents.executeJavaScript(code, true) as Promise<T>;
export const call = async <T>({ webContents: { debugger: page } }: Page, run: string, ...values: unknown[]): Promise<T> => {
  if (!page.isAttached()) page.attach('1.3');
  const { result: root } = await page.sendCommand('Runtime.evaluate', { expression: 'window' });
  const { result, exceptionDetails } = await page.sendCommand('Runtime.callFunctionOn', {
    objectId: root.objectId,
    functionDeclaration: run,
    arguments: values.map((value) => ({ value })),
    awaitPromise: true,
    returnByValue: true,
    userGesture: true,
  });
  assert.equal(exceptionDetails, undefined);
  return result.value as T;
};
const PRESS = `function (selector, text) {
  const found = [...document.querySelectorAll(selector)].find((e) => text === undefined || e.textContent.trim() === text);
  found?.click();
  return !!found;
}`;
const MAKE_TALK = `function (body) {
  return fetch('/api/projects', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json()).then((d) => d.project.id);
}`;
export const press = (window: Page, selector: string, text?: string) => until(() => call<boolean>(window, PRESS, selector, text), `${selector} ${text ?? ''}`);
export const picture = async (window: Page, name: string) => {
  const capture = () => window.webContents.capturePage(undefined, { stayHidden: true });
  await capture();
  await sleep(300);
  const image = await capture();
  assert.ok(!image.isEmpty(), name);
  if (pictures) writeFileSync(join(pictures, `${name}.png`), image.toPNG());
};
const COVERS = `['.tile .thumb img', '.tile'].map((at) => document.querySelectorAll(at).length)`;
export const covered = async (home: Page, atLeast: number) => {
  for (let before = -1, all = Infinity; before < Math.max(all, atLeast); ) {
    const counts = () => inPage<number[]>(home, COVERS).then((now) => (now[0] > before || (now[0] >= atLeast && now[0] === now[1])) && now);
    [before, all] = (await until(counts, `the next cover after ${before} of ${all}`)) as number[];
  }
};
export const originOf = (page: Electron.WebContents) => (URL.canParse(page.getURL()) ? new URL(page.getURL()).origin : '');
export const deckFrame = (window: Page) => window.webContents.mainFrame.framesInSubtree.find((f) => f.origin.includes('-deck.'));
export const inDeck = <T>(window: Page, code: string) => deckFrame(window)!.executeJavaScript(code, true) as Promise<T>;

export const inFront = ({ home, cached }: Desktop) => (cached.inFront && !home.getVisible() ? 'talk' : !cached.inFront && home.getVisible() ? 'home' : 'mixed');
export const editorOf = async (window: Page) => {
  await until(() => deckFrame(window) && inDeck(window, `!!document.querySelector('.beeson-edit-top') && !!window.Reveal?.isReady()`), 'the editor');
};
export const makeTalk = (home: Page, title: string, template = 'blank') => call<string>(home, MAKE_TALK, { title, template });
export const block = (window: Page) => window.webContents.mainFrame.executeJavaScript(`setTimeout(() => { for (;;); }), true`);

export const runIn = (work: (desktop: Desktop) => Promise<void>) =>
  startDesktop(system)
    .then(work)
    .then(
      () => 0,
      (e: Error) => (process.stderr.write(`${e.stack}\n`), 1),
    )
    .then((code) => {
      app.on('quit', () => app.exit(code));
      app.quit();
    });

export type TraceEvent = { name: string; ph: string; pid: number; tid: number; ts: number; dur?: number; args: Record<string, unknown> };
export async function traced<Event extends TraceEvent>({ webContents }: Page, includedCategories: string[], work: () => Promise<unknown>): Promise<Event[]> {
  const tools = webContents.debugger;
  if (!tools.isAttached()) tools.attach('1.3');
  await tools.sendCommand('Tracing.start', { transferMode: 'ReturnAsStream', traceConfig: { includedCategories } });
  await work();
  const ended = new Promise<string>((done) =>
    tools.on('message', (_event, method, { stream }: { stream: string }) => method === 'Tracing.tracingComplete' && done(stream)),
  );
  await tools.sendCommand('Tracing.end');
  const handle = await ended;
  let text = '';
  for (let end = false; !end;) {
    const { data, eof, base64Encoded } = (await tools.sendCommand('IO.read', { handle, size: 4 << 20 })) as {
      data: string;
      eof: boolean;
      base64Encoded?: boolean;
    };
    text += base64Encoded ? Buffer.from(data, 'base64').toString('utf8') : data;
    end = eof;
  }
  return (JSON.parse(text) as { traceEvents: Event[] }).traceEvents;
}
