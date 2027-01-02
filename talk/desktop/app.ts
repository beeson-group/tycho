import {
  app,
  autoUpdater,
  BrowserWindow,
  ipcMain,
  Menu,
  nativeTheme,
  screen,
  session,
  utilityProcess,
  WebContentsView,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  type MenuItemConstructorOptions,
  type Rectangle,
  type UtilityProcess,
  type WebContents,
  type WebFrameMain,
} from 'electron';
import { join, resolve } from 'node:path';
import type { DesktopCommand, DesktopEntry, Update } from '../app/web/src/desktop.ts';
import { APP_KEY_HEADER } from '../app/server/key.ts';
import type { Keychain } from './account.ts';
import { CachedTalk } from './cached-talk.ts';
import { exportProgram } from './export-browser.ts';
import { menuTemplate, type MenuItem } from './menu.ts';
import { HiddenPages } from './pages.ts';
import { isOwnUrl, isShowUrl, type ServerMessage, type ServerRequest, type ServerStarted } from './protocol.ts';
import { TalkMenu } from './talk-menu.ts';
import { checkRegularly, type Updater } from './update.ts';
import { Watch } from './watch.ts';

export type System = {
  visible: boolean;
  chooseFolder: (window: BrowserWindow, from?: string) => Promise<string | null>;
  chooseFile: (window: BrowserWindow, name: string, from: string | null) => Promise<string | null>;
  showInFinder: (folder: string) => void;
  openExternal: (url: string) => void;
  keychain: Keychain;
  openAtLogin: () => boolean;
  setOpenAtLogin: (on: boolean) => void;
  otherDisplays: (window: BrowserWindow) => { id: number; bounds: Rectangle }[];
  updates: (changed: (update: Update) => void) => Updater;
};

export type Desktop = {
  window: BrowserWindow;
  home: WebContentsView;
  cached: CachedTalk;
  origin: () => string;
  server: () => UtilityProcess;
  show: () => void;
};

const REPO_ROOT = resolve(import.meta.dirname, '..');
const PERMISSIONS = new Set(['fullscreen', 'clipboard-read', 'clipboard-sanitized-write', 'pointerLock']);
const WEB = /^(https?|mailto):/;
const BLANK = 'about:blank';
const COLLECT_GARBAGE = `gc({ type: 'major', execution: 'async', flavor: 'last-resort' })`;
const FULL_SCREEN = { frame: false, roundedCorners: false, hasShadow: false, enableLargerThanScreen: true, movable: false, resizable: false, fullscreenable: false };
const DIALOG_OPEN = `!!document.querySelector('[role=dialog]')`;
const IS_MAC = process.platform === 'darwin';
const MAC_BUTTONS = { width: 60, height: 14 };
const OTHER_BUTTONS_WIDTH = 140;
const ROWS = { home: { x: 20, height: 52 }, talk: { x: 10, height: 28 } };
const EDITOR_WIDTH = 480;
type Row = (typeof ROWS)[keyof typeof ROWS];
const TIDY_MS = 10_000;
const DRAWN_WHILE_HIDDEN = { show: true };
const STOP_MS = 10_000;
const RESTARTS = 3;
const RESTARTS_MS = 60_000;
const ABORTED = -3;
const UNSAVED_MS = 200;
const UNSAVED_TRIES = 25;

const buttonsOf = ({ x, height }: Row) => ({ x, y: (height - MAC_BUTTONS.height) / 2 });
const overlayOf = ({ height }: Row) => ({ color: '#00000000', symbolColor: nativeTheme.shouldUseDarkColors ? '#ececee' : '#1d1d1f', height });
const insetsOf = ({ x, height }: Row) => ({ start: IS_MAC ? 2 * x + MAC_BUTTONS.width : 0, end: IS_MAC ? 0 : OTHER_BUTTONS_WIDTH, height });

export async function startDesktop(system: System): Promise<Desktop> {
  const folders: string[] = [];
  let openFolderAt = (folder: string): void => void folders.push(folder);
  app.on('open-file', (event, path) => {
    event.preventDefault();
    openFolderAt(path);
  });
  app.commandLine.appendSwitch('js-flags', '--expose-gc');
  app.commandLine.appendSwitch('disable-hang-monitor');
  app.commandLine.appendSwitch('host-resolver-rules', 'MAP *.tycho.localhost 127.0.0.1');
  await app.whenReady();
  nativeTheme.themeSource = 'system';

  let quitting = false;
  let stopped = false;
  let started!: ServerStarted;
  let server: UtilityProcess;
  let news = (_show: boolean) => {};
  let signInFailed = (_show: boolean) => {};
  const crashes: number[] = [];

  const own = (url: string) => isOwnUrl(url, started.ports);
  const send = (message: ServerRequest) => server.postMessage(message);

  const startServer = () =>
    new Promise<ServerStarted>((done, fail) => {
      server = utilityProcess.fork(join(import.meta.dirname, 'server.ts'), [], { stdio: 'inherit', serviceName: 'tycho.talk server' });
      const pages = new HiddenPages();
      const from = server;
      from.once('exit', () => pages.closeAll());
      from.on('message', (message: ServerMessage) => {
        if (message.name === 'started') return done(message);
        if (message.name === 'memory') return cached.shortOfMemory(message.short);
        if (message.name === 'browse') return WEB.test(message.url) ? system.openExternal(message.url) : undefined;
        if (message.name === 'news') return news(message.show);
        if (message.name === 'signInFailed') return signInFailed(message.show);
        const { id } = message;
        const answer: Promise<unknown> = message.name === 'keychain' ? system.keychain[message.call.op](message.call.text) : pages.answer(message.call);
        answer.then(
          (value) => from.postMessage({ name: 'answer', id, value } satisfies ServerRequest),
          (e: Error) => from.postMessage({ name: 'answer', id, error: e.message } satisfies ServerRequest),
        );
      });
      server.once('exit', (code) => fail(new Error(`the server of the app ended with code ${code}`)));
      send({ name: 'start', dataDir: app.getPath('userData'), repoRoot: REPO_ROOT, exportProgram: exportProgram() });
    });

  const connect = async () => {
    started = await startServer();
    await session.defaultSession.cookies.set({ url: started.origin, name: 'slides_session', value: started.session, httpOnly: true, sameSite: 'lax' });
    server.once('exit', () => void restart().catch(() => app.exit(1)));
  };

  const restart = async () => {
    if (quitting) return;
    const now = Date.now();
    crashes.push(now);
    if (crashes.filter((at) => now - at < RESTARTS_MS).length > RESTARTS) return app.exit(1);
    await connect();
    if (window.isDestroyed()) return;
    await home.webContents.loadURL(`${started.origin}/`);
    cached.reload();
  };

  await connect();

  session.defaultSession.webRequest.onBeforeSendHeaders((details, answer) =>
    answer({ requestHeaders: own(details.url) ? { ...details.requestHeaders, [APP_KEY_HEADER]: started.key } : details.requestHeaders }),
  );
  session.defaultSession.setPermissionRequestHandler((_contents, permission, answer, { requestingUrl }) =>
    answer(PERMISSIONS.has(permission) && own(requestingUrl)),
  );
  session.defaultSession.setPermissionCheckHandler((_contents, permission, requestingOrigin) => PERMISSIONS.has(permission) && own(requestingOrigin));

  const fillDisplay = (show: BrowserWindow, { id, bounds }: { id: number; bounds: Rectangle }) => {
    show.setAlwaysOnTop(true, 'screen-saver');
    show.setBounds(bounds);
    const follow = () => {
      const display = system.otherDisplays(window).find((other) => other.id === id);
      if (display) show.setBounds(display.bounds);
      else show.close();
    };
    screen.on('display-removed', follow).on('display-metrics-changed', follow);
    show.once('closed', () => screen.off('display-removed', follow).off('display-metrics-changed', follow));
    if (system.visible) show.showInactive();
  };

  const guard = (contents: WebContents) => {
    contents.on('will-navigate', (event) => {
      if (own(event.url) || !event.isMainFrame) return;
      event.preventDefault();
      if (WEB.test(event.url)) system.openExternal(event.url);
    });
    contents.setWindowOpenHandler(({ url }) => {
      const display = own(url) && isShowUrl(url) ? system.otherDisplays(window)[0] : null;
      if (display)
        return { action: 'allow', overrideBrowserWindowOptions: { ...display.bounds, ...FULL_SCREEN, show: false, backgroundColor: '#000000', webPreferences: { preload: undefined } } };
      if (url === '' || url === 'about:blank' || own(url))
        return { action: 'allow', overrideBrowserWindowOptions: { show: system.visible, webPreferences: { preload: undefined } } };
      if (WEB.test(url)) system.openExternal(url);
      return { action: 'deny' };
    });
    contents.on('did-create-window', (child, { url }) => {
      guard(child.webContents);
      child.webContents.on('render-process-gone', () => child.destroy());
      const display = isShowUrl(url) ? system.otherDisplays(window)[0] : null;
      if (display) fillDisplay(child, display);
    });
  };

  const preferencesFor = (row: Row) => ({
    preload: join(import.meta.dirname, 'preload.cjs'),
    additionalArguments: [`--tycho-row=${JSON.stringify(insetsOf(row))}`],
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
  });
  const backgroundColor = nativeTheme.shouldUseDarkColors ? '#2b2b2d' : '#f7f7f8';
  const { start, end } = insetsOf(ROWS.talk);
  const window = new BrowserWindow({
    show: false,
    title: 'tycho.talk',
    width: 1280,
    height: 860,
    minWidth: EDITOR_WIDTH + start + end,
    minHeight: 400,
    backgroundColor,
    titleBarStyle: 'hidden',
    ...(IS_MAC ? { trafficLightPosition: buttonsOf(ROWS.home) } : { titleBarOverlay: overlayOf(ROWS.home) }),
    webPreferences: { ...preferencesFor(ROWS.talk), nodeIntegrationInSubFrames: true },
  });
  const talk = window.webContents;
  const home = new WebContentsView({ webPreferences: { ...preferencesFor(ROWS.home), ...(system.visible ? {} : DRAWN_WHILE_HIDDEN) } });
  home.setBackgroundColor(backgroundColor);
  window.contentView.addChildView(home);
  const fit = () => {
    const [width, height] = window.getContentSize();
    home.setBounds({ x: 0, y: 0, width: width!, height: height! });
  };
  fit();
  window.on('resize', fit);
  guard(talk);
  guard(home.webContents);

  const placeButtons = () => {
    const row = cached.inFront ? ROWS.talk : ROWS.home;
    if (IS_MAC) window.setWindowButtonPosition(buttonsOf(row));
    else window.setTitleBarOverlay(overlayOf(row));
  };
  if (!IS_MAC) nativeTheme.on('updated', placeButtons);

  let unopened: DesktopCommand | null = null;
  const watch = new Watch({
    ask: async () => {
      await talk.mainFrame.executeJavaScript('0');
      unopened = null;
    },
    end: () => talk.forcefullyCrashRenderer(),
  });
  let next = BLANK;
  let asked = false;
  let loading = false;
  let committed: NodeJS.Immediate | undefined;
  const loadNext = () => {
    if (!asked || loading || talk.isDestroyed()) return;
    asked = false;
    loading = true;
    clearImmediate(committed);
    talk.loadURL(next).catch(() => {});
    watch.start();
  };
  const loadEnded = () => {
    loading = false;
    loadNext();
  };
  talk.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => {
    if (isMainFrame && !isSameDocument) loading = true;
  });
  talk.on('did-navigate', () => {
    committed = setImmediate(loadEnded);
    if (!quitting) watch.stop();
  });
  talk.on('did-stop-loading', loadEnded);
  talk.on('did-fail-load', (_event, code, _text, _url, isMainFrame) => {
    if (!isMainFrame || code === ABORTED || asked) return;
    if (!quitting) watch.stop();
    cached.failed();
  });
  let tidying: NodeJS.Timeout | undefined;
  const tidyLater = () => {
    clearTimeout(tidying);
    tidying = setTimeout(() => {
      if (!cached.inFront && !talk.isDestroyed()) void talk.executeJavaScript(COLLECT_GARBAGE).catch(() => {});
    }, TIDY_MS);
  };
  const cached = new CachedTalk({
    load: (path) => {
      next = path === null ? BLANK : `${started.origin}${path}`;
      waiting.set(talk, []);
      asked = true;
      loadNext();
      tidyLater();
    },
    reveal: () => {
      home.setVisible(false);
      placeButtons();
      showMenu();
      talk.focus();
    },
    cover: () => {
      home.setVisible(true);
      placeButtons();
      showMenu();
      home.webContents.send('command', { name: 'home' } satisfies DesktopCommand);
      home.webContents.focus();
      tidyLater();
    },
    showHistory: () => sendTo(talk, { name: 'history' }),
  });
  talk.on('render-process-gone', () => {
    loading = false;
    if (quitting) return void setImmediate(() => window.destroy());
    cached.reload();
    if (!unopened) return;
    cached.home();
    command(unopened);
    unopened = null;
  });
  home.webContents.on('render-process-gone', () => void home.webContents.loadURL(`${started.origin}/`).catch(() => {}));

  const show = () => {
    if (!system.visible) return;
    window.show();
    window.focus();
  };

  let unsaved = 0;
  let retrying: NodeJS.Timeout | undefined;
  const retry = () => {
    retrying ??= setTimeout(() => {
      retrying = undefined;
      if (quitting) return app.quit();
      asked ||= unsaved > 0 && !loading;
      loadNext();
    }, UNSAVED_MS);
  };
  talk.on('did-navigate', () => (unsaved = 0));
  talk.on('will-prevent-unload', (event) => {
    if (++unsaved > UNSAVED_TRIES) return event.preventDefault();
    loading = false;
    retry();
  });
  talk.on('did-stop-loading', () => {
    if (unsaved > 0) retry();
  });

  window.on('close', (event) => {
    if (quitting) return;
    event.preventDefault();
    if (!window.isFullScreen()) return window.hide();
    window.once('leave-full-screen', () => window.hide());
    window.setFullScreen(false);
  });

  const waiting = new Map<WebContents, DesktopCommand[] | null>([talk, home.webContents].map((contents) => [contents, []]));
  for (const contents of waiting.keys()) contents.on('did-navigate', () => waiting.set(contents, waiting.get(contents) ?? []));
  const sendTo = (contents: WebContents, given: DesktopCommand) => {
    const before = waiting.get(contents);
    if (before) before.push(given);
    else contents.send('command', given);
    if (contents !== talk || given.name !== 'open') return;
    unopened = given;
    watch.start();
  };
  const command = (given: DesktopCommand) => {
    show();
    sendTo(cached.inFront ? talk : home.webContents, given);
  };
  news = (shown) => {
    if (shown) show();
    if (!cached.inFront) sendTo(home.webContents, { name: 'home' });
  };
  signInFailed = (shown) => {
    if (shown) show();
    sendTo(home.webContents, { name: 'signInFailed' });
  };

  const fromApp = ({ sender, senderFrame }: { sender: WebContents; senderFrame: IpcMainInvokeEvent['senderFrame'] }) =>
    waiting.has(sender) && senderFrame === sender.mainFrame && senderFrame.origin === started.origin;
  const handle = <T>(name: string, run: (value: unknown) => T) =>
    ipcMain.handle(name, (event, value: unknown) => {
      if (!fromApp(event)) throw new Error('access denied');
      return run(value);
    });
  const listen = (name: string, run: (event: IpcMainEvent, value: unknown, more: unknown) => void) =>
    ipcMain.on(name, (event, value: unknown, more: unknown) => {
      if (fromApp(event)) run(event, value, more);
    });
  listen('listening', ({ sender }) => {
    const before = waiting.get(sender) ?? [];
    waiting.set(sender, null);
    for (const given of before) sender.send('command', given);
  });
  listen('cache-talk', (_event, id) => cached.cache(typeof id === 'string' ? id : null));
  listen('open-talk', (_event, id, part) => cached.open(String(id), part === 'history' ? part : undefined));
  listen('talk-drawn', (_event, id) => cached.drew(String(id)));
  listen('show-home', () => cached.home());
  handle('choose-folder', (from) => system.chooseFolder(window, String(from)));
  handle('choose-file', (asked) => {
    const { name, from } = asked as { name: string; from: string | null };
    return system.chooseFile(window, name, from);
  });
  handle('show-in-finder', (folder) => system.showInFinder(String(folder)));
  handle('open-at-login', () => system.openAtLogin());
  handle('set-open-at-login', (on) => {
    system.setOpenAtLogin(on === true);
    return system.openAtLogin();
  });

  let update: Update = { status: 'none' };
  const updates = system.updates((changed) => {
    update = changed;
    if (!home.webContents.isDestroyed()) home.webContents.send('update', update);
  });
  const checkForUpdates = async () => {
    show();
    const found = await updates.check().catch(() => null);
    command({ name: 'checked', update: found });
  };
  listen('updates', ({ sender }) => sender.send('update', update));
  listen('download-update', () => void updates.download());
  listen('install-update', () => void updates.install());

  openFolderAt = (folder) => command({ name: 'open', folder });
  listen('open-folder', (_event, folder) => openFolderAt(String(folder)));
  const openFolder = async () => {
    show();
    const folder = await system.chooseFolder(window);
    if (folder) openFolderAt(folder);
  };
  const entries: Record<DesktopEntry, () => void> = {
    settings: () => command({ name: 'settings' }),
    openFolder: () => void openFolder(),
    cloneRepository: () => command({ name: 'clone' }),
    checkForUpdates: () => void checkForUpdates(),
    quit: () => app.quit(),
  };
  const reload = () => (cached.inFront ? talk : home.webContents).reload();
  const buildMenu = (items?: MenuItem[]) =>
    Menu.buildFromTemplate(menuTemplate({ ...entries, reload: app.isPackaged ? undefined : reload }, items) as MenuItemConstructorOptions[]);
  const homeMenu = buildMenu();
  let editor: WebFrameMain | null = null;
  const talkMenu = new TalkMenu({
    build: buildMenu,
    run: (args) => {
      if (!window.isVisible()) show();
      const asked = editor;
      const run = (isBehindDialog: unknown) => !isBehindDialog && asked?.executeJavaScript(`BeesonEditor.menuBar.run(...${JSON.stringify(args)})`, true);
      talk.mainFrame.executeJavaScript(DIALOG_OPEN).then(run).catch(() => {});
    },
    edit: (role, focused) => (focused === window ? talk[role]() : Menu.sendActionToFirstResponder(`${role}:`)),
    focus: (focused) => (focused !== window ? null : talk.focusedFrame === editor ? 'editor' : 'page'),
  });
  const showMenu = () => {
    const menu = (cached.inFront && talkMenu.menu) || homeMenu;
    if (menu !== Menu.getApplicationMenu()) Menu.setApplicationMenu(menu);
  };
  showMenu();
  talk.on('did-navigate', () => {
    talkMenu.clear();
    showMenu();
  });
  ipcMain.on('menu-bar', ({ sender, senderFrame }, bar: unknown) => {
    if (!IS_MAC || sender !== talk || senderFrame?.parent !== talk.mainFrame || !own(senderFrame.url)) return;
    editor = senderFrame;
    if (talkMenu.take(bar)) showMenu();
  });
  listen('run', (_event, entry) => {
    if (Object.hasOwn(entries, String(entry))) entries[entry as DesktopEntry]();
  });

  app.on('activate', show);
  app.on('second-instance', show);
  app.on('window-all-closed', () => {});
  const leave = (): void => {
    quitting = true;
    watch.start();
  };
  app.on('before-quit', leave);
  autoUpdater.on('before-quit-for-update', leave);
  app.on('will-quit', (event) => {
    if (stopped) return;
    event.preventDefault();
    const end = () => {
      stopped = true;
      app.quit();
    };
    if (server.pid === undefined) return end();
    const late = setTimeout(() => server.kill(), STOP_MS);
    server.once('exit', () => {
      clearTimeout(late);
      end();
    });
    send({ name: 'stop' });
  });

  await home.webContents.loadURL(`${started.origin}/`);
  show();
  for (const folder of folders) openFolderAt(folder);
  if (app.isPackaged) checkRegularly(updates.check);
  return { window, home, cached, origin: () => started.origin, server: () => server, show };
}
