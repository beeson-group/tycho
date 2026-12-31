import { app, BrowserWindow, Menu, webContents } from 'electron';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { join } from 'node:path';
import { startDesktop, type Desktop, type System } from '../../app.ts';

app.setActivationPolicy?.('accessory');
const dir = process.env.TYCHO_DESKTOP_TEST_DIR!;
const pictures = process.env.TYCHO_DESKTOP_TEST_PICTURES;
app.setPath('userData', join(dir, 'data'));
app.setPath('sessionData', join(dir, 'session'));

const place = join(dir, 'place');
mkdirSync(place);
const calls: unknown[][] = [];
let login = false;
let chosen: string | null = place;
const system: System = {
  visible: false,
  chooseFolder: async (_window, from) => (calls.push(['choose', from]), chosen),
  showInFinder: (folder) => void calls.push(['show', folder]),
  openExternal: (url) => void calls.push(['external', url]),
  openAtLogin: () => login,
  setOpenAtLogin: (on) => void (login = on),
};

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
async function until<T>(read: () => Promise<T> | T, what: string, ms = 15_000): Promise<T> {
  for (const end = Date.now() + ms; ; await sleep(30)) {
    const value = await Promise.resolve().then(read).catch(() => null as T);
    if (value) return value;
    assert.ok(Date.now() < end, `timed out waiting for ${what}`);
  }
}

type Page = { webContents: Electron.WebContents };
const inPage = <T>(window: Page, code: string): Promise<T> => window.webContents.executeJavaScript(code, true) as Promise<T>;
const press = (window: Page, selector: string, text?: string) =>
  until(() => inPage<boolean>(window, `(() => { const e = [...document.querySelectorAll('${selector}')].find((e) => ${text ? `e.textContent.trim() === ${JSON.stringify(text)}` : 'true'}); e?.click(); return !!e; })()`), `${selector} ${text ?? ''}`);
const picture = async (window: Page, name: string) => {
  const image = await window.webContents.capturePage(undefined, { stayHidden: true });
  assert.ok(!image.isEmpty(), name);
  if (pictures) writeFileSync(join(pictures, `${name}.png`), image.toPNG());
};
const listensOn = (host: string, port: number) =>
  new Promise<boolean>((done) => {
    const socket = connect({ host, port });
    socket.once('connect', () => (socket.destroy(), done(true)));
    socket.once('error', () => done(false));
  });
const deckFrame = (window: Page) => window.webContents.mainFrame.framesInSubtree.find((f) => f.origin.includes('-deck.'));
const inDeck = <T>(window: Page, code: string) => deckFrame(window)!.executeJavaScript(code, true) as Promise<T>;

const inFront = ({ home, cached }: Desktop) => (cached.inFront && !home.getVisible() ? 'talk' : !cached.inFront && home.getVisible() ? 'home' : 'mixed');
const editorOf = async (window: Page) => {
  await until(() => deckFrame(window) && inDeck(window, `!!document.querySelector('.beeson-edit-top') && !!window.Reveal?.isReady()`), 'the editor');
};
const makeTalk = (home: Page, title: string, template = 'blank') =>
  inPage<string>(home, `fetch('/api/projects', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: '${title}', template: '${template}' }) }).then((r) => r.json()).then((d) => d.project.id)`);

const checks: [string, (desktop: Desktop) => Promise<void>][] = [
  [
    'the home page is displayed at the start, with the cog and without a sign-in',
    async ({ window, home }) => {
      assert.equal(await until(() => inPage<string>(home, `document.querySelector('.me')?.getAttribute('aria-label')`), 'the cog'), 'Settings');
      assert.equal(window.isVisible(), false);
      assert.equal(await inPage(home, `typeof require + typeof process`), 'undefinedundefined');
    },
  ],
  [
    'a request from outside the app is refused',
    async ({ origin }) => {
      const port = Number(new URL(origin()).port);
      for (const path of ['/', '/api/projects', '/api/config']) assert.equal((await fetch(`http://127.0.0.1:${port}${path}`)).status, 403, path);
      assert.equal(await listensOn('::1', port), false);
    },
  ],
  [
    'New Talk makes a folder and opens the editor, and an edit is saved into the folder',
    async (desktop) => {
      const { window, home } = desktop;
      await press(home, 'button', 'New Talk');
      await until(() => inPage(home, `!!document.querySelector('.dialog input[name=title]')`), 'the dialog');
      await inPage(home, `document.querySelector('.dialog input[name=title]').focus()`);
      await home.webContents.insertText('Low Energy');
      await press(home, '.dialog button', 'Create');
      const folder = join(dir, 'data', 'talks', 'talk-low-energy');
      await until(() => existsSync(join(folder, 'index.html')), 'the folder');
      await until(() => inFront(desktop) === 'talk', 'the talk in front');
      await editorOf(window);
      await until(() => inDeck(window, `document.querySelector('.beeson-session-share')?.checkVisibility() === false`), 'the editor without Share');
      assert.equal(await inDeck(window, `typeof window.tychoDesktop`), 'undefined');
      await sleep(500);
      await picture(window, 'editor');
      const file = join(folder, 'index.html');
      writeFileSync(file, readFileSync(file, 'utf8').replace('Start editing here.', 'Written by an agent.'));
      await until(() => inDeck(window, `document.querySelector('.reveal .slides').textContent.includes('Written by an agent.')`), 'the edit of the file in the editor');
    },
  ],
  [
    'the talk stays rendered below the home page, and a click on it only reveals it',
    async (desktop) => {
      const { window, home } = desktop;
      await inDeck(window, `window.kept = true`);
      await inDeck(window, `document.querySelector('.beeson-session-back').click()`);
      await until(() => inFront(desktop) === 'home', 'the home page in front');
      await press(home, '.tile .thumb');
      await until(() => inFront(desktop) === 'talk', 'the talk in front');
      assert.equal(await inDeck(window, `window.kept`), true);
      const other = await makeTalk(home, 'Other');
      desktop.cached.home();
      await press(home, '[aria-label="Open Other"]');
      await until(() => inFront(desktop) === 'talk' && window.webContents.getURL().endsWith(other), 'the other talk in front');
      desktop.cached.home();
      desktop.cached.shortOfMemory(true);
      await until(() => window.webContents.getURL() === 'about:blank', 'the talk given up');
      desktop.cached.shortOfMemory(false);
      await until(() => window.webContents.getURL().endsWith(other), 'the talk cached again');
    },
  ],
  [
    'File > Open Folder… opens a folder, and Settings… opens the Settings window',
    async (desktop) => {
      const { window, home } = desktop;
      const other = join(place, 'other');
      cpSync(join(import.meta.dirname, '..', '..', '..', 'index.html'), join(other, 'index.html'));
      chosen = other;
      const items = Menu.getApplicationMenu()!.items;
      const before = window.webContents.getURL();
      items.find((i) => i.label === 'File')!.submenu!.items.find((i) => i.label === 'Open Folder…')!.click();
      await until(() => window.webContents.getURL() !== before && window.webContents.getURL().includes('/project/'), 'the opened talk');
      await until(() => inFront(desktop) === 'talk', 'the opened talk in front');
      desktop.cached.home();
      items[0]!.submenu!.items.find((i) => i.label === 'Settings…')!.click();
      await until(() => inPage(home, `document.querySelector('.dialog input.field')?.value === 'talk-<title>'`), 'the settings');
      assert.equal(await inPage(home, `document.querySelector('.dialog [type=checkbox]').checked`), false);
      await picture(home, 'settings');
      await press(home, '.dialog [type=checkbox]');
      await until(() => login, 'Open at Login');
      await press(home, '.dialog button', 'Done');
    },
  ],
  [
    'a link to the web is opened in the browser of the system',
    async ({ window, home, origin }) => {
      await inPage(home, `void window.open('https://example.org/')`);
      await inPage(home, `location.assign('https://example.org/away')`);
      await until(() => calls.filter(([name]) => name === 'external').length === 2, 'both links');
      assert.ok(home.webContents.getURL().startsWith(origin()));
    },
  ],
  [
    'the app is still running after its window was closed',
    async ({ window, home, server }) => {
      window.close();
      await sleep(300);
      assert.equal(window.isDestroyed(), false);
      assert.ok(server().pid);
      assert.equal(await inPage(home, `fetch('/api/projects').then((r) => r.status)`), 200);
    },
  ],
  [
    'the home page is displayed again after the server ended without being asked to',
    async ({ home, server, origin }) => {
      const pid = server().pid!;
      process.kill(pid, 'SIGKILL');
      await until(() => server().pid && server().pid !== pid, 'another server');
      await until(() => home.webContents.getURL().startsWith(origin()) && inPage(home, `!!document.querySelector('.me') && fetch('/api/projects').then((r) => r.ok)`), 'the home page');
    },
  ],
  [
    'the covers of the home page are made by the app',
    async ({ window, home, origin }) => {
      for (const [title, template] of [['Halo Orbits', 'demo'], ['Reading Group', 'blank']]) await inPage(home, `fetch('/api/projects', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: '${title}', template: '${template}' }) }).then((r) => r.status)`);
      await home.webContents.loadURL(`${origin()}/`);
      await until(() => inPage(home, `document.querySelectorAll('.tile').length >= 2 && document.querySelectorAll('.tile .thumb img').length === document.querySelectorAll('.tile').length`), 'the covers', 12_000);
      assert.ok(BrowserWindow.getAllWindows().every((w) => !w.isVisible()));
      const contrasts = `Promise.all([...document.querySelectorAll('.tile .thumb img')].map(async (image) => {
        await image.decode();
        const canvas = new OffscreenCanvas(64, 36);
        const pen = canvas.getContext('2d');
        pen.drawImage(image, 0, 0, 64, 36);
        const lights = pen.getImageData(0, 0, 64, 36).data.filter((_, i) => i % 4 === 0);
        return Math.max(...lights) - Math.min(...lights);
      }))`;
      for (const contrast of await inPage<number[]>(home, contrasts)) assert.ok(contrast > 60, `a cover has a contrast of ${contrast}`);
      await sleep(300);
      await picture(home, 'home');
    },
  ],
];

const only = process.argv.at(-1)!.startsWith('--only=') ? process.argv.at(-1)!.slice(7) : '';
startDesktop(system).then(async (desktop) => {
  let failed = 0;
  for (const [name, run] of checks) {
    if (only && !name.includes(only)) continue;
    const at = performance.now();
    try {
      await run(desktop);
      console.log(`ok   ${name} (${Math.round(performance.now() - at)} ms)`);
    } catch (e) {
      failed++;
      console.log(`FAIL ${name}\n${(e as Error).stack}`);
      if (pictures) {
        await picture(desktop.window, `failed-${failed}-talk`).catch(() => {});
        await picture(desktop.home, `failed-${failed}-home`).catch(() => {});
      }
    }
  }
  assert.equal(webContents.getAllWebContents().some((c) => c.getURL().startsWith('https://example.org')), false);
  const server = desktop.server();
  app.on('quit', () => {
    console.log(server.pid === undefined ? 'ok   the server ends with the app' : 'FAIL the server is still running');
    process.exitCode = failed ? 1 : 0;
  });
  process.exitCode = failed ? 1 : 0;
  app.quit();
}, (e: Error) => {
  console.log(`FAIL the start\n${e.stack}`);
  app.exit(1);
});
