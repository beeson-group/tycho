import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromeArgs, closeChrome } from '../scripts/chrome.mjs';

export { findChrome } from '../scripts/chrome.mjs';

const PROFILE_PREFIX = 'tycho-chrome-';

export function sweepProfiles(folder = tmpdir(), maxAge = 3600_000): void {
  for (const name of readdirSync(folder)) {
    if (!name.startsWith(PROFILE_PREFIX)) continue;
    const path = join(folder, name);
    try {
      if (Date.now() - statSync(path).mtimeMs > maxAge) rmSync(path, { recursive: true, force: true });
    } catch {}
  }
}

const GUARDIAN = `
const [owner, chrome, profile] = process.argv.slice(1).map((a, i) => (i < 2 ? Number(a) : a));
const fs = require('node:fs');
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const removeWhenGone = () => (alive(chrome) ? setTimeout(removeWhenGone, 50) : fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10 }));
const watch = () => {
  if (!alive(chrome)) return removeWhenGone();
  if (alive(owner)) {
    try { const now = new Date(); fs.utimesSync(profile, now, now); } catch {}
    return setTimeout(watch, 250);
  }
  process.kill(chrome, 'SIGKILL');
  removeWhenGone();
};
watch();
`;

export function guard(chrome: ChildProcess, profile: string, owner = process.pid): void {
  spawn(process.execPath, ['-e', GUARDIAN, String(owner), String(chrome.pid), profile], { detached: true, stdio: 'ignore' }).unref();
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

  static async launch(path: string, extra: string[] = [], scrollbars = false): Promise<Chrome> {
    sweepProfiles();
    const profile = mkdtempSync(join(tmpdir(), PROFILE_PREFIX));
    const proc = spawn(
      path,
      [
        ...chromeArgs(profile, 0),
        ...(scrollbars ? [] : ['--hide-scrollbars']),
        '--allow-file-access-from-files',
        '--enable-unsafe-swiftshader',
        ...(process.env.CI ? ['--no-sandbox'] : []),
        ...extra,
        'about:blank',
      ],
      { stdio: ['ignore', 'ignore', 'pipe'] },
    );
    guard(proc, profile);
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

  async touchDrag(x: number, y: number, dy: number, steps = 10): Promise<void> {
    await this.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    for (let i = 1; i <= steps; i++) {
      await this.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y + (dy * i) / steps }] });
      await new Promise((r) => setTimeout(r, 16));
    }
    await this.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  }

  async touchTap(x: number, y: number): Promise<void> {
    await this.evaluate(`void (window.clicked = new Promise((done) => addEventListener('click', done, { capture: true, once: true })).then(() => true))`);
    await this.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await this.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    if (!(await this.evaluate('Promise.race([window.clicked ?? true, new Promise((done) => setTimeout(done, 10000, false))])')))
      throw new Error('the tap gave no click');
  }

  async close(): Promise<void> {
    this.ws.close();
    await closeChrome(this.proc, this.port);
    try {
      rmSync(this.profile, { recursive: true, force: true });
    } catch {}
  }
}
