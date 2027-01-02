import { app, BrowserWindow, Menu, nativeTheme, screen, session, webContents } from 'electron';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { join } from 'node:path';
import { LABELS, MARKS, SHOW_PLACE } from '../../../app/web/src/desktop-labels.ts';
import { checksum } from '../../../src/session/patch.ts';
import { startDesktop, type Desktop } from '../../app.ts';
import { openJournals } from '../../journal.ts';
import {
  answers,
  block,
  calls,
  covered,
  deckFrame,
  dir,
  editorOf,
  inDeck,
  inFront,
  inPage,
  makeTalk,
  originOf,
  picture,
  pictures,
  place,
  press,
  sleep,
  system,
  until,
} from '../stand-in.ts';
import { checks as exportChecks, last } from './exports.ts';
import { checks as menuBarChecks } from './menu-bar.ts';
import { checks as updateChecks } from './update.ts';
import { checks as windowChecks } from './window.ts';

const NEEDS_A_GPU = 'a talk below the home page keeps no graphics of the scenes on its other slides';
const runnerWithoutGpu = !!process.env.CI && process.platform === 'darwin' && process.arch === 'x64';
const ANSWER_MS = 1000;
const LIMIT_MS = 60_000;
const LIVE = `[...document.querySelectorAll('.reveal .slides tycho-viewer')].find((v) => v.renderer?.live)`;
const TO_THE_SCENE = `(Reveal.slide(Reveal.getSlides().findIndex((s) => s.querySelector('tycho-viewer'))), false)`;
const RELEASED_BY_THE_HOME_PAGE = `new Promise((done) => {
  const { renderer } = ${LIVE};
  renderer.release = () => {
    const covered = window.event?.data?.type === 'slides:covered';
    delete renderer.release;
    renderer.release();
    queueMicrotask(() => done(covered && !${LIVE}));
  };
  Reveal.slide(0);
  document.querySelector('.beeson-session-back').click();
})`;
const UNSENT = ' Not sent yet.';
const WRITE_UNSENT = `(() => {
  const text = [...document.querySelectorAll('.reveal .slides p')].find((p) => p.textContent.includes('Start editing here.'));
  const { h, v } = Reveal.getIndices(text.closest('.slides section'));
  Reveal.slide(h, v);
  text.focus();
  getSelection().selectAllChildren(text);
  getSelection().collapseToEnd();
  return document.activeElement === text && document.execCommand('insertText', false, '${UNSENT}');
})()`;
const KEPT_UNSENT = `(async () => {
  const answerOf = (asked) => new Promise((done, fail) => Object.assign(asked, { onsuccess: () => done(asked.result), onerror: () => fail(asked.error) }));
  if (!(await indexedDB.databases()).some(({ name }) => name === 'beeson-session')) return false;
  const copies = await answerOf(indexedDB.open('beeson-session'));
  const rows = await answerOf(copies.transaction('copies').objectStore('copies').getAll());
  copies.close();
  return rows.some(({ mine }) => mine.includes('${UNSENT}'));
})()`;
const SLOWED = 20;
const SILENT_MS = 6000;
const FIGURE = 'a TikZ figure is compiled without LaTeX and without a request to another computer';

const listensOn = (host: string, port: number) =>
  new Promise<boolean>((done) => {
    const socket = connect({ host, port });
    socket.once('connect', () => (socket.destroy(), done(true)));
    socket.once('error', () => done(false));
  });

const fromMenu = (label: string) =>
  Menu.getApplicationMenu()!
    .items.flatMap((i) => i.submenu?.items ?? [])
    .find((i) => i.label === label)!
    .click();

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
      await until(
        () => inDeck(window, `document.querySelector('.reveal .slides').textContent.includes('Written by an agent.')`),
        'the edit of the file in the editor',
      );
    },
  ],
  [
    'a change is written through to the disk in the journal, on each system',
    async () => {
      const [before, after] = ['<p>Before</p>', '<p>After</p>'];
      const folder = join(dir, 'journal-of-the-check');
      const messages: string[] = [];
      const journals = openJournals(folder, (message) => messages.push(message));
      const journal = journals.of('talk');
      journal.read(before, () => null);
      journal.record({ v: '1:0', client: 'ann', author: 'Ann', seq: 1, time: 0, patches: [{ start: 3, end: 9, text: 'After' }], sum: checksum(after) }, after);
      assert.deepEqual([messages, journal.failed], [[], false]);
      assert.equal(journals.of('talk').read(before, () => null)?.text, after);
      journals.close();
    },
  ],
  [
    'the History panel has the button GitHub, since the computer or the app has a git',
    async ({ window }) => {
      await inDeck(window, `document.querySelector('.beeson-session-clock').click()`);
      await until(() => inDeck(window, `document.querySelector('.beeson-session-github')?.checkVisibility()`), 'the button GitHub');
      await picture(window, 'history');
      await inDeck(window, `document.querySelector('.beeson-session-clock').click()`);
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
      desktop.cached.home();
      await inPage(home, `window.tychoDesktop.openTalk(${JSON.stringify(window.webContents.getURL().split('/').at(-1))}, 'history')`);
      await until(() => inFront(desktop) === 'talk', 'the talk in front');
      await until(() => inDeck(window, `document.querySelector('.beeson-session-clock').getAttribute('aria-pressed') === 'true'`), 'the History panel');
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
    NEEDS_A_GPU,
    async (desktop) => {
      const { window, home, cached } = desktop;
      const id = await makeTalk(home, 'Scenes', 'demo');
      cached.home();
      await press(home, '[aria-label="Open Scenes"]');
      await until(() => inFront(desktop) === 'talk' && window.webContents.getURL().endsWith(id), 'the talk in front');
      await editorOf(window);
      await until(() => inDeck(window, `!!${LIVE} || ${TO_THE_SCENE}`), 'the scene');
      await until(() => inDeck(window, `${LIVE} ? ${RELEASED_BY_THE_HOME_PAGE} : ${TO_THE_SCENE}`), 'the scene released by the home page');
      await until(() => inFront(desktop) === 'home', 'the home page in front');
    },
  ],
  [
    FIGURE,
    async ({ window, home, cached }) => {
      const others: string[] = [];
      session.defaultSession.webRequest.onBeforeRequest(({ url }, answer) => {
        const { protocol, hostname } = new URL(url);
        const other = /^(?:http|ws)s?:$/.test(protocol) && !/^(?:127\.0\.0\.1|(?:.+\.)?localhost)$/.test(hostname);
        if (other) others.push(url);
        answer({ cancel: other });
      });
      const id = await makeTalk(home, 'Figures', 'demo');
      cached.open(id);
      await until(() => window.webContents.getURL().endsWith(id), 'the talk');
      await editorOf(window);
      const figure = join(dir, 'data', 'talks', 'talk-figures', 'tikz', 'cr3bp');
      const before = readFileSync(`${figure}.js`, 'utf8');
      writeFileSync(`${figure}.tex`, '\\begin{tikzpicture}\\draw (0,0) -- (1,1);\\end{tikzpicture}\n');
      await until(() => readFileSync(`${figure}.js`, 'utf8') !== before, 'the figure', 60_000);
      session.defaultSession.webRequest.onBeforeRequest(null);
      assert.deepEqual(others, []);
      cached.home();
    },
  ],
  [
    'a talk that is opened while another one is being loaded is displayed',
    async (desktop) => {
      const { window, home, cached } = desktop;
      const talks = [await makeTalk(home, 'One'), await makeTalk(home, 'Two')];
      for (const wait of [0, 5, 10, 15, 20, 30, 40, 60]) {
        const [before, id] = talks.reverse();
        cached.home();
        const started = new Promise<void>((done) => window.webContents.once('did-start-navigation', () => done()));
        cached.cache(null);
        cached.cache(before!);
        await started;
        await sleep(wait);
        cached.open(before!);
        cached.open(id!);
        await until(() => inFront(desktop) === 'talk' && window.webContents.getURL().endsWith(id!), `the talk opened ${wait} ms after the other`, 5000);
      }
      cached.home();
    },
  ],
  [
    'a talk that is opened while another one is being loaded is displayed, also when the address of the deck before it changed',
    async (desktop) => {
      const { window, home, cached } = desktop;
      const page = window.webContents;
      const talks = [await makeTalk(home, 'Three'), await makeTalk(home, 'Four')];
      const last = await makeTalk(home, 'Last');
      await inPage(home, `localStorage.setItem('tycho-talk-last-talk', '${last}')`);
      const requests = session.defaultSession.webRequest;
      const urls = [`http://*/project/${last}`];
      cached.open(talks[0]!);
      for (const wait of [0, 1, 2, 3, 5, 8, 12, 20]) {
        const [id, before] = talks.reverse();
        await until(() => inFront(desktop) === 'talk' && page.getURL().endsWith(before!), `the talk before, ${wait}`);
        await editorOf(window);
        requests.onBeforeRequest({ urls }, (_details, answer) => {
          page.once('did-navigate-in-page', () => answer({}));
          void inDeck(window, `history.replaceState(null, '', '#/' + Math.random())`);
        });
        const answered = new Promise<void>((done) => requests.onResponseStarted({ urls }, () => done()));
        cached.home();
        await answered;
        await sleep(wait);
        cached.open(id!);
        await until(() => inFront(desktop) === 'talk' && page.getURL().endsWith(id!), `the talk opened ${wait} ms after the answer for the other`, 5000);
      }
      requests.onBeforeRequest(null);
      requests.onResponseStarted(null);
      cached.home();
    },
  ],
  [
    'a talk whose page failed to load is displayed after a second click',
    async (desktop) => {
      const { window, home, cached } = desktop;
      const page = window.webContents;
      const id = await makeTalk(home, 'Fails Once');
      cached.home();
      const requests = session.defaultSession.webRequest;
      let failed = false;
      const look = (_event: unknown, _code: number, _text: string, url: string) => void (failed ||= url.endsWith(id));
      page.on('did-fail-load', look);
      requests.onBeforeRequest({ urls: [`http://*/project/${id}`] }, (_details, answer) => answer({ cancel: true }));
      cached.open(id);
      await until(() => failed, 'the failed load');
      page.off('did-fail-load', look);
      requests.onBeforeRequest(null);
      await sleep(200);
      assert.equal(inFront(desktop), 'home');
      cached.open(id);
      await until(() => inFront(desktop) === 'talk' && page.getURL().endsWith(id), 'the talk after the second click', 5000);
      cached.home();
    },
  ],
  [
    'a talk is not left before its edits are saved, and the talk that was opened last is then displayed once',
    async (desktop) => {
      const { window, home, cached } = desktop;
      const page = window.webContents;
      const [edited, second, third] = [await makeTalk(home, 'Edited'), await makeTalk(home, 'Second'), await makeTalk(home, 'Third')];
      cached.open(edited);
      await until(() => inFront(desktop) === 'talk' && page.getURL().endsWith(edited), 'the talk in front');
      await editorOf(window);
      const answerLate = `(event) => {
        for (const end = performance.now() + ${ANSWER_MS}; performance.now() < end; );
        event.preventDefault();
      }`;
      await inPage(window, `window.addEventListener('beforeunload', (window.unsaved = ${answerLate}))`);
      let refused = 0;
      const refuse = () => void refused++;
      const loaded: string[] = [];
      const load = (_event: unknown, url: string) => void loaded.push(url.split('/').at(-1)!);
      page.on('will-prevent-unload', refuse);
      page.on('did-navigate', load);
      cached.home();
      cached.open(second);
      await until(() => refused === 1, 'the first refusal');
      cached.open(third);
      await until(() => refused === 2, 'the second refusal');
      let dropped = false;
      page.loadURL = async () => {
        delete (page as Partial<typeof page>).loadURL;
        await sleep(10);
        dropped = page.emit('did-stop-loading');
        throw new Error('dropped');
      };
      await until(() => dropped, 'the load that the browser drops');
      await until(() => refused >= 4 || loaded.length, 'more refusals');
      assert.deepEqual(loaded, []);
      await inPage(window, `window.removeEventListener('beforeunload', window.unsaved)`);
      await until(() => inFront(desktop) === 'talk' && page.getURL().endsWith(third), 'the talk that was opened last');
      await sleep(500);
      assert.deepEqual(loaded, [third]);
      page.off('will-prevent-unload', refuse);
      page.off('did-navigate', load);
      cached.home();
    },
  ],
  [
    'a talk is displayed after the page below the home page was blocked, and the edits that this page could not send are back',
    async (desktop) => {
      const { window, home, cached } = desktop;
      const page = window.webContents;
      const [blocked, next] = [await makeTalk(home, 'Blocked'), await makeTalk(home, 'Next')];
      const openTile = async (title: string, id: string) => {
        cached.home();
        await press(home, `[aria-label="Open ${title}"]`);
        await until(() => inFront(desktop) === 'talk' && page.getURL().endsWith(id), title);
      };
      await openTile('Blocked', blocked);
      await editorOf(window);
      session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*/.session/op*'] }, () => {});
      await until(() => inDeck(window, WRITE_UNSENT), 'the edit');
      await until(() => inDeck(window, KEPT_UNSENT), 'the copy of the edit in the browser');
      await block(window);
      await openTile('Next', next);
      session.defaultSession.webRequest.onBeforeRequest(null);
      await openTile('Blocked', blocked);
      const file = join(dir, 'data', 'talks', 'talk-blocked', 'index.html');
      await until(() => readFileSync(file, 'utf8').includes(UNSENT), 'the edit in the file');
      await until(() => inDeck(window, `document.querySelector('.reveal .slides').textContent.includes('${UNSENT}')`), 'the edit in the talk');
      cached.home();
    },
  ],
  [
    'a page that answers slowly is not ended when another talk is opened',
    async (desktop) => {
      const { window, home, cached } = desktop;
      const page = window.webContents;
      const [slow, next] = [await makeTalk(home, 'Slow', 'demo'), await makeTalk(home, 'After Slow')];
      cached.open(slow);
      await until(() => inFront(desktop) === 'talk' && page.getURL().endsWith(slow), 'the talk in front');
      await editorOf(window);
      let ended = 0;
      const gone = () => void ended++;
      page.on('render-process-gone', gone);
      const { debugger: tools } = page;
      const slowed = (rate: number) => tools.sendCommand('Emulation.setCPUThrottlingRate', { rate });
      if (!tools.isAttached()) tools.attach('1.3');
      await slowed(SLOWED);
      page.once('did-navigate', () => void slowed(1));
      await inPage(window, `setTimeout(() => { for (const end = performance.now() + ${SILENT_MS}; performance.now() < end; ); }), true`);
      cached.home();
      cached.open(next);
      await until(() => inFront(desktop) === 'talk' && page.getURL().endsWith(next), 'the other talk in front', 30_000);
      page.off('render-process-gone', gone);
      assert.equal(ended, 0);
      cached.home();
    },
  ],
  [
    'the cached talk is loaded again after its process ended',
    async (desktop) => {
      const { window, home, cached } = desktop;
      const id = await makeTalk(home, 'Crash');
      cached.open(id);
      await until(() => inFront(desktop) === 'talk' && window.webContents.getURL().endsWith(id), 'the talk in front');
      await editorOf(window);
      await inDeck(window, `window.kept = true`);
      window.webContents.forcefullyCrashRenderer();
      await until(() => inDeck(window, `window.kept !== true && !!window.Reveal?.isReady()`), 'the talk again');
      cached.home();
    },
  ],
  [
    'a talk is displayed when no frames are drawn, as in a hidden window or while the screen is off',
    async (desktop) => {
      const { window, home, cached } = desktop;
      const { debugger: page } = window.webContents;
      const [before, id] = [await makeTalk(home, 'Before'), await makeTalk(home, 'No Frames')];
      const isInFront = (talk: string) => inFront(desktop) === 'talk' && window.webContents.getURL().endsWith(talk);
      cached.open(before);
      await until(() => isInFront(before), 'the talk before');
      if (!page.isAttached()) page.attach('1.3');
      await page.sendCommand('Page.enable');
      const { identifier } = await page.sendCommand('Page.addScriptToEvaluateOnNewDocument', { source: 'window.requestAnimationFrame = () => 0' });
      cached.home();
      cached.open(id);
      await until(() => isInFront(id), 'the talk in front');
      await page.sendCommand('Page.removeScriptToEvaluateOnNewDocument', { identifier });
      cached.home();
    },
  ],
  [
    'with a second screen, Present displays the show on it and Presenter View in the window, until the screen is removed',
    async (desktop) => {
      const { window, home, cached } = desktop;
      const id = await makeTalk(home, 'Two Screens', 'demo');
      cached.open(id);
      await until(() => inFront(desktop) === 'talk' && window.webContents.getURL().endsWith(id), 'the talk in front');
      await editorOf(window);
      const extended = (on: boolean) => inDeck(window, `Object.defineProperty(screen, 'isExtended', { configurable: true, value: ${on} }), true`);
      const presenter = () => inDeck<boolean>(window, `!!document.querySelector('dialog.beeson-edit-presenter[open]')`);
      const type = (keyCode: string) => (['keyDown', 'keyUp'] as const).forEach((type) => window.webContents.sendInputEvent({ type, keyCode }));
      const present = () => inDeck(window, `window.BeesonEditor.exec('file.present').catch(() => {}), true`);
      const bounds = { x: 200, y: 100, width: 1100, height: 620 };
      answers.second = { id: -7, bounds };
      const others = new Set(BrowserWindow.getAllWindows());
      const opened = () => BrowserWindow.getAllWindows().find((w) => !others.has(w) && w.webContents.getURL().includes('from-editor'));
      assert.equal(await inDeck(window, `document.featurePolicy?.allowsFeature('window-management')`), true);
      await extended(true);
      await present();
      const show = (await until(opened, 'the show'))!;
      await until(presenter, 'Presenter View');
      assert.deepEqual(show.getContentBounds(), bounds);
      assert.equal(show.isAlwaysOnTop(), true);
      assert.equal(show.isVisible(), false);
      const at = () => show.webContents.executeJavaScript(`window.Reveal?.isReady() ? Reveal.getState().indexh : -1`) as Promise<number>;
      await until(async () => (await at()) === 0, 'the first slide of the show');
      type('Right');
      await until(async () => (await at()) === 1, 'the next slide in the show');
      const audience = (text: string) =>
        until(() => inDeck(window, `document.querySelector('.beeson-edit-presenter .audience').textContent === '${text}'`), text);
      await audience(`The show is open in a separate ${SHOW_PLACE}`);
      await picture(window, 'presenter');
      (screen as unknown as NodeJS.EventEmitter).emit('display-removed', {}, { id: -7 });
      await until(() => show.isDestroyed(), 'the end of the show');
      await audience(`The show ${SHOW_PLACE} is closed`);
      assert.equal(await presenter(), true);
      type('Escape');
      await until(async () => !(await presenter()), 'the end of Presenter View');
      answers.second = null;
      await extended(false);
      await inDeck(window, `Element.prototype.requestFullscreen = async () => {}, true`);
      await present();
      await until(() => inDeck(window, `!!document.querySelector('.beeson-edit-show')`), 'the show in the window');
      assert.equal(await presenter(), false);
      await inDeck(window, `window.focus(), true`);
      type('Escape');
      await until(() => inDeck(window, `!document.querySelector('.beeson-edit-show')`), 'the end of the show in the window');
      cached.home();
    },
  ],
  [
    'File > Open Folder… opens a folder, and Settings… opens the Settings window',
    async (desktop) => {
      const { window, home } = desktop;
      const other = join(place, 'other');
      cpSync(join(import.meta.dirname, '..', '..', '..', 'index.html'), join(other, 'index.html'));
      answers.folder = other;
      const items = Menu.getApplicationMenu()!.items;
      const before = window.webContents.getURL();
      fromMenu('Open Folder…');
      await until(() => window.webContents.getURL() !== before && window.webContents.getURL().includes('/project/'), 'the opened talk');
      await until(() => inFront(desktop) === 'talk', 'the opened talk in front');
      desktop.cached.home();
      items[0]!.submenu!.items.find((i) => i.label === 'Settings…')!.click();
      await until(() => inPage(home, `document.querySelector('.dialog input.field')?.value === 'talk-<title>'`), 'the settings');
      assert.equal(await inPage(home, `document.querySelector('.dialog [type=checkbox]').checked`), false);
      for (const theme of ['light', 'dark'] as const) {
        nativeTheme.themeSource = theme;
        await until(() => inPage(home, `matchMedia('(prefers-color-scheme: ${theme})').matches`), theme);
        await picture(home, `settings-${theme}`);
      }
      nativeTheme.themeSource = 'system';
      await press(home, '.dialog [type=checkbox]');
      await until(() => answers.login, 'Open at Login');
      await press(home, '.dialog button', 'Done');
    },
  ],
  [
    'File > Clone Repository… shows its window over the talk in front and over the home page',
    async (desktop) => {
      const { cached, home, window } = desktop;
      for (const page of [window, home]) {
        if (page === home) cached.home();
        else if (inFront(desktop) === 'home') await press(home, '.tile .thumb');
        await until(() => inFront(desktop) === (page === home ? 'home' : 'talk'), 'the page in front');
        fromMenu('Clone Repository…');
        await until(() => inPage(page, `document.querySelector('.connect-dialog h3')?.textContent === 'Clone Repository'`), 'the window Clone Repository');
        await press(page, '.connect-dialog button', 'Cancel');
        await until(() => inPage(page, `!document.querySelector('.dialog')`), 'the end of the window');
      }
    },
  ],
  [
    'Clone Repository… clones a repository, and its talk is committed, fetched, and pushed, by the git inside the packaged app',
    async (desktop) => {
      const { cached, home, window } = desktop;
      const [elsewhere, cloned] = ['elsewhere', 'cloned'].map((name) => join(dir, name)) as [string, string];
      const git = (cwd: string, ...args: string[]) => execFileSync(process.env.TYCHO_DESKTOP_TEST_GIT!, args, { cwd, env: { ...process.env, PATH: process.env.TYCHO_DESKTOP_TEST_PATH }, encoding: 'utf8' }).trim();
      const commit = (message: string) => ['add -A', `commit -q -m ${message}`, 'push -q origin main'].forEach((line) => git(elsewhere, ...line.split(' ')));
      for (const folder of [elsewhere, cloned]) mkdirSync(folder);
      cpSync(join(import.meta.dirname, '..', '..', '..', 'index.html'), join(elsewhere, 'index.html'));
      git(elsewhere, 'init', '-q', '-b', 'main');
      git(elsewhere, 'remote', 'add', 'origin', process.env.TYCHO_DESKTOP_TEST_REMOTE!);
      commit('First');
      cached.home();
      answers.folder = cloned;
      const before = window.webContents.getURL();
      fromMenu('Clone Repository…');
      await until(() => inPage(home, `document.activeElement?.matches('.connect-dialog input')`), 'the search box');
      await home.webContents.insertText('ann/orbits');
      await until(() => inPage(home, `!document.querySelector('.connect-dialog .primary').disabled`), 'the repository');
      await press(home, '.connect-dialog .primary');
      await until(() => window.webContents.getURL() !== before && window.webContents.getURL().includes('/project/'), 'the cloned talk');
      await until(() => inFront(desktop) === 'talk', 'the cloned talk in front');
      await editorOf(window);
      writeFileSync(join(elsewhere, 'elsewhere.txt'), 'Elsewhere');
      commit('Elsewhere');
      writeFileSync(join(cloned, 'orbits', 'here.txt'), 'Here');
      const go = `document.querySelector('.beeson-session-history button.go')`;
      await inDeck(window, `document.querySelector('.beeson-session-clock').click()`);
      await until(() => inDeck(window, `${go}?.textContent === 'Commit and Sync' && !${go}.disabled`), 'Commit and Sync');
      await inDeck(window, `${go}.click()`);
      await until(() => existsSync(join(cloned, 'orbits', 'elsewhere.txt')), 'the commit from elsewhere');
      await until(() => git(elsewhere, 'ls-remote', 'origin', 'main') !== `${git(elsewhere, 'rev-parse', 'HEAD')}\trefs/heads/main`, 'the push');
      git(elsewhere, 'pull', '-q', 'origin', 'main');
      assert.equal(readFileSync(join(elsewhere, 'here.txt'), 'utf8'), 'Here');
      await inDeck(window, `document.querySelector('.beeson-session-clock').click()`);
      cached.home();
    },
  ],
  [
    'Cancel ends a clone from a server that never answers, and the folder is removed',
    async ({ cached, home }) => {
      const chosen = join(dir, 'chosen');
      mkdirSync(chosen);
      cached.home();
      answers.folder = chosen;
      fromMenu('Clone Repository…');
      await until(() => inPage(home, `document.activeElement?.matches('.connect-dialog input')`), 'the search box');
      await home.webContents.insertText('ann/silent');
      await until(() => inPage(home, `!document.querySelector('.connect-dialog .primary').disabled`), 'the repository');
      await press(home, '.connect-dialog .primary');
      await until(() => existsSync(join(chosen, 'silent', '.git')), 'the clone');
      await sleep(1000);
      await press(home, '.connect-dialog .end .btn', 'Cancel');
      await until(() => !existsSync(join(chosen, 'silent')), 'the removal of the folder', 10_000);
    },
  ],
  [
    'a dialog that is opened from the menu over a talk takes the keys, and the editor has them again after it was closed',
    async (desktop) => {
      const { window, home, cached } = desktop;
      const page = window.webContents;
      const id = await makeTalk(home, 'Keys', 'demo');
      cached.open(id);
      await until(() => inFront(desktop) === 'talk' && page.getURL().endsWith(id), 'the talk in front');
      await editorOf(window);
      const type = (keyCode: string, ...modifiers: 'shift'[]) => (['keyDown', 'keyUp'] as const).forEach((type) => page.sendInputEvent({ type, keyCode, modifiers }));
      const slides = () => inDeck<number>(window, `document.querySelectorAll('.reveal .slides > section').length`);
      const keyed = () => inDeck<string[]>(window, `window.keyed.splice(0)`);
      const inDialog = () => inPage<boolean>(window, `!!document.activeElement.closest('[role=dialog]')`);
      const row = await until(
        () => inDeck<{ x: number; y: number }>(window, `(({ x, y, width, height }) => width && { x: Math.round(x + width / 2), y: Math.round(y + height / 2) })(document.querySelectorAll('.beeson-edit-nav .row .pic')[1].getBoundingClientRect())`),
        'the second slide in the Navigator',
      );
      page.focus();
      for (const type of ['mouseDown', 'mouseUp'] as const) page.sendInputEvent({ type, ...row, button: 'left', clickCount: 1 });
      await until(() => inDeck(window, `Reveal.getState().indexh === 1`), 'the second slide');
      await inDeck(window, `window.keyed = [], addEventListener('keydown', ({ key }) => void window.keyed.push(key), true)`);
      type('Down');
      await until(async () => (await keyed()).includes('ArrowDown'), 'a key in the editor');
      const before = await slides();
      fromMenu('Settings…');
      await until(inDialog, 'the focus in the dialog', 3000);
      type('Backspace');
      for (let n = 0; n < 12; n++) {
        type('Tab', ...(n < 6 ? [] : (['shift'] as const)));
        await sleep(60);
        assert.ok(await inDialog(), `the focus after ${n + 1} tabs`);
      }
      await inPage(window, `document.querySelector('[role=dialog] .end button').focus()`);
      await inDeck(window, `document.querySelector('.beeson-edit-nav .row').focus()`);
      await until(() => inPage(window, `document.activeElement.matches('[role=dialog] .end button')`), 'the control of the dialog again', 2000);
      type('Backspace');
      await sleep(300);
      assert.deepEqual([await keyed(), await slides(), await inDialog()], [[], before, true]);
      await picture(window, 'settings-over-a-talk');
      type('Escape');
      await until(() => inPage(window, `!document.querySelector('[role=dialog]')`), 'the end of the dialog');
      type('Up');
      await until(async () => (await keyed()).includes('ArrowUp'), 'a key in the editor after the dialog');
      assert.equal(await slides(), before);
      cached.home();
    },
  ],
  [
    'File > Open Folder… opens a folder after the talk in front was blocked, and the show of this talk is closed',
    async (desktop) => {
      const { window, home, cached } = desktop;
      const id = await makeTalk(home, 'Blocked Show', 'demo');
      cached.open(id);
      await until(() => inFront(desktop) === 'talk' && window.webContents.getURL().endsWith(id), 'the talk in front');
      await editorOf(window);
      answers.second = { id: -7, bounds: { x: 200, y: 100, width: 1100, height: 620 } };
      await inDeck(window, `Object.defineProperty(screen, 'isExtended', { configurable: true, value: true }), true`);
      await inDeck(window, `window.BeesonEditor.exec('file.present').catch(() => {}), true`);
      const show = (await until(() => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('from-editor')), 'the show'))!;
      answers.second = null;
      await block(window);
      const folder = join(place, 'after-blocked');
      cpSync(join(import.meta.dirname, '..', '..', '..', 'index.html'), join(folder, 'index.html'));
      answers.folder = folder;
      fromMenu('Open Folder…');
      await until(() => inFront(desktop) === 'talk' && window.webContents.getURL().includes('/project/') && !window.webContents.getURL().endsWith(id), 'the folder', 30_000);
      assert.ok(show.isDestroyed());
      cached.home();
    },
  ],
  [
    'a link to the web is opened in the browser of the system',
    async ({ window, home, origin }) => {
      await inPage(home, `void window.open('https://example.org/')`);
      await inPage(home, `location.assign('https://example.org/away')`);
      await until(() => calls.filter(([name]) => name === 'external').length === 2, 'both links');
      assert.equal(originOf(home.webContents), origin());
    },
  ],
  ...windowChecks,
  ...exportChecks,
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
      await until(
        () => originOf(home.webContents) === origin() && inPage(home, `!!document.querySelector('.me') && fetch('/api/projects').then((r) => r.ok)`),
        'the home page',
      );
    },
  ],
  [
    'the covers of the home page are made by the app',
    async ({ window, home, origin }) => {
      for (const [title, template] of [
        ['Halo Orbits', 'demo'],
        ['Reading Group', 'blank'],
      ])
        await inPage(
          home,
          `fetch('/api/projects', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: '${title}', template: '${template}' }) }).then((r) => r.status)`,
        );
      await home.webContents.loadURL(`${origin()}/`);
      await covered(home, 2);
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
      await sleep(800);
      await picture(home, 'home');
    },
  ],
  [
    'Sign In… opens GitHub in the browser, the talks of the account arrive, and Sign Out leaves them on the device',
    async ({ home, server }) => {
      const label = () => inPage<string>(home, `document.querySelector('.me').getAttribute('aria-label')`);
      const titles = () => inPage<string[]>(home, `[...document.querySelectorAll('.tile .title')].map((e) => e.textContent)`);
      const both = async (name: string) => {
        await press(home, '.me');
        for (const theme of ['light', 'dark'] as const) {
          nativeTheme.themeSource = theme;
          await until(() => inPage(home, `matchMedia('(prefers-color-scheme: ${theme})').matches`), theme);
          await picture(home, `${name}-${theme}`);
        }
        nativeTheme.themeSource = 'system';
      };
      const marks = () => inPage<string>(home, `[...new Set([...document.querySelectorAll('.tile .device-mark')].map((e) => e.title))].join()`);
      const failed = () => inPage<string>(home, `document.querySelector('.toast.error')?.innerText.replace(/\\s+/g, ' ') ?? ''`);
      const asks = () =>
        calls.filter(([name, url]) => name === 'external' && String(url).includes('/login/oauth/authorize')).map(([, url]) => new URL(String(url)));
      const before = await titles();
      assert.equal(await label(), 'Settings');
      assert.equal(await marks(), MARKS.device);
      await both('signed-out');
      await press(home, '.menu [role=menuitem]', LABELS.signIn);
      const refused = await until(() => asks()[0], 'the page of GitHub');
      const back = new URL(refused!.searchParams.get('redirect_uri')!);
      back.search = String(new URLSearchParams({ error: 'access_denied', state: refused!.searchParams.get('state')! }));
      await fetch(back);
      await until(async () => (await failed()) === `${LABELS.signInFailed} Dismiss`, 'the message of the failed sign-in');
      await picture(home, 'sign-in-failed');
      await press(home, '.me');
      await press(home, '.menu [role=menuitem]', LABELS.signIn);
      const asked = await until(() => asks()[1], 'the page of GitHub');
      assert.match(await (await fetch(asked!)).text(), /tycho\.talk/);
      await until(async () => (await label()) === 'Account', 'the picture of the account');
      assert.equal(await failed(), '');
      const wanted = [...process.env.TYCHO_DESKTOP_TEST_TALKS!.split(','), ...before].sort();
      await until(async () => (await titles()).length === wanted.length, 'the talks of the other device');
      assert.deepEqual((await titles()).sort(), wanted);
      await until(async () => (await marks()) === '', 'every talk to be on the server', 40_000);
      await covered(home, wanted.length);
      await until(() => inPage(home, `document.getAnimations().length === 0`), 'the covers to be displayed');
      await both('signed-in');
      const pid = server().pid;
      await press(home, '.menu [role=menuitem]', 'Sign Out');
      await until(async () => (await label()) === 'Settings', 'the cog');
      await until(async () => (await marks()) === MARKS.device, 'the mark of the device');
      assert.deepEqual((await titles()).sort(), wanted);
      assert.equal(server().pid, pid);
    },
  ],
];

const only = process.argv.at(-1)!.startsWith('--only=') ? process.argv.at(-1)!.slice(7) : '';
startDesktop(system).then(
  async (desktop) => {
    let failed = 0;
    for (const [name, run] of [...checks, ...menuBarChecks, ...updateChecks, last]) {
      if (only && !name.includes(only)) continue;
      if (runnerWithoutGpu && name === NEEDS_A_GPU) {
        console.log(`skip ${name}, since this runner does not have a GPU`);
        continue;
      }
      if (name === FIGURE && process.env.TYCHO_TALK_ENGINE === 'false') continue;
      if (name === last[0] && !app.isPackaged) continue;
      const at = performance.now();
      try {
        await Promise.race([run(desktop), sleep(LIMIT_MS).then(() => assert.fail(`no end after ${LIMIT_MS} ms`))]);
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
    assert.equal(
      webContents.getAllWebContents().some((c) => originOf(c) === 'https://example.org'),
      false,
    );
    const server = desktop.server();
    if (!app.isPackaged) {
      const blocked = await makeTalk(desktop.home, 'Blocked At The End');
      desktop.cached.open(blocked);
      await until(() => inFront(desktop) === 'talk' && desktop.window.webContents.getURL().endsWith(blocked), 'the last talk in front');
      await editorOf(desktop.window);
      desktop.cached.home();
      await block(desktop.window);
    }
    app.on('quit', () => {
      const ended = server.pid === undefined;
      console.log(ended ? `ok   the app ends ${app.isPackaged ? 'during an export' : 'with a blocked talk'}, and the server ends with it` : 'FAIL the server is still running');
      app.exit(failed || !ended ? 1 : 0);
    });
    app.quit();
  },
  (e: Error) => {
    console.log(`FAIL the start\n${e.stack}`);
    app.exit(1);
  },
);
