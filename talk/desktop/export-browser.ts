import { app, BrowserWindow, session, type BrowserWindowConstructorOptions, type PrintToPDFOptions, type WebContents } from 'electron';
import { Socket } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { messageReader } from '../scripts/chrome.mjs';
import { SWITCH } from './launch-export.ts';

type Print = PrintToPDFOptions & Record<`margin${'Top' | 'Bottom' | 'Left' | 'Right'}`, number>;
type Call = { id: number; method: string; params: Record<string, unknown>; sessionId?: string };

const UNSEEN: BrowserWindowConstructorOptions = { x: -20_000, y: -20_000, opacity: 0, frame: false, focusable: false, skipTaskbar: true, type: 'toolbar' };
const IS_WINDOWS = process.platform === 'win32';
const ONE_PIXEL = { x: 0, y: 0, width: 1, height: 1 };
const FREE_EVERY = 250;
const REPLIES = 4;
const CALLS = 3;

export const isExportBrowser = () => process.argv.includes(SWITCH);
export const exportProgram = () => ({ command: process.execPath, args: [...(app.isPackaged ? [] : [import.meta.dirname]), SWITCH] });

function disableFeature(name: string): void {
  const disabled = app.commandLine.getSwitchValue('disable-features');
  app.commandLine.appendSwitch('disable-features', [disabled, name].filter(Boolean).join(','));
}

async function freeDrawnFrames(window: BrowserWindow): Promise<void> {
  while (!window.isDestroyed()) {
    await window.webContents.capturePage(ONE_PIXEL).catch(() => {});
    await sleep(FREE_EVERY);
  }
}

export function startExportBrowser(): void {
  app.setActivationPolicy?.('accessory');
  app.commandLine.appendSwitch('disable-lcd-text');
  app.commandLine.appendSwitch('force-device-scale-factor', '1');
  if (IS_WINDOWS) disableFeature('CalculateNativeWinOcclusion');
  app.on('window-all-closed', () => {});

  const replies = new Socket({ fd: REPLIES, readable: false, writable: true });
  const reply = (message: object) => void replies.write(`${JSON.stringify(message)}\0`);
  const end = () => app.exit(0);
  replies.on('error', end);

  const windows = new Map<string, BrowserWindow>();
  const pageOf = (id: unknown): WebContents => {
    const window = windows.get(String(id));
    if (!window || window.isDestroyed()) throw new Error('the page is closed');
    return window.webContents;
  };

  const open = async () => {
    const window = new BrowserWindow({ ...(IS_WINDOWS && UNSEEN), show: false, useContentSize: true, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
    if (IS_WINDOWS) window.showInactive();
    const { webContents: page, id } = window;
    const sessionId = String(id);
    windows.set(sessionId, window);
    page.setWindowOpenHandler(() => ({ action: 'deny' }));
    page.debugger.attach('1.3');
    page.debugger.on('message', (_event, method, params) => reply({ method, params, sessionId }));
    await window.loadURL('about:blank');
    void freeDrawnFrames(window);
    return { targetId: sessionId };
  };

  const calls: Record<string, (params: Record<string, unknown>) => unknown> = {
    'Target.createTarget': open,
    'Target.attachToTarget': ({ targetId }) => ({ sessionId: targetId }),
    'Target.closeTarget': ({ targetId }) => {
      windows.get(String(targetId))?.destroy();
      windows.delete(String(targetId));
      return {};
    },
    'Browser.close': () => void setImmediate(end),
  };

  const answer = async ({ method, params, sessionId }: Call): Promise<unknown> => {
    if (!sessionId) return calls[method]!(params);
    const page = pageOf(sessionId);
    if (method === 'Page.printToPDF') {
      const { marginTop: top, marginBottom: bottom, marginLeft: left, marginRight: right, ...options } = params as Print;
      return { data: (await page.printToPDF({ ...options, margins: { top, bottom, left, right } })).toString('base64') };
    }
    return page.debugger.sendCommand(method, params);
  };

  void app.whenReady().then(() => {
    session.defaultSession.setPermissionRequestHandler((_page, _permission, allow) => allow(false));
    session.defaultSession.on('will-download', (event) => event.preventDefault());
    const read = messageReader((call: Call) => {
      const { id, sessionId } = call;
      answer(call).then(
        (result) => reply({ id, sessionId, result: result ?? {} }),
        (e: Error) => reply({ id, sessionId, error: { code: -32000, message: e.message } }),
      );
    }, end);
    const asked = new Socket({ fd: CALLS, readable: true, writable: false });
    asked.setEncoding('utf8').on('data', read).on('end', end).on('error', end);
  });
}
