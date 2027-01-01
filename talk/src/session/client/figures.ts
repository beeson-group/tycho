import type { FigureAnswer, OfferedJob } from '../protocol.ts';
import type { Asked, Told } from '../../tex/worker.ts';
import type { Client } from './client.ts';
import { SCRIPT } from './script.ts';

const WAITS = { load: 120_000, pass: 30_000 };
const IDLE = 60_000;

export function install(client: Client): void {
  let worker: Worker | null = null;
  let current = '';
  let timer = 0;

  const stop = () => {
    clearTimeout(timer);
    worker?.terminate();
    worker = null;
  };
  const answer = (id: string, out: FigureAnswer | null) => {
    if (id !== current) return;
    const post = (answer: FigureAnswer | null) => client.transport.post('figures/answer', { token: client.token, id, answer });
    post(out).catch(() => (out ? post(null) : null)).catch(() => {});
  };
  const unable = () => {
    client.compiles = false;
    stop();
    answer(current, null);
  };
  const late = () => {
    stop();
    answer(current, { errors: [{ file: null, line: null, message: `latex does not run: it did not end within ${WAITS.pass / 1000} s` }], inputs: [], incomplete: true });
  };
  const hear = ({ data }: MessageEvent<Told>) => {
    if (data.id !== current) return;
    if ('unable' in data) return unable();
    clearTimeout(timer);
    if ('wait' in data) timer = window.setTimeout(data.wait === 'load' ? unable : late, WAITS[data.wait]);
    else {
      timer = window.setTimeout(stop, IDLE);
      answer(data.id, data.answer);
    }
  };
  const start = (): Worker => {
    const made = new Worker(new URL('tex-worker.mjs', SCRIPT || new URL('theme/', document.baseURI)), { type: 'module' });
    made.onmessage = hear;
    made.onerror = unable;
    return made;
  };
  const compile = async (id: string) => {
    const job = await client.transport.post<OfferedJob>('figures/job', { token: client.token, id }).catch(() => null);
    if (!job || id !== current) return;
    try {
      worker ??= start();
    } catch {
      return unable();
    }
    clearTimeout(timer);
    timer = window.setTimeout(unable, WAITS.load);
    worker.postMessage({ id, job, page: location.href } satisfies Asked);
  };

  client.compiles = !client.readOnly && typeof WebAssembly === 'object' && typeof Worker === 'function' && typeof DecompressionStream === 'function';
  client.on('figures', ({ job }) => {
    const id = job?.client === client.client ? job.id : '';
    if (id === current) return;
    if (current) worker?.postMessage({ cancel: current } satisfies Asked);
    current = id;
    if (id) void compile(id);
  });
}
