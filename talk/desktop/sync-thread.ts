import { MessageChannel, Worker, type MessagePort } from 'node:worker_threads';
import { SyncError } from '../src/sync/talk.ts';
import type { Failed, FromWorker, Meeting, Met, SyncCalls, ToWorker } from './sync-calls.ts';
import type { SyncWorkerData } from './sync-worker.ts';

type Given<Name extends keyof SyncCalls> = Parameters<SyncCalls[Name]>[0];
type Waiting = { done: (value: never) => void; fail: (e: Error) => void };

export type SyncThreadOptions = { dir: string; meet: (meeting: Meeting) => Met; renew: () => Promise<string> };

export const closed = () => new SyncError(0, 'closed', 'the sync was ended');
export const isClosed = (e: unknown) => e instanceof SyncError && e.code === 'closed';

const errorOf = ({ message, status, code }: Failed): Error => (code === undefined ? new Error(message) : new SyncError(status ?? 0, code, message));
const failedOf = (e: unknown): Failed => {
  const { message, status, code } = e as SyncError;
  return e instanceof SyncError ? { message, status, code } : { message };
};

export class SyncThread {
  onEnd: (() => void) | null = null;
  private readonly options: SyncThreadOptions;
  private readonly worker: Worker;
  private readonly answers: MessagePort;
  private readonly signal = new Int32Array(new SharedArrayBuffer(4));
  private readonly waiting = new Map<number, Waiting>();
  private last = 0;
  private ended = false;

  constructor(options: SyncThreadOptions) {
    this.options = options;
    const { port1, port2 } = new MessageChannel();
    this.answers = port1;
    const workerData: SyncWorkerData = { dir: options.dir, answers: port2, signal: this.signal.buffer as SharedArrayBuffer };
    this.worker = new Worker(new URL('./sync-worker.ts', import.meta.url), { workerData, transferList: [port2], name: 'sync' });
    this.worker.on('message', (message: FromWorker) => this.take(message));
    this.worker.on('error', (e: Error) => this.end(e));
    this.worker.on('exit', () => this.end(closed()));
  }

  call<Name extends keyof SyncCalls>(name: Name, given: Given<Name>): Promise<ReturnType<SyncCalls[Name]>> {
    if (this.ended) return Promise.reject(closed());
    return new Promise((done, fail) => {
      this.waiting.set(++this.last, { done, fail });
      this.post({ id: this.last, name, given });
    });
  }

  async stop(): Promise<void> {
    this.onEnd = null;
    this.end(closed());
    await this.worker.terminate();
  }

  private post(message: ToWorker): void {
    this.worker.postMessage(message);
  }

  private take(message: FromWorker): void {
    if ('meet' in message) return this.answer(message.meet);
    if ('renew' in message)
      return void this.options.renew().then(
        (session) => this.post({ session }),
        (e) => this.post({ sessionFailed: failedOf(e) }),
      );
    const call = this.waiting.get(message.id);
    this.waiting.delete(message.id);
    if ('failed' in message) call?.fail(errorOf(message.failed));
    else call?.done(message.value as never);
  }

  private answer(meeting: Meeting): void {
    let met: Met;
    try {
      met = this.ended ? { error: 'closed' } : this.options.meet(meeting);
    } catch (e) {
      met = { error: isClosed(e) ? 'closed' : (e as Error).message };
    }
    this.answers.postMessage(met);
    Atomics.store(this.signal, 0, 1);
    Atomics.notify(this.signal, 0);
  }

  private end(e: Error): void {
    if (this.ended) return;
    this.ended = true;
    this.answers.close();
    for (const { fail } of this.waiting.values()) fail(e);
    this.waiting.clear();
    this.onEnd?.();
  }
}
