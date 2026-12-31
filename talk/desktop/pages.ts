import { BrowserWindow, session } from 'electron';
import type { PageCall } from './protocol.ts';

const PARTITION = 'covers';

export class HiddenPages {
  private readonly windows = new Map<number, BrowserWindow>();

  async answer(call: PageCall): Promise<unknown> {
    if (call.op === 'open') return this.open(call);
    const window = this.windows.get(call.page);
    if (!window || window.isDestroyed()) throw new Error('the page is closed');
    if (call.op === 'send') return window.webContents.debugger.sendCommand(call.method, call.params);
    this.windows.delete(call.page);
    window.destroy();
  }

  private async open({ width, height, proxy }: { width: number; height: number; proxy: string }): Promise<number> {
    await session.fromPartition(PARTITION).setProxy({ proxyRules: proxy, proxyBypassRules: '<-loopback>' });
    const window = new BrowserWindow({ show: false, width, height, useContentSize: true, webPreferences: { offscreen: true, partition: PARTITION, sandbox: true, contextIsolation: true, backgroundThrottling: false } });
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.setAudioMuted(true);
    this.windows.set(window.id, window);
    const { debugger: tools } = window.webContents;
    tools.attach('1.3');
    await window.loadURL('about:blank');
    await tools.sendCommand('Page.enable');
    await tools.sendCommand('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    return window.id;
  }

  closeAll(): void {
    for (const window of this.windows.values()) window.destroy();
    this.windows.clear();
  }
}
