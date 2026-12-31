import { app, BrowserWindow, ipcMain, Menu, nativeTheme, session, utilityProcess, type IpcMainInvokeEvent, type MenuItemConstructorOptions, type UtilityProcess, type WebContents } from 'electron';
import { join, resolve } from 'node:path';
import type { DesktopCommand } from '../app/web/src/desktop.ts';
import { APP_KEY_HEADER } from '../app/server/key.ts';
import { menuTemplate } from './menu.ts';
import { HiddenPages } from './pages.ts';
import { isOwnUrl, type ServerMessage, type ServerRequest, type ServerStarted } from './protocol.ts';

export type System = {
  visible: boolean;
  chooseFolder: (window: BrowserWindow, from?: string) => Promise<string | null>;
  showInFinder: (folder: string) => void;
  openExternal: (url: string) => void;
  openAtLogin: () => boolean;
  setOpenAtLogin: (on: boolean) => void;
};

export type Desktop = { window: BrowserWindow; origin: () => string; server: () => UtilityProcess; show: () => void };

const REPO_ROOT = resolve(import.meta.dirname, '..');
const PERMISSIONS = new Set(['fullscreen', 'clipboard-read', 'clipboard-sanitized-write', 'pointerLock']);
const WEB = /^(https?|mailto):/;
const STOP_MS = 10_000;
const RESTARTS = 3;
const RESTARTS_MS = 60_000;
const UNSAVED_MS = 200;
const UNSAVED_TRIES = 25;

export async function startDesktop(system: System): Promise<Desktop> {
  app.commandLine.appendSwitch('host-resolver-rules', 'MAP *.tycho.localhost 127.0.0.1');
  await app.whenReady();
  nativeTheme.themeSource = 'system';

  let quitting = false;
  let stopped = false;
  let started!: ServerStarted;
  let server: UtilityProcess;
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
        const { id, call } = message;
        pages.answer(call).then(
          (value) => from.postMessage({ name: 'answer', id, value } satisfies ServerRequest),
          (e: Error) => from.postMessage({ name: 'answer', id, error: e.message } satisfies ServerRequest),
        );
      });
      server.once('exit', (code) => fail(new Error(`the server of the app ended with code ${code}`)));
      send({ name: 'start', dataDir: app.getPath('userData'), repoRoot: REPO_ROOT });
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
    const path = window.webContents.getURL().replace(started.origin, '') || '/';
    await connect();
    if (!window.isDestroyed()) await window.loadURL(`${started.origin}${path}`);
  };

  await connect();

  session.defaultSession.webRequest.onBeforeSendHeaders((details, answer) =>
    answer({ requestHeaders: own(details.url) ? { ...details.requestHeaders, [APP_KEY_HEADER]: started.key } : details.requestHeaders }),
  );
  session.defaultSession.setPermissionRequestHandler((_contents, permission, answer, { requestingUrl }) => answer(PERMISSIONS.has(permission) && own(requestingUrl)));
  session.defaultSession.setPermissionCheckHandler((_contents, permission, requestingOrigin) => PERMISSIONS.has(permission) && own(requestingOrigin));

  const guard = (contents: WebContents) => {
    contents.on('will-navigate', (event) => {
      if (own(event.url) || !event.isMainFrame) return;
      event.preventDefault();
      if (WEB.test(event.url)) system.openExternal(event.url);
    });
    contents.setWindowOpenHandler(({ url }) => {
      if (url === '' || url === 'about:blank' || own(url)) return { action: 'allow', overrideBrowserWindowOptions: { show: system.visible, webPreferences: { preload: undefined } } };
      if (WEB.test(url)) system.openExternal(url);
      return { action: 'deny' };
    });
    contents.on('did-create-window', (child) => guard(child.webContents));
  };

  const window = new BrowserWindow({
    show: false,
    title: 'tycho.talk',
    width: 1280,
    height: 860,
    minWidth: 480,
    minHeight: 400,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#2b2b2d' : '#f7f7f8',
    webPreferences: { preload: join(import.meta.dirname, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  guard(window.webContents);

  const show = () => {
    if (!system.visible) return;
    window.show();
    window.focus();
  };

  let unsaved = 0;
  window.webContents.on('will-prevent-unload', (event) => {
    if (!quitting || ++unsaved > UNSAVED_TRIES) return event.preventDefault();
    setTimeout(() => app.quit(), UNSAVED_MS);
  });

  window.on('close', (event) => {
    if (quitting) return;
    event.preventDefault();
    if (!window.isFullScreen()) return window.hide();
    window.once('leave-full-screen', () => window.hide());
    window.setFullScreen(false);
  });

  let listening = false;
  const waiting: DesktopCommand[] = [];
  window.webContents.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => {
    if (isMainFrame && !isSameDocument) listening = false;
  });
  const command = (next: DesktopCommand) => {
    show();
    if (listening) window.webContents.send('command', next);
    else waiting.push(next);
  };

  const fromHome = (event: { sender: WebContents; senderFrame: IpcMainInvokeEvent['senderFrame'] }) =>
    event.sender === window.webContents && event.senderFrame === window.webContents.mainFrame && event.senderFrame.origin === started.origin;
  const handle = <T>(name: string, run: (value: unknown) => T) =>
    ipcMain.handle(name, (event, value: unknown) => {
      if (!fromHome(event)) throw new Error('access denied');
      return run(value);
    });
  ipcMain.on('listening', (event) => {
    if (!fromHome(event)) return;
    listening = true;
    for (const next of waiting.splice(0)) window.webContents.send('command', next);
  });
  handle('choose-folder', (from) => system.chooseFolder(window, String(from)));
  handle('show-in-finder', (folder) => system.showInFinder(String(folder)));
  handle('open-at-login', () => system.openAtLogin());
  handle('set-open-at-login', (on) => {
    system.setOpenAtLogin(on === true);
    return system.openAtLogin();
  });

  const openFolder = async () => {
    show();
    const folder = await system.chooseFolder(window);
    if (folder) command({ name: 'open', folder });
  };
  Menu.setApplicationMenu(Menu.buildFromTemplate(menuTemplate({ settings: () => command({ name: 'settings' }), openFolder: () => void openFolder() }) as MenuItemConstructorOptions[]));

  app.on('activate', show);
  app.on('second-instance', show);
  app.on('window-all-closed', () => {});
  app.on('before-quit', () => (quitting = true));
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

  await window.loadURL(`${started.origin}/`);
  show();
  return { window, origin: () => started.origin, server: () => server, show };
}
