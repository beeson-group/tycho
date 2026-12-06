import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromeArgs, closeChrome } from '../scripts/chrome.mjs';

const CANDIDATES = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
];

export function findChrome(): string | null {
  return CANDIDATES.find((p) => p !== undefined && p !== '' && existsSync(p)) ?? null;
}

export class Chrome {
  private readonly proc: ChildProcess;
  private readonly ws: WebSocket;
  private readonly profile: string;
  private readonly port: number;

  private constructor(proc: ChildProcess, ws: WebSocket, profile: string, port: number) {
    this.proc = proc;
    this.ws = ws;
    this.profile = profile;
    this.port = port;
  }

  private next = 1;
  private readonly pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private readonly listeners = new Map<string, Set<(params: Record<string, unknown>) => void>>();
  session = '';

  static async launch(path: string, extra: string[] = []): Promise<Chrome> {
    const profile = mkdtempSync(join(tmpdir(), 'tycho-chrome-'));
    const proc = spawn(
      path,
      [
        ...chromeArgs(profile, 0),
        '--hide-scrollbars',
        '--allow-file-access-from-files',
        '--enable-unsafe-swiftshader',
        ...(process.env.CI ? ['--no-sandbox'] : []),
        ...extra,
        'about:blank',
      ],
      { stdio: ['ignore', 'ignore', 'pipe'] },
    );
    const url = await new Promise<string>((resolve, reject) => {
      let err = '';
      proc.stderr!.on('data', (d: Buffer) => {
        err += d.toString();
        const m = /DevTools listening on (ws:\/\/\S+)/.exec(err);
        if (m !== null) resolve(m[1]!);
      });
      proc.on('exit', (code) => reject(new Error(`Chrome exited with ${code}: ${err.slice(-2000)}`)));
    });
    const ws = new WebSocket(url);
    await new Promise((resolve, reject) => {
      ws.onopen = resolve;
      ws.onerror = () => reject(new Error(`cannot connect to ${url}`));
    });
    const chrome = new Chrome(proc, ws, profile, Number(new URL(url).port));
    ws.onmessage = (ev) => {
      const msg = JSON.parse(String(ev.data)) as {
        id?: number;
        method?: string;
        params?: Record<string, unknown>;
        result?: unknown;
        error?: { message: string };
      };
      if (msg.id === undefined) {
        for (const listener of chrome.listeners.get(msg.method ?? '') ?? []) listener(msg.params ?? {});
        return;
      }
      const p = chrome.pending.get(msg.id);
      chrome.pending.delete(msg.id);
      if (msg.error !== undefined) p?.reject(new Error(msg.error.message));
      else p?.resolve(msg.result);
    };
    const { targetId } = (await chrome.send('Target.createTarget', { url: 'about:blank' }, '')) as { targetId: string };
    const { sessionId } = (await chrome.send('Target.attachToTarget', { targetId, flatten: true }, '')) as { sessionId: string };
    chrome.session = sessionId;
    return chrome;
  }

  send(method: string, params: object = {}, session = this.session): Promise<unknown> {
    const id = this.next++;
    this.ws.send(JSON.stringify({ id, method, params, ...(session === '' ? {} : { sessionId: session }) }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }

  on(method: string, listener: (params: Record<string, unknown>) => void): () => void {
    const listeners = this.listeners.get(method) ?? new Set();
    listeners.add(listener);
    this.listeners.set(method, listeners);
    return () => listeners.delete(listener);
  }

  async evaluate<T>(expression: string): Promise<T> {
    const r = (await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })) as {
      result: { value: T };
      exceptionDetails?: { exception?: { description?: string }; text: string };
    };
    if (r.exceptionDetails !== undefined) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  }

  async close(): Promise<void> {
    this.ws.close();
    await closeChrome(this.proc, this.port);
    try {
      rmSync(this.profile, { recursive: true, force: true });
    } catch {}
  }
}
